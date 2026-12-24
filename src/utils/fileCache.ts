const DB_NAME = 'workbench_files_v1'
const STORE_NAME = 'blobs'
const DB_VERSION = 1
const MAX_MEMORY_FALLBACK_BYTES = 24 * 1024 * 1024 // 24 MB LRU cap when IndexedDB is unavailable

interface StoredFileRecord {
  kind: 'arraybuffer'
  buffer: ArrayBuffer
  mimeType: string
}

const memoryFallback = new Map<string, Blob>()
let memoryFallbackBytes = 0

let dbPromise: Promise<IDBDatabase | null> | null = null

function deleteMemoryEntry(id: string): void {
  const prev = memoryFallback.get(id)
  if (!prev) return
  memoryFallback.delete(id)
  memoryFallbackBytes = Math.max(0, memoryFallbackBytes - prev.size)
}

function setMemoryEntry(id: string, blob: Blob): void {
  deleteMemoryEntry(id)
  if (blob.size > MAX_MEMORY_FALLBACK_BYTES) return

  while (memoryFallbackBytes + blob.size > MAX_MEMORY_FALLBACK_BYTES && memoryFallback.size > 0) {
    const oldestKey = memoryFallback.keys().next().value
    if (oldestKey === undefined) break
    deleteMemoryEntry(oldestKey)
  }

  memoryFallback.set(id, blob)
  memoryFallbackBytes += blob.size
}

function getMemoryEntry(id: string): Blob | undefined {
  const existing = memoryFallback.get(id)
  if (!existing) return undefined
  // Refresh LRU recency
  memoryFallback.delete(id)
  memoryFallback.set(id, existing)
  return existing
}

function clearMemoryEntries(): void {
  memoryFallback.clear()
  memoryFallbackBytes = 0
}

function resetDbPromise(): void {
  dbPromise = null
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (dbPromise) return dbPromise

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME)
        }
      }
      req.onsuccess = () => {
        const db = req.result
        db.onclose = () => {
          resetDbPromise()
        }
        db.onversionchange = () => {
          try {
            db.close()
          } catch {
            // ignore
          }
          resetDbPromise()
        }
        resolve(db)
      }
      req.onerror = () => {
        resetDbPromise()
        resolve(null)
      }
      req.onblocked = () => {
        resetDbPromise()
        resolve(null)
      }
    } catch {
      resetDbPromise()
      resolve(null)
    }
  })

  return dbPromise
}

function isStoredRecord(val: unknown): val is StoredFileRecord {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    (val as StoredFileRecord).kind === 'arraybuffer' &&
    (val as StoredFileRecord).buffer instanceof ArrayBuffer
  )
}

function isInvalidStateError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'InvalidStateError')
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const name = (err as { name?: string }).name
  const msg = (err as { message?: string }).message || ''
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(msg)
  )
}

/**
 * Copies the Blob/File bytes into a detached ArrayBuffer before storing in IndexedDB.
 * This prevents Chromium's NotFoundError when the user deletes or moves the original OS file
 * after uploading it.
 */
export async function detachBlob(
  blob: Blob,
  mimeTypeOverride?: string,
): Promise<{
  blob: Blob
  buffer: ArrayBuffer
  mimeType: string
}> {
  const mimeType = mimeTypeOverride || blob.type || 'application/octet-stream'
  const buffer = await blob.arrayBuffer()
  const detached = new Blob([buffer], { type: mimeType })
  return { blob: detached, buffer, mimeType }
}

function writeRecordToDb(db: IDBDatabase, id: string, record: StoredFileRecord): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      let settled = false
      const done = (err?: unknown) => {
        if (settled) return
        settled = true
        if (err) reject(err)
        else resolve()
      }
      tx.oncomplete = () => done()
      tx.onerror = () => done(tx.error || new Error('IndexedDB 事务写入失败'))
      tx.onabort = () => done(tx.error || new Error('IndexedDB 事务已中止'))
      tx.objectStore(STORE_NAME).put(record, id)
    } catch (err) {
      reject(err)
    }
  })
}

export async function putCachedFile(
  id: string,
  blob: Blob,
  mimeTypeOverride?: string,
): Promise<Blob> {
  const { blob: detached, buffer, mimeType } = await detachBlob(blob, mimeTypeOverride)

  let db = await openDb()
  if (!db) {
    // Private browsing or environments without IndexedDB: bounded in-memory LRU fallback
    setMemoryEntry(id, detached)
    return detached
  }

  const record: StoredFileRecord = { kind: 'arraybuffer', buffer, mimeType }

  try {
    await writeRecordToDb(db, id, record)
    // Persisted in IndexedDB — do NOT pin in RAM
    deleteMemoryEntry(id)
    return detached
  } catch (err) {
    if (isInvalidStateError(err)) {
      resetDbPromise()
      db = await openDb()
      if (db) {
        try {
          await writeRecordToDb(db, id, record)
          deleteMemoryEntry(id)
          return detached
        } catch (retryErr) {
          if (isQuotaExceededError(retryErr)) {
            throw new Error(
              '浏览器本地文件缓存空间不足（IndexedDB 配额已满），请清理部分旧文件或启用私有仓库同步后重试。',
            )
          }
          throw new Error('写入浏览器本地文件缓存失败，请检查浏览器存储权限或剩余空间。')
        }
      }
    }
    if (isQuotaExceededError(err)) {
      throw new Error(
        '浏览器本地文件缓存空间不足（IndexedDB 配额已满），请清理部分旧文件或启用私有仓库同步后重试。',
      )
    }
    throw new Error('写入浏览器本地文件缓存失败，请检查浏览器存储权限或剩余空间。')
  }
}

async function isBlobReadable(blob: Blob): Promise<boolean> {
  try {
    await blob.slice(0, 1).arrayBuffer()
    return true
  } catch {
    return false
  }
}

function readRecordFromDb(db: IDBDatabase, id: string): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      let settled = false
      const done = (val: unknown, err?: unknown) => {
        if (settled) return
        settled = true
        if (err) reject(err)
        else resolve(val)
      }
      const req = tx.objectStore(STORE_NAME).get(id)
      req.onsuccess = () => done(req.result)
      req.onerror = () => done(null)
      tx.onabort = () => done(null)
      tx.onerror = () => done(null)
    } catch (err) {
      reject(err)
    }
  })
}

export async function getCachedFile(id: string): Promise<Blob | null> {
  const mem = getMemoryEntry(id)
  if (mem) {
    if (await isBlobReadable(mem)) return mem
    deleteMemoryEntry(id)
  }

  let db = await openDb()
  if (!db) return null

  let raw: unknown = null
  try {
    raw = await readRecordFromDb(db, id)
  } catch (err) {
    if (isInvalidStateError(err)) {
      resetDbPromise()
      db = await openDb()
      if (db) {
        try {
          raw = await readRecordFromDb(db, id)
        } catch {
          return null
        }
      }
    } else {
      return null
    }
  }

  if (isStoredRecord(raw)) {
    return new Blob([raw.buffer], { type: raw.mimeType || 'application/octet-stream' })
  }

  // Backward compatibility for legacy Blob/File records stored before ArrayBuffer detachment.
  // If the underlying OS file was deleted, evict the broken handle so callers fall back to cloud sync.
  if (raw instanceof Blob) {
    if (await isBlobReadable(raw)) {
      try {
        return await putCachedFile(id, raw)
      } catch {
        return raw
      }
    }
    await deleteCachedFile(id)
    return null
  }

  return null
}

export async function deleteCachedFile(id: string): Promise<void> {
  deleteMemoryEntry(id)
  const db = await openDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        resolve()
      }
      tx.oncomplete = done
      tx.onerror = done
      tx.onabort = done
      tx.objectStore(STORE_NAME).delete(id)
    } catch (err) {
      if (isInvalidStateError(err)) resetDbPromise()
      resolve()
    }
  })
}

export async function clearAllCachedFiles(): Promise<void> {
  clearMemoryEntries()
  const db = await openDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        resolve()
      }
      tx.oncomplete = done
      tx.onerror = done
      tx.onabort = done
      tx.objectStore(STORE_NAME).clear()
    } catch (err) {
      if (isInvalidStateError(err)) resetDbPromise()
      resolve()
    }
  })
}

/** Removes cached blobs whose IDs are no longer present in active attachment metadata. */
export async function pruneCachedFiles(keepIds: Set<string>): Promise<void> {
  for (const key of Array.from(memoryFallback.keys())) {
    if (!keepIds.has(key)) {
      deleteMemoryEntry(key)
    }
  }

  const db = await openDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        resolve()
      }
      tx.oncomplete = done
      tx.onerror = done
      tx.onabort = done

      const store = tx.objectStore(STORE_NAME)
      const keysReq = store.getAllKeys()
      keysReq.onsuccess = () => {
        const keys = keysReq.result || []
        for (const k of keys) {
          if (typeof k === 'string' && !keepIds.has(k)) {
            store.delete(k)
          }
        }
      }
      keysReq.onerror = done
    } catch (err) {
      if (isInvalidStateError(err)) resetDbPromise()
      resolve()
    }
  })
}

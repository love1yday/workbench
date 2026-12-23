const DB_NAME = 'workbench_files_v1'
const STORE_NAME = 'blobs'
const DB_VERSION = 1

interface StoredFileRecord {
  kind: 'arraybuffer'
  buffer: ArrayBuffer
  mimeType: string
}

const memoryFallback = new Map<string, Blob>()

let dbPromise: Promise<IDBDatabase | null> | null = null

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
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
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

/**
 * Copies the Blob/File bytes into a detached ArrayBuffer before storing in IndexedDB.
 * This prevents Chromium's NotFoundError when the user deletes or moves the original OS file
 * after uploading it.
 */
export async function detachBlob(blob: Blob, mimeTypeOverride?: string): Promise<{
  blob: Blob
  buffer: ArrayBuffer
  mimeType: string
}> {
  const mimeType = mimeTypeOverride || blob.type || 'application/octet-stream'
  const buffer = await blob.arrayBuffer()
  const detached = new Blob([buffer], { type: mimeType })
  return { blob: detached, buffer, mimeType }
}

export async function putCachedFile(id: string, blob: Blob, mimeTypeOverride?: string): Promise<Blob> {
  const { blob: detached, buffer, mimeType } = await detachBlob(blob, mimeTypeOverride)
  memoryFallback.set(id, detached)

  const db = await openDb()
  if (!db) return detached

  const record: StoredFileRecord = { kind: 'arraybuffer', buffer, mimeType }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).put(record, id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })

  return detached
}

async function isBlobReadable(blob: Blob): Promise<boolean> {
  try {
    await blob.slice(0, 1).arrayBuffer()
    return true
  } catch {
    return false
  }
}

export async function getCachedFile(id: string): Promise<Blob | null> {
  const mem = memoryFallback.get(id)
  if (mem) {
    if (await isBlobReadable(mem)) return mem
    memoryFallback.delete(id)
  }

  const db = await openDb()
  if (!db) return null

  const raw = await new Promise<unknown>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(id)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })

  if (isStoredRecord(raw)) {
    const reconstructed = new Blob([raw.buffer], { type: raw.mimeType || 'application/octet-stream' })
    memoryFallback.set(id, reconstructed)
    return reconstructed
  }

  // Backward compatibility for legacy Blob/File records stored before ArrayBuffer detachment.
  // If the underlying OS file was deleted, evict the broken handle so callers fall back to cloud sync.
  if (raw instanceof Blob) {
    if (await isBlobReadable(raw)) {
      const detached = await putCachedFile(id, raw)
      return detached
    }
    await deleteCachedFile(id)
    return null
  }

  return null
}

export async function deleteCachedFile(id: string): Promise<void> {
  memoryFallback.delete(id)
  const db = await openDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

export async function clearAllCachedFiles(): Promise<void> {
  memoryFallback.clear()
  const db = await openDb()
  if (!db) return

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

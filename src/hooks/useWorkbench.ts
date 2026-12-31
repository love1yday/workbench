import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AssistantMessage,
  AttachmentItem,
  ConflictResolution,
  DataCommitHistoryItem,
  GoalProgressMode,
  PendingRepoDelete,
  Priority,
  ProjectColorKey,
  RecurrenceFrequency,
  RecurringRule,
  SyncConfig,
  SyncConflict,
  SyncState,
  TaskStatus,
  TodoItem,
  UndoNotice,
  WeeklyGoal,
  WorkbenchData,
} from '../types'
import { mergeWorkbenchData } from '../utils/conflictMerge'
import { addDays, doesRuleMatchDate, getTodayStr } from '../utils/dates'
import {
  clearAllCachedFiles,
  deleteCachedFile,
  getCachedFile,
  pruneCachedFiles,
  putCachedFile,
} from '../utils/fileCache'
import {
  buildRepoFilePath,
  classifyFile,
  isSafeRepoPath,
  MAX_FILE_SIZE_BYTES,
  maybeCompressImage,
  normalizeSafeHttpUrl,
} from '../utils/fileHelpers'
import {
  deleteRepoAttachmentFile,
  downloadRepoAttachmentBlob,
  fetchRepoDataAtRef,
  fetchRepoDataHistory,
  fetchRepoWorkbenchData,
  pushRepoWorkbenchData,
  RepoConflictError,
  uploadRepoAttachmentFile,
  verifyPrivateRepoAccess,
} from '../utils/repoSync'
import { createSampleData, seedSampleAttachmentBlobs } from '../utils/sampleData'
import {
  clearSyncConfig,
  createDefaultSyncConfig,
  createEmptyData,
  isDataEffectivelyEmpty,
  loadLocalData,
  loadSyncConfig,
  MAX_ASSISTANT_MESSAGES,
  normalizeWorkbenchData,
  saveLocalData,
  saveSyncConfig,
  uid,
} from '../utils/storage'

const AUTO_PUSH_DELAY_MS = 2500
const FOCUS_CHECK_COOLDOWN_MS = 20000
const UNDO_STACK_LIMIT = 5
const UNDO_NOTICE_DURATION_MS = 5500
const EPOCH_ISO = new Date(0).toISOString()
const STORAGE_QUOTA_ERROR_MSG =
  '浏览器本地存储空间已满或受限（localStorage 写入失败），最新修改可能无法持久保存，请及时导出 JSON 备份或启用私有仓库同步。'

export type SyncActionOutcome =
  | 'synced'
  | 'conflict'
  | 'error'
  | 'busy'
  | 'queued'
  | 'unconfigured'

interface QueuedPushOptions {
  forceOverwrite: boolean
  includeErroredFiles: boolean
  expectedRemoteSha?: string
}

interface UndoEntry {
  data: WorkbenchData
  label: string
}

function shortLabel(text: string, max = 16): string {
  const clean = text.trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max)}…`
}

/** Compare actual business data ignoring top-level updatedAt & pendingRepoDeletes so timestamp-only diffs never cause false conflicts. */
function hasSameContent(a: WorkbenchData, b: WorkbenchData): boolean {
  const strip = (d: WorkbenchData) => ({
    projects: d.projects,
    todos: d.todos,
    weeklyGoals: d.weeklyGoals,
    dailyNotes: d.dailyNotes,
    weeklyRetros: d.weeklyRetros,
    recurringRules: d.recurringRules,
    attachments: d.attachments,
    dismissedRolloverDates: d.dismissedRolloverDates,
    compressImages: Boolean(d.compressImages),
    assistantMessages: d.assistantMessages || [],
  })
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b))
}

function appendPendingDelete(
  existing: PendingRepoDelete[] | undefined,
  entry: PendingRepoDelete,
): PendingRepoDelete[] {
  const list = existing ? [...existing] : []
  const idx = list.findIndex((item) => item.repoPath === entry.repoPath)
  if (idx >= 0) {
    list[idx] = { repoPath: entry.repoPath, gitSha: entry.gitSha || list[idx].gitSha }
    return list
  }
  return [...list, entry]
}

export function useWorkbench() {
  const [data, setData] = useState<WorkbenchData>(() => loadLocalData())
  const [syncConfig, setSyncConfig] = useState<SyncConfig>(() => loadSyncConfig())
  const [syncState, setSyncState] = useState<SyncState>(() => {
    const cfg = loadSyncConfig()
    return cfg.token && cfg.owner && cfg.repo ? 'idle' : 'unconfigured'
  })
  const [syncError, setSyncError] = useState<string | null>(null)
  const [storageError, setStorageError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<SyncConflict | null>(null)
  const [undoNotice, setUndoNotice] = useState<UndoNotice | null>(null)
  const [initialSyncDone, setInitialSyncDone] = useState<boolean>(() => {
    const cfg = loadSyncConfig()
    return !(cfg.token && cfg.owner && cfg.repo && cfg.autoSync)
  })

  const dataRef = useRef(data)
  const syncConfigRef = useRef(syncConfig)
  const syncStateRef = useRef(syncState)
  const conflictRef = useRef(conflict)
  const initialSyncDoneRef = useRef(initialSyncDone)

  const isSyncingRef = useRef(false)
  const lastSyncErrorRef = useRef<string | null>(null)
  const lastSyncOutcomeRef = useRef<'synced' | 'conflict' | 'error' | null>(null)
  const pendingPushAfterSyncRef = useRef<QueuedPushOptions | null>(null)
  const pendingMaterializeDateRef = useRef<string | null>(null)
  const lastFocusCheckRef = useRef(0)
  const debounceTimerRef = useRef<number | null>(null)
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve())
  const inFlightDownloadsRef = useRef<Map<string, Promise<Blob>>>(new Map())
  const skipNextAutoPushRef = useRef(false)
  const connectionEpochRef = useRef(0)
  const undoStackRef = useRef<UndoEntry[]>([])
  const permanentlyDeletedAttachmentIdsRef = useRef<Set<string>>(new Set())
  const noticeIdRef = useRef(0)
  const noticeTimerRef = useRef<number | null>(null)

  const isStillConnected = useCallback(
    (expected: Pick<SyncConfig, 'token' | 'owner' | 'repo' | 'branch'>, expectedEpoch: number) => {
      if (connectionEpochRef.current !== expectedEpoch) return false
      const cur = syncConfigRef.current
      return Boolean(
        cur.token &&
          cur.token === expected.token &&
          cur.owner === expected.owner &&
          cur.repo === expected.repo &&
          cur.branch === expected.branch,
      )
    },
    [],
  )

  const dismissStorageError = useCallback(() => {
    setStorageError(null)
  }, [])

  /** Serializes all GitHub Contents API write/sync operations on the target branch to prevent 409 ref races. */
  const enqueueRepoWrite = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = writeQueueRef.current.then(task, task)
    writeQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }, [])

  const persistLocalData = useCallback((next: WorkbenchData) => {
    const ok = saveLocalData(next)
    if (!ok) {
      setStorageError(STORAGE_QUOTA_ERROR_MSG)
    } else {
      setStorageError((prev) => (prev === STORAGE_QUOTA_ERROR_MSG ? null : prev))
    }
  }, [])

  useEffect(() => {
    conflictRef.current = conflict
  }, [conflict])

  useEffect(() => {
    syncStateRef.current = syncState
  }, [syncState])

  const commitSyncConfig = useCallback((updater: (prev: SyncConfig) => SyncConfig) => {
    const next = updater(syncConfigRef.current)
    syncConfigRef.current = next
    if (next.token) {
      const ok = saveSyncConfig(next)
      if (!ok) {
        setStorageError(STORAGE_QUOTA_ERROR_MSG)
      }
    }
    setSyncConfig(next)
    return next
  }, [])

  const clearPendingPush = useCallback(() => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [])

  const replaceDataSync = useCallback(
    (next: WorkbenchData) => {
      dataRef.current = next
      setData(next)
      persistLocalData(next)
    },
    [persistLocalData],
  )

  const clearNoticeTimer = useCallback(() => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      clearNoticeTimer()
    }
  }, [clearNoticeTimer])

  const displayNotice = useCallback(
    (message: string, canUndo: boolean) => {
      clearNoticeTimer()
      noticeIdRef.current += 1
      const id = noticeIdRef.current
      setUndoNotice({ id, message, canUndo })
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null
        setUndoNotice((prev) => (prev?.id === id ? null : prev))
      }, UNDO_NOTICE_DURATION_MS)
    },
    [clearNoticeTimer],
  )

  const showNotice = useCallback(
    (message: string) => {
      displayNotice(message, false)
    },
    [displayNotice],
  )

  const dismissUndoNotice = useCallback(() => {
    clearNoticeTimer()
    setUndoNotice(null)
  }, [clearNoticeTimer])

  const clearUndoHistory = useCallback(() => {
    undoStackRef.current = []
    dismissUndoNotice()
  }, [dismissUndoNotice])

  const pushUndoSnapshot = useCallback(
    (snapshot: WorkbenchData, label: string) => {
      const stack = undoStackRef.current
      stack.push({ data: snapshot, label })
      if (stack.length > UNDO_STACK_LIMIT) {
        stack.shift()
      }
      displayNotice(label, true)
    },
    [displayNotice],
  )

  const undoLastAction = useCallback(() => {
    const entry = undoStackRef.current.pop()
    if (!entry) {
      dismissUndoNotice()
      return
    }
    const liveData = dataRef.current
    const liveAttachmentsById = new Map(liveData.attachments.map((a) => [a.id, a]))
    const deletedIds = permanentlyDeletedAttachmentIdsRef.current

    const restoredAttachments = entry.data.attachments
      .filter((a) => !deletedIds.has(a.id))
      .map((a) => {
        const live = liveAttachmentsById.get(a.id)
        if (live) {
          return {
            ...a,
            syncStatus: live.syncStatus,
            repoPath: live.repoPath,
            gitSha: live.gitSha,
            syncError: live.syncError,
          }
        }
        if (a.kind === 'file' && a.syncStatus === 'uploading') {
          return {
            ...a,
            syncStatus: 'local_only' as const,
            syncError: undefined,
          }
        }
        return a
      })

    const restoredTodos =
      deletedIds.size > 0
        ? entry.data.todos.map((t) =>
            t.attachmentIds?.some((aid) => deletedIds.has(aid))
              ? { ...t, attachmentIds: t.attachmentIds.filter((aid) => !deletedIds.has(aid)) }
              : t,
          )
        : entry.data.todos

    const restoredGoals =
      deletedIds.size > 0
        ? entry.data.weeklyGoals.map((g) =>
            g.attachmentIds?.some((aid) => deletedIds.has(aid))
              ? { ...g, attachmentIds: g.attachmentIds.filter((aid) => !deletedIds.has(aid)) }
              : g,
          )
        : entry.data.weeklyGoals

    const restored: WorkbenchData = {
      ...entry.data,
      todos: restoredTodos,
      weeklyGoals: restoredGoals,
      attachments: restoredAttachments,
      updatedAt: new Date().toISOString(),
    }
    if (liveData.pendingRepoDeletes && liveData.pendingRepoDeletes.length > 0) {
      restored.pendingRepoDeletes = [...liveData.pendingRepoDeletes]
    } else {
      delete restored.pendingRepoDeletes
    }

    replaceDataSync(restored)
    displayNotice(`已撤销：${entry.label}`, false)
  }, [dismissUndoNotice, displayNotice, replaceDataSync])

  const mutateData = useCallback(
    (updater: (prev: WorkbenchData) => WorkbenchData) => {
      const prev = dataRef.current
      const next = updater(prev)
      if (next === prev) return
      const stamped: WorkbenchData = {
        ...next,
        updatedAt: new Date().toISOString(),
      }
      dataRef.current = stamped
      setData(stamped)
      persistLocalData(stamped)
    },
    [persistLocalData],
  )

  /** Functional data update that preserves updatedAt (used for operational metadata or failed upload status). */
  const patchDataSilently = useCallback(
    (updater: (prev: WorkbenchData) => WorkbenchData) => {
      const prev = dataRef.current
      const next = updater(prev)
      if (next === prev) return
      dataRef.current = next
      setData(next)
      persistLocalData(next)
    },
    [persistLocalData],
  )

  const queuePendingRepoDelete = useCallback(
    (entry: PendingRepoDelete) => {
      if (!isSafeRepoPath(entry.repoPath)) return
      patchDataSilently((prev) => ({
        ...prev,
        pendingRepoDeletes: appendPendingDelete(prev.pendingRepoDeletes, entry),
      }))
    },
    [patchDataSilently],
  )

  /** Retries any queued remote attachment deletions before pushing JSON metadata. */
  const flushPendingRepoDeletes = useCallback(
    async (cfg: SyncConfig): Promise<void> => {
      const pending = dataRef.current.pendingRepoDeletes
      if (!pending || pending.length === 0) return

      const succeededPaths = new Set<string>()
      for (const entry of pending) {
        if (!isSafeRepoPath(entry.repoPath)) {
          succeededPaths.add(entry.repoPath)
          continue
        }
        try {
          await deleteRepoAttachmentFile(
            cfg.token,
            cfg.owner,
            cfg.repo,
            cfg.branch,
            entry.repoPath,
            entry.gitSha,
          )
          succeededPaths.add(entry.repoPath)
        } catch {
          // Keep in queue for next sync attempt
        }
      }

      if (succeededPaths.size > 0) {
        patchDataSilently((prev) => {
          const remaining = (prev.pendingRepoDeletes || []).filter(
            (item) => !succeededPaths.has(item.repoPath),
          )
          if (remaining.length === (prev.pendingRepoDeletes || []).length) return prev
          const next = { ...prev }
          if (remaining.length > 0) {
            next.pendingRepoDeletes = remaining
          } else {
            delete next.pendingRepoDeletes
          }
          return next
        })
      }
    },
    [patchDataSilently],
  )

  /**
   * Upload locally staged ('local_only') binary files from IndexedDB to Private Repo.
   * Uses functional state merging by attachment ID so concurrent edits during long uploads are NEVER clobbered.
   * Only retries previously errored items when `includeErrors` is true (explicit manual push),
   * and NEVER bumps `updatedAt` on failure so a broken file cannot cause an infinite push loop.
   */
  const uploadPendingLocalFiles = useCallback(
    async (cfg: SyncConfig, includeErrors = false): Promise<WorkbenchData> => {
      const pending = dataRef.current.attachments.filter(
        (a) =>
          a.kind === 'file' &&
          (a.syncStatus === 'local_only' || (includeErrors && a.syncStatus === 'error')),
      )
      if (pending.length === 0) return dataRef.current

      for (const item of pending) {
        // Re-check existence in case user deleted the attachment before this loop iteration
        const liveItem = dataRef.current.attachments.find((a) => a.id === item.id)
        if (!liveItem || liveItem.kind !== 'file') continue

        const blob = await getCachedFile(liveItem.id)
        if (!blob) {
          // Stale entry without local bytes: mark error once without bumping updatedAt
          if (liveItem.syncStatus !== 'error') {
            patchDataSilently((prev) => ({
              ...prev,
              attachments: prev.attachments.map((a) =>
                a.id === liveItem.id
                  ? {
                      ...a,
                      repoPath: undefined,
                      gitSha: undefined,
                      syncStatus: 'error',
                      syncError: '本地文件缓存已缺失，请重新上传',
                    }
                  : a,
              ),
            }))
          }
          continue
        }

        const targetPath =
          liveItem.repoPath && isSafeRepoPath(liveItem.repoPath)
            ? liveItem.repoPath
            : buildRepoFilePath(liveItem.date, liveItem.id, liveItem.name)

        try {
          const uploaded = await uploadRepoAttachmentFile(
            cfg.token,
            cfg.owner,
            cfg.repo,
            cfg.branch,
            targetPath,
            blob,
            liveItem.name,
          )

          // If the user permanently deleted the attachment while uploading, clean up the just-created repo file
          const stillExists = dataRef.current.attachments.some((a) => a.id === liveItem.id)
          if (!stillExists) {
            try {
              await deleteRepoAttachmentFile(
                cfg.token,
                cfg.owner,
                cfg.repo,
                cfg.branch,
                uploaded.repoPath,
                uploaded.gitSha,
              )
            } catch {
              queuePendingRepoDelete({ repoPath: uploaded.repoPath, gitSha: uploaded.gitSha })
            }
            continue
          }

          mutateData((prev) => ({
            ...prev,
            attachments: prev.attachments.map((a) =>
              a.id === liveItem.id
                ? {
                    ...a,
                    repoPath: uploaded.repoPath,
                    gitSha: uploaded.gitSha,
                    syncStatus: 'synced',
                    syncError: undefined,
                  }
                : a,
            ),
          }))
        } catch (err) {
          const msg = err instanceof Error ? err.message : '文件上传失败'
          patchDataSilently((prev) => ({
            ...prev,
            attachments: prev.attachments.map((a) =>
              a.id === liveItem.id
                ? { ...a, repoPath: undefined, gitSha: undefined, syncStatus: 'error', syncError: msg }
                : a,
            ),
          }))
        }
      }

      return dataRef.current
    },
    [mutateData, patchDataSilently, queuePendingRepoDelete],
  )

  /** Materialize matching recurring rules for `dateStr` cleanly, deterministically, and only for today/future dates. */
  const runMaterializeRecurring = useCallback(
    (dateStr: string) => {
      if (dateStr < getTodayStr()) return
      mutateData((prev) => {
        const existingIds = new Set(prev.todos.map((t) => t.id))
        const matching = prev.recurringRules.filter((r) => {
          if (r.materializedDates.includes(dateStr)) return false
          if (r.startDate && dateStr < r.startDate) return false
          if (!doesRuleMatchDate(r, dateStr)) return false
          return true
        })
        if (matching.length === 0) return prev

        const existingOrders = prev.todos.filter((t) => t.date === dateStr).map((t) => t.order)
        let nextOrder = existingOrders.length > 0 ? Math.max(...existingOrders) + 1 : 0
        const nowIso = new Date().toISOString()

        const newTodos: TodoItem[] = []
        for (const rule of matching) {
          const deterministicId = `todo_rec_${rule.id}_${dateStr}`
          if (existingIds.has(deterministicId)) continue
          existingIds.add(deterministicId)
          newTodos.push({
            id: deterministicId,
            date: dateStr,
            title: rule.title,
            status: 'todo',
            priority: rule.priority,
            projectId: rule.projectId,
            notes: rule.notes,
            subtasks: [],
            attachmentIds: [],
            recurringRuleId: rule.id,
            order: nextOrder++,
            createdAt: nowIso,
          })
        }

        const matchedIds = new Set(matching.map((r) => r.id))
        const updatedRules = prev.recurringRules.map((r) =>
          matchedIds.has(r.id)
            ? { ...r, materializedDates: [...r.materializedDates, dateStr] }
            : r,
        )

        return {
          ...prev,
          todos: newTodos.length > 0 ? [...prev.todos, ...newTodos] : prev.todos,
          recurringRules: updatedRules,
        }
      })
    },
    [mutateData],
  )

  const materializeRecurringForDate = useCallback(
    (dateStr: string) => {
      if (dateStr < getTodayStr()) return
      if (!initialSyncDoneRef.current) {
        pendingMaterializeDateRef.current = dateStr
        return
      }
      runMaterializeRecurring(dateStr)
    },
    [runMaterializeRecurring],
  )

  const flushDeferredMaterialize = useCallback(() => {
    if (conflictRef.current) return
    const pendingDate = pendingMaterializeDateRef.current
    if (!pendingDate) return
    pendingMaterializeDateRef.current = null
    runMaterializeRecurring(pendingDate)
  }, [runMaterializeRecurring])

  /** Push local data (and pending IndexedDB files) to Private Repo with content-aware SHA conflict guard */
  const pushToCloud = useCallback(
    async (
      forceOverwrite = false,
      includeErroredFiles = false,
      expectedRemoteSha?: string,
    ): Promise<SyncActionOutcome> => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) return 'unconfigured'
      if (!forceOverwrite && conflictRef.current) return 'conflict'

      if (isSyncingRef.current) {
        const prevQueued = pendingPushAfterSyncRef.current
        pendingPushAfterSyncRef.current = {
          forceOverwrite: Boolean(prevQueued?.forceOverwrite || forceOverwrite),
          includeErroredFiles: Boolean(prevQueued?.includeErroredFiles || includeErroredFiles),
          expectedRemoteSha: expectedRemoteSha ?? prevQueued?.expectedRemoteSha,
        }
        return 'queued'
      }

      const startEpoch = connectionEpochRef.current
      clearPendingPush()
      isSyncingRef.current = true
      lastSyncErrorRef.current = null
      lastSyncOutcomeRef.current = null
      setSyncState('syncing')
      setSyncError(null)

      let currentOpts: QueuedPushOptions = {
        forceOverwrite,
        includeErroredFiles,
        expectedRemoteSha,
      }

      try {
        let keepRunning = true
        let outcome: SyncActionOutcome = 'synced'
        while (keepRunning) {
          keepRunning = false
          const runForceOverwrite = currentOpts.forceOverwrite
          const runIncludeErrored = currentOpts.includeErroredFiles
          const runExpectedSha = currentOpts.expectedRemoteSha

          outcome = await enqueueRepoWrite<SyncActionOutcome>(async () => {
            const activeCfg = syncConfigRef.current
            if (!isStillConnected(cfg, startEpoch)) return 'unconfigured'
            if (!activeCfg.token || !activeCfg.owner || !activeCfg.repo) return 'unconfigured'
            if (!runForceOverwrite && conflictRef.current) return 'conflict'

            await flushPendingRepoDeletes(activeCfg)
            if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'

            await uploadPendingLocalFiles(activeCfg, runIncludeErrored)
            if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'

            let local = dataRef.current
            let targetSha = activeCfg.lastRemoteDataSha

            const remoteRes = await fetchRepoWorkbenchData(
              activeCfg.token,
              activeCfg.owner,
              activeCfg.repo,
              activeCfg.branch,
            )
            if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'

            // Re-check latest local snapshot in case user edited while fetchRepoWorkbenchData was in flight
            const editedDuringFetch = dataRef.current.updatedAt !== local.updatedAt
            if (editedDuringFetch) {
              local = dataRef.current
            }

            if (remoteRes.exists) {
              // If actual business content is already identical, align metadata silently — never conflict
              if (hasSameContent(local, remoteRes.data)) {
                const nowIso = new Date().toISOString()
                if (
                  dataRef.current.updatedAt === local.updatedAt &&
                  remoteRes.data.updatedAt !== local.updatedAt
                ) {
                  const aligned: WorkbenchData = {
                    ...remoteRes.data,
                    ...(dataRef.current.pendingRepoDeletes?.length
                      ? { pendingRepoDeletes: dataRef.current.pendingRepoDeletes }
                      : {}),
                  }
                  replaceDataSync(aligned)
                }
                commitSyncConfig((prev) => ({
                  ...prev,
                  lastSyncedAt: nowIso,
                  lastRemoteDataSha: remoteRes.sha,
                  lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
                }))
                clearPendingPush()
                lastSyncOutcomeRef.current = 'synced'
                setSyncState('synced')
                return 'synced'
              }

              const hasBaseSha = Boolean(activeCfg.lastRemoteDataSha)
              const remoteChanged = !hasBaseSha || remoteRes.sha !== activeCfg.lastRemoteDataSha
              const localDirty =
                !activeCfg.lastSyncedDataUpdatedAt ||
                local.updatedAt !== activeCfg.lastSyncedDataUpdatedAt

              // Guard against remote advancing again while user was deciding in ConflictModal
              if (runForceOverwrite && runExpectedSha && remoteRes.sha !== runExpectedSha) {
                clearPendingPush()
                const c: SyncConflict = {
                  localData: local,
                  remoteData: remoteRes.data,
                  remoteDataSha: remoteRes.sha,
                }
                conflictRef.current = c
                setConflict(c)
                lastSyncOutcomeRef.current = 'conflict'
                setSyncState('conflict')
                return 'conflict'
              }

              if (!runForceOverwrite && remoteChanged) {
                if (!localDirty && hasBaseSha && !editedDuringFetch) {
                  // Local had no unsynced edits — adopt remote silently
                  const nowIso = new Date().toISOString()
                  clearUndoHistory()
                  replaceDataSync(remoteRes.data)
                  void pruneCachedFiles(new Set(remoteRes.data.attachments.map((a) => a.id)))
                  commitSyncConfig((prev) => ({
                    ...prev,
                    lastSyncedAt: nowIso,
                    lastRemoteDataSha: remoteRes.sha,
                    lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
                  }))
                  clearPendingPush()
                  lastSyncOutcomeRef.current = 'synced'
                  setSyncState('synced')
                  return 'synced'
                }

                clearPendingPush()
                const c: SyncConflict = {
                  localData: local,
                  remoteData: remoteRes.data,
                  remoteDataSha: remoteRes.sha,
                }
                conflictRef.current = c
                setConflict(c)
                lastSyncOutcomeRef.current = 'conflict'
                setSyncState('conflict')
                return 'conflict'
              }
              targetSha = remoteRes.sha
            } else {
              targetSha = undefined
            }

            if (local.updatedAt === EPOCH_ISO) {
              const stampedIso = new Date().toISOString()
              patchDataSilently((prev) =>
                prev.updatedAt === EPOCH_ISO ? { ...prev, updatedAt: stampedIso } : prev,
              )
              local = dataRef.current
            }

            const pushed = await pushRepoWorkbenchData(
              activeCfg.token,
              activeCfg.owner,
              activeCfg.repo,
              activeCfg.branch,
              local,
              targetSha,
            )
            if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'

            const nowIso = new Date().toISOString()
            commitSyncConfig((prev) => ({
              ...prev,
              lastSyncedAt: nowIso,
              lastRemoteDataSha: pushed.sha,
              lastSyncedDataUpdatedAt: local.updatedAt,
            }))

            if (dataRef.current.updatedAt !== local.updatedAt) {
              // New edits arrived while PUT was in flight — schedule immediate next loop iteration
              if (!pendingPushAfterSyncRef.current) {
                pendingPushAfterSyncRef.current = {
                  forceOverwrite: false,
                  includeErroredFiles: false,
                }
              }
              return 'queued'
            }

            clearPendingPush()
            lastSyncOutcomeRef.current = 'synced'
            setSyncState('synced')
            return 'synced'
          })

          const queued = pendingPushAfterSyncRef.current
          pendingPushAfterSyncRef.current = null
          if (queued && !conflictRef.current && isStillConnected(cfg, startEpoch)) {
            currentOpts = queued
            keepRunning = true
          } else if (outcome === 'queued') {
            if (!isStillConnected(cfg, startEpoch)) {
              outcome = 'unconfigured'
            } else if (conflictRef.current) {
              outcome = 'conflict'
            }
          }
        }
        return outcome
      } catch (err) {
        pendingPushAfterSyncRef.current = null
        if (!isStillConnected(cfg, startEpoch)) return 'unconfigured'

        const activeCfg = syncConfigRef.current
        if (err instanceof RepoConflictError && activeCfg.token && activeCfg.owner && activeCfg.repo) {
          try {
            const latest = await fetchRepoWorkbenchData(
              activeCfg.token,
              activeCfg.owner,
              activeCfg.repo,
              activeCfg.branch,
            )
            if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'
            if (latest.exists) {
              const latestLocal = dataRef.current
              if (hasSameContent(latestLocal, latest.data)) {
                const nowIso = new Date().toISOString()
                if (latest.data.updatedAt !== latestLocal.updatedAt) {
                  const aligned: WorkbenchData = {
                    ...latest.data,
                    ...(latestLocal.pendingRepoDeletes?.length
                      ? { pendingRepoDeletes: latestLocal.pendingRepoDeletes }
                      : {}),
                  }
                  replaceDataSync(aligned)
                }
                commitSyncConfig((prev) => ({
                  ...prev,
                  lastSyncedAt: nowIso,
                  lastRemoteDataSha: latest.sha,
                  lastSyncedDataUpdatedAt: latest.data.updatedAt,
                }))
                clearPendingPush()
                lastSyncOutcomeRef.current = 'synced'
                setSyncState('synced')
                return 'synced'
              }
              clearPendingPush()
              const c: SyncConflict = {
                localData: latestLocal,
                remoteData: latest.data,
                remoteDataSha: latest.sha,
              }
              conflictRef.current = c
              setConflict(c)
              lastSyncOutcomeRef.current = 'conflict'
              setSyncState('conflict')
              return 'conflict'
            }
          } catch {
            // fall through to generic error
          }
        }
        if (!isStillConnected(cfg, startEpoch)) return 'unconfigured'
        const errMsg = err instanceof Error ? err.message : '推送到私有仓库失败'
        lastSyncErrorRef.current = errMsg
        lastSyncOutcomeRef.current = 'error'
        setSyncError(errMsg)
        setSyncState('error')
        return 'error'
      } finally {
        isSyncingRef.current = false
      }
    },
    [
      clearPendingPush,
      clearUndoHistory,
      commitSyncConfig,
      enqueueRepoWrite,
      flushPendingRepoDeletes,
      isStillConnected,
      patchDataSilently,
      replaceDataSync,
      uploadPendingLocalFiles,
    ],
  )

  /** Pull from Private Repo and only prompt conflict when BOTH sides have different real content */
  const pullFromCloud = useCallback(
    async (silentIfNoChange = false): Promise<SyncActionOutcome> => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) return 'unconfigured'
      if (conflictRef.current) return 'conflict'
      if (isSyncingRef.current) return 'busy'

      const startEpoch = connectionEpochRef.current
      isSyncingRef.current = true
      lastSyncErrorRef.current = null
      lastSyncOutcomeRef.current = null
      if (!silentIfNoChange) {
        setSyncState('syncing')
      }
      setSyncError(null)

      try {
        return await enqueueRepoWrite<SyncActionOutcome>(async () => {
          const activeCfg = syncConfigRef.current
          if (!isStillConnected(cfg, startEpoch)) return 'unconfigured'
          if (!activeCfg.token || !activeCfg.owner || !activeCfg.repo) return 'unconfigured'
          if (conflictRef.current) return 'conflict'

          const remoteRes = await fetchRepoWorkbenchData(
            activeCfg.token,
            activeCfg.owner,
            activeCfg.repo,
            activeCfg.branch,
          )
          if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'

          const local = dataRef.current

          if (!remoteRes.exists) {
            if (!isDataEffectivelyEmpty(local)) {
              await flushPendingRepoDeletes(activeCfg)
              if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'
              const syncedLocal = await uploadPendingLocalFiles(activeCfg, false)
              if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'
              const pushed = await pushRepoWorkbenchData(
                activeCfg.token,
                activeCfg.owner,
                activeCfg.repo,
                activeCfg.branch,
                syncedLocal,
              )
              if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'
              const nowIso = new Date().toISOString()
              commitSyncConfig((prev) => ({
                ...prev,
                lastSyncedAt: nowIso,
                lastRemoteDataSha: pushed.sha,
                lastSyncedDataUpdatedAt: syncedLocal.updatedAt,
              }))
              clearPendingPush()
            }
            if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'
            lastSyncOutcomeRef.current = 'synced'
            setSyncState('synced')
            return 'synced'
          }

          // Identical business content → align SHA & timestamp silently
          if (hasSameContent(local, remoteRes.data)) {
            const nowIso = new Date().toISOString()
            if (
              dataRef.current.updatedAt === local.updatedAt &&
              remoteRes.data.updatedAt !== local.updatedAt
            ) {
              const aligned: WorkbenchData = {
                ...remoteRes.data,
                ...(dataRef.current.pendingRepoDeletes?.length
                  ? { pendingRepoDeletes: dataRef.current.pendingRepoDeletes }
                  : {}),
              }
              replaceDataSync(aligned)
            }
            commitSyncConfig((prev) => ({
              ...prev,
              lastSyncedAt: nowIso,
              lastRemoteDataSha: remoteRes.sha,
              lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
            }))
            lastSyncOutcomeRef.current = 'synced'
            setSyncState('synced')
            return 'synced'
          }

          const remoteChangedSinceSync =
            !activeCfg.lastRemoteDataSha || remoteRes.sha !== activeCfg.lastRemoteDataSha
          const localDirty =
            !isDataEffectivelyEmpty(local) &&
            (!activeCfg.lastSyncedDataUpdatedAt ||
              local.updatedAt !== activeCfg.lastSyncedDataUpdatedAt)

          if (localDirty && remoteChangedSinceSync) {
            clearPendingPush()
            const c: SyncConflict = {
              localData: local,
              remoteData: remoteRes.data,
              remoteDataSha: remoteRes.sha,
            }
            conflictRef.current = c
            setConflict(c)
            lastSyncOutcomeRef.current = 'conflict'
            setSyncState('conflict')
            return 'conflict'
          }

          if (isDataEffectivelyEmpty(local) || !localDirty) {
            clearPendingPush()
            // Re-verify no local edit happened before adopting remote
            if (dataRef.current.updatedAt === local.updatedAt) {
              clearUndoHistory()
              replaceDataSync(remoteRes.data)
              void pruneCachedFiles(new Set(remoteRes.data.attachments.map((a) => a.id)))
              const nowIso = new Date().toISOString()
              commitSyncConfig((prev) => ({
                ...prev,
                lastSyncedAt: nowIso,
                lastRemoteDataSha: remoteRes.sha,
                lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
              }))
              lastSyncOutcomeRef.current = 'synced'
              setSyncState('synced')
              return 'synced'
            }
            // User edited concurrently right as pull resolved — raise conflict instead of losing edit
            const c: SyncConflict = {
              localData: dataRef.current,
              remoteData: remoteRes.data,
              remoteDataSha: remoteRes.sha,
            }
            conflictRef.current = c
            setConflict(c)
            lastSyncOutcomeRef.current = 'conflict'
            setSyncState('conflict')
            return 'conflict'
          }

          // localDirty && !remoteChangedSinceSync: remote has NOT changed since last sync,
          // so local is strictly newer regardless of cross-device clock skew → push local.
          await flushPendingRepoDeletes(activeCfg)
          if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'
          const syncedLocal = await uploadPendingLocalFiles(activeCfg, false)
          if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'
          const pushed = await pushRepoWorkbenchData(
            activeCfg.token,
            activeCfg.owner,
            activeCfg.repo,
            activeCfg.branch,
            syncedLocal,
            remoteRes.sha,
          )
          if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'
          const nowIso = new Date().toISOString()
          commitSyncConfig((prev) => ({
            ...prev,
            lastSyncedAt: nowIso,
            lastRemoteDataSha: pushed.sha,
            lastSyncedDataUpdatedAt: syncedLocal.updatedAt,
          }))
          if (dataRef.current.updatedAt !== syncedLocal.updatedAt) {
            if (!pendingPushAfterSyncRef.current) {
              pendingPushAfterSyncRef.current = {
                forceOverwrite: false,
                includeErroredFiles: false,
              }
            }
            return 'queued'
          }
          clearPendingPush()
          lastSyncOutcomeRef.current = 'synced'
          setSyncState('synced')
          return 'synced'
        })
      } catch (err) {
        if (!isStillConnected(cfg, startEpoch)) return 'unconfigured'
        const activeCfg = syncConfigRef.current
        if (err instanceof RepoConflictError && activeCfg.token && activeCfg.owner && activeCfg.repo) {
          try {
            const latest = await fetchRepoWorkbenchData(
              activeCfg.token,
              activeCfg.owner,
              activeCfg.repo,
              activeCfg.branch,
            )
            if (!isStillConnected(activeCfg, startEpoch)) return 'unconfigured'
            if (latest.exists) {
              clearPendingPush()
              const c: SyncConflict = {
                localData: dataRef.current,
                remoteData: latest.data,
                remoteDataSha: latest.sha,
              }
              conflictRef.current = c
              setConflict(c)
              lastSyncOutcomeRef.current = 'conflict'
              setSyncState('conflict')
              return 'conflict'
            }
          } catch {
            // fall through to generic error
          }
        }
        if (!isStillConnected(cfg, startEpoch)) return 'unconfigured'
        const errMsg = err instanceof Error ? err.message : '从私有仓库拉取失败'
        lastSyncErrorRef.current = errMsg
        lastSyncOutcomeRef.current = 'error'
        setSyncError(errMsg)
        setSyncState('error')
        return 'error'
      } finally {
        isSyncingRef.current = false
        if (!initialSyncDoneRef.current) {
          initialSyncDoneRef.current = true
          setInitialSyncDone(true)
        }
        flushDeferredMaterialize()

        const queued = pendingPushAfterSyncRef.current
        pendingPushAfterSyncRef.current = null
        if (queued && !conflictRef.current && isStillConnected(cfg, startEpoch)) {
          window.setTimeout(() => {
            void pushToCloud(
              queued.forceOverwrite,
              queued.includeErroredFiles,
              queued.expectedRemoteSha,
            )
          }, 200)
        }
      }
    },
    [
      clearPendingPush,
      clearUndoHistory,
      commitSyncConfig,
      enqueueRepoWrite,
      flushDeferredMaterialize,
      flushPendingRepoDeletes,
      isStillConnected,
      pushToCloud,
      replaceDataSync,
      uploadPendingLocalFiles,
    ],
  )

  // Auto-check ONCE on mount + on window focus/visibility + cross-tab localStorage sync
  useEffect(() => {
    const cfg = syncConfigRef.current
    if (cfg.token && cfg.owner && cfg.repo && cfg.autoSync) {
      void pullFromCloud(true)
    }

    const triggerFocusPull = () => {
      const current = syncConfigRef.current
      if (!current.token || !current.owner || !current.repo || !current.autoSync) return
      if (conflictRef.current || isSyncingRef.current) return
      const now = Date.now()
      if (now - lastFocusCheckRef.current < FOCUS_CHECK_COOLDOWN_MS) return
      lastFocusCheckRef.current = now
      void pullFromCloud(true)
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerFocusPull()
      }
    }

    const handleStorage = (e: StorageEvent) => {
      // Global localStorage.clear()
      if (e.key === null) {
        connectionEpochRef.current += 1
        clearPendingPush()
        pendingPushAfterSyncRef.current = null
        permanentlyDeletedAttachmentIdsRef.current.clear()
        clearUndoHistory()
        const freshCfg = createDefaultSyncConfig()
        syncConfigRef.current = freshCfg
        setSyncConfig(freshCfg)
        setSyncState('unconfigured')
        setSyncError(null)
        conflictRef.current = null
        setConflict(null)

        const empty = createEmptyData()
        skipNextAutoPushRef.current = true
        dataRef.current = empty
        setData(empty)
        void clearAllCachedFiles()
        return
      }

      if (e.key === 'workbench_repo_sync_v2') {
        if (!e.newValue) {
          // Another tab disconnected and cleared PAT — wipe in-memory token immediately!
          connectionEpochRef.current += 1
          clearPendingPush()
          pendingPushAfterSyncRef.current = null
          const fresh = createDefaultSyncConfig()
          syncConfigRef.current = fresh
          setSyncConfig(fresh)
          setSyncState('unconfigured')
          setSyncError(null)
          conflictRef.current = null
          setConflict(null)
          return
        }
        const prevCfg = syncConfigRef.current
        const freshCfg = loadSyncConfig()
        if (
          prevCfg.token !== freshCfg.token ||
          prevCfg.owner !== freshCfg.owner ||
          prevCfg.repo !== freshCfg.repo ||
          prevCfg.branch !== freshCfg.branch
        ) {
          connectionEpochRef.current += 1
        }
        syncConfigRef.current = freshCfg
        setSyncConfig(freshCfg)
        if (!freshCfg.autoSync) {
          clearPendingPush()
        }
        if (freshCfg.token && freshCfg.owner && freshCfg.repo) {
          setSyncState((prev) =>
            prev === 'unconfigured' ? (freshCfg.lastSyncedAt ? 'synced' : 'idle') : prev,
          )
        } else {
          setSyncState('unconfigured')
        }
      }

      if (e.key === 'workbench_data_v1') {
        const freshData = e.newValue ? loadLocalData() : createEmptyData()
        if (freshData.updatedAt !== dataRef.current.updatedAt) {
          // Cross-tab update: update React state without writing back to localStorage or triggering a duplicate auto-push
          skipNextAutoPushRef.current = true
          clearPendingPush()
          clearUndoHistory()
          dataRef.current = freshData
          setData(freshData)
          void pruneCachedFiles(new Set(freshData.attachments.map((a) => a.id)))
        }
      }
    }

    const handleOnline = () => {
      const current = syncConfigRef.current
      if (!current.token || !current.owner || !current.repo || !current.autoSync) return
      if (conflictRef.current || isSyncingRef.current) return
      const local = dataRef.current
      const hasLocalUnsynced =
        local.attachments.some(
          (a) => a.kind === 'file' && (a.syncStatus === 'local_only' || a.syncStatus === 'error'),
        ) ||
        Boolean(local.pendingRepoDeletes && local.pendingRepoDeletes.length > 0) ||
        (local.updatedAt !== current.lastSyncedDataUpdatedAt &&
          (local.updatedAt !== EPOCH_ISO || !isDataEffectivelyEmpty(local)))
      if (hasLocalUnsynced) {
        void pushToCloud(false, true)
      } else if (syncStateRef.current === 'error') {
        void pullFromCloud(true)
      }
    }

    window.addEventListener('focus', triggerFocusPull)
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('storage', handleStorage)
    window.addEventListener('online', handleOnline)
    return () => {
      window.removeEventListener('focus', triggerFocusPull)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener('online', handleOnline)
    }
  }, [clearPendingPush, clearUndoHistory, pullFromCloud, pushToCloud])

  // Warn before closing/reloading while a push timer, sync, or file upload is in flight
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) return
      const hasUploading = dataRef.current.attachments.some(
        (a) => a.kind === 'file' && a.syncStatus === 'uploading',
      )
      if (debounceTimerRef.current !== null || isSyncingRef.current || hasUploading) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [])

  // Debounced auto-push on genuine local data mutation
  useEffect(() => {
    if (skipNextAutoPushRef.current) {
      skipNextAutoPushRef.current = false
      clearPendingPush()
      return
    }
    const cfg = syncConfigRef.current
    if (!cfg.token || !cfg.owner || !cfg.repo || !cfg.autoSync) {
      clearPendingPush()
      return
    }
    if (conflictRef.current) {
      clearPendingPush()
      return
    }
    if (data.updatedAt === cfg.lastSyncedDataUpdatedAt) return
    if (data.updatedAt === EPOCH_ISO) return

    clearPendingPush()
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null
      const latestCfg = syncConfigRef.current
      if (!latestCfg.token || !latestCfg.owner || !latestCfg.repo || !latestCfg.autoSync) return
      if (conflictRef.current) return
      void pushToCloud(false, false)
    }, AUTO_PUSH_DELAY_MS)

    return () => {
      clearPendingPush()
    }
  }, [
    data.updatedAt,
    syncConfig.autoSync,
    syncConfig.token,
    syncConfig.owner,
    syncConfig.repo,
    clearPendingPush,
    pushToCloud,
  ])

  /** Connect to Private GitHub Repo */
  const connectRepo = useCallback(
    async (tokenInput: string, ownerInput: string, repoInput: string) => {
      const token = tokenInput.trim()
      if (!token) throw new Error('请输入 GitHub Fine-grained Personal Access Token')

      clearPendingPush()
      isSyncingRef.current = true
      setSyncState('syncing')
      setSyncError(null)

      try {
        return await enqueueRepoWrite(async () => {
          const verified = await verifyPrivateRepoAccess(token, ownerInput, repoInput)
          const baseCfg: SyncConfig = {
            token,
            owner: verified.owner,
            repo: verified.repo,
            branch: verified.defaultBranch,
            autoSync: true,
            githubLogin: verified.login,
          }

          const remoteRes = await fetchRepoWorkbenchData(
            token,
            verified.owner,
            verified.repo,
            verified.defaultBranch,
          )
          const local = dataRef.current
          const nowIso = new Date().toISOString()

          if (remoteRes.exists) {
            if (isDataEffectivelyEmpty(local) || hasSameContent(local, remoteRes.data)) {
              clearUndoHistory()
              replaceDataSync(remoteRes.data)
              void pruneCachedFiles(new Set(remoteRes.data.attachments.map((a) => a.id)))
              commitSyncConfig(() => ({
                ...baseCfg,
                lastSyncedAt: nowIso,
                lastRemoteDataSha: remoteRes.sha,
                lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
              }))
              setSyncState('synced')
              return {
                action: 'pulled' as const,
                login: verified.login,
                fullName: verified.fullName,
                isPrivate: verified.isPrivate,
              }
            }

            if (!isDataEffectivelyEmpty(remoteRes.data)) {
              // Stage config on SyncConflict WITHOUT persisting lastRemoteDataSha prematurely!
              const c: SyncConflict = {
                localData: local,
                remoteData: remoteRes.data,
                remoteDataSha: remoteRes.sha,
                pendingConfig: baseCfg,
              }
              conflictRef.current = c
              setConflict(c)
              setSyncState('conflict')
              return {
                action: 'conflict' as const,
                login: verified.login,
                fullName: verified.fullName,
                isPrivate: verified.isPrivate,
              }
            }

            await flushPendingRepoDeletes(baseCfg)
            const syncedLocal = await uploadPendingLocalFiles(baseCfg, true)
            if (syncedLocal.updatedAt === EPOCH_ISO) {
              patchDataSilently((prev) =>
                prev.updatedAt === EPOCH_ISO ? { ...prev, updatedAt: nowIso } : prev,
              )
            }
            const payload = dataRef.current
            const pushed = await pushRepoWorkbenchData(
              token,
              verified.owner,
              verified.repo,
              verified.defaultBranch,
              payload,
              remoteRes.sha,
            )
            commitSyncConfig(() => ({
              ...baseCfg,
              lastSyncedAt: nowIso,
              lastRemoteDataSha: pushed.sha,
              lastSyncedDataUpdatedAt: payload.updatedAt,
            }))
            clearPendingPush()
            setSyncState('synced')
            return {
              action: 'pushed' as const,
              login: verified.login,
              fullName: verified.fullName,
              isPrivate: verified.isPrivate,
            }
          }

          // Fresh private repo: upload any staged files + initial data/workbench-data.json
          await flushPendingRepoDeletes(baseCfg)
          const syncedLocal = await uploadPendingLocalFiles(baseCfg, true)
          if (syncedLocal.updatedAt === EPOCH_ISO) {
            patchDataSilently((prev) =>
              prev.updatedAt === EPOCH_ISO ? { ...prev, updatedAt: nowIso } : prev,
            )
          }
          const payload = dataRef.current
          const pushed = await pushRepoWorkbenchData(
            token,
            verified.owner,
            verified.repo,
            verified.defaultBranch,
            payload,
          )
          commitSyncConfig(() => ({
            ...baseCfg,
            lastSyncedAt: nowIso,
            lastRemoteDataSha: pushed.sha,
            lastSyncedDataUpdatedAt: payload.updatedAt,
          }))
          clearPendingPush()
          setSyncState('synced')
          return {
            action: 'initialized' as const,
            login: verified.login,
            fullName: verified.fullName,
            isPrivate: verified.isPrivate,
          }
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : '连接私有仓库失败'
        setSyncError(msg)
        setSyncState('error')
        throw new Error(msg)
      } finally {
        isSyncingRef.current = false
        if (!initialSyncDoneRef.current) {
          initialSyncDoneRef.current = true
          setInitialSyncDone(true)
        }
        flushDeferredMaterialize()
      }
    },
    [
      clearPendingPush,
      clearUndoHistory,
      commitSyncConfig,
      enqueueRepoWrite,
      flushDeferredMaterialize,
      flushPendingRepoDeletes,
      patchDataSilently,
      replaceDataSync,
      uploadPendingLocalFiles,
    ],
  )

  const disconnectRepo = useCallback(() => {
    connectionEpochRef.current += 1
    clearPendingPush()
    pendingPushAfterSyncRef.current = null
    clearSyncConfig()
    const fresh = createDefaultSyncConfig()
    syncConfigRef.current = fresh
    setSyncConfig(fresh)
    setSyncState('unconfigured')
    setSyncError(null)
    conflictRef.current = null
    setConflict(null)
  }, [clearPendingPush])

  const toggleAutoSync = useCallback(
    (enabled: boolean) => {
      if (!enabled) {
        clearPendingPush()
      }
      commitSyncConfig((prev) => ({ ...prev, autoSync: enabled }))
    },
    [clearPendingPush, commitSyncConfig],
  )

  const resolveConflict = useCallback(
    async (resolution: ConflictResolution) => {
      const active = conflictRef.current
      if (!active) return

      clearPendingPush()
      clearUndoHistory()
      conflictRef.current = null
      setConflict(null)

      if (resolution === 'use_remote') {
        const nowIso = new Date().toISOString()
        replaceDataSync(active.remoteData)
        void pruneCachedFiles(new Set(active.remoteData.attachments.map((a) => a.id)))
        commitSyncConfig((prev) => ({
          ...(active.pendingConfig ?? prev),
          lastSyncedAt: nowIso,
          lastRemoteDataSha: active.remoteDataSha,
          lastSyncedDataUpdatedAt: active.remoteData.updatedAt,
        }))
        lastSyncOutcomeRef.current = 'synced'
        setSyncState('synced')
        flushDeferredMaterialize()
      } else if (resolution === 'merge') {
        const merged = mergeWorkbenchData(active.localData, active.remoteData)
        replaceDataSync(merged)
        void pruneCachedFiles(new Set(merged.attachments.map((a) => a.id)))
        commitSyncConfig((prev) => ({
          ...(active.pendingConfig ?? prev),
          lastRemoteDataSha: active.remoteDataSha,
        }))
        const cfg = syncConfigRef.current
        if (cfg.token && cfg.owner && cfg.repo) {
          const outcome = await pushToCloud(false, true)
          if (
            !conflictRef.current &&
            outcome === 'synced' &&
            lastSyncOutcomeRef.current === 'synced'
          ) {
            showNotice('已智能合并双端数据并同步')
            flushDeferredMaterialize()
          } else if (outcome === 'error' || lastSyncOutcomeRef.current === 'error') {
            showNotice('已智能合并到本地，但云端推送失败，请稍后重试同步')
            if (!conflictRef.current) {
              flushDeferredMaterialize()
            }
          } else if (outcome !== 'conflict' && !conflictRef.current) {
            flushDeferredMaterialize()
          }
        } else {
          showNotice('已智能合并到本地（当前未连接云端仓库）')
          flushDeferredMaterialize()
        }
      } else {
        if (active.pendingConfig) {
          // Commit pendingConfig WITHOUT lastRemoteDataSha; pushToCloud will stamp it on success
          commitSyncConfig(() => ({ ...active.pendingConfig! }))
        }
        const cfg = syncConfigRef.current
        if (cfg.token && cfg.owner && cfg.repo) {
          await pushToCloud(true, true, active.remoteDataSha)
        }
        if (!conflictRef.current) {
          flushDeferredMaterialize()
        }
      }
    },
    [
      clearPendingPush,
      clearUndoHistory,
      commitSyncConfig,
      flushDeferredMaterialize,
      pushToCloud,
      replaceDataSync,
      showNotice,
    ],
  )

  const syncNow = useCallback(async (): Promise<{
    ok: boolean
    message?: string
    error?: string
  }> => {
    const fail = (error: string) => {
      showNotice(error)
      return { ok: false as const, error }
    }

    const cfg = syncConfigRef.current
    if (!cfg.token || !cfg.owner || !cfg.repo) {
      return fail('尚未连接私有仓库')
    }
    if (conflictRef.current) {
      return fail('存在待处理的同步冲突，请先解决冲突')
    }
    if (isSyncingRef.current) {
      return fail('正在同步中，请稍候')
    }

    clearPendingPush()

    const local = dataRef.current
    const prevSha = cfg.lastRemoteDataSha
    const prevUpdatedAt = local.updatedAt
    const hasLocalFilesPending = local.attachments.some(
      (a) => a.kind === 'file' && (a.syncStatus === 'local_only' || a.syncStatus === 'error'),
    )
    const hasPendingDeletes = Boolean(local.pendingRepoDeletes && local.pendingRepoDeletes.length > 0)
    const hasLocalEdits =
      local.updatedAt !== cfg.lastSyncedDataUpdatedAt &&
      (local.updatedAt !== EPOCH_ISO || !isDataEffectivelyEmpty(local))
    const shouldPush = hasLocalEdits || hasLocalFilesPending || hasPendingDeletes

    const outcome = shouldPush ? await pushToCloud(false, true) : await pullFromCloud(false)

    if (conflictRef.current || outcome === 'conflict' || lastSyncOutcomeRef.current === 'conflict') {
      return fail('检测到云端与本地数据冲突，请选择处理方式')
    }
    if (outcome === 'error' || lastSyncOutcomeRef.current === 'error' || lastSyncErrorRef.current) {
      return fail(lastSyncErrorRef.current || '同步失败')
    }
    if (outcome === 'unconfigured') {
      return fail('尚未连接私有仓库')
    }
    if (outcome === 'busy') {
      return fail('正在同步中，请稍候')
    }
    if (outcome === 'queued') {
      return fail('已有同步任务进行中，已加入队列')
    }

    let message: string
    if (shouldPush) {
      const stillHasErroredFile = dataRef.current.attachments.some(
        (a) => a.kind === 'file' && a.syncStatus === 'error',
      )
      message = stillHasErroredFile
        ? '工作台数据已同步（部分附件上传失败，请检查文件库）'
        : '已同步最新改动至私有仓库'
    } else {
      const changed =
        syncConfigRef.current.lastRemoteDataSha !== prevSha ||
        dataRef.current.updatedAt !== prevUpdatedAt
      message = changed ? '已从私有仓库拉取最新数据' : '云端已是最新状态'
    }

    showNotice(message)
    return { ok: true, message }
  }, [clearPendingPush, pullFromCloud, pushToCloud, showNotice])

  const updateToken = useCallback(
    async (newToken: string): Promise<{ ok: boolean; error?: string }> => {
      const cleanToken = newToken.trim()
      if (!cleanToken) {
        return { ok: false, error: '请输入新的 GitHub Personal Access Token' }
      }
      if (isSyncingRef.current) {
        return { ok: false, error: '当前正在同步中，请等待同步完成后再更换 Token。' }
      }
      const cur = syncConfigRef.current
      if (!cur.token || !cur.owner || !cur.repo) {
        return { ok: false, error: '当前尚未配置私有仓库' }
      }
      const startEpoch = connectionEpochRef.current
      const { owner, repo } = cur

      try {
        const verified = await verifyPrivateRepoAccess(cleanToken, owner, repo)
        if (
          connectionEpochRef.current !== startEpoch ||
          !syncConfigRef.current.token ||
          syncConfigRef.current.owner !== owner ||
          syncConfigRef.current.repo !== repo
        ) {
          return { ok: false, error: '连接状态已变化，请重新配置。' }
        }
        if (isSyncingRef.current) {
          return { ok: false, error: '当前正在同步中，请等待同步完成后再更换 Token。' }
        }
        connectionEpochRef.current += 1
        const updatedCfg = commitSyncConfig((prev) => ({
          ...prev,
          token: cleanToken,
          githubLogin: verified.login,
        }))
        lastSyncErrorRef.current = null
        setSyncError(null)
        if (
          !isSyncingRef.current &&
          (syncStateRef.current === 'error' ||
            syncStateRef.current === 'unconfigured' ||
            syncStateRef.current === 'syncing')
        ) {
          setSyncState(updatedCfg.lastSyncedAt ? 'synced' : 'idle')
        }
        showNotice('GitHub Token 已更新')
        if (updatedCfg.autoSync && !conflictRef.current && !isSyncingRef.current) {
          void pullFromCloud(true)
        }
        return { ok: true }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : '验证新 Token 失败',
        }
      }
    },
    [commitSyncConfig, pullFromCloud, showNotice],
  )

  const fetchCloudHistory = useCallback(
    async (
      limit = 20,
    ): Promise<{ ok: boolean; commits?: DataCommitHistoryItem[]; error?: string }> => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) {
        return { ok: false, error: '尚未连接私有仓库' }
      }
      try {
        const commits = await fetchRepoDataHistory(
          cfg.token,
          cfg.owner,
          cfg.repo,
          cfg.branch,
          limit,
        )
        return { ok: true, commits }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : '获取云端历史版本失败',
        }
      }
    },
    [],
  )

  const previewCloudCommit = useCallback(
    async (commitSha: string): Promise<{ ok: boolean; data?: WorkbenchData; error?: string }> => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) {
        return { ok: false, error: '尚未连接私有仓库' }
      }
      const cleanSha = commitSha.trim()
      if (!cleanSha) {
        return { ok: false, error: '无效的历史版本号' }
      }
      try {
        const snap = await fetchRepoDataAtRef(cfg.token, cfg.owner, cfg.repo, cleanSha)
        return { ok: true, data: snap.data }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : '读取云端历史版本失败',
        }
      }
    },
    [],
  )

  const restoreFromCloudCommit = useCallback(
    async (commitSha: string): Promise<{ ok: boolean; error?: string }> => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) {
        return { ok: false, error: '尚未连接私有仓库' }
      }
      const cleanSha = commitSha.trim()
      if (!cleanSha) {
        return { ok: false, error: '无效的历史版本号' }
      }
      const startEpoch = connectionEpochRef.current
      try {
        const [snap, headRes] = await Promise.all([
          fetchRepoDataAtRef(cfg.token, cfg.owner, cfg.repo, cleanSha),
          fetchRepoWorkbenchData(cfg.token, cfg.owner, cfg.repo, cfg.branch).catch(() => ({
            exists: false as const,
          })),
        ])
        if (!isStillConnected(cfg, startEpoch)) {
          return { ok: false, error: '连接已断开，已取消回溯。' }
        }
        const prevSnapshot = dataRef.current
        clearPendingPush()
        pendingPushAfterSyncRef.current = null
        commitSyncConfig((prev) => ({
          ...prev,
          autoSync: false,
          lastRemoteDataSha: headRes.exists ? headRes.sha : prev.lastRemoteDataSha,
        }))
        const snapRepoPaths = new Set(
          snap.data.attachments
            .map((a) => a.repoPath)
            .filter((p): p is string => typeof p === 'string' && p.length > 0),
        )
        const preservedDeletes = (prevSnapshot.pendingRepoDeletes || []).filter(
          (entry) => !snapRepoPaths.has(entry.repoPath),
        )
        const restored: WorkbenchData = {
          ...snap.data,
          updatedAt: new Date().toISOString(),
        }
        if (preservedDeletes.length > 0) {
          restored.pendingRepoDeletes = preservedDeletes
        } else {
          delete restored.pendingRepoDeletes
        }
        replaceDataSync(restored)
        pushUndoSnapshot(prevSnapshot, '已回溯云端历史版本')
        return { ok: true }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : '回溯云端历史版本失败',
        }
      }
    },
    [clearPendingPush, commitSyncConfig, isStillConnected, pushUndoSnapshot, replaceDataSync],
  )

  const retryAttachmentUpload = useCallback(
    async (attachmentId: string): Promise<{ ok: boolean; error?: string }> => {
      const target = dataRef.current.attachments.find((a) => a.id === attachmentId)
      if (!target || target.kind !== 'file') {
        return { ok: false, error: '未找到对应的文件附件' }
      }

      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) {
        return { ok: false, error: '尚未连接私有仓库' }
      }
      if (conflictRef.current) {
        return { ok: false, error: '同步时检测到数据冲突，请先处理冲突' }
      }
      if (isSyncingRef.current) {
        return { ok: false, error: '当前正在同步中，请稍后再试。' }
      }

      patchDataSilently((prev) => ({
        ...prev,
        attachments: prev.attachments.map((a) =>
          a.id === attachmentId ? { ...a, syncStatus: 'local_only', syncError: undefined } : a,
        ),
      }))

      // Pass includeErroredFiles=false so only this reset attachment (+ pending local_only items) upload
      const outcome = await pushToCloud(false, false)

      const updated = dataRef.current.attachments.find((a) => a.id === attachmentId)
      if (updated?.syncStatus === 'synced') {
        showNotice(`已重新上传「${shortLabel(updated.name)}」`)
        return { ok: true }
      }
      if (updated?.syncStatus === 'error') {
        return { ok: false, error: updated.syncError || '文件重新上传失败' }
      }
      if (conflictRef.current || outcome === 'conflict') {
        return { ok: false, error: '同步时检测到数据冲突，请先处理冲突' }
      }
      if (outcome === 'queued' || outcome === 'busy') {
        return { ok: false, error: '当前正在同步中，请稍后再试。' }
      }
      if (outcome === 'unconfigured') {
        return { ok: false, error: '尚未连接私有仓库' }
      }
      if (outcome === 'error' || lastSyncErrorRef.current) {
        return { ok: false, error: lastSyncErrorRef.current || '文件重新上传失败' }
      }
      return { ok: true }
    },
    [patchDataSilently, pushToCloud, showNotice],
  )

  // --- Attachment & File Library Actions ---
  const uploadFileAttachment = useCallback(
    async (
      file: File,
      opts?: {
        date?: string
        projectId?: string
        notes?: string
        attachToTodoId?: string
        attachToGoalId?: string
      },
    ): Promise<AttachmentItem> => {
      if (file.size > MAX_FILE_SIZE_BYTES) {
        throw new Error(
          `「${file.name}」超过 20MB 单文件上限，建议使用「添加网盘外链」挂载大文件。`,
        )
      }

      const compress = Boolean(dataRef.current.compressImages)
      const processed = await maybeCompressImage(file, compress)
      if (processed.blob.size > MAX_FILE_SIZE_BYTES) {
        throw new Error(`「${file.name}」超过 20MB 单文件上限，建议改用外部网盘链接。`)
      }

      const id = uid('att')
      const dateStr = opts?.date || getTodayStr()
      const category = classifyFile(processed.name, processed.mimeType)
      const cfg = syncConfigRef.current
      const isConnected = Boolean(cfg.token && cfg.owner && cfg.repo)
      const targetPath = buildRepoFilePath(dateStr, id, processed.name)

      const detachedBlob = await putCachedFile(id, processed.blob, processed.mimeType)

      // Do NOT set repoPath prematurely before upload actually succeeds
      const newItem: AttachmentItem = {
        id,
        kind: 'file',
        name: processed.name,
        mimeType: processed.mimeType,
        size: detachedBlob.size,
        category,
        date: dateStr,
        projectId: opts?.projectId || undefined,
        notes: opts?.notes?.trim() || '',
        syncStatus: isConnected ? 'uploading' : 'local_only',
        createdAt: new Date().toISOString(),
      }

      mutateData((prev) => ({
        ...prev,
        attachments: [newItem, ...prev.attachments],
        todos: opts?.attachToTodoId
          ? prev.todos.map((t) =>
              t.id === opts.attachToTodoId
                ? {
                    ...t,
                    attachmentIds: [...new Set([...(t.attachmentIds || []), id])],
                  }
                : t,
            )
          : prev.todos,
        weeklyGoals: opts?.attachToGoalId
          ? prev.weeklyGoals.map((g) =>
              g.id === opts.attachToGoalId
                ? {
                    ...g,
                    attachmentIds: [...new Set([...(g.attachmentIds || []), id])],
                  }
                : g,
            )
          : prev.weeklyGoals,
      }))

      if (isConnected) {
        return await enqueueRepoWrite(async () => {
          const liveCfg = syncConfigRef.current
          if (!liveCfg.token || !liveCfg.owner || !liveCfg.repo) {
            mutateData((prev) => ({
              ...prev,
              attachments: prev.attachments.map((a) =>
                a.id === id ? { ...a, syncStatus: 'local_only', syncError: undefined } : a,
              ),
            }))
            return (
              dataRef.current.attachments.find((a) => a.id === id) || {
                ...newItem,
                syncStatus: 'local_only',
              }
            )
          }

          try {
            const uploaded = await uploadRepoAttachmentFile(
              liveCfg.token,
              liveCfg.owner,
              liveCfg.repo,
              liveCfg.branch,
              targetPath,
              detachedBlob,
              processed.name,
            )

            // If user deleted the attachment while upload was in flight, delete the remote file immediately
            const stillExists = dataRef.current.attachments.some((a) => a.id === id)
            if (!stillExists) {
              try {
                await deleteRepoAttachmentFile(
                  liveCfg.token,
                  liveCfg.owner,
                  liveCfg.repo,
                  liveCfg.branch,
                  uploaded.repoPath,
                  uploaded.gitSha,
                )
              } catch {
                queuePendingRepoDelete({ repoPath: uploaded.repoPath, gitSha: uploaded.gitSha })
              }
              return {
                ...newItem,
                repoPath: uploaded.repoPath,
                gitSha: uploaded.gitSha,
                syncStatus: 'synced',
              }
            }

            mutateData((prev) => ({
              ...prev,
              attachments: prev.attachments.map((a) =>
                a.id === id
                  ? {
                      ...a,
                      repoPath: uploaded.repoPath,
                      gitSha: uploaded.gitSha,
                      syncStatus: 'synced',
                      syncError: undefined,
                    }
                  : a,
              ),
            }))
            return (
              dataRef.current.attachments.find((a) => a.id === id) || {
                ...newItem,
                repoPath: uploaded.repoPath,
                gitSha: uploaded.gitSha,
                syncStatus: 'synced',
              }
            )
          } catch (err) {
            const msg = err instanceof Error ? err.message : '上传失败，已暂存到本地浏览器'
            patchDataSilently((prev) => ({
              ...prev,
              attachments: prev.attachments.map((a) =>
                a.id === id
                  ? {
                      ...a,
                      repoPath: undefined,
                      gitSha: undefined,
                      syncStatus: 'error',
                      syncError: msg,
                    }
                  : a,
              ),
            }))
            return (
              dataRef.current.attachments.find((a) => a.id === id) || {
                ...newItem,
                syncStatus: 'error',
                syncError: msg,
              }
            )
          }
        })
      }

      return newItem
    },
    [enqueueRepoWrite, mutateData, patchDataSilently, queuePendingRepoDelete],
  )

  const addExternalLinkAttachment = useCallback(
    (input: {
      name: string
      url: string
      date?: string
      projectId?: string
      notes?: string
      attachToTodoId?: string
      attachToGoalId?: string
    }): AttachmentItem | null => {
      const name = input.name.trim()
      const normalizedUrl = normalizeSafeHttpUrl(input.url)
      if (!name || !normalizedUrl) return null

      const id = uid('att')
      const item: AttachmentItem = {
        id,
        kind: 'link',
        name,
        mimeType: 'text/uri-list',
        size: 0,
        category: 'link',
        date: input.date || getTodayStr(),
        projectId: input.projectId || undefined,
        notes: input.notes?.trim() || '',
        externalUrl: normalizedUrl,
        syncStatus: 'synced',
        createdAt: new Date().toISOString(),
      }

      mutateData((prev) => ({
        ...prev,
        attachments: [item, ...prev.attachments],
        todos: input.attachToTodoId
          ? prev.todos.map((t) =>
              t.id === input.attachToTodoId
                ? {
                    ...t,
                    attachmentIds: [...new Set([...(t.attachmentIds || []), id])],
                  }
                : t,
            )
          : prev.todos,
        weeklyGoals: input.attachToGoalId
          ? prev.weeklyGoals.map((g) =>
              g.id === input.attachToGoalId
                ? {
                    ...g,
                    attachmentIds: [...new Set([...(g.attachmentIds || []), id])],
                  }
                : g,
            )
          : prev.weeklyGoals,
      }))

      return item
    },
    [mutateData],
  )

  const resolveAttachmentBlob = useCallback(async (attachment: AttachmentItem): Promise<Blob> => {
    const cached = await getCachedFile(attachment.id)
    if (cached) return cached

    const inFlight = inFlightDownloadsRef.current.get(attachment.id)
    if (inFlight) return inFlight

    if (!attachment.gitSha && !attachment.repoPath) {
      throw new Error('该文件尚未同步到私有仓库，且本地缓存已失效，请重新上传。')
    }

    const cfg = syncConfigRef.current
    if (!cfg.token || !cfg.owner || !cfg.repo) {
      throw new Error('该文件不在当前浏览器缓存中，请先配置私有仓库同步以拉取云端文件。')
    }

    const downloadPromise = (async () => {
      const blob = await downloadRepoAttachmentBlob(
        cfg.token,
        cfg.owner,
        cfg.repo,
        cfg.branch,
        attachment.mimeType,
        attachment.gitSha,
        attachment.repoPath,
      )
      try {
        return await putCachedFile(attachment.id, blob, attachment.mimeType)
      } catch {
        // Even if IndexedDB quota is full, return the freshly downloaded cloud blob for preview/download
        return blob
      }
    })()

    inFlightDownloadsRef.current.set(attachment.id, downloadPromise)
    try {
      return await downloadPromise
    } finally {
      inFlightDownloadsRef.current.delete(attachment.id)
    }
  }, [])

  const updateAttachment = useCallback(
    (
      id: string,
      patch: Partial<Pick<AttachmentItem, 'name' | 'projectId' | 'notes' | 'externalUrl'>>,
    ) => {
      const sanitizedPatch = { ...patch }
      if ('externalUrl' in sanitizedPatch) {
        if (sanitizedPatch.externalUrl === undefined) {
          delete sanitizedPatch.externalUrl
        } else {
          const safeUrl = normalizeSafeHttpUrl(sanitizedPatch.externalUrl)
          if (!safeUrl) {
            delete sanitizedPatch.externalUrl
          } else {
            sanitizedPatch.externalUrl = safeUrl
          }
        }
      }
      if (Object.keys(sanitizedPatch).length === 0) return

      mutateData((prev) => ({
        ...prev,
        attachments: prev.attachments.map((a) => (a.id === id ? { ...a, ...sanitizedPatch } : a)),
      }))
    },
    [mutateData],
  )

  const linkAttachmentToTodo = useCallback(
    (todoId: string, attachmentId: string) => {
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) =>
          t.id === todoId
            ? { ...t, attachmentIds: [...new Set([...(t.attachmentIds || []), attachmentId])] }
            : t,
        ),
      }))
    },
    [mutateData],
  )

  const unlinkAttachmentFromTodo = useCallback(
    (todoId: string, attachmentId: string) => {
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) =>
          t.id === todoId
            ? {
                ...t,
                attachmentIds: (t.attachmentIds || []).filter((id) => id !== attachmentId),
              }
            : t,
        ),
      }))
    },
    [mutateData],
  )

  const linkAttachmentToGoal = useCallback(
    (goalId: string, attachmentId: string) => {
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.map((g) =>
          g.id === goalId
            ? { ...g, attachmentIds: [...new Set([...(g.attachmentIds || []), attachmentId])] }
            : g,
        ),
      }))
    },
    [mutateData],
  )

  const unlinkAttachmentFromGoal = useCallback(
    (goalId: string, attachmentId: string) => {
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.map((g) =>
          g.id === goalId
            ? {
                ...g,
                attachmentIds: (g.attachmentIds || []).filter((id) => id !== attachmentId),
              }
            : g,
        ),
      }))
    },
    [mutateData],
  )

  /** Permanently deletes file from File Library, IndexedDB, all references, and Private Repo (with retry queue on failure) */
  const deleteAttachmentPermanently = useCallback(
    async (id: string) => {
      permanentlyDeletedAttachmentIdsRef.current.add(id)
      clearUndoHistory()
      const target = dataRef.current.attachments.find((a) => a.id === id)
      await deleteCachedFile(id)
      clearUndoHistory()

      const cfg = syncConfigRef.current
      const hasRepoFile = Boolean(
        target && target.kind === 'file' && target.repoPath && isSafeRepoPath(target.repoPath),
      )
      const isConnected = Boolean(cfg.token && cfg.owner && cfg.repo)

      mutateData((prev) => ({
        ...prev,
        attachments: prev.attachments.filter((a) => a.id !== id),
        todos: prev.todos.map((t) =>
          t.attachmentIds?.includes(id)
            ? { ...t, attachmentIds: t.attachmentIds.filter((aid) => aid !== id) }
            : t,
        ),
        weeklyGoals: prev.weeklyGoals.map((g) =>
          g.attachmentIds?.includes(id)
            ? { ...g, attachmentIds: g.attachmentIds.filter((aid) => aid !== id) }
            : g,
        ),
        // If disconnected/offline when deleting a previously synced file, enqueue remote cleanup for next sync
        ...(hasRepoFile && !isConnected && target?.repoPath
          ? {
              pendingRepoDeletes: appendPendingDelete(prev.pendingRepoDeletes, {
                repoPath: target.repoPath,
                gitSha: target.gitSha,
              }),
            }
          : {}),
      }))

      if (hasRepoFile && isConnected && target?.repoPath) {
        const repoPath = target.repoPath
        const gitSha = target.gitSha
        await enqueueRepoWrite(async () => {
          const liveCfg = syncConfigRef.current
          if (!liveCfg.token || !liveCfg.owner || !liveCfg.repo) {
            queuePendingRepoDelete({ repoPath, gitSha })
            return
          }
          try {
            await deleteRepoAttachmentFile(
              liveCfg.token,
              liveCfg.owner,
              liveCfg.repo,
              liveCfg.branch,
              repoPath,
              gitSha,
            )
          } catch {
            // Queue for retry on subsequent sync so repo never accumulates permanent orphan files
            queuePendingRepoDelete({ repoPath, gitSha })
          }
        })
      }
    },
    [clearUndoHistory, enqueueRepoWrite, mutateData, queuePendingRepoDelete],
  )

  const setCompressImages = useCallback(
    (enabled: boolean) => {
      mutateData((prev) => ({ ...prev, compressImages: enabled }))
    },
    [mutateData],
  )

  // --- Todo mutations ---
  const addTodo = useCallback(
    (input: {
      date: string
      title: string
      priority: Priority
      projectId?: string
      weeklyGoalId?: string
      notes?: string
    }) => {
      const title = input.title.trim()
      if (!title) return
      const targetDate = input.date.trim()
      mutateData((prev) => {
        const sameDay = prev.todos.filter((t) => t.date === targetDate)
        const nextOrder = sameDay.length > 0 ? Math.max(...sameDay.map((t) => t.order)) + 1 : 0
        const item: TodoItem = {
          id: uid('todo'),
          date: targetDate,
          title,
          status: 'todo',
          priority: input.priority,
          projectId: input.projectId || undefined,
          weeklyGoalId: input.weeklyGoalId || undefined,
          notes: input.notes?.trim() || '',
          subtasks: [],
          attachmentIds: [],
          order: nextOrder,
          createdAt: new Date().toISOString(),
        }
        return { ...prev, todos: [...prev.todos, item] }
      })
    },
    [mutateData],
  )

  const updateTodo = useCallback(
    (id: string, patch: Partial<Omit<TodoItem, 'id'>>) => {
      const existing = dataRef.current.todos.find((t) => t.id === id)
      if (!existing) return

      const dateChanged = patch.date !== undefined && patch.date !== existing.date
      const prevSnapshot = dateChanged ? dataRef.current : null

      mutateData((prev) => {
        let nextOrder: number | undefined
        if (dateChanged && patch.order === undefined && patch.date !== undefined) {
          const sameDateOrders = prev.todos
            .filter((t) => t.id !== id && t.date === patch.date)
            .map((t) => t.order)
          nextOrder = sameDateOrders.length > 0 ? Math.max(...sameDateOrders) + 1 : 0
        }

        return {
          ...prev,
          todos: prev.todos.map((t) => {
            if (t.id !== id) return t
            const nextStatus = patch.status ?? t.status
            const completedAt =
              nextStatus === 'done' ? t.completedAt || new Date().toISOString() : undefined
            const clearRollover = patch.date === '' && !('rolledOverFrom' in patch)
            return {
              ...t,
              ...patch,
              ...(nextOrder !== undefined ? { order: nextOrder } : {}),
              ...(clearRollover ? { rolledOverFrom: undefined } : {}),
              completedAt,
            }
          }),
        }
      })

      if (dateChanged && prevSnapshot && patch.date !== undefined) {
        const label =
          patch.date === ''
            ? '已移至收集箱'
            : existing.date === ''
              ? `已排入日程（${patch.date}）`
              : `已改期至 ${patch.date}`
        pushUndoSnapshot(prevSnapshot, label)
      }
    },
    [mutateData, pushUndoSnapshot],
  )

  const reorderTodo = useCallback(
    (todoId: string, direction: 'up' | 'down') => {
      mutateData((prev) => {
        const target = prev.todos.find((t) => t.id === todoId)
        if (!target || target.status === 'done') return prev

        const group = prev.todos
          .filter(
            (t) =>
              t.date === target.date &&
              t.status === target.status &&
              t.priority === target.priority,
          )
          .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt))

        const idx = group.findIndex((t) => t.id === todoId)
        if (idx < 0) return prev
        const swapIdx = direction === 'up' ? idx - 1 : idx + 1
        if (swapIdx < 0 || swapIdx >= group.length) return prev

        const reordered = [...group]
        const tmp = reordered[idx]
        reordered[idx] = reordered[swapIdx]
        reordered[swapIdx] = tmp

        const orderById = new Map<string, number>()
        reordered.forEach((item, index) => {
          orderById.set(item.id, index)
        })

        return {
          ...prev,
          todos: prev.todos.map((t) => {
            const nextOrder = orderById.get(t.id)
            return nextOrder !== undefined ? { ...t, order: nextOrder } : t
          }),
        }
      })
    },
    [mutateData],
  )

  const toggleTodoDone = useCallback(
    (id: string) => {
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) => {
          if (t.id !== id) return t
          const nextStatus: TaskStatus = t.status === 'done' ? 'todo' : 'done'
          return {
            ...t,
            status: nextStatus,
            completedAt: nextStatus === 'done' ? new Date().toISOString() : undefined,
          }
        }),
      }))
    },
    [mutateData],
  )

  const toggleTodoInProgress = useCallback(
    (id: string) => {
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) => {
          if (t.id !== id) return t
          const nextStatus: TaskStatus = t.status === 'in_progress' ? 'todo' : 'in_progress'
          return { ...t, status: nextStatus, completedAt: undefined }
        }),
      }))
    },
    [mutateData],
  )

  const deleteTodo = useCallback(
    (id: string) => {
      const target = dataRef.current.todos.find((t) => t.id === id)
      if (!target) return
      const prevSnapshot = dataRef.current
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.filter((t) => t.id !== id),
      }))
      pushUndoSnapshot(prevSnapshot, `已删除待办「${shortLabel(target.title || '未命名')}」`)
    },
    [mutateData, pushUndoSnapshot],
  )

  const addSubtask = useCallback(
    (todoId: string, title: string) => {
      const clean = title.trim()
      if (!clean) return
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) =>
          t.id === todoId
            ? { ...t, subtasks: [...t.subtasks, { id: uid('sub'), title: clean, done: false }] }
            : t,
        ),
      }))
    },
    [mutateData],
  )

  const updateSubtask = useCallback(
    (todoId: string, subtaskId: string, title: string) => {
      const clean = title.trim()
      if (!clean) return
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) =>
          t.id === todoId
            ? {
                ...t,
                subtasks: t.subtasks.map((s) =>
                  s.id === subtaskId ? { ...s, title: clean } : s,
                ),
              }
            : t,
        ),
      }))
    },
    [mutateData],
  )

  const toggleSubtask = useCallback(
    (todoId: string, subtaskId: string) => {
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) =>
          t.id === todoId
            ? {
                ...t,
                subtasks: t.subtasks.map((s) => (s.id === subtaskId ? { ...s, done: !s.done } : s)),
              }
            : t,
        ),
      }))
    },
    [mutateData],
  )

  const deleteSubtask = useCallback(
    (todoId: string, subtaskId: string) => {
      const targetTodo = dataRef.current.todos.find((t) => t.id === todoId)
      if (!targetTodo || !targetTodo.subtasks.some((s) => s.id === subtaskId)) return
      const prevSnapshot = dataRef.current
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) =>
          t.id === todoId ? { ...t, subtasks: t.subtasks.filter((s) => s.id !== subtaskId) } : t,
        ),
      }))
      pushUndoSnapshot(prevSnapshot, '已删除子任务')
    },
    [mutateData, pushUndoSnapshot],
  )

  const rolloverTodos = useCallback(
    (todoIds: string[], targetDate: string) => {
      if (todoIds.length === 0) return
      const idSet = new Set(todoIds)
      const matched = dataRef.current.todos.filter((t) => idSet.has(t.id) && t.date !== targetDate)
      if (matched.length === 0) return

      const prevSnapshot = dataRef.current
      mutateData((prev) => {
        const existingOrders = prev.todos
          .filter((t) => t.date === targetDate && !idSet.has(t.id))
          .map((t) => t.order)
        let nextOrder = existingOrders.length > 0 ? Math.max(...existingOrders) + 1 : 0
        return {
          ...prev,
          todos: prev.todos.map((t) => {
            if (!idSet.has(t.id) || t.date === targetDate) return t
            return {
              ...t,
              rolledOverFrom: t.rolledOverFrom || (t.date || undefined),
              date: targetDate,
              order: nextOrder++,
            }
          }),
        }
      })
      pushUndoSnapshot(prevSnapshot, `已结转 ${matched.length} 项待办至 ${targetDate}`)
    },
    [mutateData, pushUndoSnapshot],
  )

  const postponeTodosToDate = useCallback(
    (todoIds: string[], targetDate: string, label?: string) => {
      if (todoIds.length === 0) return
      const idSet = new Set(todoIds)
      const matched = dataRef.current.todos.filter((t) => idSet.has(t.id) && t.date !== targetDate)
      if (matched.length === 0) return

      const prevSnapshot = dataRef.current
      const todayStr = getTodayStr()
      mutateData((prev) => {
        const existingOrders = prev.todos
          .filter((t) => t.date === targetDate && !idSet.has(t.id))
          .map((t) => t.order)
        let nextOrder = existingOrders.length > 0 ? Math.max(...existingOrders) + 1 : 0
        return {
          ...prev,
          todos: prev.todos.map((t) => {
            if (!idSet.has(t.id) || t.date === targetDate) return t
            const fromDatedPastOrToday = Boolean(t.date) && t.date <= todayStr
            const nextRolledOverFrom =
              targetDate && fromDatedPastOrToday
                ? t.rolledOverFrom || (t.date || undefined)
                : targetDate
                  ? t.rolledOverFrom
                  : undefined
            return {
              ...t,
              rolledOverFrom: nextRolledOverFrom,
              date: targetDate,
              order: nextOrder++,
            }
          }),
        }
      })
      const noticeText =
        label ||
        (targetDate
          ? `已顺延 ${matched.length} 项待办至 ${targetDate}`
          : `已将 ${matched.length} 项待办移至收集箱`)
      pushUndoSnapshot(prevSnapshot, noticeText)
    },
    [mutateData, pushUndoSnapshot],
  )

  const dismissRolloverForDate = useCallback(
    (dateStr: string) => {
      if (dataRef.current.dismissedRolloverDates.includes(dateStr)) return
      const prevSnapshot = dataRef.current
      mutateData((prev) => {
        if (prev.dismissedRolloverDates.includes(dateStr)) return prev
        return {
          ...prev,
          dismissedRolloverDates: [...prev.dismissedRolloverDates, dateStr],
        }
      })
      pushUndoSnapshot(prevSnapshot, '已忽略结转提醒')
    },
    [mutateData, pushUndoSnapshot],
  )

  // --- Weekly Goals ---
  const addWeeklyGoal = useCallback(
    (input: {
      weekStart: string
      title: string
      description?: string
      priority: Priority
      projectId?: string
      progressMode: GoalProgressMode
    }) => {
      const title = input.title.trim()
      if (!title) return
      mutateData((prev) => {
        const goal: WeeklyGoal = {
          id: uid('goal'),
          weekStart: input.weekStart,
          title,
          description: input.description?.trim() || '',
          priority: input.priority,
          projectId: input.projectId || undefined,
          progressMode: input.progressMode,
          manualProgress: 0,
          milestones: [],
          attachmentIds: [],
          createdAt: new Date().toISOString(),
        }
        return { ...prev, weeklyGoals: [...prev.weeklyGoals, goal] }
      })
    },
    [mutateData],
  )

  const updateWeeklyGoal = useCallback(
    (id: string, patch: Partial<Omit<WeeklyGoal, 'id'>>) => {
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.map((g) => (g.id === id ? { ...g, ...patch } : g)),
      }))
    },
    [mutateData],
  )

  const deleteWeeklyGoal = useCallback(
    (id: string) => {
      const target = dataRef.current.weeklyGoals.find((g) => g.id === id)
      if (!target) return
      const prevSnapshot = dataRef.current
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.filter((g) => g.id !== id),
        todos: prev.todos.map((t) => (t.weeklyGoalId === id ? { ...t, weeklyGoalId: undefined } : t)),
      }))
      pushUndoSnapshot(prevSnapshot, `已删除周目标「${shortLabel(target.title || '未命名')}」`)
    },
    [mutateData, pushUndoSnapshot],
  )

  const addMilestone = useCallback(
    (goalId: string, title: string) => {
      const clean = title.trim()
      if (!clean) return
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.map((g) =>
          g.id === goalId
            ? {
                ...g,
                progressMode: 'manual',
                milestones: [...g.milestones, { id: uid('ms'), title: clean, done: false }],
              }
            : g,
        ),
      }))
    },
    [mutateData],
  )

  const updateMilestone = useCallback(
    (goalId: string, milestoneId: string, title: string) => {
      const clean = title.trim()
      if (!clean) return
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.map((g) =>
          g.id === goalId
            ? {
                ...g,
                milestones: g.milestones.map((m) =>
                  m.id === milestoneId ? { ...m, title: clean } : m,
                ),
              }
            : g,
        ),
      }))
    },
    [mutateData],
  )

  const toggleMilestone = useCallback(
    (goalId: string, milestoneId: string) => {
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.map((g) =>
          g.id === goalId
            ? {
                ...g,
                milestones: g.milestones.map((m) =>
                  m.id === milestoneId ? { ...m, done: !m.done } : m,
                ),
              }
            : g,
        ),
      }))
    },
    [mutateData],
  )

  const deleteMilestone = useCallback(
    (goalId: string, milestoneId: string) => {
      const targetGoal = dataRef.current.weeklyGoals.find((g) => g.id === goalId)
      if (!targetGoal || !targetGoal.milestones.some((m) => m.id === milestoneId)) return
      const prevSnapshot = dataRef.current
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.map((g) =>
          g.id === goalId
            ? { ...g, milestones: g.milestones.filter((m) => m.id !== milestoneId) }
            : g,
        ),
      }))
      pushUndoSnapshot(prevSnapshot, '已删除里程碑')
    },
    [mutateData, pushUndoSnapshot],
  )

  const rolloverGoalToNextWeek = useCallback(
    (goalId: string): string | null => {
      const goal = dataRef.current.weeklyGoals.find((g) => g.id === goalId)
      if (!goal) return null

      const nextWeekStart = addDays(goal.weekStart, 7)
      const normalizedTitle = goal.title.trim()
      const alreadyExists = dataRef.current.weeklyGoals.some(
        (g) => g.weekStart === nextWeekStart && g.title.trim() === normalizedTitle,
      )
      if (alreadyExists) {
        showNotice('下周已存在同名周目标')
        return null
      }

      const newId = uid('goal')
      const cloned: WeeklyGoal = {
        id: newId,
        weekStart: nextWeekStart,
        title: goal.title,
        description: goal.description,
        priority: goal.priority,
        projectId: goal.projectId,
        progressMode: goal.progressMode,
        manualProgress: 0,
        milestones: goal.milestones
          .filter((m) => !m.done)
          .map((m) => ({ id: uid('ms'), title: m.title, done: false })),
        attachmentIds: goal.attachmentIds ? [...goal.attachmentIds] : [],
        createdAt: new Date().toISOString(),
      }

      mutateData((prev) => ({
        ...prev,
        weeklyGoals: [...prev.weeklyGoals, cloned],
      }))
      showNotice(`已将周目标「${shortLabel(goal.title)}」结转至下周`)
      return newId
    },
    [mutateData, showNotice],
  )

  // --- Notes & Weekly Retros ---
  const updateDailyNote = useCallback(
    (date: string, updater: (prevContent: string) => string) => {
      mutateData((prev) => {
        const prevContent = prev.dailyNotes[date]?.content || ''
        const nextContent = updater(prevContent)
        if (nextContent === prevContent && prev.dailyNotes[date]) return prev
        return {
          ...prev,
          dailyNotes: {
            ...prev.dailyNotes,
            [date]: { date, content: nextContent, updatedAt: new Date().toISOString() },
          },
        }
      })
    },
    [mutateData],
  )

  const saveDailyNote = useCallback(
    (date: string, content: string) => {
      updateDailyNote(date, () => content)
    },
    [updateDailyNote],
  )

  const updateWeeklyRetroField = useCallback(
    (
      weekStart: string,
      field: 'highlights' | 'blockers' | 'nextWeekFocus',
      updater: (prevVal: string) => string,
    ) => {
      mutateData((prev) => {
        const cur = prev.weeklyRetros[weekStart] || {
          weekStart,
          highlights: '',
          blockers: '',
          nextWeekFocus: '',
          updatedAt: new Date().toISOString(),
        }
        const prevVal = cur[field] || ''
        const nextVal = updater(prevVal)
        if (nextVal === prevVal && prev.weeklyRetros[weekStart]) return prev
        return {
          ...prev,
          weeklyRetros: {
            ...prev.weeklyRetros,
            [weekStart]: { ...cur, [field]: nextVal, updatedAt: new Date().toISOString() },
          },
        }
      })
    },
    [mutateData],
  )

  const saveWeeklyRetro = useCallback(
    (
      weekStart: string,
      patch: Partial<{ highlights: string; blockers: string; nextWeekFocus: string }>,
    ) => {
      mutateData((prev) => {
        const cur = prev.weeklyRetros[weekStart] || {
          weekStart,
          highlights: '',
          blockers: '',
          nextWeekFocus: '',
          updatedAt: new Date().toISOString(),
        }
        return {
          ...prev,
          weeklyRetros: {
            ...prev.weeklyRetros,
            [weekStart]: { ...cur, ...patch, updatedAt: new Date().toISOString() },
          },
        }
      })
    },
    [mutateData],
  )

  // --- Recurring Rules ---
  const addRecurringRule = useCallback(
    (input: {
      title: string
      priority: Priority
      projectId?: string
      notes?: string
      frequency: RecurrenceFrequency
      weekdays?: number[]
      monthDay?: number
    }) => {
      const title = input.title.trim()
      if (!title) return
      const todayStr = getTodayStr()
      const cleanMonthDay =
        input.frequency === 'monthly'
          ? Math.max(0, Math.min(31, Math.trunc(input.monthDay ?? 1)))
          : undefined
      mutateData((prev) => ({
        ...prev,
        recurringRules: [
          ...prev.recurringRules,
          {
            id: uid('rec'),
            title,
            priority: input.priority,
            projectId: input.projectId || undefined,
            notes: input.notes?.trim() || '',
            frequency: input.frequency,
            weekdays: input.frequency === 'weekly' ? input.weekdays || [1] : undefined,
            monthDay: cleanMonthDay,
            paused: false,
            skippedDates: [],
            materializedDates: [],
            startDate: todayStr,
            createdAt: new Date().toISOString(),
          },
        ],
      }))
      materializeRecurringForDate(todayStr)
    },
    [materializeRecurringForDate, mutateData],
  )

  const updateRecurringRule = useCallback(
    (
      id: string,
      patch: Partial<
        Pick<
          RecurringRule,
          'title' | 'priority' | 'projectId' | 'notes' | 'frequency' | 'weekdays' | 'monthDay'
        >
      >,
    ) => {
      const existing = dataRef.current.recurringRules.find((r) => r.id === id)
      if (!existing) return

      mutateData((prev) => ({
        ...prev,
        recurringRules: prev.recurringRules.map((r) => {
          if (r.id !== id) return r
          const nextTitle =
            patch.title !== undefined && patch.title.trim() ? patch.title.trim() : r.title
          const nextFreq = patch.frequency ?? r.frequency
          const rawWeekdays =
            nextFreq === 'weekly'
              ? patch.weekdays !== undefined
                ? patch.weekdays
                : r.weekdays
              : undefined
          const cleanWeekdays =
            nextFreq === 'weekly'
              ? [
                  ...new Set(
                    (rawWeekdays || [])
                      .map((d) => (Number.isFinite(d) ? Math.trunc(d) : -1))
                      .filter((d) => d >= 1 && d <= 7),
                  ),
                ]
              : undefined
          const nextMonthDay =
            nextFreq === 'monthly'
              ? Math.max(
                  0,
                  Math.min(31, Math.trunc(patch.monthDay ?? r.monthDay ?? 1)),
                )
              : undefined
          return {
            ...r,
            title: nextTitle,
            priority: patch.priority ?? r.priority,
            projectId: 'projectId' in patch ? patch.projectId || undefined : r.projectId,
            notes: patch.notes !== undefined ? patch.notes.trim() : r.notes,
            frequency: nextFreq,
            weekdays:
              nextFreq === 'weekly'
                ? cleanWeekdays && cleanWeekdays.length > 0
                  ? cleanWeekdays
                  : [1]
                : undefined,
            monthDay: nextMonthDay,
          }
        }),
      }))

      if (!existing.paused) {
        materializeRecurringForDate(getTodayStr())
      }
    },
    [materializeRecurringForDate, mutateData],
  )

  const toggleRecurringPause = useCallback(
    (id: string) => {
      mutateData((prev) => ({
        ...prev,
        recurringRules: prev.recurringRules.map((r) =>
          r.id === id ? { ...r, paused: !r.paused } : r,
        ),
      }))
    },
    [mutateData],
  )

  const skipRecurringOnDate = useCallback(
    (ruleId: string, dateStr: string) => {
      const rule = dataRef.current.recurringRules.find((r) => r.id === ruleId)
      if (!rule) return
      const hasRemovableTodo = dataRef.current.todos.some(
        (t) => t.recurringRuleId === ruleId && t.date === dateStr && t.status !== 'done',
      )
      if (rule.skippedDates.includes(dateStr) && !hasRemovableTodo) return

      const prevSnapshot = dataRef.current
      mutateData((prev) => ({
        ...prev,
        recurringRules: prev.recurringRules.map((r) =>
          r.id === ruleId && !r.skippedDates.includes(dateStr)
            ? { ...r, skippedDates: [...r.skippedDates, dateStr] }
            : r,
        ),
        todos: prev.todos.filter(
          (t) => !(t.recurringRuleId === ruleId && t.date === dateStr && t.status !== 'done'),
        ),
      }))
      pushUndoSnapshot(prevSnapshot, '已跳过本次重复任务')
    },
    [mutateData, pushUndoSnapshot],
  )

  const unskipRecurringOnDate = useCallback(
    (id: string, dateStr: string) => {
      const rule = dataRef.current.recurringRules.find((r) => r.id === id)
      if (!rule) return

      mutateData((prev) => {
        const hasTodoForDate = prev.todos.some(
          (t) => t.recurringRuleId === id && t.date === dateStr,
        )
        return {
          ...prev,
          recurringRules: prev.recurringRules.map((r) => {
            if (r.id !== id) return r
            return {
              ...r,
              skippedDates: r.skippedDates.filter((d) => d !== dateStr),
              materializedDates: hasTodoForDate
                ? r.materializedDates
                : r.materializedDates.filter((d) => d !== dateStr),
            }
          }),
        }
      })

      if (dateStr >= getTodayStr()) {
        materializeRecurringForDate(dateStr)
      }
    },
    [materializeRecurringForDate, mutateData],
  )

  const deleteRecurringRule = useCallback(
    (id: string) => {
      const target = dataRef.current.recurringRules.find((r) => r.id === id)
      if (!target) return
      const prevSnapshot = dataRef.current
      mutateData((prev) => ({
        ...prev,
        recurringRules: prev.recurringRules.filter((r) => r.id !== id),
      }))
      pushUndoSnapshot(prevSnapshot, `已删除重复规则「${shortLabel(target.title || '未命名')}」`)
    },
    [mutateData, pushUndoSnapshot],
  )

  // --- Projects / Tags ---
  const addProject = useCallback(
    (name: string, color: ProjectColorKey) => {
      const clean = name.trim()
      if (!clean) return
      mutateData((prev) => ({
        ...prev,
        projects: [...prev.projects, { id: uid('proj'), name: clean, color }],
      }))
    },
    [mutateData],
  )

  const updateProject = useCallback(
    (id: string, patch: Partial<{ name: string; color: ProjectColorKey }>) => {
      mutateData((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => (p.id === id ? { ...p, ...patch } : p)),
      }))
    },
    [mutateData],
  )

  const toggleArchiveProject = useCallback(
    (id: string) => {
      const target = dataRef.current.projects.find((p) => p.id === id)
      if (!target) return
      const prevSnapshot = dataRef.current
      const nextArchived = !target.archived
      mutateData((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => {
          if (p.id !== id) return p
          if (nextArchived) {
            return { ...p, archived: true }
          }
          const restored = { ...p }
          delete restored.archived
          return restored
        }),
      }))
      pushUndoSnapshot(
        prevSnapshot,
        nextArchived
          ? `已归档项目「${shortLabel(target.name)}」`
          : `已恢复项目「${shortLabel(target.name)}」`,
      )
    },
    [mutateData, pushUndoSnapshot],
  )

  const deleteProject = useCallback(
    (id: string) => {
      const target = dataRef.current.projects.find((p) => p.id === id)
      if (!target) return
      const prevSnapshot = dataRef.current
      mutateData((prev) => ({
        ...prev,
        projects: prev.projects.filter((p) => p.id !== id),
        todos: prev.todos.map((t) => (t.projectId === id ? { ...t, projectId: undefined } : t)),
        weeklyGoals: prev.weeklyGoals.map((g) =>
          g.projectId === id ? { ...g, projectId: undefined } : g,
        ),
        recurringRules: prev.recurringRules.map((r) =>
          r.projectId === id ? { ...r, projectId: undefined } : r,
        ),
        attachments: prev.attachments.map((a) =>
          a.projectId === id ? { ...a, projectId: undefined } : a,
        ),
      }))
      pushUndoSnapshot(prevSnapshot, `已删除项目「${shortLabel(target.name)}」`)
    },
    [mutateData, pushUndoSnapshot],
  )

  // --- Local AI Assistant Messages ---
  const appendAssistantMessages = useCallback(
    (messages: AssistantMessage[]) => {
      const incoming: AssistantMessage[] = []
      const fallbackIso = new Date().toISOString()
      for (const msg of messages) {
        const id = msg.id.trim()
        const content = msg.content.trim().slice(0, 12000)
        if (!id || !content) continue
        const createdAt =
          msg.createdAt && Number.isFinite(Date.parse(msg.createdAt))
            ? msg.createdAt
            : fallbackIso
        const clean: AssistantMessage = {
          id,
          role: msg.role,
          content,
          createdAt,
        }
        if (msg.engine) {
          clean.engine = msg.engine
        }
        if (msg.modelLabel && msg.modelLabel.trim()) {
          clean.modelLabel = msg.modelLabel.trim().slice(0, 200)
        }
        if (msg.citations && msg.citations.length > 0) {
          const cleanedCitations = msg.citations
            .filter((c) => c.label.trim().length > 0)
            .slice(0, 12)
            .map((c) => ({
              kind: c.kind,
              label: c.label.trim().slice(0, 200),
              ...(c.date ? { date: c.date } : {}),
              ...(c.todoId ? { todoId: c.todoId } : {}),
              ...(c.weekStart ? { weekStart: c.weekStart } : {}),
              ...(c.attachmentId ? { attachmentId: c.attachmentId } : {}),
            }))
          if (cleanedCitations.length > 0) {
            clean.citations = cleanedCitations
          }
        }
        incoming.push(clean)
      }
      if (incoming.length === 0) return

      mutateData((prev) => {
        const byId = new Map<string, AssistantMessage>()
        for (const existing of prev.assistantMessages || []) {
          byId.set(existing.id, existing)
        }
        for (const item of incoming) {
          byId.set(item.id, item)
        }
        const combined = Array.from(byId.values()).sort((a, b) => {
          const tsA = Date.parse(a.createdAt)
          const tsB = Date.parse(b.createdAt)
          const tsDiff = (Number.isFinite(tsA) ? tsA : 0) - (Number.isFinite(tsB) ? tsB : 0)
          return tsDiff !== 0 ? tsDiff : a.id.localeCompare(b.id)
        })
        const capped =
          combined.length > MAX_ASSISTANT_MESSAGES
            ? combined.slice(-MAX_ASSISTANT_MESSAGES)
            : combined
        return {
          ...prev,
          assistantMessages: capped,
        }
      })
    },
    [mutateData],
  )

  const clearAssistantMessages = useCallback(() => {
    if ((dataRef.current.assistantMessages?.length || 0) === 0) return
    const prevSnapshot = dataRef.current
    mutateData((prev) => {
      if (!prev.assistantMessages || prev.assistantMessages.length === 0) return prev
      const next: WorkbenchData = { ...prev }
      delete next.assistantMessages
      return next
    })
    pushUndoSnapshot(prevSnapshot, '已清空小助手对话')
  }, [mutateData, pushUndoSnapshot])

  // --- Bulk Data Controls ---
  const loadSampleDataset = useCallback(() => {
    clearPendingPush()
    permanentlyDeletedAttachmentIdsRef.current.clear()
    clearUndoHistory()
    // Pause autoSync while connected so loading demo data never silently overwrites the real private repo
    if (syncConfigRef.current.token && syncConfigRef.current.autoSync) {
      commitSyncConfig((prev) => ({ ...prev, autoSync: false }))
    }
    void seedSampleAttachmentBlobs()
      .catch(() => {
        // Proceed with sample metadata even if IndexedDB is restricted
      })
      .then(() => {
        const sample = createSampleData()
        replaceDataSync(sample)
      })
  }, [clearPendingPush, clearUndoHistory, commitSyncConfig, replaceDataSync])

  /** Clears ONLY local browser data & IndexedDB cache (resets to epoch 0 and pauses autoSync so cloud repo is never wiped). */
  const clearAllData = useCallback(() => {
    clearPendingPush()
    pendingPushAfterSyncRef.current = null
    permanentlyDeletedAttachmentIdsRef.current.clear()
    clearUndoHistory()
    void clearAllCachedFiles()
    if (syncConfigRef.current.token && syncConfigRef.current.autoSync) {
      commitSyncConfig((prev) => ({ ...prev, autoSync: false }))
    }
    replaceDataSync(createEmptyData())
  }, [clearPendingPush, clearUndoHistory, commitSyncConfig, replaceDataSync])

  const importJsonData = useCallback(
    (jsonText: string): boolean => {
      try {
        const parsed = normalizeWorkbenchData(JSON.parse(jsonText))
        if (!parsed) return false
        clearPendingPush()
        pendingPushAfterSyncRef.current = null
        permanentlyDeletedAttachmentIdsRef.current.clear()
        clearUndoHistory()
        // Pause autoSync while connected so importing an older JSON never silently overwrites the private repo
        if (syncConfigRef.current.token && syncConfigRef.current.autoSync) {
          commitSyncConfig((prev) => ({ ...prev, autoSync: false }))
        }
        const imported: WorkbenchData = { ...parsed, updatedAt: new Date().toISOString() }
        replaceDataSync(imported)
        void pruneCachedFiles(new Set(imported.attachments.map((a) => a.id)))
        return true
      } catch {
        return false
      }
    },
    [clearPendingPush, clearUndoHistory, commitSyncConfig, replaceDataSync],
  )

  const isEmpty = isDataEffectivelyEmpty(data)
  const isConnected = Boolean(syncConfig.token && syncConfig.owner && syncConfig.repo)
  const hasUnsyncedChanges =
    isConnected &&
    (syncState === 'syncing' ||
      data.attachments.some(
        (a) =>
          a.kind === 'file' &&
          (a.syncStatus === 'uploading' ||
            a.syncStatus === 'local_only' ||
            a.syncStatus === 'error'),
      ) ||
      Boolean(data.pendingRepoDeletes && data.pendingRepoDeletes.length > 0) ||
      (data.updatedAt !== syncConfig.lastSyncedDataUpdatedAt &&
        (data.updatedAt !== EPOCH_ISO || !isEmpty)))

  return {
    data,
    isEmpty,
    syncConfig,
    syncState,
    syncError,
    hasUnsyncedChanges,
    storageError,
    dismissStorageError,
    initialSyncDone,
    conflict,
    undoNotice,
    undoLastAction,
    dismissUndoNotice,
    showNotice,
    connectRepo,
    disconnectRepo,
    toggleAutoSync,
    pushToCloud,
    pullFromCloud,
    syncNow,
    updateToken,
    fetchCloudHistory,
    previewCloudCommit,
    restoreFromCloudCommit,
    resolveConflict,
    uploadFileAttachment,
    addExternalLinkAttachment,
    resolveAttachmentBlob,
    updateAttachment,
    retryAttachmentUpload,
    linkAttachmentToTodo,
    unlinkAttachmentFromTodo,
    linkAttachmentToGoal,
    unlinkAttachmentFromGoal,
    deleteAttachmentPermanently,
    setCompressImages,
    materializeRecurringForDate,
    addTodo,
    updateTodo,
    reorderTodo,
    toggleTodoDone,
    toggleTodoInProgress,
    deleteTodo,
    addSubtask,
    updateSubtask,
    toggleSubtask,
    deleteSubtask,
    rolloverTodos,
    postponeTodosToDate,
    dismissRolloverForDate,
    addWeeklyGoal,
    updateWeeklyGoal,
    deleteWeeklyGoal,
    addMilestone,
    updateMilestone,
    toggleMilestone,
    deleteMilestone,
    rolloverGoalToNextWeek,
    updateDailyNote,
    saveDailyNote,
    updateWeeklyRetroField,
    saveWeeklyRetro,
    addRecurringRule,
    updateRecurringRule,
    toggleRecurringPause,
    skipRecurringOnDate,
    unskipRecurringOnDate,
    deleteRecurringRule,
    addProject,
    updateProject,
    toggleArchiveProject,
    deleteProject,
    appendAssistantMessages,
    clearAssistantMessages,
    loadSampleDataset,
    clearAllData,
    importJsonData,
  }
}

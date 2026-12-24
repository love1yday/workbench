import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AttachmentItem,
  GoalProgressMode,
  Priority,
  ProjectColorKey,
  RecurrenceFrequency,
  SyncConfig,
  SyncConflict,
  SyncState,
  TaskStatus,
  TodoItem,
  WeeklyGoal,
  WorkbenchData,
} from '../types'
import { doesRuleMatchDate, getTodayStr } from '../utils/dates'
import {
  clearAllCachedFiles,
  deleteCachedFile,
  getCachedFile,
  putCachedFile,
} from '../utils/fileCache'
import {
  buildRepoFilePath,
  classifyFile,
  MAX_FILE_SIZE_BYTES,
  maybeCompressImage,
} from '../utils/fileHelpers'
import {
  deleteRepoAttachmentFile,
  downloadRepoAttachmentBlob,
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
  normalizeWorkbenchData,
  saveLocalData,
  saveSyncConfig,
  uid,
} from '../utils/storage'

const AUTO_PUSH_DELAY_MS = 2500
const FOCUS_CHECK_COOLDOWN_MS = 20000

/** Compare actual business data ignoring top-level updatedAt so timestamp-only diffs never cause false conflicts. */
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
  })
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b))
}

export function useWorkbench() {
  const [data, setData] = useState<WorkbenchData>(() => loadLocalData())
  const [syncConfig, setSyncConfig] = useState<SyncConfig>(() => loadSyncConfig())
  const [syncState, setSyncState] = useState<SyncState>(() => {
    const cfg = loadSyncConfig()
    return cfg.token && cfg.owner && cfg.repo ? 'idle' : 'unconfigured'
  })
  const [syncError, setSyncError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<SyncConflict | null>(null)

  const dataRef = useRef(data)
  const syncConfigRef = useRef(syncConfig)
  const conflictRef = useRef(conflict)

  const isSyncingRef = useRef(false)
  const lastFocusCheckRef = useRef(0)
  const debounceTimerRef = useRef<number | null>(null)

  useEffect(() => {
    dataRef.current = data
    saveLocalData(data)
  }, [data])

  useEffect(() => {
    conflictRef.current = conflict
  }, [conflict])

  const commitSyncConfig = useCallback((updater: (prev: SyncConfig) => SyncConfig) => {
    const next = updater(syncConfigRef.current)
    syncConfigRef.current = next
    if (next.token) {
      saveSyncConfig(next)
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

  const mutateData = useCallback((updater: (prev: WorkbenchData) => WorkbenchData) => {
    setData((prev) => {
      const next = updater(prev)
      if (next === prev) return prev
      const stamped: WorkbenchData = {
        ...next,
        updatedAt: new Date().toISOString(),
      }
      dataRef.current = stamped
      return stamped
    })
  }, [])

  /**
   * Upload locally staged ('local_only') binary files from IndexedDB to Private Repo.
   * Only retries previously errored items when `includeErrors` is true (explicit manual push),
   * and NEVER bumps `updatedAt` on failure so a broken file cannot cause an infinite push loop.
   */
  const uploadPendingLocalFiles = useCallback(
    async (
      cfg: SyncConfig,
      sourceData: WorkbenchData,
      includeErrors = false,
    ): Promise<WorkbenchData> => {
      const pending = sourceData.attachments.filter(
        (a) =>
          a.kind === 'file' &&
          (a.syncStatus === 'local_only' || (includeErrors && a.syncStatus === 'error')),
      )
      if (pending.length === 0) return sourceData

      let updatedAttachments = [...sourceData.attachments]
      let anySucceeded = false
      let anyStatusUpdated = false

      for (const item of pending) {
        const blob = await getCachedFile(item.id)
        if (!blob) {
          // Stale entry without local bytes: mark error once without bumping updatedAt
          if (item.syncStatus !== 'error') {
            updatedAttachments = updatedAttachments.map((a) =>
              a.id === item.id
                ? { ...a, syncStatus: 'error', syncError: '本地文件缓存已缺失，请重新上传' }
                : a,
            )
            anyStatusUpdated = true
          }
          continue
        }
        const targetPath = item.repoPath || buildRepoFilePath(item.date, item.id, item.name)
        try {
          const uploaded = await uploadRepoAttachmentFile(
            cfg.token,
            cfg.owner,
            cfg.repo,
            cfg.branch,
            targetPath,
            blob,
            item.name,
          )
          updatedAttachments = updatedAttachments.map((a) =>
            a.id === item.id
              ? {
                  ...a,
                  repoPath: uploaded.repoPath,
                  gitSha: uploaded.gitSha,
                  syncStatus: 'synced',
                  syncError: undefined,
                }
              : a,
          )
          anySucceeded = true
          anyStatusUpdated = true
        } catch (err) {
          const msg = err instanceof Error ? err.message : '文件上传失败'
          updatedAttachments = updatedAttachments.map((a) =>
            a.id === item.id ? { ...a, syncStatus: 'error', syncError: msg } : a,
          )
          anyStatusUpdated = true
        }
      }

      if (!anyStatusUpdated) return sourceData
      const nextData: WorkbenchData = {
        ...sourceData,
        attachments: updatedAttachments,
        // Only advance updatedAt if a file actually succeeded; failures must NOT re-trigger debounce pushes
        updatedAt: anySucceeded ? new Date().toISOString() : sourceData.updatedAt,
      }
      dataRef.current = nextData
      setData(nextData)
      return nextData
    },
    [],
  )

  /** Push local data (and pending IndexedDB files) to Private Repo with content-aware SHA conflict guard */
  const pushToCloud = useCallback(
    async (forceOverwrite = false, includeErroredFiles = false) => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) return
      if (isSyncingRef.current) return

      clearPendingPush()
      isSyncingRef.current = true
      setSyncState('syncing')
      setSyncError(null)

      try {
        let local = await uploadPendingLocalFiles(cfg, dataRef.current, includeErroredFiles)
        let targetSha = cfg.lastRemoteDataSha

        const remoteRes = await fetchRepoWorkbenchData(cfg.token, cfg.owner, cfg.repo, cfg.branch)
        if (remoteRes.exists) {
          // If actual business content is already identical, align metadata silently — never conflict
          if (hasSameContent(local, remoteRes.data)) {
            const nowIso = new Date().toISOString()
            dataRef.current = remoteRes.data
            setData(remoteRes.data)
            commitSyncConfig((prev) => ({
              ...prev,
              lastSyncedAt: nowIso,
              lastRemoteDataSha: remoteRes.sha,
              lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
            }))
            setSyncState('synced')
            return
          }

          const remoteChanged =
            Boolean(cfg.lastRemoteDataSha) && remoteRes.sha !== cfg.lastRemoteDataSha
          const localDirty =
            !cfg.lastSyncedDataUpdatedAt || local.updatedAt !== cfg.lastSyncedDataUpdatedAt

          if (!forceOverwrite && remoteChanged) {
            if (!localDirty) {
              // Local had no unsynced edits — adopt remote silently
              const nowIso = new Date().toISOString()
              dataRef.current = remoteRes.data
              setData(remoteRes.data)
              commitSyncConfig((prev) => ({
                ...prev,
                lastSyncedAt: nowIso,
                lastRemoteDataSha: remoteRes.sha,
                lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
              }))
              setSyncState('synced')
              return
            }

            const c: SyncConflict = {
              localData: local,
              remoteData: remoteRes.data,
              remoteDataSha: remoteRes.sha,
            }
            conflictRef.current = c
            setConflict(c)
            setSyncState('conflict')
            return
          }
          targetSha = remoteRes.sha
        } else {
          targetSha = undefined
        }

        if (local.updatedAt === new Date(0).toISOString()) {
          local = { ...local, updatedAt: new Date().toISOString() }
          dataRef.current = local
          setData(local)
        }

        const pushed = await pushRepoWorkbenchData(
          cfg.token,
          cfg.owner,
          cfg.repo,
          cfg.branch,
          local,
          targetSha,
        )
        const nowIso = new Date().toISOString()
        commitSyncConfig((prev) => ({
          ...prev,
          lastSyncedAt: nowIso,
          lastRemoteDataSha: pushed.sha,
          lastSyncedDataUpdatedAt: local.updatedAt,
        }))
        setSyncState('synced')
      } catch (err) {
        if (err instanceof RepoConflictError) {
          try {
            const latest = await fetchRepoWorkbenchData(cfg.token, cfg.owner, cfg.repo, cfg.branch)
            if (latest.exists) {
              if (hasSameContent(dataRef.current, latest.data)) {
                const nowIso = new Date().toISOString()
                dataRef.current = latest.data
                setData(latest.data)
                commitSyncConfig((prev) => ({
                  ...prev,
                  lastSyncedAt: nowIso,
                  lastRemoteDataSha: latest.sha,
                  lastSyncedDataUpdatedAt: latest.data.updatedAt,
                }))
                setSyncState('synced')
                return
              }
              const c: SyncConflict = {
                localData: dataRef.current,
                remoteData: latest.data,
                remoteDataSha: latest.sha,
              }
              conflictRef.current = c
              setConflict(c)
              setSyncState('conflict')
              return
            }
          } catch {
            // fall through to generic error
          }
        }
        setSyncError(err instanceof Error ? err.message : '推送到私有仓库失败')
        setSyncState('error')
      } finally {
        isSyncingRef.current = false
      }
    },
    [clearPendingPush, commitSyncConfig, uploadPendingLocalFiles],
  )

  /** Pull from Private Repo and only prompt conflict when BOTH sides have different real content */
  const pullFromCloud = useCallback(
    async (silentIfNoChange = false) => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) return
      if (isSyncingRef.current || conflictRef.current) return

      isSyncingRef.current = true
      if (!silentIfNoChange) {
        setSyncState('syncing')
      }
      setSyncError(null)

      try {
        const remoteRes = await fetchRepoWorkbenchData(cfg.token, cfg.owner, cfg.repo, cfg.branch)
        const local = dataRef.current

        if (!remoteRes.exists) {
          if (!isDataEffectivelyEmpty(local)) {
            const syncedLocal = await uploadPendingLocalFiles(cfg, local, false)
            const pushed = await pushRepoWorkbenchData(
              cfg.token,
              cfg.owner,
              cfg.repo,
              cfg.branch,
              syncedLocal,
            )
            const nowIso = new Date().toISOString()
            commitSyncConfig((prev) => ({
              ...prev,
              lastSyncedAt: nowIso,
              lastRemoteDataSha: pushed.sha,
              lastSyncedDataUpdatedAt: syncedLocal.updatedAt,
            }))
          }
          setSyncState('synced')
          return
        }

        // Identical business content → align SHA & timestamp silently
        if (remoteRes.data.updatedAt === local.updatedAt || hasSameContent(local, remoteRes.data)) {
          const nowIso = new Date().toISOString()
          if (remoteRes.data.updatedAt !== local.updatedAt) {
            dataRef.current = remoteRes.data
            setData(remoteRes.data)
          }
          commitSyncConfig((prev) => ({
            ...prev,
            lastSyncedAt: nowIso,
            lastRemoteDataSha: remoteRes.sha,
            lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
          }))
          setSyncState('synced')
          return
        }

        const remoteChangedSinceSync =
          !cfg.lastRemoteDataSha || remoteRes.sha !== cfg.lastRemoteDataSha
        const localDirty =
          Boolean(cfg.lastSyncedDataUpdatedAt) &&
          local.updatedAt !== cfg.lastSyncedDataUpdatedAt &&
          !isDataEffectivelyEmpty(local)

        if (localDirty && remoteChangedSinceSync) {
          const c: SyncConflict = {
            localData: local,
            remoteData: remoteRes.data,
            remoteDataSha: remoteRes.sha,
          }
          conflictRef.current = c
          setConflict(c)
          setSyncState('conflict')
          return
        }

        if (isDataEffectivelyEmpty(local) || !localDirty || remoteRes.data.updatedAt > local.updatedAt) {
          clearPendingPush()
          dataRef.current = remoteRes.data
          setData(remoteRes.data)
          const nowIso = new Date().toISOString()
          commitSyncConfig((prev) => ({
            ...prev,
            lastSyncedAt: nowIso,
            lastRemoteDataSha: remoteRes.sha,
            lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
          }))
          setSyncState('synced')
        } else {
          const syncedLocal = await uploadPendingLocalFiles(cfg, local, false)
          const pushed = await pushRepoWorkbenchData(
            cfg.token,
            cfg.owner,
            cfg.repo,
            cfg.branch,
            syncedLocal,
            remoteRes.sha,
          )
          const nowIso = new Date().toISOString()
          commitSyncConfig((prev) => ({
            ...prev,
            lastSyncedAt: nowIso,
            lastRemoteDataSha: pushed.sha,
            lastSyncedDataUpdatedAt: syncedLocal.updatedAt,
          }))
          setSyncState('synced')
        }
      } catch (err) {
        setSyncError(err instanceof Error ? err.message : '从私有仓库拉取失败')
        setSyncState('error')
      } finally {
        isSyncingRef.current = false
      }
    },
    [clearPendingPush, commitSyncConfig, uploadPendingLocalFiles],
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
      if (e.key === 'workbench_repo_sync_v2' && e.newValue) {
        const freshCfg = loadSyncConfig()
        syncConfigRef.current = freshCfg
        setSyncConfig(freshCfg)
      }
      if (e.key === 'workbench_data_v1' && e.newValue) {
        const freshData = loadLocalData()
        if (freshData.updatedAt !== dataRef.current.updatedAt) {
          dataRef.current = freshData
          setData(freshData)
        }
      }
    }

    window.addEventListener('focus', triggerFocusPull)
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('storage', handleStorage)
    return () => {
      window.removeEventListener('focus', triggerFocusPull)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('storage', handleStorage)
    }
  }, [pullFromCloud])

  // Debounced auto-push on genuine local data mutation
  useEffect(() => {
    const cfg = syncConfigRef.current
    if (!cfg.token || !cfg.owner || !cfg.repo || !cfg.autoSync) return
    if (conflictRef.current) return
    if (data.updatedAt === cfg.lastSyncedDataUpdatedAt) return
    if (data.updatedAt === new Date(0).toISOString()) return

    clearPendingPush()
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null
      void pushToCloud(false, false)
    }, AUTO_PUSH_DELAY_MS)

    return () => {
      clearPendingPush()
    }
  }, [data.updatedAt, clearPendingPush, pushToCloud])

  /** Connect to Private GitHub Repo */
  const connectRepo = useCallback(
    async (tokenInput: string, ownerInput: string, repoInput: string) => {
      const token = tokenInput.trim()
      if (!token) throw new Error('请输入 GitHub Fine-grained Personal Access Token')

      clearPendingPush()
      setSyncState('syncing')
      setSyncError(null)

      try {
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
            dataRef.current = remoteRes.data
            setData(remoteRes.data)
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
            commitSyncConfig(() => ({
              ...baseCfg,
              lastRemoteDataSha: remoteRes.sha,
            }))
            const c: SyncConflict = {
              localData: local,
              remoteData: remoteRes.data,
              remoteDataSha: remoteRes.sha,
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

          const syncedLocal = await uploadPendingLocalFiles(baseCfg, local, true)
          const payload =
            syncedLocal.updatedAt === new Date(0).toISOString()
              ? { ...syncedLocal, updatedAt: nowIso }
              : syncedLocal
          const pushed = await pushRepoWorkbenchData(
            token,
            verified.owner,
            verified.repo,
            verified.defaultBranch,
            payload,
            remoteRes.sha,
          )
          dataRef.current = payload
          setData(payload)
          commitSyncConfig(() => ({
            ...baseCfg,
            lastSyncedAt: nowIso,
            lastRemoteDataSha: pushed.sha,
            lastSyncedDataUpdatedAt: payload.updatedAt,
          }))
          setSyncState('synced')
          return {
            action: 'pushed' as const,
            login: verified.login,
            fullName: verified.fullName,
            isPrivate: verified.isPrivate,
          }
        }

        // Fresh private repo: upload any staged files + initial data/workbench-data.json
        const syncedLocal = await uploadPendingLocalFiles(baseCfg, local, true)
        const payload =
          syncedLocal.updatedAt === new Date(0).toISOString()
            ? { ...syncedLocal, updatedAt: nowIso }
            : syncedLocal
        const pushed = await pushRepoWorkbenchData(
          token,
          verified.owner,
          verified.repo,
          verified.defaultBranch,
          payload,
        )
        dataRef.current = payload
        setData(payload)
        commitSyncConfig(() => ({
          ...baseCfg,
          lastSyncedAt: nowIso,
          lastRemoteDataSha: pushed.sha,
          lastSyncedDataUpdatedAt: payload.updatedAt,
        }))
        setSyncState('synced')
        return {
          action: 'initialized' as const,
          login: verified.login,
          fullName: verified.fullName,
          isPrivate: verified.isPrivate,
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '连接私有仓库失败'
        setSyncError(msg)
        setSyncState('error')
        throw new Error(msg)
      }
    },
    [clearPendingPush, commitSyncConfig, uploadPendingLocalFiles],
  )

  const disconnectRepo = useCallback(() => {
    clearPendingPush()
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
      commitSyncConfig((prev) => ({ ...prev, autoSync: enabled }))
    },
    [commitSyncConfig],
  )

  const resolveConflict = useCallback(
    async (choice: 'use_remote' | 'use_local') => {
      const active = conflictRef.current
      if (!active) return

      clearPendingPush()
      conflictRef.current = null
      setConflict(null)

      if (choice === 'use_remote') {
        const nowIso = new Date().toISOString()
        dataRef.current = active.remoteData
        setData(active.remoteData)
        commitSyncConfig((prev) => ({
          ...prev,
          lastSyncedAt: nowIso,
          lastRemoteDataSha: active.remoteDataSha,
          lastSyncedDataUpdatedAt: active.remoteData.updatedAt,
        }))
        setSyncState('synced')
      } else {
        const cfg = syncConfigRef.current
        if (cfg.token && cfg.owner && cfg.repo) {
          await pushToCloud(true, true)
        }
      }
    },
    [clearPendingPush, commitSyncConfig, pushToCloud],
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
      const repoPath = buildRepoFilePath(dateStr, id, processed.name)

      const detachedBlob = await putCachedFile(id, processed.blob, processed.mimeType)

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
        repoPath: isConnected ? repoPath : undefined,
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
        try {
          const uploaded = await uploadRepoAttachmentFile(
            cfg.token,
            cfg.owner,
            cfg.repo,
            cfg.branch,
            repoPath,
            detachedBlob,
            processed.name,
          )
          const syncedItem: AttachmentItem = {
            ...newItem,
            repoPath: uploaded.repoPath,
            gitSha: uploaded.gitSha,
            syncStatus: 'synced',
            syncError: undefined,
          }
          mutateData((prev) => ({
            ...prev,
            attachments: prev.attachments.map((a) => (a.id === id ? syncedItem : a)),
          }))
          return syncedItem
        } catch (err) {
          const msg = err instanceof Error ? err.message : '上传失败，已暂存到本地浏览器'
          const fallbackItem: AttachmentItem = {
            ...newItem,
            syncStatus: 'local_only',
            syncError: msg,
          }
          mutateData((prev) => ({
            ...prev,
            attachments: prev.attachments.map((a) => (a.id === id ? fallbackItem : a)),
          }))
          return fallbackItem
        }
      }

      return newItem
    },
    [mutateData],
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
      const rawUrl = input.url.trim()
      if (!name || !rawUrl) return null
      const normalizedUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`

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

    if (!attachment.gitSha && !attachment.repoPath) {
      throw new Error('该文件尚未同步到私有仓库，且本地缓存已失效，请重新上传。')
    }

    const cfg = syncConfigRef.current
    if (!cfg.token || !cfg.owner || !cfg.repo) {
      throw new Error('该文件不在当前浏览器缓存中，请先配置私有仓库同步以拉取云端文件。')
    }

    const blob = await downloadRepoAttachmentBlob(
      cfg.token,
      cfg.owner,
      cfg.repo,
      cfg.branch,
      attachment.mimeType,
      attachment.gitSha,
      attachment.repoPath,
    )
    return await putCachedFile(attachment.id, blob, attachment.mimeType)
  }, [])

  const updateAttachment = useCallback(
    (id: string, patch: Partial<Pick<AttachmentItem, 'name' | 'projectId' | 'notes' | 'externalUrl'>>) => {
      mutateData((prev) => ({
        ...prev,
        attachments: prev.attachments.map((a) => (a.id === id ? { ...a, ...patch } : a)),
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

  /** Permanently deletes file from File Library, IndexedDB, all references, and Private Repo */
  const deleteAttachmentPermanently = useCallback(
    async (id: string) => {
      const target = dataRef.current.attachments.find((a) => a.id === id)
      await deleteCachedFile(id)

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
      }))

      const cfg = syncConfigRef.current
      if (target && target.kind === 'file' && target.repoPath && cfg.token && cfg.owner && cfg.repo) {
        try {
          await deleteRepoAttachmentFile(
            cfg.token,
            cfg.owner,
            cfg.repo,
            cfg.branch,
            target.repoPath,
            target.gitSha,
          )
        } catch {
          // Index already cleaned; repo cleanup failure won't block UI
        }
      }
    },
    [mutateData],
  )

  const setCompressImages = useCallback(
    (enabled: boolean) => {
      mutateData((prev) => ({ ...prev, compressImages: enabled }))
    },
    [mutateData],
  )

  /** Materialize matching recurring rules for `dateStr` cleanly and idempotently */
  const materializeRecurringForDate = useCallback((dateStr: string) => {
    setData((prev) => {
      const matching = prev.recurringRules.filter(
        (r) => !r.materializedDates.includes(dateStr) && doesRuleMatchDate(r, dateStr),
      )
      if (matching.length === 0) return prev

      const existingOrders = prev.todos.filter((t) => t.date === dateStr).map((t) => t.order)
      let nextOrder = existingOrders.length > 0 ? Math.max(...existingOrders) + 1 : 0
      const nowIso = new Date().toISOString()

      const newTodos: TodoItem[] = matching.map((rule) => ({
        id: uid('todo'),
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
      }))

      const matchedIds = new Set(matching.map((r) => r.id))
      const updatedRules = prev.recurringRules.map((r) =>
        matchedIds.has(r.id)
          ? { ...r, materializedDates: [...r.materializedDates, dateStr] }
          : r,
      )

      return {
        ...prev,
        updatedAt: nowIso,
        todos: [...prev.todos, ...newTodos],
        recurringRules: updatedRules,
      }
    })
  }, [])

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
      mutateData((prev) => {
        const sameDay = prev.todos.filter((t) => t.date === input.date)
        const nextOrder = sameDay.length > 0 ? Math.max(...sameDay.map((t) => t.order)) + 1 : 0
        const item: TodoItem = {
          id: uid('todo'),
          date: input.date,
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
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) => {
          if (t.id !== id) return t
          const nextStatus = patch.status ?? t.status
          const completedAt =
            nextStatus === 'done' ? t.completedAt || new Date().toISOString() : undefined
          return { ...t, ...patch, completedAt }
        }),
      }))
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
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.filter((t) => t.id !== id),
      }))
    },
    [mutateData],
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
      mutateData((prev) => ({
        ...prev,
        todos: prev.todos.map((t) =>
          t.id === todoId ? { ...t, subtasks: t.subtasks.filter((s) => s.id !== subtaskId) } : t,
        ),
      }))
    },
    [mutateData],
  )

  const rolloverTodos = useCallback(
    (todoIds: string[], targetDate: string) => {
      if (todoIds.length === 0) return
      const idSet = new Set(todoIds)
      mutateData((prev) => {
        const existingOrders = prev.todos.filter((t) => t.date === targetDate).map((t) => t.order)
        let nextOrder = existingOrders.length > 0 ? Math.max(...existingOrders) + 1 : 0
        return {
          ...prev,
          todos: prev.todos.map((t) => {
            if (!idSet.has(t.id)) return t
            return {
              ...t,
              rolledOverFrom: t.rolledOverFrom || t.date,
              date: targetDate,
              order: nextOrder++,
            }
          }),
        }
      })
    },
    [mutateData],
  )

  const dismissRolloverForDate = useCallback(
    (dateStr: string) => {
      mutateData((prev) => {
        if (prev.dismissedRolloverDates.includes(dateStr)) return prev
        return {
          ...prev,
          dismissedRolloverDates: [...prev.dismissedRolloverDates, dateStr],
        }
      })
    },
    [mutateData],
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
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.filter((g) => g.id !== id),
        todos: prev.todos.map((t) => (t.weeklyGoalId === id ? { ...t, weeklyGoalId: undefined } : t)),
      }))
    },
    [mutateData],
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
      mutateData((prev) => ({
        ...prev,
        weeklyGoals: prev.weeklyGoals.map((g) =>
          g.id === goalId
            ? { ...g, milestones: g.milestones.filter((m) => m.id !== milestoneId) }
            : g,
        ),
      }))
    },
    [mutateData],
  )

  // --- Notes & Weekly Retros ---
  const saveDailyNote = useCallback(
    (date: string, content: string) => {
      mutateData((prev) => ({
        ...prev,
        dailyNotes: {
          ...prev.dailyNotes,
          [date]: { date, content, updatedAt: new Date().toISOString() },
        },
      }))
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
            monthDay: input.frequency === 'monthly' ? input.monthDay ?? 1 : undefined,
            paused: false,
            skippedDates: [],
            materializedDates: [],
            createdAt: new Date().toISOString(),
          },
        ],
      }))
    },
    [mutateData],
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
    },
    [mutateData],
  )

  const deleteRecurringRule = useCallback(
    (id: string) => {
      mutateData((prev) => ({
        ...prev,
        recurringRules: prev.recurringRules.filter((r) => r.id !== id),
      }))
    },
    [mutateData],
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

  const deleteProject = useCallback(
    (id: string) => {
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
    },
    [mutateData],
  )

  // --- Bulk Data Controls ---
  const loadSampleDataset = useCallback(() => {
    void seedSampleAttachmentBlobs().then(() => {
      setData(createSampleData())
    })
  }, [])

  const clearAllData = useCallback(() => {
    void clearAllCachedFiles()
    setData({
      ...createEmptyData(),
      updatedAt: new Date().toISOString(),
    })
  }, [])

  const importJsonData = useCallback((jsonText: string): boolean => {
    try {
      const parsed = normalizeWorkbenchData(JSON.parse(jsonText))
      if (!parsed) return false
      setData({ ...parsed, updatedAt: new Date().toISOString() })
      return true
    } catch {
      return false
    }
  }, [])

  return {
    data,
    isEmpty: isDataEffectivelyEmpty(data),
    syncConfig,
    syncState,
    syncError,
    conflict,
    connectRepo,
    disconnectRepo,
    toggleAutoSync,
    pushToCloud,
    pullFromCloud,
    resolveConflict,
    uploadFileAttachment,
    addExternalLinkAttachment,
    resolveAttachmentBlob,
    updateAttachment,
    linkAttachmentToTodo,
    unlinkAttachmentFromTodo,
    linkAttachmentToGoal,
    unlinkAttachmentFromGoal,
    deleteAttachmentPermanently,
    setCompressImages,
    materializeRecurringForDate,
    addTodo,
    updateTodo,
    toggleTodoDone,
    toggleTodoInProgress,
    deleteTodo,
    addSubtask,
    toggleSubtask,
    deleteSubtask,
    rolloverTodos,
    dismissRolloverForDate,
    addWeeklyGoal,
    updateWeeklyGoal,
    deleteWeeklyGoal,
    addMilestone,
    toggleMilestone,
    deleteMilestone,
    saveDailyNote,
    saveWeeklyRetro,
    addRecurringRule,
    toggleRecurringPause,
    skipRecurringOnDate,
    deleteRecurringRule,
    addProject,
    updateProject,
    deleteProject,
    loadSampleDataset,
    clearAllData,
    importJsonData,
  }
}

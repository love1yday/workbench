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

  const isSyncingRef = useRef(false)
  const lastFocusCheckRef = useRef(0)
  const debounceTimerRef = useRef<number | null>(null)

  useEffect(() => {
    dataRef.current = data
    saveLocalData(data)
  }, [data])

  useEffect(() => {
    syncConfigRef.current = syncConfig
    if (syncConfig.token) {
      saveSyncConfig(syncConfig)
    }
  }, [syncConfig])

  const mutateData = useCallback((updater: (prev: WorkbenchData) => WorkbenchData) => {
    setData((prev) => {
      const next = updater(prev)
      if (next === prev) return prev
      return {
        ...next,
        updatedAt: new Date().toISOString(),
      }
    })
  }, [])

  /** Upload any locally staged ('local_only' or 'error') binary files from IndexedDB to Private Repo */
  const uploadPendingLocalFiles = useCallback(
    async (cfg: SyncConfig, sourceData: WorkbenchData): Promise<WorkbenchData> => {
      const pending = sourceData.attachments.filter(
        (a) => a.kind === 'file' && (a.syncStatus === 'local_only' || a.syncStatus === 'error'),
      )
      if (pending.length === 0) return sourceData

      let updatedAttachments = [...sourceData.attachments]
      let changed = false

      for (const item of pending) {
        const blob = await getCachedFile(item.id)
        if (!blob) continue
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
          changed = true
        } catch (err) {
          const msg = err instanceof Error ? err.message : '文件上传失败'
          updatedAttachments = updatedAttachments.map((a) =>
            a.id === item.id ? { ...a, syncStatus: 'error', syncError: msg } : a,
          )
          changed = true
        }
      }

      if (!changed) return sourceData
      const nextData: WorkbenchData = {
        ...sourceData,
        attachments: updatedAttachments,
        updatedAt: new Date().toISOString(),
      }
      setData(nextData)
      dataRef.current = nextData
      return nextData
    },
    [],
  )

  /** Push local data (and any pending IndexedDB files) to Private Repo with SHA conflict guard */
  const pushToCloud = useCallback(
    async (forceOverwrite = false) => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) return
      if (isSyncingRef.current) return

      isSyncingRef.current = true
      setSyncState('syncing')
      setSyncError(null)

      try {
        let local = await uploadPendingLocalFiles(cfg, dataRef.current)
        let targetSha = cfg.lastRemoteDataSha

        const remoteRes = await fetchRepoWorkbenchData(cfg.token, cfg.owner, cfg.repo, cfg.branch)
        if (remoteRes.exists) {
          const remoteChanged = Boolean(cfg.lastRemoteDataSha) && remoteRes.sha !== cfg.lastRemoteDataSha
          const differentPayload = remoteRes.data.updatedAt !== local.updatedAt
          if (!forceOverwrite && remoteChanged && differentPayload) {
            setConflict({
              localData: local,
              remoteData: remoteRes.data,
              remoteDataSha: remoteRes.sha,
            })
            setSyncState('conflict')
            return
          }
          targetSha = remoteRes.sha
        } else {
          targetSha = undefined
        }

        if (local.updatedAt === new Date(0).toISOString()) {
          local = { ...local, updatedAt: new Date().toISOString() }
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
        setSyncConfig((prev) => ({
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
              setConflict({
                localData: dataRef.current,
                remoteData: latest.data,
                remoteDataSha: latest.sha,
              })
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
    [uploadPendingLocalFiles],
  )

  /** Pull from Private Repo and detect conflict if local also has unsynced edits */
  const pullFromCloud = useCallback(
    async (silentIfNoChange = false) => {
      const cfg = syncConfigRef.current
      if (!cfg.token || !cfg.owner || !cfg.repo) return
      if (isSyncingRef.current) return

      isSyncingRef.current = true
      if (!silentIfNoChange) {
        setSyncState('syncing')
      }
      setSyncError(null)

      try {
        const remoteRes = await fetchRepoWorkbenchData(cfg.token, cfg.owner, cfg.repo, cfg.branch)
        const local = dataRef.current

        if (!remoteRes.exists) {
          // Repo has no workbench-data.json yet; push current local if non-empty
          if (!isDataEffectivelyEmpty(local)) {
            const syncedLocal = await uploadPendingLocalFiles(cfg, local)
            const pushed = await pushRepoWorkbenchData(
              cfg.token,
              cfg.owner,
              cfg.repo,
              cfg.branch,
              syncedLocal,
            )
            const nowIso = new Date().toISOString()
            setSyncConfig((prev) => ({
              ...prev,
              lastSyncedAt: nowIso,
              lastRemoteDataSha: pushed.sha,
              lastSyncedDataUpdatedAt: syncedLocal.updatedAt,
            }))
          }
          setSyncState('synced')
          return
        }

        const remoteChangedSinceSync =
          !cfg.lastRemoteDataSha || remoteRes.sha !== cfg.lastRemoteDataSha
        const localDirty =
          Boolean(cfg.lastSyncedDataUpdatedAt) &&
          local.updatedAt !== cfg.lastSyncedDataUpdatedAt &&
          !isDataEffectivelyEmpty(local)

        if (remoteRes.data.updatedAt === local.updatedAt) {
          const nowIso = new Date().toISOString()
          setSyncConfig((prev) => ({
            ...prev,
            lastSyncedAt: nowIso,
            lastRemoteDataSha: remoteRes.sha,
            lastSyncedDataUpdatedAt: local.updatedAt,
          }))
          setSyncState('synced')
          return
        }

        if (localDirty && remoteChangedSinceSync) {
          setConflict({
            localData: local,
            remoteData: remoteRes.data,
            remoteDataSha: remoteRes.sha,
          })
          setSyncState('conflict')
          return
        }

        if (isDataEffectivelyEmpty(local) || remoteRes.data.updatedAt > local.updatedAt) {
          setData(remoteRes.data)
          const nowIso = new Date().toISOString()
          setSyncConfig((prev) => ({
            ...prev,
            lastSyncedAt: nowIso,
            lastRemoteDataSha: remoteRes.sha,
            lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
          }))
          setSyncState('synced')
        } else {
          const syncedLocal = await uploadPendingLocalFiles(cfg, local)
          const pushed = await pushRepoWorkbenchData(
            cfg.token,
            cfg.owner,
            cfg.repo,
            cfg.branch,
            syncedLocal,
            remoteRes.sha,
          )
          const nowIso = new Date().toISOString()
          setSyncConfig((prev) => ({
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
    [uploadPendingLocalFiles],
  )

  // Auto-check on mount & window focus
  useEffect(() => {
    const cfg = syncConfigRef.current
    if (cfg.token && cfg.owner && cfg.repo && cfg.autoSync) {
      void pullFromCloud(true)
    }

    const handleFocus = () => {
      const current = syncConfigRef.current
      if (!current.token || !current.owner || !current.repo || !current.autoSync) return
      if (conflict) return
      const now = Date.now()
      if (now - lastFocusCheckRef.current < FOCUS_CHECK_COOLDOWN_MS) return
      lastFocusCheckRef.current = now
      void pullFromCloud(true)
    }

    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [pullFromCloud, conflict])

  // Debounced auto-push on local data mutation
  useEffect(() => {
    const cfg = syncConfigRef.current
    if (!cfg.token || !cfg.owner || !cfg.repo || !cfg.autoSync) return
    if (conflict) return
    if (data.updatedAt === cfg.lastSyncedDataUpdatedAt) return
    if (data.updatedAt === new Date(0).toISOString()) return

    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current)
    }
    debounceTimerRef.current = window.setTimeout(() => {
      void pushToCloud(false)
    }, AUTO_PUSH_DELAY_MS)

    return () => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current)
      }
    }
  }, [data.updatedAt, conflict, pushToCloud])

  /** Connect to Private GitHub Repo */
  const connectRepo = useCallback(
    async (tokenInput: string, ownerInput: string, repoInput: string) => {
      const token = tokenInput.trim()
      if (!token) throw new Error('请输入 GitHub Fine-grained Personal Access Token')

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
          if (isDataEffectivelyEmpty(local)) {
            setData(remoteRes.data)
            const nextCfg: SyncConfig = {
              ...baseCfg,
              lastSyncedAt: nowIso,
              lastRemoteDataSha: remoteRes.sha,
              lastSyncedDataUpdatedAt: remoteRes.data.updatedAt,
            }
            setSyncConfig(nextCfg)
            saveSyncConfig(nextCfg)
            setSyncState('synced')
            return {
              action: 'pulled' as const,
              login: verified.login,
              fullName: verified.fullName,
              isPrivate: verified.isPrivate,
            }
          }

          if (remoteRes.data.updatedAt !== local.updatedAt && !isDataEffectivelyEmpty(remoteRes.data)) {
            const nextCfg: SyncConfig = {
              ...baseCfg,
              lastRemoteDataSha: remoteRes.sha,
            }
            setSyncConfig(nextCfg)
            saveSyncConfig(nextCfg)
            setConflict({
              localData: local,
              remoteData: remoteRes.data,
              remoteDataSha: remoteRes.sha,
            })
            setSyncState('conflict')
            return {
              action: 'conflict' as const,
              login: verified.login,
              fullName: verified.fullName,
              isPrivate: verified.isPrivate,
            }
          }

          const syncedLocal = await uploadPendingLocalFiles(baseCfg, local)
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
          setData(payload)
          const nextCfg: SyncConfig = {
            ...baseCfg,
            lastSyncedAt: nowIso,
            lastRemoteDataSha: pushed.sha,
            lastSyncedDataUpdatedAt: payload.updatedAt,
          }
          setSyncConfig(nextCfg)
          saveSyncConfig(nextCfg)
          setSyncState('synced')
          return {
            action: 'pushed' as const,
            login: verified.login,
            fullName: verified.fullName,
            isPrivate: verified.isPrivate,
          }
        }

        // Fresh private repo: upload any staged files + initial data/workbench-data.json
        const syncedLocal = await uploadPendingLocalFiles(baseCfg, local)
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
        setData(payload)
        const nextCfg: SyncConfig = {
          ...baseCfg,
          lastSyncedAt: nowIso,
          lastRemoteDataSha: pushed.sha,
          lastSyncedDataUpdatedAt: payload.updatedAt,
        }
        setSyncConfig(nextCfg)
        saveSyncConfig(nextCfg)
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
    [uploadPendingLocalFiles],
  )

  const disconnectRepo = useCallback(() => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current)
    }
    clearSyncConfig()
    setSyncConfig(createDefaultSyncConfig())
    setSyncState('unconfigured')
    setSyncError(null)
    setConflict(null)
  }, [])

  const toggleAutoSync = useCallback((enabled: boolean) => {
    setSyncConfig((prev) => {
      const next = { ...prev, autoSync: enabled }
      saveSyncConfig(next)
      return next
    })
  }, [])

  const resolveConflict = useCallback(
    async (choice: 'use_remote' | 'use_local') => {
      if (!conflict) return
      const cfg = syncConfigRef.current
      if (choice === 'use_remote') {
        setData(conflict.remoteData)
        const nowIso = new Date().toISOString()
        setSyncConfig((prev) => ({
          ...prev,
          lastSyncedAt: nowIso,
          lastRemoteDataSha: conflict.remoteDataSha,
          lastSyncedDataUpdatedAt: conflict.remoteData.updatedAt,
        }))
        setConflict(null)
        setSyncState('synced')
      } else {
        setConflict(null)
        if (cfg.token && cfg.owner && cfg.repo) {
          await pushToCloud(true)
        }
      }
    },
    [conflict, pushToCloud],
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

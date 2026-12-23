import { useCallback, useEffect, useRef, useState } from 'react'
import type {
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
import { doesRuleMatchDate } from '../utils/dates'
import {
  createPrivateWorkbenchGist,
  fetchGistWorkbenchData,
  findExistingWorkbenchGist,
  pushGistWorkbenchData,
  validateGitHubToken,
} from '../utils/gistSync'
import { createSampleData } from '../utils/sampleData'
import {
  clearSyncConfig,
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
    return cfg.token && cfg.gistId ? 'idle' : 'unconfigured'
  })
  const [syncError, setSyncError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<SyncConflict | null>(null)

  const dataRef = useRef(data)
  const syncConfigRef = useRef(syncConfig)

  const isSyncingRef = useRef(false)
  const lastFocusCheckRef = useRef(0)
  const debounceTimerRef = useRef<number | null>(null)

  // Keep refs updated and persist locally whenever data changes
  useEffect(() => {
    dataRef.current = data
    saveLocalData(data)
  }, [data])

  // Keep ref updated and persist sync config whenever it changes
  useEffect(() => {
    syncConfigRef.current = syncConfig
    if (syncConfig.token || syncConfig.gistId) {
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

  /** Push local data to Gist with conflict check */
  const pushToCloud = useCallback(async (forceOverwrite = false) => {
    const cfg = syncConfigRef.current
    if (!cfg.token || !cfg.gistId) return
    if (isSyncingRef.current) return

    isSyncingRef.current = true
    setSyncState('syncing')
    setSyncError(null)

    try {
      const local = dataRef.current
      if (!forceOverwrite && cfg.lastRemoteUpdatedAt) {
        const remote = await fetchGistWorkbenchData(cfg.token, cfg.gistId)
        const remoteChanged = remote.remoteUpdatedAt !== cfg.lastRemoteUpdatedAt
        const differentPayload = remote.data.updatedAt !== local.updatedAt
        if (remoteChanged && differentPayload) {
          setConflict({
            localData: local,
            remoteData: remote.data,
            remoteGistUpdatedAt: remote.remoteUpdatedAt,
          })
          setSyncState('conflict')
          return
        }
      }

      const pushed = await pushGistWorkbenchData(cfg.token, cfg.gistId, local)
      const nowIso = new Date().toISOString()
      setSyncConfig((prev) => ({
        ...prev,
        lastSyncedAt: nowIso,
        lastRemoteUpdatedAt: pushed.remoteUpdatedAt,
        lastSyncedDataUpdatedAt: local.updatedAt,
      }))
      setSyncState('synced')
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : '推送到私有 Gist 失败')
      setSyncState('error')
    } finally {
      isSyncingRef.current = false
    }
  }, [])

  /** Pull from Gist and detect conflict if local also has unsynced edits */
  const pullFromCloud = useCallback(async (silentIfNoChange = false) => {
    const cfg = syncConfigRef.current
    if (!cfg.token || !cfg.gistId) return
    if (isSyncingRef.current) return

    isSyncingRef.current = true
    if (!silentIfNoChange) {
      setSyncState('syncing')
    }
    setSyncError(null)

    try {
      const remote = await fetchGistWorkbenchData(cfg.token, cfg.gistId)
      const local = dataRef.current

      const remoteChangedSinceSync =
        !cfg.lastRemoteUpdatedAt || remote.remoteUpdatedAt !== cfg.lastRemoteUpdatedAt
      const localDirty =
        Boolean(cfg.lastSyncedDataUpdatedAt) &&
        local.updatedAt !== cfg.lastSyncedDataUpdatedAt &&
        !isDataEffectivelyEmpty(local)

      if (remote.data.updatedAt === local.updatedAt) {
        const nowIso = new Date().toISOString()
        setSyncConfig((prev) => ({
          ...prev,
          lastSyncedAt: nowIso,
          lastRemoteUpdatedAt: remote.remoteUpdatedAt,
          lastSyncedDataUpdatedAt: local.updatedAt,
        }))
        setSyncState('synced')
        return
      }

      if (localDirty && remoteChangedSinceSync) {
        setConflict({
          localData: local,
          remoteData: remote.data,
          remoteGistUpdatedAt: remote.remoteUpdatedAt,
        })
        setSyncState('conflict')
        return
      }

      // If remote is newer (or local is empty), adopt remote
      if (isDataEffectivelyEmpty(local) || remote.data.updatedAt > local.updatedAt) {
        setData(remote.data)
        const nowIso = new Date().toISOString()
        setSyncConfig((prev) => ({
          ...prev,
          lastSyncedAt: nowIso,
          lastRemoteUpdatedAt: remote.remoteUpdatedAt,
          lastSyncedDataUpdatedAt: remote.data.updatedAt,
        }))
        setSyncState('synced')
      } else {
        // Local is strictly newer and remote hasn't diverged; push local
        const pushed = await pushGistWorkbenchData(cfg.token, cfg.gistId, local)
        const nowIso = new Date().toISOString()
        setSyncConfig((prev) => ({
          ...prev,
          lastSyncedAt: nowIso,
          lastRemoteUpdatedAt: pushed.remoteUpdatedAt,
          lastSyncedDataUpdatedAt: local.updatedAt,
        }))
        setSyncState('synced')
      }
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : '从私有 Gist 拉取失败')
      setSyncState('error')
    } finally {
      isSyncingRef.current = false
    }
  }, [])

  // Auto-check on mount & window focus
  useEffect(() => {
    const cfg = syncConfigRef.current
    if (cfg.token && cfg.gistId && cfg.autoSync) {
      void pullFromCloud(true)
    }

    const handleFocus = () => {
      const current = syncConfigRef.current
      if (!current.token || !current.gistId || !current.autoSync) return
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
    if (!cfg.token || !cfg.gistId || !cfg.autoSync) return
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

  /** Connect GitHub Gist using token (and optional explicit Gist ID) */
  const connectGist = useCallback(
    async (tokenInput: string, gistIdInput?: string) => {
      const token = tokenInput.trim()
      if (!token) throw new Error('请输入 GitHub Personal Access Token')

      setSyncState('syncing')
      setSyncError(null)

      try {
        const user = await validateGitHubToken(token)
        let targetGistId = (gistIdInput || '').trim()

        if (!targetGistId) {
          const existing = await findExistingWorkbenchGist(token)
          if (existing) {
            targetGistId = existing.id
          }
        }

        const local = dataRef.current

        if (targetGistId) {
          const remote = await fetchGistWorkbenchData(token, targetGistId)
          const nowIso = new Date().toISOString()

          if (isDataEffectivelyEmpty(local)) {
            // Fresh device: adopt cloud immediately
            setData(remote.data)
            const nextCfg: SyncConfig = {
              token,
              gistId: targetGistId,
              autoSync: true,
              githubLogin: user.login,
              lastSyncedAt: nowIso,
              lastRemoteUpdatedAt: remote.remoteUpdatedAt,
              lastSyncedDataUpdatedAt: remote.data.updatedAt,
            }
            setSyncConfig(nextCfg)
            saveSyncConfig(nextCfg)
            setSyncState('synced')
            return { action: 'pulled' as const, login: user.login, gistId: targetGistId }
          }

          if (remote.data.updatedAt !== local.updatedAt && !isDataEffectivelyEmpty(remote.data)) {
            const nextCfg: SyncConfig = {
              token,
              gistId: targetGistId,
              autoSync: true,
              githubLogin: user.login,
              lastRemoteUpdatedAt: remote.remoteUpdatedAt,
            }
            setSyncConfig(nextCfg)
            saveSyncConfig(nextCfg)
            setConflict({
              localData: local,
              remoteData: remote.data,
              remoteGistUpdatedAt: remote.remoteUpdatedAt,
            })
            setSyncState('conflict')
            return { action: 'conflict' as const, login: user.login, gistId: targetGistId }
          }

          // Remote is empty or identical, push local
          const payload =
            local.updatedAt === new Date(0).toISOString()
              ? { ...local, updatedAt: nowIso }
              : local
          const pushed = await pushGistWorkbenchData(token, targetGistId, payload)
          setData(payload)
          const nextCfg: SyncConfig = {
            token,
            gistId: targetGistId,
            autoSync: true,
            githubLogin: user.login,
            lastSyncedAt: nowIso,
            lastRemoteUpdatedAt: pushed.remoteUpdatedAt,
            lastSyncedDataUpdatedAt: payload.updatedAt,
          }
          setSyncConfig(nextCfg)
          saveSyncConfig(nextCfg)
          setSyncState('synced')
          return { action: 'pushed' as const, login: user.login, gistId: targetGistId }
        }

        // No existing Gist found: create a brand-new private Gist
        const nowIso = new Date().toISOString()
        const payload =
          local.updatedAt === new Date(0).toISOString()
            ? { ...local, updatedAt: nowIso }
            : local
        const created = await createPrivateWorkbenchGist(token, payload)
        setData(payload)
        const nextCfg: SyncConfig = {
          token,
          gistId: created.gistId,
          autoSync: true,
          githubLogin: user.login,
          lastSyncedAt: nowIso,
          lastRemoteUpdatedAt: created.remoteUpdatedAt,
          lastSyncedDataUpdatedAt: payload.updatedAt,
        }
        setSyncConfig(nextCfg)
        saveSyncConfig(nextCfg)
        setSyncState('synced')
        return { action: 'created' as const, login: user.login, gistId: created.gistId }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '连接 GitHub 失败'
        setSyncError(msg)
        setSyncState('error')
        throw new Error(msg)
      }
    },
    [],
  )

  const disconnectGist = useCallback(() => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current)
    }
    clearSyncConfig()
    setSyncConfig({ token: '', gistId: '', autoSync: true })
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
          lastRemoteUpdatedAt: conflict.remoteGistUpdatedAt,
          lastSyncedDataUpdatedAt: conflict.remoteData.updatedAt,
        }))
        setConflict(null)
        setSyncState('synced')
      } else {
        setConflict(null)
        if (cfg.token && cfg.gistId) {
          await pushToCloud(true)
        }
      }
    },
    [conflict, pushToCloud],
  )

  /** Materialize matching recurring rules for `dateStr` cleanly and idempotently */
  const materializeRecurringForDate = useCallback(
    (dateStr: string) => {
      setData((prev) => {
        const matching = prev.recurringRules.filter(
          (r) => !r.materializedDates.includes(dateStr) && doesRuleMatchDate(r, dateStr),
        )
        if (matching.length === 0) return prev

        const existingOrders = prev.todos
          .filter((t) => t.date === dateStr)
          .map((t) => t.order)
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
    },
    [],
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
            nextStatus === 'done'
              ? t.completedAt || new Date().toISOString()
              : undefined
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
          t.id === todoId
            ? { ...t, subtasks: t.subtasks.filter((s) => s.id !== subtaskId) }
            : t,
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
        const existingOrders = prev.todos
          .filter((t) => t.date === targetDate)
          .map((t) => t.order)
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
        // Also remove uncompleted generated instance for that date if present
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
      }))
    },
    [mutateData],
  )

  // --- Bulk Data Controls ---
  const loadSampleDataset = useCallback(() => {
    setData(createSampleData())
  }, [])

  const clearAllData = useCallback(() => {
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
    connectGist,
    disconnectGist,
    toggleAutoSync,
    pushToCloud,
    pullFromCloud,
    resolveConflict,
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

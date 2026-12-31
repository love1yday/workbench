import type {
  AssistantCitation,
  AssistantDeviceSettings,
  AssistantEngineMode,
  AssistantMessage,
  AttachmentCategory,
  AttachmentItem,
  AttachmentSyncStatus,
  DailyNote,
  GoalMilestone,
  GoalProgressMode,
  PendingRepoDelete,
  Priority,
  ProjectColorKey,
  ProjectTag,
  RecurrenceFrequency,
  RecurringRule,
  Subtask,
  SyncConfig,
  TaskStatus,
  TodoItem,
  WebGpuMirrorPreset,
  WebGpuModelKey,
  WeeklyGoal,
  WeeklyRetro,
  WorkbenchData,
} from '../types'
import { formatDateStr, getTodayStr } from './dates'
import {
  classifyFile,
  isSafeRepoPath,
  normalizeSafeHttpUrl,
  triggerBlobDownload,
} from './fileHelpers'

const DATA_KEY = 'workbench_data_v1'
const SYNC_KEY = 'workbench_repo_sync_v2'
const THEME_KEY = 'workbench_theme'
const ASSISTANT_SETTINGS_KEY = 'workbench_assistant_settings_v1'

export const DEFAULT_SYNC_OWNER = 'love1yday'
export const DEFAULT_SYNC_REPO = 'workbench-data'
export const DEFAULT_SYNC_BRANCH = 'main'
export const MAX_ASSISTANT_MESSAGES = 60

const MAX_ASSISTANT_MESSAGE_CONTENT_LENGTH = 12000
const MAX_ASSISTANT_CITATIONS_PER_MESSAGE = 12
const MAX_ASSISTANT_LABEL_LENGTH = 200
const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434/v1'

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const GIT_SHA_RE = /^[0-9a-f]{40,64}$/i
const VALID_COLORS = new Set<ProjectColorKey>(['blue', 'emerald', 'amber', 'rose', 'teal', 'slate'])
const VALID_PRIORITIES = new Set<Priority>(['high', 'medium', 'low'])
const VALID_STATUSES = new Set<TaskStatus>(['todo', 'in_progress', 'done'])
const VALID_FREQUENCIES = new Set<RecurrenceFrequency>(['daily', 'workdays', 'weekly', 'monthly'])
const VALID_CATEGORIES = new Set<AttachmentCategory>([
  'image',
  'pdf',
  'office',
  'text',
  'archive',
  'other',
  'link',
])
const VALID_ASSISTANT_ENGINES: ReadonlySet<string> = new Set<AssistantEngineMode>([
  'local_rules',
  'webgpu',
  'ollama',
])
const VALID_CITATION_KINDS: ReadonlySet<string> = new Set<AssistantCitation['kind']>([
  'date',
  'todo',
  'inbox',
  'goal',
  'week',
  'file',
])
const VALID_WEBGPU_MODELS: ReadonlySet<string> = new Set<WebGpuModelKey>([
  'qwen35-0.8b',
  'qwen35-2b',
  'qwen25-1.5b',
  'qwen25-3b',
])
const VALID_WEBGPU_MIRRORS: ReadonlySet<string> = new Set<WebGpuMirrorPreset>([
  'official',
  'hf_mirror',
  'custom',
])

function isAssistantEngineMode(val: unknown): val is AssistantEngineMode {
  return typeof val === 'string' && VALID_ASSISTANT_ENGINES.has(val)
}

function isAssistantCitationKind(val: unknown): val is AssistantCitation['kind'] {
  return typeof val === 'string' && VALID_CITATION_KINDS.has(val)
}

function isWebGpuModelKey(val: unknown): val is WebGpuModelKey {
  return typeof val === 'string' && VALID_WEBGPU_MODELS.has(val)
}

function isWebGpuMirrorPreset(val: unknown): val is WebGpuMirrorPreset {
  return typeof val === 'string' && VALID_WEBGPU_MIRRORS.has(val)
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function asNonEmptyString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined
}

function asIsoString(val: unknown, fallback: string): string {
  if (typeof val !== 'string' || !val.trim()) return fallback
  const ts = Date.parse(val)
  return Number.isFinite(ts) ? val : fallback
}

function asDateStr(val: unknown, fallback: string): string {
  return typeof val === 'string' && DATE_RE.test(val) ? val : fallback
}

function toLocalDateFromIso(iso: string, fallback: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? fallback : formatDateStr(d)
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return []
  return val.filter((v): v is string => typeof v === 'string' && v.length > 0)
}

function asDateStrArray(val: unknown): string[] {
  if (!Array.isArray(val)) return []
  return val.filter((v): v is string => typeof v === 'string' && DATE_RE.test(v))
}

export function createEmptyData(): WorkbenchData {
  return {
    schemaVersion: 1,
    updatedAt: new Date(0).toISOString(),
    projects: [],
    todos: [],
    weeklyGoals: [],
    dailyNotes: {},
    weeklyRetros: {},
    recurringRules: [],
    attachments: [],
    dismissedRolloverDates: [],
    compressImages: false,
  }
}

export function isDataEffectivelyEmpty(data: WorkbenchData): boolean {
  return (
    data.todos.length === 0 &&
    data.weeklyGoals.length === 0 &&
    data.projects.length === 0 &&
    data.recurringRules.length === 0 &&
    data.attachments.length === 0 &&
    Object.values(data.dailyNotes).every((n) => !(n?.content || '').trim()) &&
    Object.values(data.weeklyRetros).every(
      (r) =>
        !(r?.highlights || '').trim() &&
        !(r?.blockers || '').trim() &&
        !(r?.nextWeekFocus || '').trim(),
    )
  )
}

export function normalizeWorkbenchData(raw: unknown): WorkbenchData | null {
  if (!isPlainObject(raw)) return null
  if (!Array.isArray(raw.todos) || !Array.isArray(raw.weeklyGoals)) return null

  const nowIso = new Date().toISOString()
  const today = getTodayStr()

  const projects: ProjectTag[] = []
  if (Array.isArray(raw.projects)) {
    for (const item of raw.projects) {
      if (!isPlainObject(item)) continue
      const id = asNonEmptyString(item.id)
      if (!id) continue
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '未命名项目'
      const color = VALID_COLORS.has(item.color as ProjectColorKey)
        ? (item.color as ProjectColorKey)
        : 'blue'
      const proj: ProjectTag = { id, name, color }
      if (item.archived === true) {
        proj.archived = true
      }
      projects.push(proj)
    }
  }

  const todos: TodoItem[] = []
  for (let i = 0; i < raw.todos.length; i++) {
    const item = raw.todos[i]
    if (!isPlainObject(item)) continue
    const id = asNonEmptyString(item.id)
    if (!id) continue
    const title = typeof item.title === 'string' ? item.title : ''
    const status = VALID_STATUSES.has(item.status as TaskStatus)
      ? (item.status as TaskStatus)
      : 'todo'
    const priority = VALID_PRIORITIES.has(item.priority as Priority)
      ? (item.priority as Priority)
      : 'medium'
    const subtasks: Subtask[] = []
    if (Array.isArray(item.subtasks)) {
      for (const s of item.subtasks) {
        if (!isPlainObject(s)) continue
        const sid = asNonEmptyString(s.id)
        if (!sid) continue
        subtasks.push({
          id: sid,
          title: typeof s.title === 'string' ? s.title : '',
          done: Boolean(s.done),
        })
      }
    }
    const order = typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : i
    const todo: TodoItem = {
      id,
      date: item.date === '' ? '' : asDateStr(item.date, today),
      title,
      status,
      priority,
      projectId: asNonEmptyString(item.projectId),
      weeklyGoalId: asNonEmptyString(item.weeklyGoalId),
      notes: typeof item.notes === 'string' ? item.notes : '',
      subtasks,
      attachmentIds: asStringArray(item.attachmentIds),
      recurringRuleId: asNonEmptyString(item.recurringRuleId),
      rolledOverFrom:
        typeof item.rolledOverFrom === 'string' && DATE_RE.test(item.rolledOverFrom)
          ? item.rolledOverFrom
          : undefined,
      order,
      createdAt: asIsoString(item.createdAt, nowIso),
      completedAt:
        status === 'done' && typeof item.completedAt === 'string'
          ? asIsoString(item.completedAt, nowIso)
          : undefined,
    }
    todos.push(todo)
  }

  const weeklyGoals: WeeklyGoal[] = []
  for (const item of raw.weeklyGoals) {
    if (!isPlainObject(item)) continue
    const id = asNonEmptyString(item.id)
    if (!id) continue
    const priority = VALID_PRIORITIES.has(item.priority as Priority)
      ? (item.priority as Priority)
      : 'medium'
    const progressMode: GoalProgressMode = item.progressMode === 'manual' ? 'manual' : 'auto'
    const rawProgress =
      typeof item.manualProgress === 'number' && Number.isFinite(item.manualProgress)
        ? item.manualProgress
        : 0
    const manualProgress = Math.max(0, Math.min(100, Math.round(rawProgress)))
    const milestones: GoalMilestone[] = []
    if (Array.isArray(item.milestones)) {
      for (const m of item.milestones) {
        if (!isPlainObject(m)) continue
        const mid = asNonEmptyString(m.id)
        if (!mid) continue
        milestones.push({
          id: mid,
          title: typeof m.title === 'string' ? m.title : '',
          done: Boolean(m.done),
        })
      }
    }
    weeklyGoals.push({
      id,
      weekStart: asDateStr(item.weekStart, today),
      title: typeof item.title === 'string' ? item.title : '',
      description: typeof item.description === 'string' ? item.description : '',
      priority,
      projectId: asNonEmptyString(item.projectId),
      progressMode,
      manualProgress,
      milestones,
      attachmentIds: asStringArray(item.attachmentIds),
      createdAt: asIsoString(item.createdAt, nowIso),
    })
  }

  const dailyNotes: Record<string, DailyNote> = {}
  if (isPlainObject(raw.dailyNotes)) {
    for (const [key, val] of Object.entries(raw.dailyNotes)) {
      if (FORBIDDEN_RECORD_KEYS.has(key) || !DATE_RE.test(key) || !isPlainObject(val)) continue
      dailyNotes[key] = {
        date: asDateStr(val.date, key),
        content: typeof val.content === 'string' ? val.content : '',
        updatedAt: asIsoString(val.updatedAt, nowIso),
      }
    }
  }

  const weeklyRetros: Record<string, WeeklyRetro> = {}
  if (isPlainObject(raw.weeklyRetros)) {
    for (const [key, val] of Object.entries(raw.weeklyRetros)) {
      if (FORBIDDEN_RECORD_KEYS.has(key) || !DATE_RE.test(key) || !isPlainObject(val)) continue
      weeklyRetros[key] = {
        weekStart: asDateStr(val.weekStart, key),
        highlights: typeof val.highlights === 'string' ? val.highlights : '',
        blockers: typeof val.blockers === 'string' ? val.blockers : '',
        nextWeekFocus: typeof val.nextWeekFocus === 'string' ? val.nextWeekFocus : '',
        updatedAt: asIsoString(val.updatedAt, nowIso),
      }
    }
  }

  const recurringRules: RecurringRule[] = []
  if (Array.isArray(raw.recurringRules)) {
    for (const item of raw.recurringRules) {
      if (!isPlainObject(item)) continue
      const id = asNonEmptyString(item.id)
      if (!id) continue
      const frequency = VALID_FREQUENCIES.has(item.frequency as RecurrenceFrequency)
        ? (item.frequency as RecurrenceFrequency)
        : 'daily'
      const priority = VALID_PRIORITIES.has(item.priority as Priority)
        ? (item.priority as Priority)
        : 'medium'
      const createdAt = asIsoString(item.createdAt, nowIso)
      const startDate =
        typeof item.startDate === 'string' && DATE_RE.test(item.startDate)
          ? item.startDate
          : toLocalDateFromIso(createdAt, today)
      const weekdays =
        frequency === 'weekly' && Array.isArray(item.weekdays)
          ? [
              ...new Set(
                item.weekdays
                  .map((d) => (typeof d === 'number' && Number.isFinite(d) ? Math.trunc(d) : -1))
                  .filter((d) => d >= 1 && d <= 7),
              ),
            ]
          : undefined
      const monthDay =
        frequency === 'monthly'
          ? typeof item.monthDay === 'number' && Number.isFinite(item.monthDay)
            ? Math.max(0, Math.min(31, Math.trunc(item.monthDay)))
            : 1
          : undefined
      recurringRules.push({
        id,
        title: typeof item.title === 'string' ? item.title : '',
        priority,
        projectId: asNonEmptyString(item.projectId),
        notes: typeof item.notes === 'string' ? item.notes : '',
        frequency,
        weekdays: frequency === 'weekly' ? (weekdays && weekdays.length > 0 ? weekdays : [1]) : undefined,
        monthDay,
        paused: Boolean(item.paused),
        skippedDates: asDateStrArray(item.skippedDates),
        materializedDates: asDateStrArray(item.materializedDates),
        startDate,
        createdAt,
      })
    }
  }

  const attachments: AttachmentItem[] = []
  if (Array.isArray(raw.attachments)) {
    for (const item of raw.attachments) {
      if (!isPlainObject(item)) continue
      const id = asNonEmptyString(item.id)
      if (!id) continue
      const kind = item.kind === 'link' ? 'link' : 'file'
      const name = typeof item.name === 'string' && item.name.trim() ? item.name : '未命名附件'
      const mimeType =
        typeof item.mimeType === 'string' && item.mimeType.trim()
          ? item.mimeType
          : kind === 'link'
            ? 'text/uri-list'
            : 'application/octet-stream'
      const size =
        kind === 'link'
          ? 0
          : typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0
            ? item.size
            : 0
      const category: AttachmentCategory = VALID_CATEGORIES.has(item.category as AttachmentCategory)
        ? (item.category as AttachmentCategory)
        : kind === 'link'
          ? 'link'
          : classifyFile(name, mimeType)

      if (kind === 'link') {
        const safeUrl =
          typeof item.externalUrl === 'string' ? normalizeSafeHttpUrl(item.externalUrl) : null
        attachments.push({
          id,
          kind: 'link',
          name,
          mimeType: 'text/uri-list',
          size: 0,
          category: 'link',
          date: asDateStr(item.date, today),
          projectId: asNonEmptyString(item.projectId),
          notes: typeof item.notes === 'string' ? item.notes : '',
          externalUrl: safeUrl || undefined,
          syncStatus: 'synced',
          createdAt: asIsoString(item.createdAt, nowIso),
        })
      } else {
        const safeRepoPath =
          typeof item.repoPath === 'string' && isSafeRepoPath(item.repoPath)
            ? item.repoPath
            : undefined
        const safeGitSha =
          typeof item.gitSha === 'string' && GIT_SHA_RE.test(item.gitSha)
            ? item.gitSha
            : undefined
        // Normalize stale 'uploading' persisted across tab close/reload back to 'local_only'
        let syncStatus: AttachmentSyncStatus
        if (item.syncStatus === 'synced' && (safeRepoPath || safeGitSha)) {
          syncStatus = 'synced'
        } else if (item.syncStatus === 'error') {
          syncStatus = 'error'
        } else {
          syncStatus = 'local_only'
        }
        attachments.push({
          id,
          kind: 'file',
          name,
          mimeType,
          size,
          category,
          date: asDateStr(item.date, today),
          projectId: asNonEmptyString(item.projectId),
          notes: typeof item.notes === 'string' ? item.notes : '',
          repoPath: safeRepoPath,
          gitSha: safeGitSha,
          syncStatus,
          syncError: typeof item.syncError === 'string' ? item.syncError : undefined,
          createdAt: asIsoString(item.createdAt, nowIso),
        })
      }
    }
  }

  const pendingDeleteMap = new Map<string, PendingRepoDelete>()
  if (Array.isArray(raw.pendingRepoDeletes)) {
    for (const entry of raw.pendingRepoDeletes) {
      if (!isPlainObject(entry)) continue
      if (typeof entry.repoPath !== 'string' || !isSafeRepoPath(entry.repoPath)) continue
      const gitSha =
        typeof entry.gitSha === 'string' && GIT_SHA_RE.test(entry.gitSha)
          ? entry.gitSha
          : undefined
      pendingDeleteMap.set(entry.repoPath, { repoPath: entry.repoPath, gitSha })
    }
  }
  const pendingRepoDeletes = Array.from(pendingDeleteMap.values())

  const assistantMessageMap = new Map<string, AssistantMessage>()
  if (Array.isArray(raw.assistantMessages)) {
    for (const item of raw.assistantMessages) {
      if (!isPlainObject(item)) continue
      const id = asNonEmptyString(item.id)?.trim()
      if (!id) continue
      const role = item.role === 'user' || item.role === 'assistant' ? item.role : null
      if (!role) continue
      if (typeof item.content !== 'string') continue
      const content = item.content.trim().slice(0, MAX_ASSISTANT_MESSAGE_CONTENT_LENGTH)
      if (!content) continue

      const msg: AssistantMessage = {
        id,
        role,
        content,
        createdAt: asIsoString(item.createdAt, nowIso),
      }
      if (isAssistantEngineMode(item.engine)) {
        msg.engine = item.engine
      }
      if (typeof item.modelLabel === 'string' && item.modelLabel.trim().length > 0) {
        msg.modelLabel = item.modelLabel.trim().slice(0, MAX_ASSISTANT_LABEL_LENGTH)
      }
      if (Array.isArray(item.citations)) {
        const citations: AssistantCitation[] = []
        for (const c of item.citations) {
          if (citations.length >= MAX_ASSISTANT_CITATIONS_PER_MESSAGE) break
          if (!isPlainObject(c)) continue
          if (!isAssistantCitationKind(c.kind)) continue
          if (typeof c.label !== 'string' || !c.label.trim()) continue
          const citation: AssistantCitation = {
            kind: c.kind,
            label: c.label.trim().slice(0, MAX_ASSISTANT_LABEL_LENGTH),
          }
          if (typeof c.date === 'string' && DATE_RE.test(c.date)) {
            citation.date = c.date
          }
          const todoId = asNonEmptyString(c.todoId)
          if (todoId) {
            citation.todoId = todoId
          }
          if (typeof c.weekStart === 'string' && DATE_RE.test(c.weekStart)) {
            citation.weekStart = c.weekStart
          }
          const attachmentId = asNonEmptyString(c.attachmentId)
          if (attachmentId) {
            citation.attachmentId = attachmentId
          }
          citations.push(citation)
        }
        if (citations.length > 0) {
          msg.citations = citations
        }
      }
      assistantMessageMap.set(id, msg)
    }
  }
  const assistantMessages = Array.from(assistantMessageMap.values())
    .sort((a, b) => {
      const tsDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt)
      return tsDiff !== 0 ? tsDiff : a.id.localeCompare(b.id)
    })
    .slice(-MAX_ASSISTANT_MESSAGES)

  const normalized: WorkbenchData = {
    schemaVersion: 1,
    updatedAt: asIsoString(raw.updatedAt, nowIso),
    projects,
    todos,
    weeklyGoals,
    dailyNotes,
    weeklyRetros,
    recurringRules,
    attachments,
    dismissedRolloverDates: asDateStrArray(raw.dismissedRolloverDates),
    compressImages: Boolean(raw.compressImages),
  }
  if (pendingRepoDeletes.length > 0) {
    normalized.pendingRepoDeletes = pendingRepoDeletes
  }
  if (assistantMessages.length > 0) {
    normalized.assistantMessages = assistantMessages
  }
  return normalized
}

export function loadLocalData(): WorkbenchData {
  try {
    const text = localStorage.getItem(DATA_KEY)
    if (!text) return createEmptyData()
    const parsed = normalizeWorkbenchData(JSON.parse(text))
    return parsed || createEmptyData()
  } catch {
    return createEmptyData()
  }
}

export function saveLocalData(data: WorkbenchData): boolean {
  try {
    localStorage.setItem(DATA_KEY, JSON.stringify(data))
    return true
  } catch {
    // Storage quota exceeded or restricted browsing mode
    return false
  }
}

export function createDefaultSyncConfig(): SyncConfig {
  return {
    token: '',
    owner: DEFAULT_SYNC_OWNER,
    repo: DEFAULT_SYNC_REPO,
    branch: DEFAULT_SYNC_BRANCH,
    autoSync: true,
  }
}

export function loadSyncConfig(): SyncConfig {
  try {
    const text = localStorage.getItem(SYNC_KEY)
    if (!text) return createDefaultSyncConfig()
    const parsed = JSON.parse(text) as Partial<SyncConfig>
    if (!isPlainObject(parsed)) return createDefaultSyncConfig()
    return {
      token: typeof parsed.token === 'string' ? parsed.token : '',
      owner:
        typeof parsed.owner === 'string' && parsed.owner.trim()
          ? parsed.owner
          : DEFAULT_SYNC_OWNER,
      repo:
        typeof parsed.repo === 'string' && parsed.repo.trim() ? parsed.repo : DEFAULT_SYNC_REPO,
      branch:
        typeof parsed.branch === 'string' && parsed.branch.trim()
          ? parsed.branch
          : DEFAULT_SYNC_BRANCH,
      autoSync: parsed.autoSync !== false,
      githubLogin: typeof parsed.githubLogin === 'string' ? parsed.githubLogin : undefined,
      lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : undefined,
      lastRemoteDataSha:
        typeof parsed.lastRemoteDataSha === 'string' ? parsed.lastRemoteDataSha : undefined,
      lastSyncedDataUpdatedAt:
        typeof parsed.lastSyncedDataUpdatedAt === 'string'
          ? parsed.lastSyncedDataUpdatedAt
          : undefined,
    }
  } catch {
    return createDefaultSyncConfig()
  }
}

export function saveSyncConfig(config: SyncConfig): boolean {
  try {
    localStorage.setItem(SYNC_KEY, JSON.stringify(config))
    return true
  } catch {
    return false
  }
}

export function clearSyncConfig(): void {
  try {
    localStorage.removeItem(SYNC_KEY)
  } catch {
    // ignore
  }
}

export function createDefaultAssistantSettings(): AssistantDeviceSettings {
  return {
    mode: 'local_rules',
    webgpuModelKey: 'qwen35-0.8b',
    webgpuMirrorPreset: 'hf_mirror',
    customHfMirrorUrl: '',
    idleUnloadMinutes: 5,
    ollamaBaseUrl: DEFAULT_OLLAMA_BASE_URL,
    ollamaModel: '',
    ollamaDisableThinking: true,
  }
}

export function loadAssistantSettings(): AssistantDeviceSettings {
  const defaults = createDefaultAssistantSettings()
  try {
    const text = localStorage.getItem(ASSISTANT_SETTINGS_KEY)
    if (!text) return defaults
    const parsed: unknown = JSON.parse(text)
    if (!isPlainObject(parsed)) return defaults
    return {
      mode: isAssistantEngineMode(parsed.mode) ? parsed.mode : defaults.mode,
      webgpuModelKey: isWebGpuModelKey(parsed.webgpuModelKey)
        ? parsed.webgpuModelKey
        : defaults.webgpuModelKey,
      webgpuMirrorPreset: isWebGpuMirrorPreset(parsed.webgpuMirrorPreset)
        ? parsed.webgpuMirrorPreset
        : defaults.webgpuMirrorPreset,
      customHfMirrorUrl:
        typeof parsed.customHfMirrorUrl === 'string'
          ? parsed.customHfMirrorUrl.trim()
          : defaults.customHfMirrorUrl,
      idleUnloadMinutes:
        typeof parsed.idleUnloadMinutes === 'number' &&
        Number.isFinite(parsed.idleUnloadMinutes) &&
        parsed.idleUnloadMinutes >= 0
          ? Math.min(1440, Math.round(parsed.idleUnloadMinutes))
          : defaults.idleUnloadMinutes,
      ollamaBaseUrl:
        typeof parsed.ollamaBaseUrl === 'string' && parsed.ollamaBaseUrl.trim()
          ? parsed.ollamaBaseUrl.trim()
          : defaults.ollamaBaseUrl,
      ollamaModel:
        typeof parsed.ollamaModel === 'string' ? parsed.ollamaModel.trim() : defaults.ollamaModel,
      ollamaDisableThinking:
        typeof parsed.ollamaDisableThinking === 'boolean'
          ? parsed.ollamaDisableThinking
          : defaults.ollamaDisableThinking,
    }
  } catch {
    return defaults
  }
}

export function saveAssistantSettings(settings: AssistantDeviceSettings): boolean {
  try {
    localStorage.setItem(ASSISTANT_SETTINGS_KEY, JSON.stringify(settings))
    return true
  } catch {
    return false
  }
}

export function loadTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    if (saved === 'dark' || saved === 'light') return saved
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark'
    }
  } catch {
    // ignore
  }
  return 'light'
}

export function saveTheme(theme: 'light' | 'dark'): void {
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    // ignore
  }
  if (theme === 'dark') {
    document.documentElement.classList.add('dark')
  } else {
    document.documentElement.classList.remove('dark')
  }
}

export function downloadJsonBackup(data: WorkbenchData): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
  const stamp = new Date().toISOString().slice(0, 10)
  triggerBlobDownload(blob, `workbench-backup-${stamp}.json`)
}

export function uid(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `${prefix}_${Date.now().toString(36)}_${rand}`
}

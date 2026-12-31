export type TaskStatus = 'todo' | 'in_progress' | 'done'

export type Priority = 'high' | 'medium' | 'low'

export type GoalProgressMode = 'auto' | 'manual'

export type RecurrenceFrequency = 'daily' | 'workdays' | 'weekly' | 'monthly'

export type ActiveTab = 'today' | 'weekly' | 'files' | 'analytics' | 'recurring' | 'projects'

export type AttachmentKind = 'file' | 'link'

export type AttachmentCategory =
  | 'image'
  | 'pdf'
  | 'office'
  | 'text'
  | 'archive'
  | 'other'
  | 'link'

export type AttachmentSyncStatus = 'local_only' | 'uploading' | 'synced' | 'error'

export interface AttachmentItem {
  id: string
  kind: AttachmentKind
  name: string
  mimeType: string
  size: number // bytes; 0 for external links
  category: AttachmentCategory
  date: string // YYYY-MM-DD
  projectId?: string
  notes: string
  // For kind === 'file'
  repoPath?: string // e.g. files/2026-12/abcd1234-report.pdf
  gitSha?: string // Git blob SHA for authenticated download via Git Blobs API
  syncStatus: AttachmentSyncStatus
  syncError?: string
  // For kind === 'link'
  externalUrl?: string
  createdAt: string
}

export interface Subtask {
  id: string
  title: string
  done: boolean
}

export interface ProjectTag {
  id: string
  name: string
  color: ProjectColorKey
  archived?: boolean
}

export type ProjectColorKey = 'blue' | 'emerald' | 'amber' | 'rose' | 'teal' | 'slate'

export interface TodoItem {
  id: string
  date: string // YYYY-MM-DD, or '' for unscheduled Inbox
  title: string
  status: TaskStatus
  priority: Priority
  projectId?: string
  weeklyGoalId?: string
  notes: string
  subtasks: Subtask[]
  attachmentIds?: string[]
  recurringRuleId?: string
  rolledOverFrom?: string
  order: number
  createdAt: string
  completedAt?: string
}

export interface GoalMilestone {
  id: string
  title: string
  done: boolean
}

export interface WeeklyGoal {
  id: string
  weekStart: string // Monday YYYY-MM-DD
  title: string
  description: string
  priority: Priority
  projectId?: string
  progressMode: GoalProgressMode
  manualProgress: number // 0..100
  milestones: GoalMilestone[]
  attachmentIds?: string[]
  createdAt: string
}

export interface DailyNote {
  date: string // YYYY-MM-DD
  content: string
  updatedAt: string
}

export interface WeeklyRetro {
  weekStart: string // Monday YYYY-MM-DD
  highlights: string
  blockers: string
  nextWeekFocus: string
  updatedAt: string
}

export interface RecurringRule {
  id: string
  title: string
  priority: Priority
  projectId?: string
  notes: string
  frequency: RecurrenceFrequency
  weekdays?: number[] // ISO 1 (Mon) .. 7 (Sun)
  monthDay?: number // 1..31, or 0 for last day of month
  paused: boolean
  skippedDates: string[]
  materializedDates: string[]
  startDate?: string // Local calendar date YYYY-MM-DD when rule takes effect
  createdAt: string
}

export interface PendingRepoDelete {
  repoPath: string
  gitSha?: string
}

export type AssistantEngineMode = 'local_rules' | 'webgpu' | 'ollama'

export type WebGpuModelKey = 'qwen35-0.8b' | 'qwen35-2b' | 'qwen25-1.5b' | 'qwen25-3b'

export type WebGpuMirrorPreset = 'official' | 'hf_mirror' | 'custom'

export interface AssistantCitation {
  kind: 'date' | 'todo' | 'inbox' | 'goal' | 'week' | 'file'
  label: string
  date?: string
  todoId?: string
  weekStart?: string
  attachmentId?: string
}

export interface AssistantMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  engine?: AssistantEngineMode
  modelLabel?: string
  citations?: AssistantCitation[]
}

export interface AssistantDeviceSettings {
  mode: AssistantEngineMode
  webgpuModelKey: WebGpuModelKey
  webgpuMirrorPreset: WebGpuMirrorPreset
  customHfMirrorUrl: string
  idleUnloadMinutes: number // 0 = never auto-unload, default 5
  ollamaBaseUrl: string // default 'http://127.0.0.1:11434/v1'
  ollamaModel: string
  ollamaDisableThinking: boolean
}

export interface WorkbenchData {
  schemaVersion: 1
  updatedAt: string
  projects: ProjectTag[]
  todos: TodoItem[]
  weeklyGoals: WeeklyGoal[]
  dailyNotes: Record<string, DailyNote>
  weeklyRetros: Record<string, WeeklyRetro>
  recurringRules: RecurringRule[]
  attachments: AttachmentItem[]
  dismissedRolloverDates: string[]
  compressImages?: boolean
  pendingRepoDeletes?: PendingRepoDelete[]
  assistantMessages?: AssistantMessage[]
}

export interface SyncConfig {
  token: string
  owner: string
  repo: string
  branch: string
  autoSync: boolean
  githubLogin?: string
  lastSyncedAt?: string
  lastRemoteDataSha?: string
  lastSyncedDataUpdatedAt?: string
}

export type SyncState =
  | 'unconfigured'
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'conflict'
  | 'error'

export interface SyncConflict {
  localData: WorkbenchData
  remoteData: WorkbenchData
  remoteDataSha: string
  pendingConfig?: SyncConfig
}

export interface DataCommitHistoryItem {
  sha: string
  shortSha: string
  message: string
  date: string
  authorName: string
}

export interface UndoNotice {
  id: number
  message: string
  canUndo: boolean
}

export type ConflictResolution = 'use_remote' | 'use_local' | 'merge'

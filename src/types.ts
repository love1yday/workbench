export type TaskStatus = 'todo' | 'in_progress' | 'done'

export type Priority = 'high' | 'medium' | 'low'

export type GoalProgressMode = 'auto' | 'manual'

export type RecurrenceFrequency = 'daily' | 'workdays' | 'weekly' | 'monthly'

export type ActiveTab = 'today' | 'weekly' | 'analytics' | 'recurring' | 'projects'

export interface Subtask {
  id: string
  title: string
  done: boolean
}

export interface ProjectTag {
  id: string
  name: string
  color: ProjectColorKey
}

export type ProjectColorKey = 'blue' | 'emerald' | 'amber' | 'rose' | 'teal' | 'slate'

export interface TodoItem {
  id: string
  date: string // YYYY-MM-DD
  title: string
  status: TaskStatus
  priority: Priority
  projectId?: string
  weeklyGoalId?: string
  notes: string
  subtasks: Subtask[]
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
  createdAt: string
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
  dismissedRolloverDates: string[]
}

export interface SyncConfig {
  token: string
  gistId: string
  autoSync: boolean
  githubLogin?: string
  lastSyncedAt?: string
  lastRemoteUpdatedAt?: string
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
  remoteGistUpdatedAt: string
}

import type { SyncConfig, WorkbenchData } from '../types'

const DATA_KEY = 'workbench_data_v1'
const SYNC_KEY = 'workbench_sync_config_v1'
const THEME_KEY = 'workbench_theme'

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
    dismissedRolloverDates: [],
  }
}

export function isDataEffectivelyEmpty(data: WorkbenchData): boolean {
  return (
    data.todos.length === 0 &&
    data.weeklyGoals.length === 0 &&
    data.projects.length === 0 &&
    data.recurringRules.length === 0 &&
    Object.values(data.dailyNotes).every((n) => !n.content.trim()) &&
    Object.values(data.weeklyRetros).every(
      (r) => !r.highlights.trim() && !r.blockers.trim() && !r.nextWeekFocus.trim(),
    )
  )
}

export function normalizeWorkbenchData(raw: unknown): WorkbenchData | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.todos) || !Array.isArray(obj.weeklyGoals)) return null

  return {
    schemaVersion: 1,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
    projects: Array.isArray(obj.projects) ? (obj.projects as WorkbenchData['projects']) : [],
    todos: obj.todos as WorkbenchData['todos'],
    weeklyGoals: obj.weeklyGoals as WorkbenchData['weeklyGoals'],
    dailyNotes:
      obj.dailyNotes && typeof obj.dailyNotes === 'object'
        ? (obj.dailyNotes as WorkbenchData['dailyNotes'])
        : {},
    weeklyRetros:
      obj.weeklyRetros && typeof obj.weeklyRetros === 'object'
        ? (obj.weeklyRetros as WorkbenchData['weeklyRetros'])
        : {},
    recurringRules: Array.isArray(obj.recurringRules)
      ? (obj.recurringRules as WorkbenchData['recurringRules'])
      : [],
    dismissedRolloverDates: Array.isArray(obj.dismissedRolloverDates)
      ? (obj.dismissedRolloverDates as string[])
      : [],
  }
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

export function saveLocalData(data: WorkbenchData): void {
  try {
    localStorage.setItem(DATA_KEY, JSON.stringify(data))
  } catch {
    // Storage quota exceeded or restricted browsing mode
  }
}

export function loadSyncConfig(): SyncConfig {
  try {
    const text = localStorage.getItem(SYNC_KEY)
    if (!text) {
      return { token: '', gistId: '', autoSync: true }
    }
    const parsed = JSON.parse(text) as Partial<SyncConfig>
    return {
      token: typeof parsed.token === 'string' ? parsed.token : '',
      gistId: typeof parsed.gistId === 'string' ? parsed.gistId : '',
      autoSync: parsed.autoSync !== false,
      githubLogin: parsed.githubLogin,
      lastSyncedAt: parsed.lastSyncedAt,
      lastRemoteUpdatedAt: parsed.lastRemoteUpdatedAt,
      lastSyncedDataUpdatedAt: parsed.lastSyncedDataUpdatedAt,
    }
  } catch {
    return { token: '', gistId: '', autoSync: true }
  }
}

export function saveSyncConfig(config: SyncConfig): void {
  try {
    localStorage.setItem(SYNC_KEY, JSON.stringify(config))
  } catch {
    // ignore
  }
}

export function clearSyncConfig(): void {
  try {
    localStorage.removeItem(SYNC_KEY)
  } catch {
    // ignore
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
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const stamp = new Date().toISOString().slice(0, 10)
  a.href = url
  a.download = `workbench-backup-${stamp}.json`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function uid(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `${prefix}_${Date.now().toString(36)}_${rand}`
}

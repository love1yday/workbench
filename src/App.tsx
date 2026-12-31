import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BarChart3,
  CheckSquare,
  CloudOff,
  FolderArchive,
  FolderKanban,
  Lock,
  Moon,
  RefreshCw,
  Repeat,
  RotateCcw,
  Search,
  Sun,
  Target,
  X,
} from 'lucide-react'
import { AiAssistantWidget } from './components/AiAssistantWidget'
import { AnalyticsView } from './components/AnalyticsView'
import { CommandPalette } from './components/CommandPalette'
import { ConflictModal } from './components/ConflictModal'
import { FilePreviewModal } from './components/FilePreviewModal'
import { FilesView } from './components/FilesView'
import { ProjectsView } from './components/ProjectsView'
import { RecurringView } from './components/RecurringView'
import { SyncSettingsModal } from './components/SyncSettingsModal'
import { TodayView } from './components/TodayView'
import { WeeklyView } from './components/WeeklyView'
import { useWorkbench } from './hooks/useWorkbench'
import type { ActiveTab, AttachmentItem } from './types'
import { formatRelativeTime, getTodayStr, getWeekStart } from './utils/dates'
import { loadTheme, saveTheme } from './utils/storage'

const NAV_ITEMS: Array<{
  id: ActiveTab
  label: string
  shortLabel: string
  icon: React.ComponentType<{ className?: string }>
}> = [
  { id: 'today', label: '今日工作台', shortLabel: '今日', icon: CheckSquare },
  { id: 'weekly', label: '每周目标与复盘', shortLabel: '周目标', icon: Target },
  { id: 'files', label: '文件资料库', shortLabel: '文件', icon: FolderArchive },
  { id: 'analytics', label: '完成度统计', shortLabel: '统计', icon: BarChart3 },
  { id: 'recurring', label: '周期重复任务', shortLabel: '重复', icon: Repeat },
  { id: 'projects', label: '项目与标签', shortLabel: '项目', icon: FolderKanban },
]

export function App() {
  const wb = useWorkbench()
  const [today, setToday] = useState<string>(() => getTodayStr())
  const [, setClockTick] = useState(0)
  const [activeTab, setActiveTab] = useState<ActiveTab>('today')
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayStr())
  const [selectedWeekStart, setSelectedWeekStart] = useState<string>(() =>
    getWeekStart(getTodayStr()),
  )
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme())
  const [syncModalOpen, setSyncModalOpen] = useState(false)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [previewAttachment, setPreviewAttachment] = useState<AttachmentItem | null>(null)
  const [highlightTodoId, setHighlightTodoId] = useState<string | null>(null)
  const [inboxInitiallyOpen, setInboxInitiallyOpen] = useState(false)
  const [filesInitialProjectFilter, setFilesInitialProjectFilter] = useState<string | null>(null)

  // Keep `today` fresh across midnight and tab wake-ups
  useEffect(() => {
    const checkDateChange = () => {
      const current = getTodayStr()
      setToday((prev) => {
        if (prev !== current) {
          setSelectedDate((sel) => (sel === prev ? current : sel))
          setSelectedWeekStart((ws) => (ws === getWeekStart(prev) ? getWeekStart(current) : ws))
          return current
        }
        return prev
      })
    }

    const scheduleMidnight = (): number => {
      const now = new Date()
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        1,
      )
      const delay = Math.max(1000, nextMidnight.getTime() - now.getTime())
      return window.setTimeout(() => {
        checkDateChange()
        timerId = scheduleMidnight()
      }, delay)
    }

    let timerId = scheduleMidnight()
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkDateChange()
        setClockTick((t) => t + 1)
      }
    }
    const handleFocus = () => {
      checkDateChange()
      setClockTick((t) => t + 1)
    }

    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      window.clearTimeout(timerId)
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [])

  // Lightweight 30s tick so relative sync timestamp ("已同步 · 刚刚") stays fresh
  useEffect(() => {
    const id = window.setInterval(() => setClockTick((t) => t + 1), 30_000)
    return () => window.clearInterval(id)
  }, [])

  const isRepoConnected = Boolean(wb.syncConfig.token && wb.syncConfig.owner && wb.syncConfig.repo)

  const todayPendingCount = useMemo(
    () => wb.data.todos.filter((t) => t.date === today && t.status !== 'done').length,
    [wb.data.todos, today],
  )

  const filesCount = wb.data.attachments.length

  const projectMap = useMemo(
    () => new Map(wb.data.projects.map((p) => [p.id, p])),
    [wb.data.projects],
  )

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark'
      saveTheme(next)
      return next
    })
  }, [])

  const handleJumpToDate = useCallback((dateStr: string, todoId?: string) => {
    if (!dateStr) {
      setInboxInitiallyOpen(true)
    } else {
      setSelectedDate(dateStr)
    }
    if (todoId) {
      setHighlightTodoId(todoId)
    }
    setActiveTab('today')
  }, [])

  const handleJumpToInbox = useCallback((todoId?: string) => {
    setInboxInitiallyOpen(true)
    if (todoId) {
      setHighlightTodoId(todoId)
    }
    setActiveTab('today')
  }, [])

  const handleJumpToWeek = useCallback((weekStart: string) => {
    setSelectedWeekStart(weekStart)
    setActiveTab('weekly')
  }, [])

  const handleJumpToProjectFiles = useCallback((projectId: string) => {
    setFilesInitialProjectFilter(projectId)
    setActiveTab('files')
  }, [])

  const handleQuickSync = useCallback(() => {
    if (!isRepoConnected || wb.syncState === 'syncing') return
    void wb.syncNow()
  }, [isRepoConnected, wb])

  // Computed per render so 30s clockTick always refreshes relative time text
  const syncBadge = (() => {
    if (
      isRepoConnected &&
      wb.hasUnsyncedChanges &&
      (wb.syncState === 'synced' || wb.syncState === 'idle')
    ) {
      return {
        text: '待同步改动',
        mobileText: '待同步',
        dot: 'bg-amber-500',
        icon: Lock,
        spin: false,
      }
    }
    switch (wb.syncState) {
      case 'syncing':
        return {
          text: '同步中…',
          mobileText: '同步中',
          dot: 'bg-blue-500',
          icon: RefreshCw,
          spin: true,
        }
      case 'synced':
        return {
          text: `已同步 · ${formatRelativeTime(wb.syncConfig.lastSyncedAt)}`,
          mobileText: '已同步',
          dot: 'bg-emerald-500',
          icon: Lock,
          spin: false,
        }
      case 'conflict':
        return {
          text: '检测到冲突',
          mobileText: '冲突',
          dot: 'bg-amber-500',
          icon: AlertTriangle,
          spin: false,
        }
      case 'error':
        return {
          text: '同步异常',
          mobileText: '异常',
          dot: 'bg-rose-500',
          icon: CloudOff,
          spin: false,
        }
      case 'idle':
        return {
          text: '私有仓库已连接',
          mobileText: '同步',
          dot: 'bg-emerald-500',
          icon: Lock,
          spin: false,
        }
      default:
        return {
          text: '仅本地 · 配置同步',
          mobileText: '同步',
          dot: 'bg-zinc-400',
          icon: Lock,
          spin: false,
        }
    }
  })()

  const SyncIcon = syncBadge.icon

  // Keep live preview attachment synced if metadata updates, and close automatically if deleted
  const livePreviewAttachment = useMemo(() => {
    if (!previewAttachment) return null
    return wb.data.attachments.find((a) => a.id === previewAttachment.id) ?? null
  }, [previewAttachment, wb.data.attachments])

  const hasBlockingModalOpen =
    Boolean(wb.conflict) || syncModalOpen || Boolean(livePreviewAttachment)

  const hasOtherDialogOpen = useCallback(() => {
    return Array.from(document.querySelectorAll('[role="dialog"]')).some(
      (el) => el.id !== 'command-palette-dialog' && el.id !== 'ai-assistant-dialog',
    )
  }, [])

  const handleOpenCommandPalette = useCallback(() => {
    if (hasBlockingModalOpen || hasOtherDialogOpen()) return
    setCommandPaletteOpen(true)
  }, [hasBlockingModalOpen, hasOtherDialogOpen])

  // Global Cmd/Ctrl + K shortcut to toggle Command Palette (blocked while another modal is open)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        if (commandPaletteOpen) {
          e.preventDefault()
          setCommandPaletteOpen(false)
          return
        }
        if (hasBlockingModalOpen || hasOtherDialogOpen()) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        setCommandPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [commandPaletteOpen, hasBlockingModalOpen, hasOtherDialogOpen])

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-page)] text-[var(--text-primary)] md:flex-row">
      {/* Desktop Left Sidebar */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-surface)] md:sticky md:top-0 md:flex md:h-screen">
        <div className="flex h-14 items-center gap-2.5 border-b border-[var(--border-hairline)] px-5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
            <CheckSquare className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold tracking-tight text-[var(--text-primary)]">
              个人工作台
            </div>
          </div>
        </div>

        {/* Global Command Palette Search Trigger */}
        <div className="px-3 pt-3">
          <button
            id="btn-open-command-palette"
            type="button"
            onClick={handleOpenCommandPalette}
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 px-3 py-1.5 text-xs text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <span className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5" />
              <span>全局搜索…</span>
            </span>
            <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              ⌘K
            </kbd>
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const active = activeTab === item.id
            const badgeCount =
              item.id === 'today'
                ? todayPendingCount
                : item.id === 'files'
                  ? filesCount
                  : 0
            return (
              <button
                key={item.id}
                id={`nav-${item.id}`}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-[13px] transition-colors ${
                  active
                    ? 'bg-[var(--bg-subtle)] font-semibold text-[var(--text-primary)]'
                    : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 ${
                      active ? 'text-blue-600 dark:text-blue-400' : 'text-[var(--text-muted)]'
                    }`}
                  />
                  {item.label}
                </span>
                {badgeCount > 0 && (
                  <span className="rounded-md bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] ring-1 ring-[var(--border-hairline)] tabular-nums">
                    {badgeCount}
                  </span>
                )}
              </button>
            )
          })}
        </nav>

        {/* Bottom Utility Dock */}
        <div className="space-y-2 border-t border-[var(--border-hairline)] p-3">
          <div className="flex items-stretch gap-1">
            <button
              id="btn-open-sync-settings"
              type="button"
              onClick={() => setSyncModalOpen(true)}
              className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-3 py-2 text-left text-xs transition-colors hover:bg-[var(--bg-hover)]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <SyncIcon
                  className={`h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] ${
                    syncBadge.spin ? 'animate-spin' : ''
                  }`}
                />
                <span className="truncate font-medium text-[var(--text-primary)]">
                  {syncBadge.text}
                </span>
              </span>
              <span className={`h-2 w-2 shrink-0 rounded-full ${syncBadge.dot}`} />
            </button>

            {isRepoConnected && (
              <button
                id="btn-quick-sync-now"
                type="button"
                onClick={handleQuickSync}
                disabled={wb.syncState === 'syncing'}
                title="立即云端同步"
                aria-label="立即云端同步"
                className="flex shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-2.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${wb.syncState === 'syncing' ? 'animate-spin' : ''}`}
                />
              </button>
            )}
          </div>

          <button
            id="btn-toggle-theme"
            type="button"
            onClick={handleToggleTheme}
            className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <span className="flex items-center gap-2">
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            </span>
          </button>
        </div>
      </aside>

      {/* Mobile Top Header */}
      <div className="sticky top-0 z-30 flex h-13 items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 px-4 backdrop-blur md:hidden">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
            <CheckSquare className="h-3.5 w-3.5" />
          </div>
          <span className="text-sm font-semibold">个人工作台</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            id="btn-mobile-search"
            type="button"
            onClick={handleOpenCommandPalette}
            aria-label="全局搜索"
            className="rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--text-secondary)]"
          >
            <Search className="h-3.5 w-3.5" />
          </button>
          {isRepoConnected && (
            <button
              id="btn-mobile-quick-sync"
              type="button"
              onClick={handleQuickSync}
              disabled={wb.syncState === 'syncing'}
              aria-label="立即云端同步"
              className="rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--text-secondary)] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${wb.syncState === 'syncing' ? 'animate-spin' : ''}`}
              />
            </button>
          )}
          <button
            type="button"
            onClick={() => setSyncModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)]"
          >
            <span className={`h-1.5 w-1.5 rounded-full ${syncBadge.dot}`} />
            {syncBadge.mobileText}
          </button>
          <button
            type="button"
            onClick={handleToggleTheme}
            aria-label="切换浅色/深色主题"
            className="rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--text-secondary)]"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto px-4 pt-6 pb-24 sm:px-8 md:py-8">
        <div className="mx-auto max-w-6xl">
          {wb.storageError && (
            <div
              role="alert"
              className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200"
            >
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{wb.storageError}</span>
              </span>
              <button
                type="button"
                onClick={wb.dismissStorageError}
                aria-label="关闭存储警告"
                className="shrink-0 rounded-md p-1 hover:bg-amber-500/15"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {activeTab === 'today' && (
            <TodayView
              data={wb.data}
              today={today}
              isEmpty={wb.isEmpty}
              selectedDate={selectedDate}
              onSelectDate={setSelectedDate}
              onNavigateWeekly={() => {
                setSelectedWeekStart(getWeekStart(selectedDate))
                setActiveTab('weekly')
              }}
              onAddTodo={wb.addTodo}
              onUpdateTodo={wb.updateTodo}
              onToggleDone={wb.toggleTodoDone}
              onToggleInProgress={wb.toggleTodoInProgress}
              onDeleteTodo={wb.deleteTodo}
              onAddSubtask={wb.addSubtask}
              onUpdateSubtask={wb.updateSubtask}
              onToggleSubtask={wb.toggleSubtask}
              onDeleteSubtask={wb.deleteSubtask}
              onReorderTodo={wb.reorderTodo}
              onPostponeTodos={wb.postponeTodosToDate}
              onRollover={wb.rolloverTodos}
              onDismissRollover={wb.dismissRolloverForDate}
              onSaveDailyNote={wb.saveDailyNote}
              onUpdateDailyNote={wb.updateDailyNote}
              onLoadSample={wb.loadSampleDataset}
              onMaterializeRecurring={wb.materializeRecurringForDate}
              onUploadFile={wb.uploadFileAttachment}
              onAddExternalLink={wb.addExternalLinkAttachment}
              onLinkAttachmentToTodo={wb.linkAttachmentToTodo}
              onUnlinkAttachmentFromTodo={wb.unlinkAttachmentFromTodo}
              onPreviewAttachment={setPreviewAttachment}
              onResolveBlob={wb.resolveAttachmentBlob}
              onRetryUpload={wb.retryAttachmentUpload}
              highlightTodoId={highlightTodoId}
              onClearHighlightTodo={() => setHighlightTodoId(null)}
              inboxInitiallyOpen={inboxInitiallyOpen}
              onClearInboxOpen={() => setInboxInitiallyOpen(false)}
            />
          )}

          {activeTab === 'weekly' && (
            <WeeklyView
              data={wb.data}
              today={today}
              weekStart={selectedWeekStart}
              onSelectWeekStart={setSelectedWeekStart}
              onAddGoal={wb.addWeeklyGoal}
              onUpdateGoal={wb.updateWeeklyGoal}
              onDeleteGoal={wb.deleteWeeklyGoal}
              onAddMilestone={wb.addMilestone}
              onUpdateMilestone={wb.updateMilestone}
              onToggleMilestone={wb.toggleMilestone}
              onDeleteMilestone={wb.deleteMilestone}
              onRolloverGoalToNextWeek={wb.rolloverGoalToNextWeek}
              onAddLinkedTodo={wb.addTodo}
              onToggleTodoDone={wb.toggleTodoDone}
              onJumpToDate={(dateStr) => handleJumpToDate(dateStr)}
              onSaveRetro={wb.saveWeeklyRetro}
              onUpdateRetroField={wb.updateWeeklyRetroField}
              onUploadFile={wb.uploadFileAttachment}
              onAddExternalLink={wb.addExternalLinkAttachment}
              onLinkAttachmentToGoal={wb.linkAttachmentToGoal}
              onUnlinkAttachmentFromGoal={wb.unlinkAttachmentFromGoal}
              onPreviewAttachment={setPreviewAttachment}
              onResolveBlob={wb.resolveAttachmentBlob}
              onRetryUpload={wb.retryAttachmentUpload}
            />
          )}

          {activeTab === 'files' && (
            <FilesView
              data={wb.data}
              today={today}
              isRepoConnected={isRepoConnected}
              syncState={wb.syncState}
              syncError={wb.syncError}
              onUploadFile={wb.uploadFileAttachment}
              onAddExternalLink={wb.addExternalLinkAttachment}
              onUpdateAttachment={wb.updateAttachment}
              onDeleteAttachment={wb.deleteAttachmentPermanently}
              onPreviewAttachment={setPreviewAttachment}
              onResolveBlob={wb.resolveAttachmentBlob}
              onRetryUpload={wb.retryAttachmentUpload}
              onToggleCompressImages={wb.setCompressImages}
              onSyncNow={() => wb.pushToCloud(false, true)}
              onOpenSyncSettings={() => setSyncModalOpen(true)}
              initialProjectFilter={filesInitialProjectFilter}
              onClearInitialProjectFilter={() => setFilesInitialProjectFilter(null)}
              onJumpToDate={handleJumpToDate}
              onJumpToWeek={handleJumpToWeek}
            />
          )}

          {activeTab === 'analytics' && (
            <AnalyticsView
              data={wb.data}
              today={today}
              onJumpToDate={(dateStr) => {
                setSelectedDate(dateStr)
                setActiveTab('today')
              }}
            />
          )}

          {activeTab === 'recurring' && (
            <RecurringView
              data={wb.data}
              today={today}
              onAddRule={wb.addRecurringRule}
              onUpdateRule={wb.updateRecurringRule}
              onTogglePause={wb.toggleRecurringPause}
              onSkipDate={wb.skipRecurringOnDate}
              onUnskipDate={wb.unskipRecurringOnDate}
              onDeleteRule={wb.deleteRecurringRule}
            />
          )}

          {activeTab === 'projects' && (
            <ProjectsView
              data={wb.data}
              today={today}
              onAddProject={wb.addProject}
              onUpdateProject={wb.updateProject}
              onToggleArchiveProject={wb.toggleArchiveProject}
              onDeleteProject={wb.deleteProject}
              onToggleTodoDone={wb.toggleTodoDone}
              onMoveTodoToToday={(id) => wb.updateTodo(id, { date: today })}
              onJumpToDate={handleJumpToDate}
              onJumpToWeek={handleJumpToWeek}
              onJumpToProjectFiles={handleJumpToProjectFiles}
            />
          )}
        </div>
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="移动端导航"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 backdrop-blur md:hidden"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon
          const active = activeTab === item.id
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[10px] ${
                active
                  ? 'font-semibold text-blue-600 dark:text-blue-400'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.shortLabel}</span>
            </button>
          )
        })}
      </nav>

      {/* Local AI Work Assistant (floating launcher & chat card) */}
      <AiAssistantWidget
        open={assistantOpen}
        onOpenChange={setAssistantOpen}
        data={wb.data}
        today={today}
        onAppendMessages={wb.appendAssistantMessages}
        onClearMessages={wb.clearAssistantMessages}
        onJumpToDate={handleJumpToDate}
        onJumpToInbox={handleJumpToInbox}
        onJumpToWeek={handleJumpToWeek}
        onPreviewAttachment={setPreviewAttachment}
        onResolveBlob={wb.resolveAttachmentBlob}
        onShowNotice={wb.showNotice}
      />

      {/* Global Search & Command Palette (Cmd/Ctrl + K) */}
      {commandPaletteOpen && (
        <CommandPalette
          open={commandPaletteOpen}
          onClose={() => setCommandPaletteOpen(false)}
          data={wb.data}
          today={today}
          isRepoConnected={isRepoConnected}
          theme={theme}
          onNavigateTab={setActiveTab}
          onJumpToDate={handleJumpToDate}
          onJumpToInbox={handleJumpToInbox}
          onJumpToWeek={handleJumpToWeek}
          onPreviewAttachment={setPreviewAttachment}
          onSyncNow={handleQuickSync}
          onOpenSyncSettings={() => setSyncModalOpen(true)}
          onToggleTheme={handleToggleTheme}
          onOpenAssistant={() => setAssistantOpen(true)}
        />
      )}

      {/* Sync Settings & Backup Modal (conditionally mounted for fresh state on open) */}
      {syncModalOpen && (
        <SyncSettingsModal
          open={syncModalOpen}
          onClose={() => setSyncModalOpen(false)}
          data={wb.data}
          syncConfig={wb.syncConfig}
          syncState={wb.syncState}
          syncError={wb.syncError}
          onConnect={wb.connectRepo}
          onDisconnect={wb.disconnectRepo}
          onToggleAutoSync={wb.toggleAutoSync}
          onPull={() => wb.pullFromCloud(false)}
          onPush={() => wb.pushToCloud(false, true)}
          onImportJson={wb.importJsonData}
          onLoadSample={wb.loadSampleDataset}
          onClearAll={wb.clearAllData}
          onUpdateToken={wb.updateToken}
          onFetchCloudHistory={wb.fetchCloudHistory}
          onPreviewCloudCommit={wb.previewCloudCommit}
          onRestoreFromCloudCommit={wb.restoreFromCloudCommit}
        />
      )}

      {/* Global Private File Preview Modal (keyed by attachment id for fresh state & clean blob lifecycle) */}
      {livePreviewAttachment && (
        <FilePreviewModal
          key={livePreviewAttachment.id}
          attachment={livePreviewAttachment}
          project={
            livePreviewAttachment.projectId
              ? projectMap.get(livePreviewAttachment.projectId)
              : undefined
          }
          attachments={wb.data.attachments}
          onPreviewAttachment={setPreviewAttachment}
          onClose={() => setPreviewAttachment(null)}
          resolveBlob={wb.resolveAttachmentBlob}
        />
      )}

      {/* Conflict Resolution Modal */}
      <ConflictModal conflict={wb.conflict} onResolve={wb.resolveConflict} />

      {/* Floating 5s Undo / Feedback Toast (mounted after all modals with higher z-index) */}
      {wb.undoNotice && (
        <div
          id="undo-toast"
          role="status"
          aria-live="polite"
          className="fixed bottom-16 left-1/2 z-[60] flex -translate-x-1/2 items-center gap-3 rounded-xl border border-zinc-700/80 bg-zinc-900/95 px-4 py-2.5 text-xs text-zinc-100 shadow-lg backdrop-blur dark:border-zinc-700 dark:bg-zinc-800/95 md:bottom-6"
        >
          <span className="max-w-[260px] truncate font-medium sm:max-w-sm">
            {wb.undoNotice.message}
          </span>
          {wb.undoNotice.canUndo && (
            <button
              id="btn-undo-toast-action"
              type="button"
              onClick={wb.undoLastAction}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-blue-500/20 px-2 py-1 text-[11px] font-semibold text-blue-300 transition-colors hover:bg-blue-500/30"
            >
              <RotateCcw className="h-3 w-3" />
              撤销
            </button>
          )}
          <button
            type="button"
            onClick={wb.dismissUndoNotice}
            aria-label="关闭提示"
            className="shrink-0 rounded-md p-0.5 text-zinc-400 transition-colors hover:bg-zinc-700/70 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}

export default App

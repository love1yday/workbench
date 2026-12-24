import React, { useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Circle,
  FolderKanban,
  Paperclip,
  Plus,
  Target,
  Trash2,
  X,
} from 'lucide-react'
import type { Priority, ProjectColorKey, ProjectTag, TodoItem, WeeklyGoal, WorkbenchData } from '../types'
import { computeGoalProgress } from '../utils/analytics'
import { PRIORITY_META, PROJECT_COLOR_KEYS, PROJECT_COLORS } from '../utils/colors'
import {
  formatShortMonthDay,
  formatWeekRange,
  getISOWeekNumber,
  getOverdueDays,
  getTodayStr,
} from '../utils/dates'

interface ProjectsViewProps {
  data: WorkbenchData
  today?: string
  onAddProject: (name: string, color: ProjectColorKey) => void
  onUpdateProject: (id: string, patch: Partial<{ name: string; color: ProjectColorKey }>) => void
  onToggleArchiveProject?: (id: string) => void
  onDeleteProject: (id: string) => void
  onToggleTodoDone?: (id: string) => void
  onMoveTodoToToday?: (id: string) => void
  onJumpToDate?: (dateStr: string, todoId?: string) => void
  onJumpToWeek?: (weekStart: string) => void
  onJumpToProjectFiles?: (projectId: string) => void
}

interface ProjectUsageCounts {
  todos: number
  openTodos: number
  goals: number
  rules: number
  files: number
}

const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 }

function getTodoDateBucket(date: string, todayStr: string): number {
  if (!date) return 3 // Inbox
  if (date < todayStr) return 0 // Overdue
  if (date === todayStr) return 1 // Today
  return 2 // Future
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  data,
  today: todayProp,
  onAddProject,
  onUpdateProject,
  onToggleArchiveProject,
  onDeleteProject,
  onToggleTodoDone,
  onMoveTodoToToday,
  onJumpToDate,
  onJumpToWeek,
  onJumpToProjectFiles,
}) => {
  const effectiveToday = todayProp || getTodayStr()
  const [name, setName] = useState('')
  const [color, setColor] = useState<ProjectColorKey>('blue')
  const [addError, setAddError] = useState<string | null>(null)
  const [draftNames, setDraftNames] = useState<Record<string, string>>({})
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const cancelRenameRef = useRef<string | null>(null)

  const activeProjects = useMemo(
    () => data.projects.filter((p) => !p.archived),
    [data.projects],
  )
  const archivedProjects = useMemo(
    () => data.projects.filter((p) => Boolean(p.archived)),
    [data.projects],
  )

  const usageByProject = useMemo(() => {
    const map = new Map<string, ProjectUsageCounts>()
    const ensure = (id: string): ProjectUsageCounts => {
      let entry = map.get(id)
      if (!entry) {
        entry = { todos: 0, openTodos: 0, goals: 0, rules: 0, files: 0 }
        map.set(id, entry)
      }
      return entry
    }
    for (const t of data.todos) {
      if (t.projectId) {
        const entry = ensure(t.projectId)
        entry.todos++
        if (t.status !== 'done') entry.openTodos++
      }
    }
    for (const g of data.weeklyGoals) {
      if (g.projectId) ensure(g.projectId).goals++
    }
    for (const r of data.recurringRules) {
      if (r.projectId) ensure(r.projectId).rules++
    }
    for (const a of data.attachments) {
      if (a.projectId) ensure(a.projectId).files++
    }
    return map
  }, [data.todos, data.weeklyGoals, data.recurringRules, data.attachments])

  const clearDraft = (id: string) => {
    setDraftNames((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const clearRowError = (id: string) => {
    setRowErrors((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) return
    if (data.projects.some((p) => p.name.trim() === clean)) {
      setAddError(`项目标签「${clean}」已存在，请使用其他名称。`)
      return
    }
    setAddError(null)
    onAddProject(clean, color)
    setName('')
  }

  const commitRename = (proj: ProjectTag) => {
    if (cancelRenameRef.current === proj.id) {
      cancelRenameRef.current = null
      clearDraft(proj.id)
      clearRowError(proj.id)
      return
    }
    const raw = draftNames[proj.id]
    if (raw === undefined) return
    const clean = raw.trim()
    clearDraft(proj.id)

    if (!clean) {
      setRowErrors((prev) => ({ ...prev, [proj.id]: '项目名称不能为空，已恢复原名。' }))
      return
    }
    if (clean === proj.name) {
      clearRowError(proj.id)
      return
    }
    if (data.projects.some((p) => p.id !== proj.id && p.name.trim() === clean)) {
      setRowErrors((prev) => ({
        ...prev,
        [proj.id]: `项目标签「${clean}」已存在，已恢复原名。`,
      }))
      return
    }

    clearRowError(proj.id)
    onUpdateProject(proj.id, { name: clean })
  }

  const renderProjectRow = (proj: ProjectTag, isArchived: boolean) => {
    const counts = usageByProject.get(proj.id) || {
      todos: 0,
      openTodos: 0,
      goals: 0,
      rules: 0,
      files: 0,
    }
    const inputValue = draftNames[proj.id] ?? proj.name
    const rowError = rowErrors[proj.id]
    const isExpanded = selectedProjectId === proj.id
    const projColor = PROJECT_COLORS[proj.color] || PROJECT_COLORS.slate

    return (
      <li key={proj.id} className={isArchived ? 'bg-[var(--bg-subtle)]/20' : ''}>
        <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 flex-col gap-1">
            <div className="flex items-center gap-2.5">
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${projColor.dot}`} />
              <FolderKanban className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <input
                type="text"
                aria-label={`编辑项目名称 ${proj.name}`}
                placeholder="输入项目名称"
                value={inputValue}
                onChange={(e) => {
                  setDraftNames((prev) => ({ ...prev, [proj.id]: e.target.value }))
                  clearRowError(proj.id)
                }}
                onBlur={() => commitRename(proj)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter') {
                    e.currentTarget.blur()
                  } else if (e.key === 'Escape') {
                    cancelRenameRef.current = proj.id
                    e.currentTarget.blur()
                  }
                }}
                className={`w-full max-w-xs rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-medium placeholder:text-[var(--text-muted)] hover:border-[var(--border-hairline)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none ${
                  isArchived ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]'
                }`}
              />
              {isArchived && (
                <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                  已归档
                </span>
              )}
            </div>
            {rowError && (
              <p role="alert" className="pl-11 text-[11px] text-amber-700 dark:text-amber-300">
                {rowError}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              {counts.todos} 条待办
              {counts.openTodos > 0 ? `（${counts.openTodos} 未完成）` : ''} · {counts.goals} 个周目标 ·{' '}
              {counts.rules} 条重复 · {counts.files} 个附件
            </span>

            <div className="flex items-center gap-1.5">
              {PROJECT_COLOR_KEYS.map((c) => (
                <button
                  key={c}
                  type="button"
                  title={PROJECT_COLORS[c].label}
                  onClick={() => onUpdateProject(proj.id, { color: c })}
                  className={`h-3.5 w-3.5 rounded-full ${PROJECT_COLORS[c].dot} ${
                    proj.color === c
                      ? 'ring-2 ring-[var(--text-primary)] ring-offset-1 ring-offset-[var(--bg-surface)]'
                      : 'opacity-45 hover:opacity-90'
                  }`}
                />
              ))}
            </div>

            <button
              type="button"
              onClick={() => setSelectedProjectId(isExpanded ? null : proj.id)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                isExpanded
                  ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              {isExpanded ? '收起详情' : '查看详情 / 待办'}
              {isExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {onToggleArchiveProject && (
              <button
                type="button"
                onClick={() => onToggleArchiveProject(proj.id)}
                title={
                  isArchived
                    ? '恢复项目到活跃列表与新建下拉菜单'
                    : '归档后从新建下拉菜单隐藏，历史统计与关联数据完整保留'
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {isArchived ? (
                  <>
                    <ArchiveRestore className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    恢复使用
                  </>
                ) : (
                  <>
                    <Archive className="h-3.5 w-3.5" />
                    归档
                  </>
                )}
              </button>
            )}

            {confirmDeleteId === proj.id ? (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onDeleteProject(proj.id)
                    setConfirmDeleteId(null)
                    if (selectedProjectId === proj.id) setSelectedProjectId(null)
                  }}
                  className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-700"
                >
                  确认删除
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(null)}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDeleteId(proj.id)}
                className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                aria-label={`删除项目 ${proj.name}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {isExpanded && (
          <ProjectDrilldownPanel
            project={proj}
            data={data}
            effectiveToday={effectiveToday}
            fileCount={counts.files}
            onClose={() => setSelectedProjectId(null)}
            onToggleTodoDone={onToggleTodoDone}
            onMoveTodoToToday={onMoveTodoToToday}
            onJumpToDate={onJumpToDate}
            onJumpToWeek={onJumpToWeek}
            onJumpToProjectFiles={onJumpToProjectFiles}
          />
        )}
      </li>
    )
  }

  return (
    <div className="space-y-6">
      <header className="border-b border-[var(--border-hairline)] pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
          项目与标签
        </h1>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          按工作线、课题或事务类别划分标签，支持跨日期汇总查看待办与周目标；归档可隐藏已完成项目并保留历史统计，删除标签不会删除已有任务。
        </p>
      </header>

      <form onSubmit={handleSubmit} className="surface-card space-y-3 rounded-xl p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            id="input-project-name"
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              if (addError) setAddError(null)
            }}
            placeholder="新建项目或标签名称（如：核心研发、论文实验、团队协作）"
            className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
          />

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5">
              {PROJECT_COLOR_KEYS.map((c) => (
                <button
                  key={c}
                  type="button"
                  title={PROJECT_COLORS[c].label}
                  onClick={() => setColor(c)}
                  className={`h-4 w-4 rounded-full transition-transform ${PROJECT_COLORS[c].dot} ${
                    color === c
                      ? 'scale-115 ring-2 ring-[var(--text-primary)] ring-offset-2 ring-offset-[var(--bg-surface)]'
                      : 'opacity-65 hover:opacity-100'
                  }`}
                />
              ))}
            </div>

            <button
              id="btn-add-project"
              type="submit"
              disabled={!name.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              添加
            </button>
          </div>
        </div>

        {addError && (
          <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">
            {addError}
          </p>
        )}
      </form>

      {/* Active Projects */}
      <div className="surface-card overflow-hidden rounded-xl">
        <div className="border-b border-[var(--border-hairline)] px-4 py-3 text-xs font-semibold text-[var(--text-secondary)]">
          活跃项目 / 标签 ({activeProjects.length})
        </div>

        {activeProjects.length === 0 ? (
          <div className="px-4 py-12 text-center text-xs text-[var(--text-muted)]">
            {archivedProjects.length > 0
              ? '当前没有活跃项目标签，可以在上方新建或从下方已归档项目中恢复。'
              : '还没有自定义项目标签，在上方添加几个高频工作分类即可。'}
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {activeProjects.map((proj) => renderProjectRow(proj, false))}
          </ul>
        )}
      </div>

      {/* Archived Projects (Collapsible) */}
      {archivedProjects.length > 0 && (
        <div className="surface-card overflow-hidden rounded-xl">
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Archive className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>已归档项目 ({archivedProjects.length})</span>
              <span className="font-normal text-[var(--text-muted)]">
                历史统计与资料完整保留，可展开查看或恢复使用
              </span>
            </span>
            {showArchived ? (
              <ChevronUp className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            )}
          </button>

          {showArchived && (
            <ul className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
              {archivedProjects.map((proj) => renderProjectRow(proj, true))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

interface ProjectDrilldownPanelProps {
  project: ProjectTag
  data: WorkbenchData
  effectiveToday: string
  fileCount: number
  onClose: () => void
  onToggleTodoDone?: (id: string) => void
  onMoveTodoToToday?: (id: string) => void
  onJumpToDate?: (dateStr: string, todoId?: string) => void
  onJumpToWeek?: (weekStart: string) => void
  onJumpToProjectFiles?: (projectId: string) => void
}

const ProjectDrilldownPanel: React.FC<ProjectDrilldownPanelProps> = ({
  project,
  data,
  effectiveToday,
  fileCount,
  onClose,
  onToggleTodoDone,
  onMoveTodoToToday,
  onJumpToDate,
  onJumpToWeek,
  onJumpToProjectFiles,
}) => {
  const projColor = PROJECT_COLORS[project.color] || PROJECT_COLORS.slate

  const openTodos = useMemo<TodoItem[]>(() => {
    return data.todos
      .filter((t) => t.projectId === project.id && t.status !== 'done')
      .sort((a, b) => {
        const ba = getTodoDateBucket(a.date, effectiveToday)
        const bb = getTodoDateBucket(b.date, effectiveToday)
        if (ba !== bb) return ba - bb
        if (a.date !== b.date) return a.date.localeCompare(b.date)
        const pr = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
        if (pr !== 0) return pr
        return a.order - b.order
      })
  }, [data.todos, project.id, effectiveToday])

  const projectGoals = useMemo<WeeklyGoal[]>(() => {
    return data.weeklyGoals
      .filter((g) => g.projectId === project.id)
      .sort((a, b) => {
        const weekCmp = b.weekStart.localeCompare(a.weekStart)
        if (weekCmp !== 0) return weekCmp
        return b.createdAt.localeCompare(a.createdAt)
      })
  }, [data.weeklyGoals, project.id])

  const recentGoals = projectGoals.slice(0, 6)

  return (
    <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-4 py-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
          <span className={`h-2 w-2 rounded-full ${projColor.dot}`} />
          <span>{project.name} · 项目总览</span>
        </div>

        <div className="flex items-center gap-2">
          {fileCount > 0 && onJumpToProjectFiles && (
            <button
              type="button"
              onClick={() => onJumpToProjectFiles(project.id)}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-blue-700 transition-colors hover:border-blue-500/35 hover:bg-blue-500/10 dark:text-blue-300"
            >
              <Paperclip className="h-3 w-3" />
              查看 {fileCount} 个关联文件 →
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭项目详情"
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Open Todos across dates + Inbox */}
        <div className="space-y-2 lg:col-span-7">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)]">
            <span>未完成待办（跨日期 + 收集箱 · {openTodos.length}）</span>
          </div>

          {openTodos.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border-hairline)] bg-[var(--bg-surface)]/70 px-3 py-5 text-center text-xs text-[var(--text-muted)]">
              该项目下当前没有未完成待办。
            </div>
          ) : (
            <ul className="space-y-1.5">
              {openTodos.map((t) => {
                const isOverdue = Boolean(t.date && t.date < effectiveToday)
                const isToday = t.date === effectiveToday
                const isInbox = !t.date
                const overdueDays = isOverdue ? getOverdueDays(t.date, effectiveToday) : 0
                const prioMeta = PRIORITY_META[t.priority] || PRIORITY_META.medium

                return (
                  <li
                    key={t.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <button
                        type="button"
                        disabled={!onToggleTodoDone}
                        onClick={() => onToggleTodoDone?.(t.id)}
                        aria-label="标记为已完成"
                        className="shrink-0 text-[var(--border-strong)] transition-colors hover:text-emerald-500 disabled:opacity-50"
                      >
                        <Circle className="h-3.5 w-3.5" />
                      </button>

                      <span
                        className={`shrink-0 rounded border px-1 py-0.5 text-[10px] font-medium ${prioMeta.badge}`}
                      >
                        {prioMeta.short}
                      </span>

                      {onJumpToDate ? (
                        <button
                          type="button"
                          onClick={() => onJumpToDate(t.date, t.id)}
                          title={isInbox ? '跳转到收集箱查看待办' : '跳转到该日查看待办'}
                          className="min-w-0 truncate text-left font-medium text-[var(--text-primary)] hover:text-blue-600 hover:underline dark:hover:text-blue-400"
                        >
                          {t.title}
                        </button>
                      ) : (
                        <span className="min-w-0 truncate font-medium text-[var(--text-primary)]">
                          {t.title}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {isOverdue && (
                        <span className="rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                          逾期{overdueDays > 0 ? ` ${overdueDays}天` : ''}
                        </span>
                      )}

                      {isInbox ? (
                        onJumpToDate ? (
                          <button
                            type="button"
                            onClick={() => onJumpToDate(t.date, t.id)}
                            title="跳转到收集箱查看"
                            className="rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] transition-colors hover:border-blue-500/35 hover:bg-blue-500/10 hover:text-blue-600 hover:underline dark:hover:text-blue-400"
                          >
                            收集箱
                          </button>
                        ) : (
                          <span className="rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                            收集箱
                          </span>
                        )
                      ) : (
                        <button
                          type="button"
                          disabled={!onJumpToDate}
                          onClick={() => onJumpToDate?.(t.date, t.id)}
                          title="跳转到该日查看"
                          className={`rounded px-1.5 py-0.5 text-[11px] tabular-nums transition-colors ${
                            isToday
                              ? 'bg-blue-500/10 font-medium text-blue-700 dark:text-blue-300'
                              : 'text-[var(--text-muted)] hover:bg-blue-500/10 hover:text-blue-600 hover:underline dark:hover:text-blue-400'
                          }`}
                        >
                          {isToday ? '今天' : formatShortMonthDay(t.date)}
                        </button>
                      )}

                      {!isToday && onMoveTodoToToday && (
                        <button
                          type="button"
                          onClick={() => onMoveTodoToToday(t.id)}
                          className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-blue-500/35 hover:bg-blue-500/10 hover:text-blue-700 dark:hover:text-blue-300"
                        >
                          移到今天
                          <ArrowRight className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        {/* Recent Weekly Goals (max 6) */}
        <div className="space-y-2 lg:col-span-5">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1">
              <Target className="h-3 w-3 text-blue-600 dark:text-blue-400" />
              近期周目标（{recentGoals.length}
              {projectGoals.length > 6 ? ` / ${projectGoals.length}` : ''}）
            </span>
          </div>

          {recentGoals.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[var(--border-hairline)] bg-[var(--bg-surface)]/70 px-3 py-5 text-center text-xs text-[var(--text-muted)]">
              该项目暂未关联周目标。
            </div>
          ) : (
            <div className="space-y-2">
              {recentGoals.map((goal) => {
                const prog = computeGoalProgress(goal, data.todos)
                const iso = getISOWeekNumber(goal.weekStart)
                return (
                  <button
                    key={goal.id}
                    type="button"
                    onClick={() => onJumpToWeek?.(goal.weekStart)}
                    title="点击跳转到该周目标视图"
                    className="block w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 text-left transition-colors hover:border-blue-500/35 hover:bg-[var(--bg-hover)]/50"
                  >
                    <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        {iso.year} W{String(iso.week).padStart(2, '0')} · {formatWeekRange(goal.weekStart)}
                      </span>
                      <span
                        className={`font-semibold ${
                          prog.percent >= 100
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {prog.percent}%
                      </span>
                    </div>
                    <div className="mt-1 truncate text-xs font-medium text-[var(--text-primary)]">
                      {goal.title}
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          prog.percent >= 100 ? 'bg-emerald-500' : projColor.bar
                        }`}
                        style={{ width: `${prog.percent}%` }}
                      />
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

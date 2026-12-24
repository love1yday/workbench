import React, { useMemo, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Copy,
  Download,
  Eye,
  FileText,
  Link2,
  Paperclip,
  PenLine,
  Plus,
  SlidersHorizontal,
  Target,
  Trash2,
  X,
} from 'lucide-react'
import type { AttachmentItem, GoalProgressMode, Priority, WeeklyGoal, WorkbenchData } from '../types'
import {
  computeGoalProgress,
  computeWeekGoalStats,
  computeWeekWorkdayStats,
  generateWeeklyMarkdownReport,
} from '../utils/analytics'
import { PRIORITY_META, PROJECT_COLORS } from '../utils/colors'
import {
  addDays,
  formatShortMonthDay,
  formatWeekRange,
  getISOWeekNumber,
  getTodayStr,
  getWeekStart,
} from '../utils/dates'
import { AttachmentSection } from './AttachmentSection'
import { MarkdownView } from './MarkdownView'
import { MiniCalendarPicker } from './MiniCalendarPicker'

interface WeeklyViewProps {
  data: WorkbenchData
  weekStart: string
  onSelectWeekStart: (weekStart: string) => void
  onAddGoal: (input: {
    weekStart: string
    title: string
    description?: string
    priority: Priority
    projectId?: string
    progressMode: GoalProgressMode
  }) => void
  onUpdateGoal: (id: string, patch: Partial<Omit<WeeklyGoal, 'id'>>) => void
  onDeleteGoal: (id: string) => void
  onAddMilestone: (goalId: string, title: string) => void
  onToggleMilestone: (goalId: string, milestoneId: string) => void
  onDeleteMilestone: (goalId: string, milestoneId: string) => void
  onAddLinkedTodo: (input: {
    date: string
    title: string
    priority: Priority
    projectId?: string
    weeklyGoalId?: string
  }) => void
  onToggleTodoDone: (todoId: string) => void
  onSaveRetro: (
    weekStart: string,
    patch: Partial<{ highlights: string; blockers: string; nextWeekFocus: string }>,
  ) => void
  onUploadFile: (
    file: File,
    opts?: {
      date?: string
      projectId?: string
      attachToGoalId?: string
    },
  ) => Promise<AttachmentItem>
  onAddExternalLink: (input: {
    name: string
    url: string
    date?: string
    projectId?: string
    attachToGoalId?: string
  }) => AttachmentItem | null
  onLinkAttachmentToGoal: (goalId: string, attachmentId: string) => void
  onUnlinkAttachmentFromGoal: (goalId: string, attachmentId: string) => void
  onPreviewAttachment: (attachment: AttachmentItem) => void
  onResolveBlob: (attachment: AttachmentItem) => Promise<Blob>
}

export const WeeklyView: React.FC<WeeklyViewProps> = ({
  data,
  weekStart,
  onSelectWeekStart,
  onAddGoal,
  onUpdateGoal,
  onDeleteGoal,
  onAddMilestone,
  onToggleMilestone,
  onDeleteMilestone,
  onAddLinkedTodo,
  onToggleTodoDone,
  onSaveRetro,
  onUploadFile,
  onAddExternalLink,
  onLinkAttachmentToGoal,
  onUnlinkAttachmentFromGoal,
  onPreviewAttachment,
  onResolveBlob,
}) => {
  const today = getTodayStr()
  const thisWeekStart = getWeekStart(today)
  const isCurrentWeek = weekStart === thisWeekStart
  const iso = getISOWeekNumber(weekStart)

  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState<Priority>('high')
  const [projectId, setProjectId] = useState('')
  const [progressMode, setProgressMode] = useState<GoalProgressMode>('auto')

  const [expandedGoalId, setExpandedGoalId] = useState<string | null>(null)
  const [milestoneDrafts, setMilestoneDrafts] = useState<Record<string, string>>({})
  const [todoDrafts, setTodoDrafts] = useState<Record<string, string>>({})

  const [retroPreview, setRetroPreview] = useState(false)
  const [retroUploadError, setRetroUploadError] = useState<string | null>(null)
  const [reportModalOpen, setReportModalOpen] = useState(false)
  const [reportPreviewMode, setReportPreviewMode] = useState<'raw' | 'preview'>('raw')
  const [copiedReport, setCopiedReport] = useState(false)

  const projectMap = useMemo(
    () => new Map(data.projects.map((p) => [p.id, p])),
    [data.projects],
  )

  const weekGoals = useMemo(
    () => data.weeklyGoals.filter((g) => g.weekStart === weekStart),
    [data.weeklyGoals, weekStart],
  )

  const wdStats = useMemo(
    () => computeWeekWorkdayStats(data.todos, weekStart),
    [data.todos, weekStart],
  )
  const goalStats = useMemo(
    () => computeWeekGoalStats(data.weeklyGoals, data.todos, weekStart),
    [data.weeklyGoals, data.todos, weekStart],
  )

  const retro = data.weeklyRetros[weekStart] || {
    weekStart,
    highlights: '',
    blockers: '',
    nextWeekFocus: '',
    updatedAt: '',
  }

  const markdownReport = useMemo(
    () => (reportModalOpen ? generateWeeklyMarkdownReport(data, weekStart) : ''),
    [reportModalOpen, data, weekStart],
  )

  const handleRetroPaste = async (
    field: 'highlights' | 'blockers' | 'nextWeekFocus',
    e: React.ClipboardEvent<HTMLTextAreaElement>,
  ) => {
    const files: File[] = []
    for (const item of Array.from(e.clipboardData.items || [])) {
      if (item.kind === 'file') {
        const f = item.getAsFile()
        if (f) files.push(f)
      }
    }
    if (files.length === 0) return

    e.preventDefault()
    setRetroUploadError(null)
    try {
      const snippets: string[] = []
      for (const file of files) {
        const named =
          file.name && file.name !== 'image.png'
            ? file
            : new File(
                [file],
                `复盘截图-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`,
                { type: file.type || 'image/png' },
              )
        const att = await onUploadFile(named, { date: isCurrentWeek ? today : weekStart })
        snippets.push(
          att.category === 'image'
            ? `![${att.name}](wb-file://${att.id})`
            : `[${att.name}](wb-file://${att.id})`,
        )
      }
      const cur = retro[field]
      const next = cur.trim() ? `${cur.trimEnd()}\n${snippets.join('\n')}` : snippets.join('\n')
      onSaveRetro(weekStart, { [field]: next })
    } catch (err) {
      setRetroUploadError(err instanceof Error ? err.message : '粘贴文件失败')
    }
  }

  const handleCreateGoal = (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    onAddGoal({
      weekStart,
      title,
      priority,
      projectId: projectId || undefined,
      progressMode,
    })
    setTitle('')
  }

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(markdownReport)
      setCopiedReport(true)
      window.setTimeout(() => setCopiedReport(false), 2000)
    } catch {
      // Fallback
    }
  }

  const handleDownloadReport = () => {
    const blob = new Blob([markdownReport], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `weekly-report-${iso.year}-W${String(iso.week).padStart(2, '0')}.md`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <header className="flex flex-col gap-4 border-b border-[var(--border-hairline)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
              {iso.year} 年第 {iso.week} 周 · {formatWeekRange(weekStart)}
            </h1>
            {isCurrentWeek && (
              <span className="rounded-md border border-blue-500/25 bg-blue-500/10 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:text-blue-300">
                本周
              </span>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)] tabular-nums">
            <span>
              工作日待办完成率：
              <strong className="font-semibold text-[var(--text-primary)]">
                {wdStats.workdayRate !== null ? `${wdStats.workdayRate}%` : '—'}
              </strong>{' '}
              ({wdStats.workdayDone}/{wdStats.workdayTotal})
            </span>
            <span>
              周目标平均达成：
              <strong className="font-semibold text-[var(--text-primary)]">
                {goalStats.averageProgress !== null ? `${goalStats.averageProgress}%` : '—'}
              </strong>{' '}
              ({goalStats.completedGoals}/{goalStats.totalGoals} 达成)
            </span>
            {wdStats.weekendTotal > 0 && (
              <span>
                周末临时完成：{wdStats.weekendDone}/{wdStats.weekendTotal}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              id="btn-prev-week"
              type="button"
              onClick={() => onSelectWeekStart(addDays(weekStart, -7))}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              aria-label="上一周"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              id="btn-this-week"
              type="button"
              disabled={isCurrentWeek}
              onClick={() => onSelectWeekStart(thisWeekStart)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              本周
            </button>
            <button
              id="btn-next-week"
              type="button"
              onClick={() => onSelectWeekStart(addDays(weekStart, 7))}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              aria-label="下一周"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <MiniCalendarPicker
            id="btn-week-picker"
            mode="week"
            value={weekStart}
            triggerLabel={`第${iso.week}周 · 日历选周`}
            onChange={onSelectWeekStart}
            data={data}
            ariaLabel="打开月度日历按周跳转"
          />

          <button
            id="btn-generate-weekly-report"
            type="button"
            onClick={() => setReportModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-700"
          >
            <FileText className="h-3.5 w-3.5" />
            一键生成 Markdown 周报
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Weekly Goals */}
        <section className="space-y-4 lg:col-span-7">
          <form onSubmit={handleCreateGoal} className="surface-card rounded-xl p-4">
            <div className="flex items-center gap-2.5">
              <Target className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
              <input
                id="input-new-weekly-goal"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="设定一项本周核心目标，按 Enter 添加…"
                className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <button
                id="btn-add-weekly-goal"
                type="submit"
                disabled={!title.trim()}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
              >
                新建目标
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-xs">
              <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] p-0.5">
                <button
                  type="button"
                  onClick={() => setProgressMode('auto')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                    progressMode === 'auto'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  <Link2 className="h-3 w-3" />
                  按关联待办自动计算
                </button>
                <button
                  type="button"
                  onClick={() => setProgressMode('manual')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                    progressMode === 'manual'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  手动进度 / 里程碑
                </button>
              </div>

              <select
                aria-label="目标优先级"
                value={priority}
                onChange={(e) => setPriority(e.target.value as Priority)}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-secondary)]"
              >
                <option value="high">高优</option>
                <option value="medium">中优</option>
                <option value="low">低优</option>
              </select>

              {data.projects.length > 0 && (
                <select
                  aria-label="目标项目标签"
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-secondary)]"
                >
                  <option value="">无项目标签</option>
                  {data.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </form>

          {weekGoals.length === 0 ? (
            <div className="surface-card rounded-xl px-6 py-12 text-center text-xs text-[var(--text-muted)]">
              该周尚未设定核心目标。建议每周聚焦 2–4 个关键目标，并将每日待办或交付物关联过来。
            </div>
          ) : (
            <div className="space-y-3">
              {weekGoals.map((goal) => {
                const prog = computeGoalProgress(goal, data.todos)
                const proj = goal.projectId ? projectMap.get(goal.projectId) : undefined
                const linkedTodos = data.todos
                  .filter((t) => t.weeklyGoalId === goal.id)
                  .sort((a, b) => a.date.localeCompare(b.date))
                const expanded = expandedGoalId === goal.id
                const msDraft = milestoneDrafts[goal.id] || ''
                const tdDraft = todoDrafts[goal.id] || ''
                const attCount = (goal.attachmentIds || []).length

                return (
                  <article key={goal.id} className="surface-card overflow-hidden rounded-xl">
                    <div className="p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${PRIORITY_META[goal.priority].badge}`}
                            >
                              {PRIORITY_META[goal.priority].short}
                            </span>
                            {proj && (
                              <span
                                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${PROJECT_COLORS[proj.color].badge}`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[proj.color].dot}`}
                                />
                                {proj.name}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateGoal(goal.id, {
                                  progressMode: goal.progressMode === 'auto' ? 'manual' : 'auto',
                                })
                              }
                              title="切换进度计算模式"
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                              {goal.progressMode === 'auto' ? (
                                <>
                                  <Link2 className="h-2.5 w-2.5" />
                                  自动联动
                                </>
                              ) : (
                                <>
                                  <SlidersHorizontal className="h-2.5 w-2.5" />
                                  手动/里程碑
                                </>
                              )}
                            </button>
                            {attCount > 0 && (
                              <span className="inline-flex items-center gap-0.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                                <Paperclip className="h-2.5 w-2.5" />
                                {attCount}
                              </span>
                            )}
                          </div>

                          <h3 className="mt-2 text-sm font-semibold text-[var(--text-primary)]">
                            {goal.title}
                          </h3>
                          {goal.description && (
                            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                              {goal.description}
                            </p>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <span
                            className={`text-lg font-semibold tabular-nums ${
                              prog.percent >= 100
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {prog.percent}%
                          </span>
                          <button
                            type="button"
                            onClick={() => onDeleteGoal(goal.id)}
                            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                            aria-label="删除目标"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="mt-3">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              prog.percent >= 100
                                ? 'bg-emerald-500'
                                : proj
                                  ? PROJECT_COLORS[proj.color].bar
                                  : 'bg-blue-500'
                            }`}
                            style={{ width: `${prog.percent}%` }}
                          />
                        </div>
                        <div className="mt-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                          <span>{prog.label}</span>
                          <button
                            type="button"
                            onClick={() => setExpandedGoalId(expanded ? null : goal.id)}
                            className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            {expanded
                              ? '收起详情'
                              : `拆解、待办 (${linkedTodos.length}) 与附件 (${attCount})`}
                            {expanded ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      {goal.progressMode === 'manual' && goal.milestones.length === 0 && (
                        <div className="mt-3 flex items-center gap-3 rounded-lg bg-[var(--bg-subtle)]/70 px-3 py-2">
                          <span className="text-[11px] text-[var(--text-muted)]">手动进度</span>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={goal.manualProgress}
                            onChange={(e) =>
                              onUpdateGoal(goal.id, { manualProgress: Number(e.target.value) })
                            }
                            className="flex-1 accent-blue-600"
                            aria-label="调整手动目标进度"
                          />
                          <span className="w-9 text-right text-xs font-medium text-[var(--text-primary)] tabular-nums">
                            {goal.manualProgress}%
                          </span>
                        </div>
                      )}
                    </div>

                    {expanded && (
                      <div className="space-y-4 border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-4">
                        <input
                          type="text"
                          value={goal.description}
                          onChange={(e) => onUpdateGoal(goal.id, { description: e.target.value })}
                          placeholder="补充衡量标准或验收定义（可选）…"
                          className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                        />

                        {/* Milestones */}
                        <div className="space-y-2">
                          <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                            关键里程碑（勾选自动更新手动进度）
                          </div>
                          {goal.milestones.length > 0 && (
                            <ul className="space-y-1">
                              {goal.milestones.map((ms) => (
                                <li
                                  key={ms.id}
                                  className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                                >
                                  <button
                                    type="button"
                                    onClick={() => onToggleMilestone(goal.id, ms.id)}
                                    className="flex flex-1 items-center gap-2 text-left"
                                  >
                                    {ms.done ? (
                                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                                    ) : (
                                      <Circle className="h-3.5 w-3.5 shrink-0 text-[var(--border-strong)]" />
                                    )}
                                    <span
                                      className={
                                        ms.done
                                          ? 'text-[var(--text-muted)] line-through'
                                          : 'text-[var(--text-primary)]'
                                      }
                                    >
                                      {ms.title}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onDeleteMilestone(goal.id, ms.id)}
                                    className="text-[var(--text-muted)] hover:text-rose-500"
                                    aria-label="删除里程碑"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={msDraft}
                              onChange={(e) =>
                                setMilestoneDrafts((prev) => ({
                                  ...prev,
                                  [goal.id]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && msDraft.trim()) {
                                  e.preventDefault()
                                  onAddMilestone(goal.id, msDraft)
                                  setMilestoneDrafts((prev) => ({ ...prev, [goal.id]: '' }))
                                }
                              }}
                              placeholder="添加里程碑（如：完成评审文档）…"
                              className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={!msDraft.trim()}
                              onClick={() => {
                                onAddMilestone(goal.id, msDraft)
                                setMilestoneDrafts((prev) => ({ ...prev, [goal.id]: '' }))
                              }}
                              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Linked Daily Todos */}
                        <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
                          <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                            关联的每日待办（{linkedTodos.length}）
                          </div>
                          {linkedTodos.length > 0 && (
                            <ul className="space-y-1">
                              {linkedTodos.map((t) => (
                                <li
                                  key={t.id}
                                  className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                                >
                                  <button
                                    type="button"
                                    onClick={() => onToggleTodoDone(t.id)}
                                    className="flex flex-1 items-center gap-2 text-left"
                                  >
                                    {t.status === 'done' ? (
                                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                                    ) : (
                                      <Circle className="h-3.5 w-3.5 shrink-0 text-[var(--border-strong)]" />
                                    )}
                                    <span
                                      className={
                                        t.status === 'done'
                                          ? 'text-[var(--text-muted)] line-through'
                                          : 'text-[var(--text-primary)]'
                                      }
                                    >
                                      {t.title}
                                    </span>
                                  </button>
                                  <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                                    {formatShortMonthDay(t.date)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={tdDraft}
                              onChange={(e) =>
                                setTodoDrafts((prev) => ({ ...prev, [goal.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && tdDraft.trim()) {
                                  e.preventDefault()
                                  onAddLinkedTodo({
                                    date: isCurrentWeek ? today : weekStart,
                                    title: tdDraft,
                                    priority: goal.priority,
                                    projectId: goal.projectId,
                                    weeklyGoalId: goal.id,
                                  })
                                  setTodoDrafts((prev) => ({ ...prev, [goal.id]: '' }))
                                }
                              }}
                              placeholder={
                                isCurrentWeek
                                  ? '拆一条关联待办到今天，按 Enter 添加…'
                                  : `拆一条关联待办到 ${formatShortMonthDay(weekStart)}…`
                              }
                              className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={!tdDraft.trim()}
                              onClick={() => {
                                onAddLinkedTodo({
                                  date: isCurrentWeek ? today : weekStart,
                                  title: tdDraft,
                                  priority: goal.priority,
                                  projectId: goal.projectId,
                                  weeklyGoalId: goal.id,
                                })
                                setTodoDrafts((prev) => ({ ...prev, [goal.id]: '' }))
                              }}
                              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                            >
                              添加待办
                            </button>
                          </div>
                        </div>

                        {/* Goal Attachments */}
                        <div className="border-t border-[var(--border-hairline)] pt-3">
                          <AttachmentSection
                            label="目标交付物与资料"
                            attachedIds={goal.attachmentIds || []}
                            allAttachments={data.attachments}
                            onUploadFile={(file) =>
                              onUploadFile(file, {
                                date: isCurrentWeek ? today : weekStart,
                                projectId: goal.projectId,
                                attachToGoalId: goal.id,
                              })
                            }
                            onAddExternalLink={(name, url) =>
                              onAddExternalLink({
                                name,
                                url,
                                date: isCurrentWeek ? today : weekStart,
                                projectId: goal.projectId,
                                attachToGoalId: goal.id,
                              })
                            }
                            onLinkExisting={(attId) => onLinkAttachmentToGoal(goal.id, attId)}
                            onUnlink={(attId) => onUnlinkAttachmentFromGoal(goal.id, attId)}
                            onPreview={onPreviewAttachment}
                          />
                        </div>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </section>

        {/* Right: Structured Weekly Retrospective */}
        <aside className="lg:col-span-5">
          <div className="surface-card rounded-xl p-5">
            <div className="mb-4 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">本周结构化复盘</h2>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  支持 Markdown 与 <code>Ctrl+V</code> 粘贴截图，生成周报时自动并入。
                </p>
              </div>
              <div className="flex shrink-0 items-center rounded-lg bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setRetroPreview(false)}
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 ${
                    !retroPreview
                      ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  <PenLine className="h-3 w-3" />
                  编辑
                </button>
                <button
                  type="button"
                  onClick={() => setRetroPreview(true)}
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 ${
                    retroPreview
                      ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  <Eye className="h-3 w-3" />
                  预览
                </button>
              </div>
            </div>

            {retroUploadError && (
              <div
                role="alert"
                className="mb-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300"
              >
                {retroUploadError}
              </div>
            )}

            {retroPreview ? (
              <div className="space-y-4">
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3.5">
                  <div className="mb-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                    本周亮点与成果
                  </div>
                  <MarkdownView
                    content={retro.highlights}
                    attachments={data.attachments}
                    resolveBlob={onResolveBlob}
                    onPreviewAttachment={onPreviewAttachment}
                    emptyText="尚未填写"
                  />
                </div>
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3.5">
                  <div className="mb-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                    遇到卡点与反思
                  </div>
                  <MarkdownView
                    content={retro.blockers}
                    attachments={data.attachments}
                    resolveBlob={onResolveBlob}
                    onPreviewAttachment={onPreviewAttachment}
                    emptyText="尚未填写"
                  />
                </div>
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3.5">
                  <div className="mb-1.5 text-xs font-semibold text-blue-700 dark:text-blue-400">
                    下周核心重点
                  </div>
                  <MarkdownView
                    content={retro.nextWeekFocus}
                    attachments={data.attachments}
                    resolveBlob={onResolveBlob}
                    onPreviewAttachment={onPreviewAttachment}
                    emptyText="尚未填写"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="retro-highlights"
                    className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    本周亮点与成果
                  </label>
                  <textarea
                    id="retro-highlights"
                    rows={4}
                    value={retro.highlights}
                    onChange={(e) => onSaveRetro(weekStart, { highlights: e.target.value })}
                    onPaste={(e) => void handleRetroPaste('highlights', e)}
                    placeholder="- 本周最有价值的输出是什么？&#10;- 哪些进展超出了预期？（可直接 Ctrl+V 贴图）"
                    className="w-full resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="retro-blockers"
                    className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    遇到卡点与反思
                  </label>
                  <textarea
                    id="retro-blockers"
                    rows={3}
                    value={retro.blockers}
                    onChange={(e) => onSaveRetro(weekStart, { blockers: e.target.value })}
                    onPaste={(e) => void handleRetroPaste('blockers', e)}
                    placeholder="- 哪些事项耗时过长或被打断？下周如何规避？"
                    className="w-full resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="retro-next"
                    className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    下周核心重点
                  </label>
                  <textarea
                    id="retro-next"
                    rows={3}
                    value={retro.nextWeekFocus}
                    onChange={(e) => onSaveRetro(weekStart, { nextWeekFocus: e.target.value })}
                    onPaste={(e) => void handleRetroPaste('nextWeekFocus', e)}
                    placeholder="- 下周最需要优先推进的 2–3 件事"
                    className="w-full resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Markdown Weekly Report Modal */}
      {reportModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
          onClick={() => setReportModalOpen(false)}
        >
          <div
            id="weekly-report-modal"
            className="surface-card flex max-h-[88vh] w-full max-w-2xl flex-col rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-6 py-4">
              <div>
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  Markdown 周报已生成
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  自动汇总本周工作日完成率、目标进度、已完成事项与复盘内容（私密附件自动转为纯文字说明）。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReportModalOpen(false)}
                className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                aria-label="关闭周报窗口"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-6 py-2.5">
              <div className="flex items-center rounded-lg bg-[var(--bg-subtle)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setReportPreviewMode('raw')}
                  className={`rounded-md px-2.5 py-1 ${
                    reportPreviewMode === 'raw'
                      ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  Markdown 原文
                </button>
                <button
                  type="button"
                  onClick={() => setReportPreviewMode('preview')}
                  className={`rounded-md px-2.5 py-1 ${
                    reportPreviewMode === 'preview'
                      ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  渲染预览
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadReport}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  下载 .md
                </button>
                <button
                  id="btn-copy-weekly-report"
                  type="button"
                  onClick={() => void handleCopyReport()}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white transition-colors ${
                    copiedReport ? 'bg-emerald-600' : 'bg-blue-600 hover:bg-blue-700'
                  }`}
                >
                  {copiedReport ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedReport ? '已复制到剪贴板' : '复制 Markdown'}
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-6">
              {reportPreviewMode === 'raw' ? (
                <pre className="whitespace-pre-wrap rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/60 p-4 font-mono text-xs leading-relaxed text-[var(--text-primary)]">
                  {markdownReport}
                </pre>
              ) : (
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/30 p-5">
                  <MarkdownView content={markdownReport} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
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
  ImagePlus,
  Link2,
  Loader2,
  Paperclip,
  PenLine,
  Pencil,
  Plus,
  SlidersHorizontal,
  Sparkles,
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
  getWeekdayLabel,
  getWorkdaysOfWeek,
} from '../utils/dates'
import { triggerBlobDownload } from '../utils/fileHelpers'
import { AttachmentSection } from './AttachmentSection'
import { MarkdownView } from './MarkdownView'
import { MiniCalendarPicker } from './MiniCalendarPicker'

type RetroField = 'highlights' | 'blockers' | 'nextWeekFocus'

function parseFocusLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((raw) =>
      raw
        .trim()
        .replace(/^(?:[-*•·‣◦]\s+(?:\[[ xX]?\]\s+)?|\d+[.)、]\s*)/, '')
        .trim(),
    )
    .filter((line) => line.length > 0 && !/^!?\[[^\]]*\]\(wb-file:\/\/[^)]+\)$/.test(line))
}

interface WeeklyViewProps {
  data: WorkbenchData
  today?: string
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
  onUpdateMilestone?: (goalId: string, milestoneId: string, title: string) => void
  onToggleMilestone: (goalId: string, milestoneId: string) => void
  onDeleteMilestone: (goalId: string, milestoneId: string) => void
  onRolloverGoalToNextWeek?: (goalId: string) => string | null
  onAddLinkedTodo: (input: {
    date: string
    title: string
    priority: Priority
    projectId?: string
    weeklyGoalId?: string
  }) => void
  onToggleTodoDone: (todoId: string) => void
  onJumpToDate?: (dateStr: string) => void
  onSaveRetro: (
    weekStart: string,
    patch: Partial<{ highlights: string; blockers: string; nextWeekFocus: string }>,
  ) => void
  onUpdateRetroField?: (
    weekStart: string,
    field: RetroField,
    updater: (prevVal: string) => string,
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
  onRetryUpload?: (attachmentId: string) => Promise<{ ok: boolean; error?: string }>
}

export const WeeklyView: React.FC<WeeklyViewProps> = ({
  data,
  today: todayProp,
  weekStart,
  onSelectWeekStart,
  onAddGoal,
  onUpdateGoal,
  onDeleteGoal,
  onAddMilestone,
  onUpdateMilestone,
  onToggleMilestone,
  onDeleteMilestone,
  onRolloverGoalToNextWeek,
  onAddLinkedTodo,
  onToggleTodoDone,
  onJumpToDate,
  onSaveRetro,
  onUpdateRetroField,
  onUploadFile,
  onAddExternalLink,
  onLinkAttachmentToGoal,
  onUnlinkAttachmentFromGoal,
  onPreviewAttachment,
  onResolveBlob,
  onRetryUpload,
}) => {
  const today = todayProp || getTodayStr()
  const thisWeekStart = getWeekStart(today)
  const isCurrentWeek = weekStart === thisWeekStart
  const iso = getISOWeekNumber(weekStart)

  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState<Priority>('high')
  const [projectId, setProjectId] = useState('')
  const [progressMode, setProgressMode] = useState<GoalProgressMode>('auto')

  const [expandedGoalId, setExpandedGoalId] = useState<string | null>(null)
  const [confirmDeleteGoalId, setConfirmDeleteGoalId] = useState<string | null>(null)
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null)
  const [editGoalTitle, setEditGoalTitle] = useState('')
  const [editGoalPriority, setEditGoalPriority] = useState<Priority>('high')
  const [editGoalProjectId, setEditGoalProjectId] = useState('')

  const [editingMilestone, setEditingMilestone] = useState<{
    goalId: string
    milestoneId: string
    draft: string
  } | null>(null)
  const cancelMilestoneEditRef = useRef(false)

  const [prevFocusCollapsed, setPrevFocusCollapsed] = useState(false)

  const [milestoneDrafts, setMilestoneDrafts] = useState<Record<string, string>>({})
  const [todoDrafts, setTodoDrafts] = useState<Record<string, string>>({})
  const [todoTargetDates, setTodoTargetDates] = useState<Record<string, string>>({})

  const [retroPreview, setRetroPreview] = useState(false)
  const [retroUploading, setRetroUploading] = useState(false)
  const [retroUploadError, setRetroUploadError] = useState<string | null>(null)
  const retroUploadingRef = useRef(false)
  const retroFileInputRef = useRef<HTMLInputElement>(null)
  const retroUploadTargetFieldRef = useRef<RetroField>('highlights')
  const highlightsTextareaRef = useRef<HTMLTextAreaElement>(null)
  const blockersTextareaRef = useRef<HTMLTextAreaElement>(null)
  const nextWeekFocusTextareaRef = useRef<HTMLTextAreaElement>(null)
  const retroSelectionRef = useRef<
    Partial<Record<RetroField, { start: number; end: number; weekStart: string }>>
  >({})
  const weekStartRef = useRef(weekStart)
  const retroPreviewRef = useRef(retroPreview)

  const [reportModalOpen, setReportModalOpen] = useState(false)
  const [reportPreviewMode, setReportPreviewMode] = useState<'raw' | 'preview'>('raw')
  const [copiedWeek, setCopiedWeek] = useState<string | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  const copiedReport = copiedWeek === weekStart

  const clearCopyTimer = () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }

  const closeReportModal = () => {
    clearCopyTimer()
    setCopiedWeek(null)
    setCopyError(null)
    setReportModalOpen(false)
  }

  const projectMap = useMemo(
    () => new Map(data.projects.map((p) => [p.id, p])),
    [data.projects],
  )

  const activeProjects = useMemo(
    () => data.projects.filter((p) => !p.archived),
    [data.projects],
  )

  // Derive valid projectId so deleted or archived projects never leave a dangling projectId on new goals
  const effectiveProjectId =
    projectId && activeProjects.some((p) => p.id === projectId) ? projectId : ''

  const weekGoals = useMemo(
    () => data.weeklyGoals.filter((g) => g.weekStart === weekStart),
    [data.weeklyGoals, weekStart],
  )

  const weekGoalTitleSet = useMemo(
    () => new Set(weekGoals.map((g) => g.title.trim())),
    [weekGoals],
  )

  const prevWeekStart = useMemo(() => addDays(weekStart, -7), [weekStart])
  const prevFocus = data.weeklyRetros[prevWeekStart]?.nextWeekFocus?.trim() || ''
  const prevFocusLines = useMemo(() => parseFocusLines(prevFocus), [prevFocus])

  const weekDayOptions = useMemo(() => {
    const workdays = getWorkdaysOfWeek(weekStart)
    const options = workdays.map((dateStr) => ({
      dateStr,
      label: `${getWeekdayLabel(dateStr)} ${formatShortMonthDay(dateStr)}${
        dateStr === today ? '（今天）' : ''
      }`,
    }))
    if (isCurrentWeek && !workdays.includes(today)) {
      options.push({
        dateStr: today,
        label: `${getWeekdayLabel(today)} ${formatShortMonthDay(today)}（今天）`,
      })
    }
    return options
  }, [weekStart, today, isCurrentWeek])

  const defaultTodoDate =
    isCurrentWeek && weekDayOptions.some((o) => o.dateStr === today) ? today : weekStart

  const wdStats = useMemo(
    () => computeWeekWorkdayStats(data.todos, weekStart),
    [data.todos, weekStart],
  )
  const goalStats = useMemo(
    () => computeWeekGoalStats(data.weeklyGoals, data.todos, weekStart),
    [data.weeklyGoals, data.todos, weekStart],
  )

  const retro = useMemo(
    () =>
      data.weeklyRetros[weekStart] || {
        weekStart,
        highlights: '',
        blockers: '',
        nextWeekFocus: '',
        updatedAt: '',
      },
    [data.weeklyRetros, weekStart],
  )
  const retroRef = useRef(retro)
  useEffect(() => {
    retroRef.current = retro
    weekStartRef.current = weekStart
    retroPreviewRef.current = retroPreview
  }, [retro, weekStart, retroPreview])

  const markdownReport = useMemo(
    () => (reportModalOpen ? generateWeeklyMarkdownReport(data, weekStart) : ''),
    [reportModalOpen, data, weekStart],
  )

  // Close report modal on Escape
  useEffect(() => {
    if (!reportModalOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeReportModal()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [reportModalOpen])

  // Clean up clipboard feedback timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  const getRetroTextarea = (field: RetroField): HTMLTextAreaElement | null => {
    if (field === 'highlights') return highlightsTextareaRef.current
    if (field === 'blockers') return blockersTextareaRef.current
    return nextWeekFocusTextareaRef.current
  }

  const recordRetroSelection = (
    field: RetroField,
    el: HTMLTextAreaElement,
  ) => {
    retroSelectionRef.current[field] = {
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.value.length,
      weekStart,
    }
  }

  const insertAttachmentsIntoRetro = async (
    field: RetroField,
    files: File[],
    explicitSelection?: { start: number; end: number },
  ) => {
    if (files.length === 0) return
    if (retroUploadingRef.current) {
      setRetroUploadError('正在上传上一批复盘附件，请稍候完成后再粘贴或插入。')
      return
    }

    retroUploadingRef.current = true
    setRetroUploading(true)
    setRetroUploadError(null)
    const targetWeekStart = weekStart
    const uploadDate = isCurrentWeek ? today : weekStart
    const snippets: string[] = []
    const errors: string[] = []

    try {
      for (const file of files) {
        try {
          const named =
            file.name && file.name !== 'image.png'
              ? file
              : new File(
                  [file],
                  `复盘截图-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`,
                  { type: file.type || 'image/png' },
                )
          const att = await onUploadFile(named, { date: uploadDate })
          snippets.push(
            att.category === 'image'
              ? `![${att.name}](wb-file://${att.id})`
              : `[${att.name}](wb-file://${att.id})`,
          )
        } catch (err) {
          errors.push(err instanceof Error ? err.message : `${file.name || '剪贴板文件'} 上传失败`)
        }
      }

      if (snippets.length > 0) {
        const insertion = snippets.join('\n')
        const applyInsertion = (prevVal: string): string => {
          const el = getRetroTextarea(field)
          const isSameContext =
            !retroPreviewRef.current && weekStartRef.current === targetWeekStart

          let rawStart: number | null = null
          let rawEnd: number | null = null

          if (isSameContext) {
            if (el && document.activeElement === el) {
              rawStart = el.selectionStart ?? prevVal.length
              rawEnd = el.selectionEnd ?? prevVal.length
            } else if (explicitSelection) {
              rawStart = explicitSelection.start
              rawEnd = explicitSelection.end
            } else {
              const saved = retroSelectionRef.current[field]
              if (saved && saved.weekStart === targetWeekStart) {
                rawStart = saved.start
                rawEnd = saved.end
              }
            }
          }

          if (rawStart !== null && rawEnd !== null) {
            const start = Math.max(0, Math.min(prevVal.length, rawStart))
            const end = Math.max(start, Math.min(prevVal.length, rawEnd))
            const before = prevVal.slice(0, start)
            const after = prevVal.slice(end)
            const prefix = before.length > 0 && !before.endsWith('\n') ? '\n' : ''
            const suffix = after.length > 0 && !after.startsWith('\n') ? '\n' : ''
            const nextVal = `${before}${prefix}${insertion}${suffix}${after}`
            const nextCursor = before.length + prefix.length + insertion.length
            retroSelectionRef.current[field] = {
              start: nextCursor,
              end: nextCursor,
              weekStart: targetWeekStart,
            }
            return nextVal
          }

          return prevVal.trim() ? `${prevVal.trimEnd()}\n${insertion}` : insertion
        }

        if (onUpdateRetroField) {
          onUpdateRetroField(targetWeekStart, field, applyInsertion)
        } else {
          onSaveRetro(targetWeekStart, { [field]: applyInsertion(retroRef.current[field]) })
        }
      }

      if (errors.length > 0) {
        setRetroUploadError(errors.join('；'))
      }
    } finally {
      retroUploadingRef.current = false
      setRetroUploading(false)
    }
  }

  const handleRetroPaste = (
    field: RetroField,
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
    const start = e.currentTarget.selectionStart ?? e.currentTarget.value.length
    const end = e.currentTarget.selectionEnd ?? e.currentTarget.value.length
    retroSelectionRef.current[field] = { start, end, weekStart }
    void insertAttachmentsIntoRetro(field, files, { start, end })
  }

  const triggerRetroFileUpload = (field: RetroField) => {
    retroUploadTargetFieldRef.current = field
    retroFileInputRef.current?.click()
  }

  const startEditGoal = (goal: WeeklyGoal) => {
    setConfirmDeleteGoalId(null)
    setEditingGoalId(goal.id)
    setEditGoalTitle(goal.title)
    setEditGoalPriority(goal.priority)
    setEditGoalProjectId(goal.projectId || '')
  }

  const cancelEditGoal = () => {
    setEditingGoalId(null)
  }

  const saveEditGoal = (goal: WeeklyGoal) => {
    const clean = editGoalTitle.trim()
    if (!clean) return
    const validProjectId =
      editGoalProjectId && projectMap.has(editGoalProjectId) ? editGoalProjectId : undefined
    onUpdateGoal(goal.id, {
      title: clean,
      priority: editGoalPriority,
      projectId: validProjectId,
    })
    setEditingGoalId(null)
  }

  const startEditMilestone = (goalId: string, milestoneId: string, currentTitle: string) => {
    if (!onUpdateMilestone) return
    cancelMilestoneEditRef.current = false
    setEditingMilestone({ goalId, milestoneId, draft: currentTitle })
  }

  const commitMilestoneEdit = (goalId: string, milestoneId: string, originalTitle: string) => {
    if (cancelMilestoneEditRef.current) {
      cancelMilestoneEditRef.current = false
      setEditingMilestone(null)
      return
    }
    const current = editingMilestone
    if (!current || current.goalId !== goalId || current.milestoneId !== milestoneId) return
    const clean = current.draft.trim()
    setEditingMilestone(null)
    if (clean && clean !== originalTitle) {
      onUpdateMilestone?.(goalId, milestoneId, clean)
    }
  }

  const handleConvertFocusLineToGoal = (line: string) => {
    const clean = line.trim()
    if (!clean || weekGoalTitleSet.has(clean)) return
    onAddGoal({
      weekStart,
      title: clean,
      priority: 'high',
      progressMode: 'auto',
    })
  }

  const handleConvertAllFocusLinesToGoals = () => {
    const targets = prevFocusLines.length > 0 ? prevFocusLines : prevFocus ? [prevFocus] : []
    for (const line of targets) {
      const clean = line.trim()
      if (clean && !weekGoalTitleSet.has(clean)) {
        onAddGoal({
          weekStart,
          title: clean,
          priority: 'high',
          progressMode: 'auto',
        })
      }
    }
  }

  const handleCreateGoal = (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    onAddGoal({
      weekStart,
      title,
      priority,
      projectId: effectiveProjectId || undefined,
      progressMode,
    })
    setTitle('')
  }

  const handleCopyReport = async () => {
    setCopyError(null)
    try {
      await navigator.clipboard.writeText(markdownReport)
      setCopiedWeek(weekStart)
      clearCopyTimer()
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedWeek(null)
        copyTimerRef.current = null
      }, 2000)
    } catch {
      setCopyError('复制失败（浏览器拒绝了剪贴板权限），请手动复制下方内容或点击「下载 .md」。')
    }
  }

  const handleDownloadReport = () => {
    const blob = new Blob([markdownReport], { type: 'text/markdown;charset=utf-8' })
    triggerBlobDownload(blob, `weekly-report-${iso.year}-W${String(iso.week).padStart(2, '0')}.md`)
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
            today={today}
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

              {activeProjects.length > 0 && (
                <select
                  aria-label="目标项目标签"
                  value={effectiveProjectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-secondary)]"
                >
                  <option value="">无项目标签</option>
                  {activeProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </form>

          {/* Previous Week's nextWeekFocus Reminder Card */}
          {prevFocus && (
            <div className="surface-card rounded-xl border border-blue-500/20 bg-blue-500/[0.03] px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setPrevFocusCollapsed((v) => !v)}
                  className="flex min-w-0 items-center gap-1.5 text-left"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    上周复盘 · 本周核心重点
                  </span>
                  <span className="hidden text-[11px] text-[var(--text-muted)] sm:inline">
                    （{formatWeekRange(prevWeekStart)}）
                  </span>
                  {prevFocusCollapsed ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  ) : (
                    <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  )}
                </button>

                {prevFocusLines.length === 1 ? (
                  <button
                    type="button"
                    disabled={weekGoalTitleSet.has(prevFocusLines[0])}
                    onClick={() => handleConvertFocusLineToGoal(prevFocusLines[0])}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 text-[11px] font-medium text-blue-700 transition-colors hover:bg-blue-500/20 disabled:opacity-50 dark:text-blue-300"
                  >
                    <Plus className="h-3 w-3" />
                    {weekGoalTitleSet.has(prevFocusLines[0]) ? '已转为本周目标' : '一键转为本周目标'}
                  </button>
                ) : prevFocusLines.length > 1 ? (
                  <button
                    type="button"
                    disabled={prevFocusLines.every((line) => weekGoalTitleSet.has(line))}
                    onClick={handleConvertAllFocusLinesToGoals}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 text-[11px] font-medium text-blue-700 transition-colors hover:bg-blue-500/20 disabled:opacity-50 dark:text-blue-300"
                  >
                    <Plus className="h-3 w-3" />
                    {prevFocusLines.every((line) => weekGoalTitleSet.has(line))
                      ? '已全部转为目标'
                      : '一键转为本周目标'}
                  </button>
                ) : null}
              </div>

              {!prevFocusCollapsed && (
                <div className="mt-2.5 border-t border-blue-500/15 pt-2.5">
                  {prevFocusLines.length > 1 ? (
                    <ul className="space-y-1.5">
                      {prevFocusLines.map((line, idx) => {
                        const alreadyAdded = weekGoalTitleSet.has(line)
                        return (
                          <li
                            key={`${idx}-${line}`}
                            className="flex items-start justify-between gap-2 rounded-lg bg-[var(--bg-surface)]/80 px-2.5 py-1.5 text-xs"
                          >
                            <span className="leading-relaxed text-[var(--text-secondary)]">
                              {line}
                            </span>
                            <button
                              type="button"
                              disabled={alreadyAdded}
                              onClick={() => handleConvertFocusLineToGoal(line)}
                              className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                alreadyAdded
                                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                  : 'border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-blue-700 hover:border-blue-500/40 hover:bg-blue-500/10 dark:text-blue-300'
                              }`}
                            >
                              {alreadyAdded ? '已添加' : '+ 转为目标'}
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  ) : (
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-secondary)]">
                      {prevFocus}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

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
                  .sort((a, b) => {
                    if (!a.date && !b.date) return a.order - b.order
                    if (!a.date) return 1
                    if (!b.date) return -1
                    return a.date.localeCompare(b.date)
                  })
                const expanded = expandedGoalId === goal.id
                const confirmingDelete = confirmDeleteGoalId === goal.id
                const isEditingGoal = editingGoalId === goal.id
                const msDraft = milestoneDrafts[goal.id] || ''
                const tdDraft = todoDrafts[goal.id] || ''
                const rawTargetDate = todoTargetDates[goal.id]
                const targetTodoDate =
                  rawTargetDate && weekDayOptions.some((o) => o.dateStr === rawTargetDate)
                    ? rawTargetDate
                    : defaultTodoDate
                const attCount = (goal.attachmentIds || []).length
                const archivedAssignedProject =
                  proj && proj.archived ? proj : undefined

                return (
                  <article key={goal.id} className="surface-card overflow-hidden rounded-xl">
                    <div className="p-4">
                      {isEditingGoal ? (
                        <div
                          className="space-y-3 rounded-lg border border-blue-500/30 bg-[var(--bg-subtle)]/50 p-3"
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              cancelEditGoal()
                            }
                          }}
                        >
                          <input
                            type="text"
                            autoFocus
                            aria-label="编辑周目标标题"
                            value={editGoalTitle}
                            onChange={(e) => setEditGoalTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return
                              if (e.key === 'Enter' && editGoalTitle.trim()) {
                                e.preventDefault()
                                saveEditGoal(goal)
                              } else if (e.key === 'Escape') {
                                e.preventDefault()
                                cancelEditGoal()
                              }
                            }}
                            placeholder="输入周目标标题…"
                            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-sm font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                          />
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <select
                                aria-label="编辑目标优先级"
                                value={editGoalPriority}
                                onChange={(e) => setEditGoalPriority(e.target.value as Priority)}
                                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-secondary)]"
                              >
                                <option value="high">高优</option>
                                <option value="medium">中优</option>
                                <option value="low">低优</option>
                              </select>
                              {(activeProjects.length > 0 || archivedAssignedProject) && (
                                <select
                                  aria-label="编辑目标项目标签"
                                  value={editGoalProjectId}
                                  onChange={(e) => setEditGoalProjectId(e.target.value)}
                                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-secondary)]"
                                >
                                  <option value="">无项目标签</option>
                                  {activeProjects.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name}
                                    </option>
                                  ))}
                                  {archivedAssignedProject && (
                                    <option
                                      key={archivedAssignedProject.id}
                                      value={archivedAssignedProject.id}
                                    >
                                      {archivedAssignedProject.name}（已归档）
                                    </option>
                                  )}
                                </select>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={!editGoalTitle.trim()}
                                onClick={() => saveEditGoal(goal)}
                                className="rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
                              >
                                保存
                              </button>
                              <button
                                type="button"
                                onClick={cancelEditGoal}
                                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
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
                                  title={proj.archived ? '该项目已归档' : undefined}
                                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${PROJECT_COLORS[proj.color].badge} ${
                                    proj.archived ? 'opacity-75' : ''
                                  }`}
                                >
                                  <span
                                    className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[proj.color].dot}`}
                                  />
                                  {proj.name}
                                  {proj.archived ? '（已归档）' : ''}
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

                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              className={`mr-0.5 text-lg font-semibold tabular-nums ${
                                prog.percent >= 100
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {prog.percent}%
                            </span>
                            <button
                              type="button"
                              onClick={() => startEditGoal(goal)}
                              title="编辑目标标题、优先级与项目"
                              className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              aria-label="编辑目标"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            {!confirmingDelete ? (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteGoalId(goal.id)}
                                className="rounded-md p-1 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                                aria-label="删除目标"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            ) : (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteGoalId(null)
                                    onDeleteGoal(goal.id)
                                  }}
                                  className="rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-rose-700"
                                >
                                  删除
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteGoalId(null)}
                                  className="rounded-md border border-[var(--border-hairline)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                >
                                  取消
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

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
                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                          <span>{prog.label}</span>
                          <div className="flex items-center gap-2.5">
                            {prog.percent < 100 && onRolloverGoalToNextWeek && (
                              <button
                                type="button"
                                onClick={() => onRolloverGoalToNextWeek(goal.id)}
                                title="将未完成目标及剩余里程碑顺延到下周"
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-blue-500/35 hover:bg-blue-500/10 hover:text-blue-700 dark:hover:text-blue-300"
                              >
                                顺延到下周
                                <ArrowRight className="h-3 w-3" />
                              </button>
                            )}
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
                              {goal.milestones.map((ms) => {
                                const isEditingMs =
                                  editingMilestone?.goalId === goal.id &&
                                  editingMilestone?.milestoneId === ms.id
                                return (
                                  <li
                                    key={ms.id}
                                    className="group flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => onToggleMilestone(goal.id, ms.id)}
                                      aria-label={ms.done ? '取消完成里程碑' : '完成里程碑'}
                                      className="shrink-0 p-0.5"
                                    >
                                      {ms.done ? (
                                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                                      ) : (
                                        <Circle className="h-3.5 w-3.5 text-[var(--border-strong)] hover:text-blue-500" />
                                      )}
                                    </button>
                                    {isEditingMs ? (
                                      <input
                                        type="text"
                                        autoFocus
                                        aria-label="编辑里程碑名称"
                                        value={editingMilestone.draft}
                                        onChange={(e) =>
                                          setEditingMilestone((prev) =>
                                            prev ? { ...prev, draft: e.target.value } : null,
                                          )
                                        }
                                        onBlur={() =>
                                          commitMilestoneEdit(goal.id, ms.id, ms.title)
                                        }
                                        onKeyDown={(e) => {
                                          if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                          if (e.key === 'Enter') {
                                            e.preventDefault()
                                            e.currentTarget.blur()
                                          } else if (e.key === 'Escape') {
                                            e.preventDefault()
                                            cancelMilestoneEditRef.current = true
                                            e.currentTarget.blur()
                                          }
                                        }}
                                        className="min-w-0 flex-1 rounded border border-blue-500 bg-[var(--bg-surface)] px-1.5 py-0.5 text-xs text-[var(--text-primary)] focus:outline-none"
                                      />
                                    ) : (
                                      <span
                                        onDoubleClick={() =>
                                          startEditMilestone(goal.id, ms.id, ms.title)
                                        }
                                        title={onUpdateMilestone ? '双击编辑里程碑' : undefined}
                                        className={`min-w-0 flex-1 ${
                                          ms.done
                                            ? 'text-[var(--text-muted)] line-through'
                                            : 'text-[var(--text-primary)]'
                                        }`}
                                      >
                                        {ms.title}
                                      </span>
                                    )}
                                    <div className="flex shrink-0 items-center gap-1">
                                      {onUpdateMilestone && !isEditingMs && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            startEditMilestone(goal.id, ms.id, ms.title)
                                          }
                                          className="rounded p-0.5 text-[var(--text-muted)] transition-opacity hover:text-[var(--text-primary)] [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus:opacity-100"
                                          aria-label="编辑里程碑"
                                        >
                                          <Pencil className="h-3 w-3" />
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => onDeleteMilestone(goal.id, ms.id)}
                                        className="rounded p-0.5 text-[var(--text-muted)] hover:text-rose-500"
                                        aria-label="删除里程碑"
                                      >
                                        <X className="h-3 w-3" />
                                      </button>
                                    </div>
                                  </li>
                                )
                              })}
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
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return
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
                          {goal.progressMode === 'auto' && goal.milestones.length === 0 && (
                            <p className="text-[11px] text-[var(--text-muted)]">
                              添加里程碑将自动切为「手动/里程碑进度」模式
                            </p>
                          )}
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
                                  {t.date ? (
                                    <button
                                      type="button"
                                      onClick={() => onJumpToDate?.(t.date)}
                                      title="跳转到该日查看"
                                      className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] tabular-nums transition-colors hover:bg-blue-500/10 hover:text-blue-600 hover:underline dark:hover:text-blue-400"
                                    >
                                      {formatShortMonthDay(t.date)}
                                    </button>
                                  ) : (
                                    <span className="shrink-0 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                                      收集箱
                                    </span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                          <div className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
                            <select
                              aria-label="选择关联待办日期"
                              value={targetTodoDate}
                              onChange={(e) =>
                                setTodoTargetDates((prev) => ({
                                  ...prev,
                                  [goal.id]: e.target.value,
                                }))
                              }
                              className="shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-secondary)] tabular-nums focus:border-blue-500 focus:outline-none"
                            >
                              {weekDayOptions.map((opt) => (
                                <option key={opt.dateStr} value={opt.dateStr}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={tdDraft}
                              onChange={(e) =>
                                setTodoDrafts((prev) => ({ ...prev, [goal.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                if (e.key === 'Enter' && tdDraft.trim()) {
                                  e.preventDefault()
                                  onAddLinkedTodo({
                                    date: targetTodoDate,
                                    title: tdDraft,
                                    priority: goal.priority,
                                    projectId: goal.projectId,
                                    weeklyGoalId: goal.id,
                                  })
                                  setTodoDrafts((prev) => ({ ...prev, [goal.id]: '' }))
                                }
                              }}
                              placeholder={
                                targetTodoDate === today
                                  ? '拆一条关联待办到今天，按 Enter 添加…'
                                  : `拆一条关联待办到 ${formatShortMonthDay(targetTodoDate)}，按 Enter 添加…`
                              }
                              className="min-w-0 flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={!tdDraft.trim()}
                              onClick={() => {
                                onAddLinkedTodo({
                                  date: targetTodoDate,
                                  title: tdDraft,
                                  priority: goal.priority,
                                  projectId: goal.projectId,
                                  weeklyGoalId: goal.id,
                                })
                                setTodoDrafts((prev) => ({ ...prev, [goal.id]: '' }))
                              }}
                              className="shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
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
                            onRetryUpload={onRetryUpload}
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
            <input
              ref={retroFileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) {
                  void insertAttachmentsIntoRetro(
                    retroUploadTargetFieldRef.current,
                    Array.from(e.target.files),
                  )
                }
                e.target.value = ''
              }}
            />

            <div className="mb-4 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">本周结构化复盘</h2>
                  {retroUploading && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-blue-500/25 bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      上传中…
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  支持 Markdown、插入附件与 <code>Ctrl+V</code> 粘贴截图，生成周报时自动并入。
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
                className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-700 dark:text-amber-300"
              >
                <span>{retroUploadError}</span>
                <button
                  type="button"
                  onClick={() => setRetroUploadError(null)}
                  aria-label="关闭上传错误提示"
                  className="rounded p-0.5 hover:bg-amber-500/15"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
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
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="retro-highlights"
                      className="text-xs font-medium text-[var(--text-secondary)]"
                    >
                      本周亮点与成果
                    </label>
                    <button
                      type="button"
                      disabled={retroUploading}
                      onClick={() => triggerRetroFileUpload('highlights')}
                      title="上传并插入图片或文档到当前光标位置"
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <ImagePlus className="h-3 w-3" />
                      插入附件
                    </button>
                  </div>
                  <textarea
                    ref={highlightsTextareaRef}
                    id="retro-highlights"
                    rows={4}
                    value={retro.highlights}
                    onChange={(e) => {
                      onSaveRetro(weekStart, { highlights: e.target.value })
                      recordRetroSelection('highlights', e.currentTarget)
                    }}
                    onSelect={(e) => recordRetroSelection('highlights', e.currentTarget)}
                    onClick={(e) => recordRetroSelection('highlights', e.currentTarget)}
                    onKeyUp={(e) => recordRetroSelection('highlights', e.currentTarget)}
                    onBlur={(e) => recordRetroSelection('highlights', e.currentTarget)}
                    onPaste={(e) => handleRetroPaste('highlights', e)}
                    placeholder="- 本周最有价值的输出是什么？&#10;- 哪些进展超出了预期？（可直接 Ctrl+V 贴图）"
                    className="w-full resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="retro-blockers"
                      className="text-xs font-medium text-[var(--text-secondary)]"
                    >
                      遇到卡点与反思
                    </label>
                    <button
                      type="button"
                      disabled={retroUploading}
                      onClick={() => triggerRetroFileUpload('blockers')}
                      title="上传并插入图片或文档到当前光标位置"
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <ImagePlus className="h-3 w-3" />
                      插入附件
                    </button>
                  </div>
                  <textarea
                    ref={blockersTextareaRef}
                    id="retro-blockers"
                    rows={3}
                    value={retro.blockers}
                    onChange={(e) => {
                      onSaveRetro(weekStart, { blockers: e.target.value })
                      recordRetroSelection('blockers', e.currentTarget)
                    }}
                    onSelect={(e) => recordRetroSelection('blockers', e.currentTarget)}
                    onClick={(e) => recordRetroSelection('blockers', e.currentTarget)}
                    onKeyUp={(e) => recordRetroSelection('blockers', e.currentTarget)}
                    onBlur={(e) => recordRetroSelection('blockers', e.currentTarget)}
                    onPaste={(e) => handleRetroPaste('blockers', e)}
                    placeholder="- 哪些事项耗时过长或被打断？下周如何规避？"
                    className="w-full resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="retro-next"
                      className="text-xs font-medium text-[var(--text-secondary)]"
                    >
                      下周核心重点
                    </label>
                    <button
                      type="button"
                      disabled={retroUploading}
                      onClick={() => triggerRetroFileUpload('nextWeekFocus')}
                      title="上传并插入图片或文档到当前光标位置"
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <ImagePlus className="h-3 w-3" />
                      插入附件
                    </button>
                  </div>
                  <textarea
                    ref={nextWeekFocusTextareaRef}
                    id="retro-next"
                    rows={3}
                    value={retro.nextWeekFocus}
                    onChange={(e) => {
                      onSaveRetro(weekStart, { nextWeekFocus: e.target.value })
                      recordRetroSelection('nextWeekFocus', e.currentTarget)
                    }}
                    onSelect={(e) => recordRetroSelection('nextWeekFocus', e.currentTarget)}
                    onClick={(e) => recordRetroSelection('nextWeekFocus', e.currentTarget)}
                    onKeyUp={(e) => recordRetroSelection('nextWeekFocus', e.currentTarget)}
                    onBlur={(e) => recordRetroSelection('nextWeekFocus', e.currentTarget)}
                    onPaste={(e) => handleRetroPaste('nextWeekFocus', e)}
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
          onClick={closeReportModal}
        >
          <div
            id="weekly-report-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="weekly-report-modal-title"
            className="surface-card flex max-h-[88vh] w-full max-w-2xl flex-col rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-6 py-4">
              <div>
                <h2
                  id="weekly-report-modal-title"
                  className="text-base font-semibold text-[var(--text-primary)]"
                >
                  Markdown 周报已生成
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  自动汇总本周工作日完成率、目标进度、已完成事项与复盘内容（私密附件自动转为纯文字说明）。
                </p>
              </div>
              <button
                type="button"
                onClick={closeReportModal}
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

            {copyError && (
              <div
                role="alert"
                className="border-b border-amber-500/25 bg-amber-500/10 px-6 py-2 text-xs text-amber-700 dark:text-amber-300"
              >
                {copyError}
              </div>
            )}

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

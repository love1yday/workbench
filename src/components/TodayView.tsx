import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Eye,
  FileText,
  Flame,
  ImagePlus,
  Inbox,
  Loader2,
  Paperclip,
  Pencil,
  PenLine,
  Plus,
  Repeat,
  RotateCcw,
  Sparkles,
  Target,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type { AttachmentItem, Priority, TodoItem, WorkbenchData } from '../types'
import { computeGoalProgress } from '../utils/analytics'
import { PRIORITY_META, PROJECT_COLORS } from '../utils/colors'
import {
  addDays,
  formatChineseDate,
  formatShortMonthDay,
  getNextWorkday,
  getOverdueDays,
  getRolloverSourceDates,
  getRolloverSourceLabel,
  getTodayStr,
  getWeekStart,
  isWeekend,
} from '../utils/dates'
import { AttachmentSection } from './AttachmentSection'
import { MarkdownView } from './MarkdownView'
import { MiniCalendarPicker } from './MiniCalendarPicker'

interface TodayViewProps {
  data: WorkbenchData
  today?: string
  isEmpty: boolean
  selectedDate: string
  onSelectDate: (date: string) => void
  onNavigateWeekly: () => void
  onAddTodo: (input: {
    date: string
    title: string
    priority: Priority
    projectId?: string
    weeklyGoalId?: string
    notes?: string
  }) => void
  onUpdateTodo: (id: string, patch: Partial<Omit<TodoItem, 'id'>>) => void
  onToggleDone: (id: string) => void
  onToggleInProgress: (id: string) => void
  onDeleteTodo: (id: string) => void
  onAddSubtask: (todoId: string, title: string) => void
  onUpdateSubtask?: (todoId: string, subtaskId: string, title: string) => void
  onToggleSubtask: (todoId: string, subtaskId: string) => void
  onDeleteSubtask: (todoId: string, subtaskId: string) => void
  onReorderTodo?: (todoId: string, direction: 'up' | 'down') => void
  onPostponeTodos?: (todoIds: string[], targetDate: string, label?: string) => void
  onRollover: (todoIds: string[], targetDate: string) => void
  onDismissRollover: (dateStr: string) => void
  onSaveDailyNote: (date: string, content: string) => void
  onUpdateDailyNote?: (date: string, updater: (prevContent: string) => string) => void
  onLoadSample: () => void
  onMaterializeRecurring: (dateStr: string) => void
  onUploadFile: (
    file: File,
    opts?: {
      date?: string
      projectId?: string
      attachToTodoId?: string
    },
  ) => Promise<AttachmentItem>
  onAddExternalLink: (input: {
    name: string
    url: string
    date?: string
    projectId?: string
    attachToTodoId?: string
  }) => AttachmentItem | null
  onLinkAttachmentToTodo: (todoId: string, attachmentId: string) => void
  onUnlinkAttachmentFromTodo: (todoId: string, attachmentId: string) => void
  onPreviewAttachment: (attachment: AttachmentItem) => void
  onResolveBlob: (attachment: AttachmentItem) => Promise<Blob>
  onRetryUpload?: (attachmentId: string) => Promise<{ ok: boolean; error?: string }>
  highlightTodoId?: string | null
  onClearHighlightTodo?: () => void
  inboxInitiallyOpen?: boolean
  onClearInboxOpen?: () => void
}

const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 }

function hasDraggedFiles(dt: DataTransfer | null): boolean {
  if (!dt) return false
  if (dt.files && dt.files.length > 0) return true
  return Array.from(dt.types || []).includes('Files')
}

export const TodayView: React.FC<TodayViewProps> = ({
  data,
  today: todayProp,
  isEmpty,
  selectedDate,
  onSelectDate,
  onNavigateWeekly,
  onAddTodo,
  onUpdateTodo,
  onToggleDone,
  onToggleInProgress,
  onDeleteTodo,
  onAddSubtask,
  onUpdateSubtask,
  onToggleSubtask,
  onDeleteSubtask,
  onReorderTodo,
  onPostponeTodos,
  onRollover,
  onDismissRollover,
  onSaveDailyNote,
  onUpdateDailyNote,
  onLoadSample,
  onMaterializeRecurring,
  onUploadFile,
  onAddExternalLink,
  onLinkAttachmentToTodo,
  onUnlinkAttachmentFromTodo,
  onPreviewAttachment,
  onResolveBlob,
  onRetryUpload,
  highlightTodoId,
  onClearHighlightTodo,
  inboxInitiallyOpen,
  onClearInboxOpen,
}) => {
  const today = todayProp || getTodayStr()
  const isToday = selectedDate === today
  const weekend = isWeekend(selectedDate)
  const currentWeekStart = getWeekStart(selectedDate)

  const [newTitle, setNewTitle] = useState('')
  const [newPriority, setNewPriority] = useState<Priority>('medium')
  const [newProjectId, setNewProjectId] = useState<string>('')
  const [newGoalId, setNewGoalId] = useState<string>('')

  const initialHighlightedTodo = highlightTodoId
    ? data.todos.find((t) => t.id === highlightTodoId) ?? null
    : null

  const [inboxOpen, setInboxOpen] = useState(
    () =>
      Boolean(inboxInitiallyOpen) ||
      Boolean(initialHighlightedTodo && initialHighlightedTodo.date === ''),
  )
  const [showInboxDone, setShowInboxDone] = useState(() =>
    Boolean(
      initialHighlightedTodo &&
        initialHighlightedTodo.date === '' &&
        initialHighlightedTodo.status === 'done',
    ),
  )
  const [inboxTitle, setInboxTitle] = useState('')
  const [inboxPriority, setInboxPriority] = useState<Priority>('medium')
  const [inboxProjectId, setInboxProjectId] = useState<string>('')

  const [filterProjectId, setFilterProjectId] = useState<string>('all')
  const [filterGoalId, setFilterGoalId] = useState<string>('all')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [subtaskDrafts, setSubtaskDrafts] = useState<Record<string, string>>({})
  const [showDoneSection, setShowDoneSection] = useState(true)

  const [prevInboxInitiallyOpen, setPrevInboxInitiallyOpen] = useState(() =>
    Boolean(inboxInitiallyOpen),
  )
  const [prevHighlightTodoId, setPrevHighlightTodoId] = useState<string | null>(
    () => highlightTodoId ?? null,
  )
  const [inboxScrollSeq, setInboxScrollSeq] = useState(() =>
    inboxInitiallyOpen && !highlightTodoId ? 1 : 0,
  )

  const [overdueOpen, setOverdueOpen] = useState(false)
  const [rolloverPickerOpen, setRolloverPickerOpen] = useState(false)
  const [selectedRolloverIds, setSelectedRolloverIds] = useState<Record<string, boolean>>({})

  const [notePreview, setNotePreview] = useState(false)
  const [noteUploading, setNoteUploading] = useState(false)
  const [noteUploadErr, setNoteUploadErr] = useState<string | null>(null)
  const [noteDragOver, setNoteDragOver] = useState(false)
  const noteUploadingRef = useRef(false)
  const noteDragCounterRef = useRef(0)
  const noteFileInputRef = useRef<HTMLInputElement>(null)
  const noteTextareaRef = useRef<HTMLTextAreaElement>(null)
  const noteSelectionRef = useRef<{ date: string; start: number; end: number } | null>(null)
  const inboxCardRef = useRef<HTMLDivElement>(null)
  const selectedDateRef = useRef(selectedDate)
  const notePreviewRef = useRef(notePreview)
  const onClearHighlightTodoRef = useRef(onClearHighlightTodo)
  const onClearInboxOpenRef = useRef(onClearInboxOpen)
  const highlightTodoIdRef = useRef(highlightTodoId)

  // Sync external Inbox / highlight jump props into persistent local state during render
  const nextInboxInitiallyOpen = Boolean(inboxInitiallyOpen)
  if (nextInboxInitiallyOpen !== prevInboxInitiallyOpen) {
    setPrevInboxInitiallyOpen(nextInboxInitiallyOpen)
    if (nextInboxInitiallyOpen) {
      setInboxOpen(true)
      if (!highlightTodoId) {
        setInboxScrollSeq((n) => n + 1)
      }
    }
  }

  const nextHighlightTodoId = highlightTodoId ?? null
  if (nextHighlightTodoId !== prevHighlightTodoId) {
    setPrevHighlightTodoId(nextHighlightTodoId)
    if (nextHighlightTodoId) {
      const target = data.todos.find((t) => t.id === nextHighlightTodoId)
      if (target) {
        if (target.date === '') {
          setInboxOpen(true)
          if (target.status === 'done') {
            setShowInboxDone(true)
          }
        } else {
          if (target.status === 'done') {
            setShowDoneSection(true)
          }
          if (filterProjectId !== 'all' && target.projectId !== filterProjectId) {
            setFilterProjectId('all')
          }
          if (filterGoalId !== 'all' && target.weeklyGoalId !== filterGoalId) {
            setFilterGoalId('all')
          }
        }
      }
    }
  }

  // Never materialize recurring rules retroactively onto historical dates
  useEffect(() => {
    if (selectedDate >= today) {
      onMaterializeRecurring(selectedDate)
    }
  }, [selectedDate, today, onMaterializeRecurring])

  const projectMap = useMemo(
    () => new Map(data.projects.map((p) => [p.id, p])),
    [data.projects],
  )

  const activeProjects = useMemo(
    () => data.projects.filter((p) => !p.archived),
    [data.projects],
  )

  const activeProjectIdSet = useMemo(
    () => new Set(activeProjects.map((p) => p.id)),
    [activeProjects],
  )

  const weekGoals = useMemo(
    () => data.weeklyGoals.filter((g) => g.weekStart === currentWeekStart),
    [data.weeklyGoals, currentWeekStart],
  )

  const weekGoalIdSet = useMemo(() => new Set(weekGoals.map((g) => g.id)), [weekGoals])

  const goalMap = useMemo(
    () => new Map(data.weeklyGoals.map((g) => [g.id, g])),
    [data.weeklyGoals],
  )

  const dayTodos = useMemo(
    () => data.todos.filter((t) => t.date === selectedDate),
    [data.todos, selectedDate],
  )

  // Include active projects plus any archived project that has todos on the currently viewed date
  const filterableProjects = useMemo(() => {
    const usedIds = new Set<string>()
    for (const t of dayTodos) {
      if (t.projectId) usedIds.add(t.projectId)
    }
    return data.projects.filter((p) => !p.archived || usedIds.has(p.id))
  }, [data.projects, dayTodos])

  const filterableProjectIdSet = useMemo(
    () => new Set(filterableProjects.map((p) => p.id)),
    [filterableProjects],
  )

  // Derive valid filter & form IDs so deleted/archived projects or week switches never leave ghost filters/links
  const effectiveFilterProjectId =
    filterProjectId === 'all' || filterableProjectIdSet.has(filterProjectId)
      ? filterProjectId
      : 'all'
  const effectiveFilterGoalId =
    filterGoalId === 'all' || weekGoalIdSet.has(filterGoalId) ? filterGoalId : 'all'
  const effectiveNewProjectId =
    newProjectId && activeProjectIdSet.has(newProjectId) ? newProjectId : ''
  const effectiveInboxProjectId =
    inboxProjectId && activeProjectIdSet.has(inboxProjectId) ? inboxProjectId : ''
  const effectiveNewGoalId = newGoalId && weekGoalIdSet.has(newGoalId) ? newGoalId : ''

  const isFiltered = effectiveFilterProjectId !== 'all' || effectiveFilterGoalId !== 'all'

  const filteredTodos = useMemo(() => {
    return dayTodos.filter((t) => {
      if (effectiveFilterProjectId !== 'all' && t.projectId !== effectiveFilterProjectId) {
        return false
      }
      if (effectiveFilterGoalId !== 'all' && t.weeklyGoalId !== effectiveFilterGoalId) {
        return false
      }
      return true
    })
  }, [dayTodos, effectiveFilterProjectId, effectiveFilterGoalId])

  const activeTodos = useMemo(() => {
    return filteredTodos
      .filter((t) => t.status !== 'done')
      .sort((a, b) => {
        if (a.status === 'in_progress' && b.status !== 'in_progress') return -1
        if (b.status === 'in_progress' && a.status !== 'in_progress') return 1
        const pr = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
        if (pr !== 0) return pr
        if (a.order !== b.order) return a.order - b.order
        return a.createdAt.localeCompare(b.createdAt)
      })
  }, [filteredTodos])

  const reorderMetaMap = useMemo(() => {
    const groups = new Map<string, TodoItem[]>()
    for (const item of activeTodos) {
      const key = `${item.status}:${item.priority}`
      const list = groups.get(key)
      if (list) {
        list.push(item)
      } else {
        groups.set(key, [item])
      }
    }
    const meta = new Map<string, { show: boolean; canMoveUp: boolean; canMoveDown: boolean }>()
    for (const list of groups.values()) {
      const show = list.length > 1
      list.forEach((item, index) => {
        meta.set(item.id, {
          show,
          canMoveUp: index > 0,
          canMoveDown: index < list.length - 1,
        })
      })
    }
    return meta
  }, [activeTodos])

  const doneTodos = useMemo(() => {
    return filteredTodos
      .filter((t) => t.status === 'done')
      .sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''))
  }, [filteredTodos])

  const totalDayCount = dayTodos.length
  const doneDayCount = dayTodos.filter((t) => t.status === 'done').length
  const dayRate = totalDayCount === 0 ? 0 : Math.round((doneDayCount / totalDayCount) * 100)

  // Unified historical overdue aggregation across all past dates
  const allOverdueTodos = useMemo(() => {
    return data.todos
      .filter((t) => Boolean(t.date) && t.date < today && t.status !== 'done')
      .sort((a, b) => {
        const d = b.date.localeCompare(a.date)
        if (d !== 0) return d
        const pr = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
        if (pr !== 0) return pr
        if (a.order !== b.order) return a.order - b.order
        return a.createdAt.localeCompare(b.createdAt)
      })
  }, [data.todos, today])

  const overdueGroups = useMemo(() => {
    const groups: Array<{ date: string; items: TodoItem[] }> = []
    for (const item of allOverdueTodos) {
      const last = groups[groups.length - 1]
      if (last && last.date === item.date) {
        last.items.push(item)
      } else {
        groups.push({ date: item.date, items: [item] })
      }
    }
    return groups
  }, [allOverdueTodos])

  const rolloverCandidates = useMemo(() => {
    if (!isToday) return []
    if (data.dismissedRolloverDates.includes(today)) return []
    const sourceDates = new Set(getRolloverSourceDates(today))
    return data.todos
      .filter((t) => Boolean(t.date) && sourceDates.has(t.date) && t.status !== 'done')
      .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.order - b.order)
  }, [isToday, data.dismissedRolloverDates, data.todos, today])

  const olderOverdueCount = useMemo(() => {
    if (rolloverCandidates.length === 0) return allOverdueTodos.length
    const rolloverIds = new Set(rolloverCandidates.map((t) => t.id))
    return allOverdueTodos.filter((t) => !rolloverIds.has(t.id)).length
  }, [allOverdueTodos, rolloverCandidates])

  const overduePanelOpen = overdueOpen && allOverdueTodos.length > 0
  const showRolloverBanner = rolloverCandidates.length > 0 && !overduePanelOpen

  // Lightweight Unscheduled Inbox
  const inboxTodos = useMemo(() => data.todos.filter((t) => t.date === ''), [data.todos])

  const inboxPendingTodos = useMemo(() => {
    return inboxTodos
      .filter((t) => t.status !== 'done')
      .sort((a, b) => {
        const pr = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
        if (pr !== 0) return pr
        if (a.order !== b.order) return a.order - b.order
        return a.createdAt.localeCompare(b.createdAt)
      })
  }, [inboxTodos])

  const inboxDoneTodos = useMemo(() => {
    return inboxTodos
      .filter((t) => t.status === 'done')
      .sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''))
  }, [inboxTodos])

  const isHighlightedInInbox = Boolean(
    highlightTodoId && inboxTodos.some((t) => t.id === highlightTodoId),
  )
  const isHighlightedInInboxDone = Boolean(
    highlightTodoId && inboxDoneTodos.some((t) => t.id === highlightTodoId),
  )
  const isHighlightedInDoneTodos = Boolean(
    highlightTodoId && doneTodos.some((t) => t.id === highlightTodoId),
  )
  const isInboxOpen = inboxOpen
  const isInboxDoneOpen = showInboxDone
  const isDoneSectionOpen = showDoneSection

  const dailyNoteContent = data.dailyNotes[selectedDate]?.content || ''
  const dailyNoteContentRef = useRef(dailyNoteContent)

  useEffect(() => {
    selectedDateRef.current = selectedDate
    notePreviewRef.current = notePreview
    dailyNoteContentRef.current = dailyNoteContent
    onClearHighlightTodoRef.current = onClearHighlightTodo
    onClearInboxOpenRef.current = onClearInboxOpen
    highlightTodoIdRef.current = highlightTodoId
  }, [
    selectedDate,
    notePreview,
    dailyNoteContent,
    onClearHighlightTodo,
    onClearInboxOpen,
    highlightTodoId,
  ])

  // Consume external inboxInitiallyOpen once so subsequent returns to TodayView don't force Inbox open
  useEffect(() => {
    if (inboxInitiallyOpen) {
      onClearInboxOpenRef.current?.()
    }
  }, [inboxInitiallyOpen])

  // Smooth scroll to highlighted todo (scheduled or Inbox) and auto-clear after 2200ms
  useEffect(() => {
    if (!highlightTodoId) return
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(highlightTodoId)
        : highlightTodoId.replace(/["\\]/g, '\\$&')
    const rafId = window.requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-todo-id="${escaped}"]`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    const timerId = window.setTimeout(() => {
      onClearHighlightTodoRef.current?.()
    }, 2200)
    return () => {
      window.cancelAnimationFrame(rafId)
      window.clearTimeout(timerId)
    }
  }, [highlightTodoId, selectedDate])

  // Smooth scroll to Inbox when opened externally without a specific highlighted todo
  useEffect(() => {
    if (inboxScrollSeq === 0) return
    const rafId = window.requestAnimationFrame(() => {
      if (highlightTodoIdRef.current) return
      inboxCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [inboxScrollSeq])

  const recordNoteSelection = (el: HTMLTextAreaElement) => {
    noteSelectionRef.current = {
      date: selectedDate,
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.value.length,
    }
  }

  const insertAttachmentIntoNote = async (
    files: File[],
    explicitSelection?: { start: number; end: number },
  ) => {
    if (files.length === 0) return
    if (noteUploadingRef.current) {
      setNoteUploadErr('正在上传上一批附件，请稍候完成后再粘贴或插入。')
      return
    }
    noteUploadingRef.current = true
    setNoteUploadErr(null)
    setNoteUploading(true)
    const targetDate = selectedDate
    const snippets: string[] = []
    const errors: string[] = []

    try {
      for (const file of files) {
        try {
          const namedFile =
            file.name && file.name !== 'image.png'
              ? file
              : new File(
                  [file],
                  `截图-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`,
                  { type: file.type || 'image/png' },
                )
          const item = await onUploadFile(namedFile, { date: targetDate })
          if (item.category === 'image') {
            snippets.push(`![${item.name}](wb-file://${item.id})`)
          } else {
            snippets.push(`[${item.name}](wb-file://${item.id})`)
          }
        } catch (err) {
          errors.push(err instanceof Error ? err.message : `${file.name || '剪贴板文件'} 上传失败`)
        }
      }

      if (snippets.length > 0) {
        const insertion = snippets.join('\n')
        const applyInsertion = (prevContent: string): string => {
          const el = noteTextareaRef.current
          const isSameContext = !notePreviewRef.current && selectedDateRef.current === targetDate

          let rawStart: number | null = null
          let rawEnd: number | null = null

          if (isSameContext) {
            if (el && document.activeElement === el) {
              rawStart = el.selectionStart ?? prevContent.length
              rawEnd = el.selectionEnd ?? prevContent.length
            } else if (explicitSelection) {
              rawStart = explicitSelection.start
              rawEnd = explicitSelection.end
            } else {
              const saved = noteSelectionRef.current
              if (saved && saved.date === targetDate) {
                rawStart = saved.start
                rawEnd = saved.end
              }
            }
          }

          if (rawStart !== null && rawEnd !== null) {
            const start = Math.max(0, Math.min(prevContent.length, rawStart))
            const end = Math.max(start, Math.min(prevContent.length, rawEnd))
            const before = prevContent.slice(0, start)
            const after = prevContent.slice(end)
            const prefix = before.length > 0 && !before.endsWith('\n') ? '\n' : ''
            const suffix = after.length > 0 && !after.startsWith('\n') ? '\n' : ''
            const nextVal = `${before}${prefix}${insertion}${suffix}${after}`
            const nextCursor = before.length + prefix.length + insertion.length
            noteSelectionRef.current = {
              date: targetDate,
              start: nextCursor,
              end: nextCursor,
            }
            return nextVal
          }

          return prevContent.trim() ? `${prevContent.trimEnd()}\n\n${insertion}` : insertion
        }

        if (onUpdateDailyNote) {
          onUpdateDailyNote(targetDate, applyInsertion)
        } else {
          onSaveDailyNote(targetDate, applyInsertion(dailyNoteContentRef.current))
        }
      }

      if (errors.length > 0) {
        setNoteUploadErr(errors.join('；'))
      }
    } finally {
      noteUploadingRef.current = false
      setNoteUploading(false)
    }
  }

  const handleNotePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files: File[] = []
    for (const item of Array.from(e.clipboardData.items || [])) {
      if (item.kind === 'file') {
        const f = item.getAsFile()
        if (f) files.push(f)
      }
    }
    if (files.length > 0) {
      e.preventDefault()
      if (noteUploadingRef.current) {
        setNoteUploadErr('正在上传上一批附件，请稍候完成后再粘贴。')
        return
      }
      const start = e.currentTarget.selectionStart ?? e.currentTarget.value.length
      const end = e.currentTarget.selectionEnd ?? e.currentTarget.value.length
      noteSelectionRef.current = { date: selectedDate, start, end }
      void insertAttachmentIntoNote(files, { start, end })
    }
  }

  const handleNoteDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    noteDragCounterRef.current += 1
    setNoteDragOver(true)
  }

  const handleNoteDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    if (!noteDragOver) setNoteDragOver(true)
  }

  const handleNoteDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    noteDragCounterRef.current = Math.max(0, noteDragCounterRef.current - 1)
    if (noteDragCounterRef.current === 0) {
      setNoteDragOver(false)
    }
  }

  const handleNoteDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    noteDragCounterRef.current = 0
    setNoteDragOver(false)
    const files = Array.from(e.dataTransfer.files || [])
    if (files.length === 0) return
    if (noteUploadingRef.current) {
      setNoteUploadErr('正在上传上一批附件，请稍候完成后再拖入。')
      return
    }
    void insertAttachmentIntoNote(files)
  }

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newTitle.trim()) return
    onAddTodo({
      date: selectedDate,
      title: newTitle,
      priority: newPriority,
      projectId: effectiveNewProjectId || undefined,
      weeklyGoalId: effectiveNewGoalId || undefined,
    })
    setNewTitle('')
  }

  const handleInboxQuickAdd = (e: React.FormEvent) => {
    e.preventDefault()
    if (!inboxTitle.trim()) return
    onAddTodo({
      date: '',
      title: inboxTitle,
      priority: inboxPriority,
      projectId: effectiveInboxProjectId || undefined,
    })
    setInboxTitle('')
  }

  const handleToggleInbox = () => {
    if (isInboxOpen) {
      setInboxOpen(false)
      if (inboxInitiallyOpen) onClearInboxOpen?.()
      if (isHighlightedInInbox) onClearHighlightTodo?.()
    } else {
      setInboxOpen(true)
    }
  }

  const handleJumpToInbox = () => {
    setInboxOpen(true)
    window.requestAnimationFrame(() => {
      inboxCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }

  const handleRolloverSelected = () => {
    const ids = rolloverCandidates
      .filter((t) => selectedRolloverIds[t.id] !== false)
      .map((t) => t.id)
    if (ids.length > 0) {
      onRollover(ids, today)
    }
    setRolloverPickerOpen(false)
  }

  const activeFilterGoalTitle =
    effectiveFilterGoalId !== 'all' ? goalMap.get(effectiveFilterGoalId)?.title || '' : ''

  return (
    <div className="space-y-6">
      {/* Page Header & Date Bar */}
      <header className="flex flex-col gap-4 border-b border-[var(--border-hairline)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
              {formatChineseDate(selectedDate)}
            </h1>
            {isToday && (
              <span className="rounded-md border border-blue-500/25 bg-blue-500/10 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:text-blue-300">
                今天
              </span>
            )}
            {weekend ? (
              <span className="rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                周末 · 临时记录（不计入工作日完成率）
              </span>
            ) : (
              <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                工作日
              </span>
            )}
            {allOverdueTodos.length > 0 && (
              <button
                id="btn-overdue-toggle"
                type="button"
                onClick={() => {
                  setOverdueOpen((v) => !v)
                  setRolloverPickerOpen(false)
                }}
                aria-expanded={overduePanelOpen}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors tabular-nums ${
                  overduePanelOpen
                    ? 'border-amber-500/50 bg-amber-500/20 text-amber-800 dark:text-amber-200'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-700 hover:bg-amber-500/18 dark:text-amber-300'
                }`}
              >
                <AlertCircle className="h-3 w-3 shrink-0" />
                <span>逾期未清 {allOverdueTodos.length}</span>
                {overduePanelOpen ? (
                  <ChevronUp className="h-3 w-3 shrink-0" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0" />
                )}
              </button>
            )}
            {inboxPendingTodos.length > 0 && (
              <button
                id="btn-inbox-jump"
                type="button"
                onClick={handleJumpToInbox}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-blue-500/35 hover:bg-blue-500/8 hover:text-blue-700 dark:hover:text-blue-300 tabular-nums"
              >
                <Inbox className="h-3 w-3 shrink-0" />
                <span>收集箱 {inboxPendingTodos.length}</span>
              </button>
            )}
          </div>
          <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
            {totalDayCount === 0
              ? '今日尚未安排待办，从最重要的一件事开始。'
              : `当日完成进度：${doneDayCount} / ${totalDayCount} 项（${dayRate}%）`}
          </p>
        </div>

        {/* Date Stepper */}
        <div className="flex items-center gap-1.5 self-start sm:self-auto">
          <button
            id="btn-prev-day"
            type="button"
            onClick={() => onSelectDate(addDays(selectedDate, -1))}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            aria-label="前一天"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <button
            id="btn-jump-today"
            type="button"
            onClick={() => onSelectDate(today)}
            disabled={isToday}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-45"
          >
            回到今天
          </button>

          <button
            id="btn-next-day"
            type="button"
            onClick={() => onSelectDate(addDays(selectedDate, 1))}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            aria-label="后一天"
          >
            <ChevronRight className="h-4 w-4" />
          </button>

          <div className="ml-1">
            <MiniCalendarPicker
              id="btn-date-picker"
              mode="day"
              value={selectedDate}
              today={today}
              onChange={onSelectDate}
              data={data}
              ariaLabel="打开月度日历选择日期"
            />
          </div>
        </div>
      </header>

      {/* First-Run Empty Onboarding Strip */}
      {isEmpty && (
        <div
          id="empty-onboarding-banner"
          className="surface-card flex flex-col items-start justify-between gap-4 rounded-xl p-5 sm:flex-row sm:items-center"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <Sparkles className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              工作台已就绪
            </div>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              数据与上传文件默认保存在当前浏览器本地，配置私有仓库（<code>workbench-data</code>）Token 后即可严格私密地多端同步。你可以直接记录第一条待办，或先加载示例数据体验完整功能。
            </p>
          </div>
          <button
            id="btn-load-sample-empty"
            type="button"
            onClick={onLoadSample}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-700"
          >
            <Sparkles className="h-3.5 w-3.5" />
            加载示例数据
          </button>
        </div>
      )}

      {/* Unified Historical Overdue Drawer */}
      {overduePanelOpen && (
        <div
          id="historical-overdue-panel"
          className="rounded-xl border border-amber-500/30 bg-amber-500/[0.05] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/20 pb-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>历史逾期未清</span>
              <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-200 tabular-nums">
                {allOverdueTodos.length}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                id="btn-overdue-move-all"
                type="button"
                onClick={() => {
                  onRollover(
                    allOverdueTodos.map((t) => t.id),
                    today,
                  )
                  setOverdueOpen(false)
                }}
                className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-amber-700"
              >
                全部移到今天
              </button>
              <button
                type="button"
                onClick={() => setOverdueOpen(false)}
                className="rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                aria-label="收起历史逾期未清"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-3 space-y-3">
            {overdueGroups.map((group) => (
              <div key={group.date} className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-amber-800 dark:text-amber-300 tabular-nums">
                  <span>
                    {formatChineseDate(group.date)} · 逾期 {getOverdueDays(group.date, today)} 天
                  </span>
                  <span className="text-[var(--text-muted)]">{group.items.length} 项</span>
                </div>
                <ul className="space-y-1.5">
                  {group.items.map((item) => {
                    const proj = item.projectId ? projectMap.get(item.projectId) : undefined
                    return (
                      <li
                        key={item.id}
                        className="flex flex-col gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                          <span
                            className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${PRIORITY_META[item.priority].badge}`}
                          >
                            {PRIORITY_META[item.priority].short}
                          </span>
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {item.title}
                          </span>
                          {proj && (
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${PROJECT_COLORS[proj.color].badge}`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[proj.color].dot}`}
                              />
                              {proj.name}
                              {proj.archived ? '（已归档）' : ''}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              onRollover([item.id], today)
                              if (allOverdueTodos.length <= 1) setOverdueOpen(false)
                            }}
                            className="rounded-md bg-amber-500/12 px-2 py-1 text-[11px] font-medium text-amber-800 transition-colors hover:bg-amber-500/22 dark:text-amber-300"
                          >
                            移到今天
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onToggleDone(item.id)
                              if (allOverdueTodos.length <= 1) setOverdueOpen(false)
                            }}
                            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-emerald-500/35 hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-300"
                          >
                            完成
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onSelectDate(item.date)
                              setOverdueOpen(false)
                            }}
                            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            跳原日
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteTodo(item.id)
                              if (allOverdueTodos.length <= 1) setOverdueOpen(false)
                            }}
                            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                          >
                            删除
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Gentle Rollover Prompt Banner */}
      {showRolloverBanner && (
        <div
          id="rollover-banner"
          className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-4"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="text-xs leading-relaxed">
                <span className="font-semibold text-[var(--text-primary)]">
                  {getRolloverSourceLabel(today)}有 {rolloverCandidates.length} 项未完成待办
                </span>
                <span className="ml-1.5 text-[var(--text-secondary)]">是否移入今日继续处理？</span>
                {olderOverdueCount > 0 && (
                  <span className="ml-1.5 text-amber-700 dark:text-amber-300 tabular-nums">
                    （另有 {olderOverdueCount} 项更早逾期未清）
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                id="btn-rollover-all"
                type="button"
                onClick={() =>
                  onRollover(
                    rolloverCandidates.map((t) => t.id),
                    today,
                  )
                }
                className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-amber-700"
              >
                一键全部移到今天
              </button>
              <button
                id="btn-rollover-pick"
                type="button"
                onClick={() => {
                  const init: Record<string, boolean> = {}
                  for (const item of rolloverCandidates) init[item.id] = true
                  setSelectedRolloverIds(init)
                  setRolloverPickerOpen((v) => !v)
                }}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                {rolloverPickerOpen ? '收起选择' : '逐项勾选'}
              </button>
              {olderOverdueCount > 0 && (
                <button
                  id="btn-rollover-expand-all-overdue"
                  type="button"
                  onClick={() => {
                    setOverdueOpen(true)
                    setRolloverPickerOpen(false)
                  }}
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-500/18 dark:text-amber-300 tabular-nums"
                >
                  查看全部逾期 ({allOverdueTodos.length})
                </button>
              )}
              <button
                id="btn-rollover-dismiss"
                type="button"
                onClick={() => onDismissRollover(today)}
                className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                aria-label="忽略顺延提示"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {rolloverPickerOpen && (
            <div className="mt-3 space-y-2 border-t border-amber-500/20 pt-3">
              {rolloverCandidates.map((item) => (
                <label
                  key={item.id}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)] px-3 py-2 text-xs"
                >
                  <span className="flex items-center gap-2.5 text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      checked={selectedRolloverIds[item.id] !== false}
                      onChange={(e) =>
                        setSelectedRolloverIds((prev) => ({ ...prev, [item.id]: e.target.checked }))
                      }
                      className="h-3.5 w-3.5 rounded accent-amber-600"
                    />
                    <span>{item.title}</span>
                  </span>
                  <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                    {formatShortMonthDay(item.date)}
                  </span>
                </label>
              ))}
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={handleRolloverSelected}
                  className="rounded-lg bg-[var(--text-primary)] px-3 py-1.5 text-xs font-medium text-[var(--bg-surface)] hover:opacity-90"
                >
                  移入选中项
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main Two-Column Workbench Layout */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left / Primary Column: Daily Todos + Unscheduled Inbox */}
        <section className="space-y-4 lg:col-span-7 xl:col-span-8">
          <form
            onSubmit={handleQuickAdd}
            className="surface-card rounded-xl p-3.5 transition-colors focus-within:border-[var(--border-strong)]"
          >
            <div className="flex items-center gap-2.5">
              <Plus className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              <input
                id="input-quick-add-todo"
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="输入待办事项，按 Enter 快速添加…"
                className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <button
                id="btn-submit-todo"
                type="submit"
                disabled={!newTitle.trim()}
                className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-40"
              >
                添加
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-xs">
              <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] p-0.5">
                {(['high', 'medium', 'low'] as Priority[]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setNewPriority(p)}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                      newPriority === p
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {PRIORITY_META[p].label}
                  </button>
                ))}
              </div>

              {activeProjects.length > 0 && (
                <select
                  aria-label="选择项目标签"
                  value={effectiveNewProjectId}
                  onChange={(e) => setNewProjectId(e.target.value)}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)] focus:border-blue-500 focus:outline-none"
                >
                  <option value="">无项目标签</option>
                  {activeProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}

              {weekGoals.length > 0 && (
                <select
                  aria-label="关联本周目标"
                  value={effectiveNewGoalId}
                  onChange={(e) => setNewGoalId(e.target.value)}
                  className="max-w-[220px] truncate rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)] focus:border-blue-500 focus:outline-none"
                >
                  <option value="">不关联周目标</option>
                  {weekGoals.map((g) => (
                    <option key={g.id} value={g.id}>
                      目标：{g.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </form>

          {/* Project / Goal Filter Bar */}
          {(filterableProjects.length > 0 || effectiveFilterGoalId !== 'all') && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setFilterProjectId('all')
                  setFilterGoalId('all')
                }}
                className={`rounded-lg px-2.5 py-1 text-xs transition-colors ${
                  effectiveFilterProjectId === 'all' && effectiveFilterGoalId === 'all'
                    ? 'bg-[var(--text-primary)] font-medium text-[var(--bg-surface)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                全部 ({dayTodos.length})
              </button>

              {filterableProjects.map((p) => {
                const count = dayTodos.filter((t) => t.projectId === p.id).length
                const active = effectiveFilterProjectId === p.id
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setFilterProjectId(active ? 'all' : p.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                      active
                        ? PROJECT_COLORS[p.color].badge + ' font-medium'
                        : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[p.color].dot}`} />
                    {p.name}
                    {p.archived ? '（已归档）' : ''}
                    {count > 0 && <span className="opacity-65 tabular-nums">{count}</span>}
                  </button>
                )
              })}

              {effectiveFilterGoalId !== 'all' && activeFilterGoalTitle && (
                <button
                  type="button"
                  onClick={() => setFilterGoalId('all')}
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-500/25 bg-blue-500/10 px-2.5 py-1 text-xs font-medium text-blue-700 dark:text-blue-300"
                >
                  <Target className="h-3 w-3" />
                  筛选目标：
                  {activeFilterGoalTitle.length > 14
                    ? `${activeFilterGoalTitle.slice(0, 14)}…`
                    : activeFilterGoalTitle}
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          {/* Active Todos List */}
          <div className="surface-card overflow-hidden rounded-xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
                <span>待处理</span>
                <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
                  {activeTodos.length}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {isToday && activeTodos.length > 0 && onPostponeTodos && (
                  <button
                    id="btn-postpone-remaining"
                    type="button"
                    onClick={() =>
                      onPostponeTodos(
                        activeTodos.map((t) => t.id),
                        getNextWorkday(today),
                        '已将剩余未完成移至下一工作日',
                      )
                    }
                    title={`将当前 ${activeTodos.length} 项未完成移至下一工作日 (${getNextWorkday(today)})`}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <CalendarClock className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    <span>剩余移至下一工作日</span>
                  </button>
                )}

                {totalDayCount > 0 && (
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                        style={{ width: `${dayRate}%` }}
                      />
                    </div>
                    <span className="text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
                      {dayRate}%
                    </span>
                  </div>
                )}
              </div>
            </div>

            {activeTodos.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-[var(--text-muted)]">
                {filteredTodos.length > 0 && doneTodos.length === filteredTodos.length
                  ? '今日当前列表任务已全部完成。'
                  : effectiveFilterProjectId !== 'all' || effectiveFilterGoalId !== 'all'
                    ? '当前筛选条件下暂无待处理事项。'
                    : '暂无待处理事项，在上方输入框按 Enter 添加。'}
              </div>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)]">
                {activeTodos.map((todo) => {
                  const reorderMeta = reorderMetaMap.get(todo.id)
                  return (
                    <TodoRow
                      key={todo.id}
                      data={data}
                      today={today}
                      todo={todo}
                      expanded={expandedId === todo.id}
                      highlighted={highlightTodoId === todo.id}
                      onToggleExpand={() =>
                        setExpandedId((id) => (id === todo.id ? null : todo.id))
                      }
                      project={todo.projectId ? projectMap.get(todo.projectId) : undefined}
                      goal={todo.weeklyGoalId ? goalMap.get(todo.weeklyGoalId) : undefined}
                      activeProjects={activeProjects}
                      weekGoals={weekGoals}
                      allAttachments={data.attachments}
                      subtaskDraft={subtaskDrafts[todo.id] || ''}
                      onSubtaskDraftChange={(v) =>
                        setSubtaskDrafts((prev) => ({ ...prev, [todo.id]: v }))
                      }
                      onToggleDone={() => onToggleDone(todo.id)}
                      onToggleInProgress={() => onToggleInProgress(todo.id)}
                      onUpdate={(patch) => onUpdateTodo(todo.id, patch)}
                      onDelete={() => onDeleteTodo(todo.id)}
                      onAddSubtask={(title) => {
                        onAddSubtask(todo.id, title)
                        setSubtaskDrafts((prev) => ({ ...prev, [todo.id]: '' }))
                      }}
                      onUpdateSubtask={
                        onUpdateSubtask
                          ? (sid, title) => onUpdateSubtask(todo.id, sid, title)
                          : undefined
                      }
                      onToggleSubtask={(sid) => onToggleSubtask(todo.id, sid)}
                      onDeleteSubtask={(sid) => onDeleteSubtask(todo.id, sid)}
                      showReorder={Boolean(!isFiltered && onReorderTodo && reorderMeta?.show)}
                      canMoveUp={Boolean(reorderMeta?.canMoveUp)}
                      canMoveDown={Boolean(reorderMeta?.canMoveDown)}
                      onMoveUp={onReorderTodo ? () => onReorderTodo(todo.id, 'up') : undefined}
                      onMoveDown={onReorderTodo ? () => onReorderTodo(todo.id, 'down') : undefined}
                      onUploadFile={(file) =>
                        onUploadFile(file, {
                          date: todo.date,
                          projectId: todo.projectId,
                          attachToTodoId: todo.id,
                        })
                      }
                      onAddExternalLink={(name, url) =>
                        onAddExternalLink({
                          name,
                          url,
                          date: todo.date,
                          projectId: todo.projectId,
                          attachToTodoId: todo.id,
                        })
                      }
                      onLinkExisting={(attId) => onLinkAttachmentToTodo(todo.id, attId)}
                      onUnlink={(attId) => onUnlinkAttachmentFromTodo(todo.id, attId)}
                      onPreviewAttachment={onPreviewAttachment}
                      onRetryUpload={onRetryUpload}
                    />
                  )
                })}
              </ul>
            )}
          </div>

          {/* Completed Todos Section */}
          {doneTodos.length > 0 && (
            <div className="surface-card overflow-hidden rounded-xl">
              <button
                type="button"
                onClick={() => {
                  if (isDoneSectionOpen) {
                    setShowDoneSection(false)
                    if (isHighlightedInDoneTodos) onClearHighlightTodo?.()
                  } else {
                    setShowDoneSection(true)
                  }
                }}
                className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2">
                  <span>已完成</span>
                  <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] tabular-nums">
                    {doneTodos.length}
                  </span>
                </span>
                {isDoneSectionOpen ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>

              {isDoneSectionOpen && (
                <ul className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                  {doneTodos.map((todo) => (
                    <TodoRow
                      key={todo.id}
                      data={data}
                      today={today}
                      todo={todo}
                      expanded={expandedId === todo.id}
                      highlighted={highlightTodoId === todo.id}
                      onToggleExpand={() =>
                        setExpandedId((id) => (id === todo.id ? null : todo.id))
                      }
                      project={todo.projectId ? projectMap.get(todo.projectId) : undefined}
                      goal={todo.weeklyGoalId ? goalMap.get(todo.weeklyGoalId) : undefined}
                      activeProjects={activeProjects}
                      weekGoals={weekGoals}
                      allAttachments={data.attachments}
                      subtaskDraft={subtaskDrafts[todo.id] || ''}
                      onSubtaskDraftChange={(v) =>
                        setSubtaskDrafts((prev) => ({ ...prev, [todo.id]: v }))
                      }
                      onToggleDone={() => onToggleDone(todo.id)}
                      onToggleInProgress={() => onToggleInProgress(todo.id)}
                      onUpdate={(patch) => onUpdateTodo(todo.id, patch)}
                      onDelete={() => onDeleteTodo(todo.id)}
                      onAddSubtask={(title) => {
                        onAddSubtask(todo.id, title)
                        setSubtaskDrafts((prev) => ({ ...prev, [todo.id]: '' }))
                      }}
                      onUpdateSubtask={
                        onUpdateSubtask
                          ? (sid, title) => onUpdateSubtask(todo.id, sid, title)
                          : undefined
                      }
                      onToggleSubtask={(sid) => onToggleSubtask(todo.id, sid)}
                      onDeleteSubtask={(sid) => onDeleteSubtask(todo.id, sid)}
                      onUploadFile={(file) =>
                        onUploadFile(file, {
                          date: todo.date,
                          projectId: todo.projectId,
                          attachToTodoId: todo.id,
                        })
                      }
                      onAddExternalLink={(name, url) =>
                        onAddExternalLink({
                          name,
                          url,
                          date: todo.date,
                          projectId: todo.projectId,
                          attachToTodoId: todo.id,
                        })
                      }
                      onLinkExisting={(attId) => onLinkAttachmentToTodo(todo.id, attId)}
                      onUnlink={(attId) => onUnlinkAttachmentFromTodo(todo.id, attId)}
                      onPreviewAttachment={onPreviewAttachment}
                      onRetryUpload={onRetryUpload}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Lightweight Unscheduled Inbox Card */}
          <div
            id="inbox-card"
            ref={inboxCardRef}
            className="surface-card overflow-hidden rounded-xl"
          >
            <button
              id="btn-inbox-toggle"
              type="button"
              onClick={handleToggleInbox}
              aria-expanded={isInboxOpen}
              className="flex w-full items-center justify-between gap-2 px-4 py-3 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-2">
                <Inbox className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                <span className="text-[var(--text-primary)]">待排期收集箱</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                    inboxPendingTodos.length > 0
                      ? 'bg-blue-500/12 text-blue-700 dark:text-blue-300'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  {inboxPendingTodos.length}
                </span>
                {inboxDoneTodos.length > 0 && (
                  <span className="text-[11px] font-normal text-[var(--text-muted)] tabular-nums">
                    已完成 {inboxDoneTodos.length}
                  </span>
                )}
              </span>
              <span className="flex items-center gap-2 text-[11px] font-normal text-[var(--text-muted)]">
                <span className="hidden sm:inline">暂未定日期的灵感与待办</span>
                {isInboxOpen ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </span>
            </button>

            {isInboxOpen && (
              <div className="border-t border-[var(--border-hairline)]">
                {/* Compact Inline Inbox Quick-Add Form */}
                <form
                  onSubmit={handleInboxQuickAdd}
                  className="border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-4 py-3"
                >
                  <div className="flex items-center gap-2">
                    <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <input
                      id="input-quick-add-inbox"
                      type="text"
                      value={inboxTitle}
                      onChange={(e) => setInboxTitle(e.target.value)}
                      placeholder="暂未定日期的想法，回车放入收集箱…"
                      className="flex-1 bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                    <button
                      id="btn-submit-inbox"
                      type="submit"
                      disabled={!inboxTitle.trim()}
                      className="shrink-0 rounded-md bg-[var(--text-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--bg-surface)] transition-opacity hover:opacity-90 disabled:opacity-40"
                    >
                      放入
                    </button>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-0.5 rounded-lg bg-[var(--bg-surface)] p-0.5 ring-1 ring-[var(--border-hairline)]">
                      {(['high', 'medium', 'low'] as Priority[]).map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setInboxPriority(p)}
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                            inboxPriority === p
                              ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {PRIORITY_META[p].label}
                        </button>
                      ))}
                    </div>

                    {activeProjects.length > 0 && (
                      <select
                        aria-label="选择收集箱事项项目标签"
                        value={effectiveInboxProjectId}
                        onChange={(e) => setInboxProjectId(e.target.value)}
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] focus:border-blue-500 focus:outline-none"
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

                {/* Pending Inbox Items */}
                {inboxPendingTodos.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">
                    收集箱暂无待排期事项，随时记录灵感并在合适时机排入日程。
                  </div>
                ) : (
                  <ul className="divide-y divide-[var(--border-hairline)]">
                    {inboxPendingTodos.map((item) => {
                      const proj = item.projectId ? projectMap.get(item.projectId) : undefined
                      const isHighlighted = highlightTodoId === item.id
                      return (
                        <li
                          key={item.id}
                          data-todo-id={item.id}
                          className={`flex flex-col gap-2 px-4 py-2.5 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                            isHighlighted
                              ? 'ring-2 ring-inset ring-blue-500/70 bg-blue-500/[0.04]'
                              : 'hover:bg-[var(--bg-hover)]/60'
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-2.5">
                            <button
                              type="button"
                              onClick={() => onToggleDone(item.id)}
                              aria-label="标记为已完成"
                              className="mt-0.5 flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] transition-colors hover:border-blue-500"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-medium leading-snug text-[var(--text-primary)]">
                                {item.title}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                                <span
                                  className={`inline-flex items-center rounded border px-1.5 py-0.5 font-medium ${PRIORITY_META[item.priority].badge}`}
                                >
                                  {PRIORITY_META[item.priority].short}
                                </span>
                                {proj && (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${PROJECT_COLORS[proj.color].badge}`}
                                  >
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[proj.color].dot}`}
                                    />
                                    {proj.name}
                                    {proj.archived ? '（已归档）' : ''}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-7 sm:pl-0">
                            <button
                              type="button"
                              onClick={() => onUpdateTodo(item.id, { date: today })}
                              className="rounded-md bg-blue-600/10 px-2 py-1 text-[11px] font-medium text-blue-700 transition-colors hover:bg-blue-600/18 dark:text-blue-300"
                            >
                              排入今天
                            </button>
                            <MiniCalendarPicker
                              id={`btn-inbox-date-${item.id}`}
                              mode="todo"
                              value=""
                              today={today}
                              triggerLabel="选日期"
                              onChange={(nextDate) => onUpdateTodo(item.id, { date: nextDate })}
                              data={data}
                              ariaLabel={`为「${item.title}」选择排期日期`}
                            />
                            <button
                              type="button"
                              onClick={() => onDeleteTodo(item.id)}
                              title="删除"
                              aria-label="删除"
                              className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                            >
                              删除
                            </button>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}

                {/* Completed Inbox Items */}
                {inboxDoneTodos.length > 0 && (
                  <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/25">
                    <button
                      type="button"
                      onClick={() => {
                        if (isInboxDoneOpen) {
                          setShowInboxDone(false)
                          if (isHighlightedInInboxDone) onClearHighlightTodo?.()
                        } else {
                          setShowInboxDone(true)
                        }
                      }}
                      className="flex w-full items-center justify-between px-4 py-2 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span>收集箱已完成 ({inboxDoneTodos.length})</span>
                      {isInboxDoneOpen ? (
                        <ChevronUp className="h-3 w-3" />
                      ) : (
                        <ChevronDown className="h-3 w-3" />
                      )}
                    </button>
                    {isInboxDoneOpen && (
                      <ul className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                        {inboxDoneTodos.map((item) => {
                          const proj = item.projectId ? projectMap.get(item.projectId) : undefined
                          const isHighlighted = highlightTodoId === item.id
                          return (
                            <li
                              key={item.id}
                              data-todo-id={item.id}
                              className={`flex flex-col gap-2 px-4 py-2 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                                isHighlighted
                                  ? 'ring-2 ring-inset ring-blue-500/70 bg-blue-500/[0.04]'
                                  : 'hover:bg-[var(--bg-hover)]/60'
                              }`}
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                <button
                                  type="button"
                                  onClick={() => onToggleDone(item.id)}
                                  aria-label="标记为未完成"
                                  className="mt-0.5 flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full border border-emerald-500 bg-emerald-500 text-white"
                                >
                                  <Check className="h-2.5 w-2.5 stroke-[2.5]" />
                                </button>
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs leading-snug text-[var(--text-muted)] line-through">
                                    {item.title}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                                    <span
                                      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-medium ${PRIORITY_META[item.priority].badge}`}
                                    >
                                      {PRIORITY_META[item.priority].short}
                                    </span>
                                    {proj && (
                                      <span
                                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${PROJECT_COLORS[proj.color].badge}`}
                                      >
                                        <span
                                          className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[proj.color].dot}`}
                                        />
                                        {proj.name}
                                        {proj.archived ? '（已归档）' : ''}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                              <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-7 sm:pl-0">
                                <button
                                  type="button"
                                  onClick={() => onUpdateTodo(item.id, { date: today })}
                                  className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)]"
                                >
                                  排入今天
                                </button>
                                <MiniCalendarPicker
                                  id={`btn-inbox-date-${item.id}`}
                                  mode="todo"
                                  value=""
                                  today={today}
                                  triggerLabel="选日期"
                                  onChange={(nextDate) => onUpdateTodo(item.id, { date: nextDate })}
                                  data={data}
                                  ariaLabel={`为「${item.title}」选择排期日期`}
                                />
                                <button
                                  type="button"
                                  onClick={() => onDeleteTodo(item.id)}
                                  title="删除"
                                  aria-label="删除"
                                  className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                                >
                                  删除
                                </button>
                              </div>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Right Column: This Week's Goals + Daily Scratchpad */}
        <aside className="space-y-5 lg:col-span-5 xl:col-span-4">
          {/* Weekly Goals Snapshot */}
          <div className="surface-card rounded-xl p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Target className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                本周目标速览
              </h2>
              <button
                type="button"
                onClick={onNavigateWeekly}
                className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              >
                管理目标
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>

            {weekGoals.length === 0 ? (
              <div className="rounded-lg bg-[var(--bg-subtle)] px-3 py-5 text-center text-xs text-[var(--text-muted)]">
                本周尚未设定目标。
                <button
                  type="button"
                  onClick={onNavigateWeekly}
                  className="ml-1 text-blue-600 hover:underline dark:text-blue-400"
                >
                  前往创建
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {weekGoals.map((goal) => {
                  const prog = computeGoalProgress(goal, data.todos)
                  const selected = effectiveFilterGoalId === goal.id
                  const proj = goal.projectId ? projectMap.get(goal.projectId) : undefined
                  return (
                    <button
                      key={goal.id}
                      type="button"
                      onClick={() => setFilterGoalId(selected ? 'all' : goal.id)}
                      className={`block w-full rounded-lg border p-3 text-left transition-colors ${
                        selected
                          ? 'border-blue-500/40 bg-blue-500/[0.06]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="line-clamp-2 text-xs font-medium leading-snug text-[var(--text-primary)]">
                          {goal.title}
                        </span>
                        <span className="shrink-0 text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                          {prog.percent}%
                        </span>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-hairline)]">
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
                        {proj && (
                          <span className="inline-flex items-center gap-1">
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[proj.color].dot}`}
                            />
                            {proj.name}
                          </span>
                        )}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {/* Daily Markdown Scratchpad with Ctrl+V Paste & Drag-and-Drop Upload */}
          <div className="surface-card rounded-xl p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-[var(--text-primary)]">
                <FileText className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                今日随手记
              </h2>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  id="btn-note-insert-file"
                  type="button"
                  disabled={noteUploading}
                  onClick={() => noteFileInputRef.current?.click()}
                  title="上传并插入图片或文档"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  {noteUploading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <ImagePlus className="h-3 w-3" />
                  )}
                  插入
                </button>
                <input
                  ref={noteFileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) void insertAttachmentIntoNote(Array.from(e.target.files))
                    e.target.value = ''
                  }}
                />

                <div className="flex shrink-0 items-center rounded-lg bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setNotePreview(false)}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 transition-colors ${
                      !notePreview
                        ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    <PenLine className="h-3 w-3" />
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => setNotePreview(true)}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 transition-colors ${
                      notePreview
                        ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    <Eye className="h-3 w-3" />
                    预览
                  </button>
                </div>
              </div>
            </div>

            {noteUploadErr && (
              <div
                role="alert"
                className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300"
              >
                <span>{noteUploadErr}</span>
                <button
                  type="button"
                  onClick={() => setNoteUploadErr(null)}
                  aria-label="关闭上传错误提示"
                  className="rounded p-0.5 hover:bg-amber-500/15"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            <div
              onDragEnter={handleNoteDragEnter}
              onDragOver={handleNoteDragOver}
              onDragLeave={handleNoteDragLeave}
              onDrop={handleNoteDrop}
              className={`relative rounded-lg transition-all ${
                noteDragOver ? 'ring-2 ring-blue-500/60' : ''
              }`}
            >
              {notePreview ? (
                <div className="min-h-[180px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3">
                  <MarkdownView
                    content={dailyNoteContent}
                    attachments={data.attachments}
                    resolveBlob={onResolveBlob}
                    onPreviewAttachment={onPreviewAttachment}
                    emptyText="今天还没有写随手记，切换到「编辑」即可记录、粘贴截图或拖入文件。"
                  />
                </div>
              ) : (
                <textarea
                  ref={noteTextareaRef}
                  id="textarea-daily-note"
                  value={dailyNoteContent}
                  onChange={(e) => {
                    onSaveDailyNote(selectedDate, e.target.value)
                    recordNoteSelection(e.currentTarget)
                  }}
                  onFocus={(e) => recordNoteSelection(e.currentTarget)}
                  onSelect={(e) => recordNoteSelection(e.currentTarget)}
                  onClick={(e) => recordNoteSelection(e.currentTarget)}
                  onKeyUp={(e) => recordNoteSelection(e.currentTarget)}
                  onBlur={(e) => recordNoteSelection(e.currentTarget)}
                  onPaste={handleNotePaste}
                  rows={8}
                  placeholder="支持 Markdown、Ctrl+V 粘贴截图或拖拽文件上传，自动保存并同步到私有资料库…"
                  className="block w-full resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 p-3 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
                />
              )}

              {noteDragOver && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg border border-dashed border-blue-500 bg-blue-500/10 backdrop-blur-[1px]">
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-blue-700 shadow-sm ring-1 ring-blue-500/30 dark:text-blue-300">
                    <Upload className="h-3.5 w-3.5" />
                    松开鼠标上传并插入到随手记
                  </span>
                </div>
              )}
            </div>
            <p className="mt-2 text-[11px] text-[var(--text-muted)]">
              支持 <code>Ctrl+V</code> 粘贴截图或拖拽文件自动上传，切换到「预览」可内嵌查看。
            </p>
          </div>
        </aside>
      </div>
    </div>
  )
}

interface TodoRowProps {
  data: WorkbenchData
  today: string
  todo: TodoItem
  expanded: boolean
  highlighted?: boolean
  onToggleExpand: () => void
  project?: WorkbenchData['projects'][number]
  goal?: WorkbenchData['weeklyGoals'][number]
  activeProjects: WorkbenchData['projects']
  weekGoals: WorkbenchData['weeklyGoals']
  allAttachments: AttachmentItem[]
  subtaskDraft: string
  onSubtaskDraftChange: (v: string) => void
  onToggleDone: () => void
  onToggleInProgress: () => void
  onUpdate: (patch: Partial<Omit<TodoItem, 'id'>>) => void
  onDelete: () => void
  onAddSubtask: (title: string) => void
  onUpdateSubtask?: (subtaskId: string, title: string) => void
  onToggleSubtask: (subtaskId: string) => void
  onDeleteSubtask: (subtaskId: string) => void
  showReorder?: boolean
  canMoveUp?: boolean
  canMoveDown?: boolean
  onMoveUp?: () => void
  onMoveDown?: () => void
  onUploadFile: (file: File) => Promise<AttachmentItem>
  onAddExternalLink: (name: string, url: string) => AttachmentItem | null
  onLinkExisting: (attachmentId: string) => void
  onUnlink: (attachmentId: string) => void
  onPreviewAttachment: (attachment: AttachmentItem) => void
  onRetryUpload?: (attachmentId: string) => Promise<{ ok: boolean; error?: string }>
}

const TodoRow: React.FC<TodoRowProps> = ({
  data,
  today,
  todo,
  expanded,
  highlighted = false,
  onToggleExpand,
  project,
  goal,
  activeProjects,
  weekGoals,
  allAttachments,
  subtaskDraft,
  onSubtaskDraftChange,
  onToggleDone,
  onToggleInProgress,
  onUpdate,
  onDelete,
  onAddSubtask,
  onUpdateSubtask,
  onToggleSubtask,
  onDeleteSubtask,
  showReorder = false,
  canMoveUp = false,
  canMoveDown = false,
  onMoveUp,
  onMoveDown,
  onUploadFile,
  onAddExternalLink,
  onLinkExisting,
  onUnlink,
  onPreviewAttachment,
  onRetryUpload,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [editingTitle, setEditingTitle] = useState<string | null>(null)
  const [editingSubtaskId, setEditingSubtaskId] = useState<string | null>(null)
  const [editingSubtaskTitle, setEditingSubtaskTitle] = useState('')
  const subtaskCancelRef = useRef(false)

  const isDone = todo.status === 'done'
  const isFocusing = todo.status === 'in_progress'
  const subtasksDone = todo.subtasks.filter((s) => s.done).length
  const attCount = (todo.attachmentIds || []).length
  const hasHistoricalGoal = Boolean(goal && !weekGoals.some((g) => g.id === goal.id))
  const assignedArchivedProject = project?.archived ? project : undefined
  const nextWorkday = todo.date ? getNextWorkday(todo.date) : getNextWorkday(today)

  const startEditSubtask = (subtaskId: string, currentTitle: string) => {
    if (!onUpdateSubtask) return
    subtaskCancelRef.current = false
    setEditingSubtaskId(subtaskId)
    setEditingSubtaskTitle(currentTitle)
  }

  const commitEditSubtask = (subtaskId: string, originalTitle: string) => {
    const clean = editingSubtaskTitle.trim()
    setEditingSubtaskId(null)
    setEditingSubtaskTitle('')
    if (clean && clean !== originalTitle) {
      onUpdateSubtask?.(subtaskId, clean)
    }
  }

  const cancelEditSubtask = () => {
    subtaskCancelRef.current = true
    setEditingSubtaskId(null)
    setEditingSubtaskTitle('')
  }

  return (
    <li
      data-todo-id={todo.id}
      className={`group transition-colors ${
        highlighted
          ? 'ring-2 ring-inset ring-blue-500/70 bg-blue-500/[0.04]'
          : isFocusing
            ? 'bg-amber-500/[0.045]'
            : 'hover:bg-[var(--bg-hover)]/60'
      }`}
    >
      <div className="flex items-start gap-3 px-4 py-3">
        <button
          type="button"
          onClick={onToggleDone}
          aria-label={isDone ? '标记为未完成' : '标记为已完成'}
          className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition-colors ${
            isDone
              ? 'border-emerald-500 bg-emerald-500 text-white'
              : isFocusing
                ? 'border-amber-500 text-amber-500 hover:bg-amber-500/15'
                : 'border-[var(--border-strong)] hover:border-blue-500'
          }`}
        >
          {isDone ? (
            <Check className="h-3 w-3 stroke-[2.5]" />
          ) : isFocusing ? (
            <span className="h-2 w-2 rounded-full bg-amber-500" />
          ) : null}
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <button
              type="button"
              onClick={onToggleExpand}
              className={`text-left text-sm leading-snug transition-colors ${
                isDone
                  ? 'text-[var(--text-muted)] line-through'
                  : 'font-medium text-[var(--text-primary)]'
              }`}
            >
              {todo.title}
            </button>

            <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
              {!isDone && showReorder && (onMoveUp || onMoveDown) && (
                <div className="flex items-center transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-within:opacity-100">
                  <button
                    type="button"
                    disabled={!canMoveUp}
                    onClick={onMoveUp}
                    title="同优先级上移"
                    aria-label="同优先级上移"
                    className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-30"
                  >
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={!canMoveDown}
                    onClick={onMoveDown}
                    title="同优先级下移"
                    aria-label="同优先级下移"
                    className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-30"
                  >
                    <ArrowDown className="h-3 w-3" />
                  </button>
                </div>
              )}

              {!isDone && todo.date && todo.date !== today && (
                <button
                  type="button"
                  onClick={() => onUpdate({ date: today })}
                  title={`移到今天 (${today})`}
                  aria-label="移到今天"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:bg-blue-500/10 hover:text-blue-600 dark:hover:text-blue-400 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus:opacity-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span className="hidden sm:inline">移到今天</span>
                </button>
              )}

              {!isDone && todo.date && todo.date >= today && (
                <button
                  type="button"
                  onClick={() => onUpdate({ date: nextWorkday })}
                  title={`移至下一工作日 (${nextWorkday})`}
                  aria-label="移至下一工作日"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus:opacity-100"
                >
                  <CalendarClock className="h-3 w-3" />
                  <span className="hidden sm:inline">下一工作日</span>
                </button>
              )}

              {!isDone && (
                <button
                  type="button"
                  onClick={onToggleInProgress}
                  title={isFocusing ? '取消进行中' : '标记为进行中'}
                  className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] transition-colors ${
                    isFocusing
                      ? 'bg-amber-500/15 font-medium text-amber-700 dark:text-amber-300'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus:opacity-100'
                  }`}
                >
                  <Flame className="h-3 w-3" />
                  <span className="hidden sm:inline">{isFocusing ? '进行中' : '聚焦'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onToggleExpand}
                title="展开详情、子清单与附件"
                className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                aria-label="展开或收起待办详情"
              >
                {expanded ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>

              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  title="删除待办"
                  className="rounded-md p-1 text-[var(--text-muted)] transition-opacity hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus:opacity-100"
                  aria-label="删除待办"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              ) : (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDelete(false)
                      onDelete()
                    }}
                    className="rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-rose-700"
                  >
                    删除
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded-md border border-[var(--border-hairline)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    取消
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium ${PRIORITY_META[todo.priority].badge}`}
            >
              {PRIORITY_META[todo.priority].short}
            </span>

            {project && (
              <span
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${PROJECT_COLORS[project.color].badge}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[project.color].dot}`} />
                {project.name}
                {project.archived ? '（已归档）' : ''}
              </span>
            )}

            {goal && (
              <span className="inline-flex max-w-[180px] items-center gap-1 truncate rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                <Target className="h-3 w-3 shrink-0 text-blue-500" />
                <span className="truncate">{goal.title}</span>
              </span>
            )}

            {todo.subtasks.length > 0 && (
              <span className="inline-flex items-center gap-1 text-[var(--text-muted)] tabular-nums">
                <Check className="h-3 w-3" />
                {subtasksDone}/{todo.subtasks.length}
              </span>
            )}

            {attCount > 0 && (
              <span className="inline-flex items-center gap-0.5 text-[var(--text-muted)] tabular-nums">
                <Paperclip className="h-3 w-3" />
                {attCount}
              </span>
            )}

            {todo.notes.trim() && !expanded && (
              <span className="text-[var(--text-muted)]">· 有备注</span>
            )}

            {todo.recurringRuleId && (
              <span
                title="由周期性重复规则生成"
                className="inline-flex items-center gap-0.5 text-[var(--text-muted)]"
              >
                <Repeat className="h-3 w-3" />
                重复
              </span>
            )}

            {todo.rolledOverFrom && (
              <span className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400 tabular-nums">
                顺延自 {formatShortMonthDay(todo.rolledOverFrom)}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Expandable Details Drawer */}
      {expanded && (
        <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 px-4 py-3.5 pl-11">
          <div className="space-y-3.5">
            <input
              type="text"
              value={editingTitle ?? todo.title}
              onFocus={() => setEditingTitle(todo.title)}
              onChange={(e) => {
                const next = e.target.value
                setEditingTitle(next)
                if (next.trim()) {
                  onUpdate({ title: next })
                }
              }}
              onBlur={() => {
                if (editingTitle !== null) {
                  const clean = editingTitle.trim()
                  if (clean && clean !== todo.title) {
                    onUpdate({ title: clean })
                  }
                  setEditingTitle(null)
                }
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') {
                  e.currentTarget.blur()
                } else if (e.key === 'Escape') {
                  setEditingTitle(null)
                  e.currentTarget.blur()
                }
              }}
              placeholder="待办标题（不能为空）"
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:border-blue-500 focus:outline-none"
            />

            <div className="space-y-2">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <select
                  aria-label="修改优先级"
                  value={todo.priority}
                  onChange={(e) => onUpdate({ priority: e.target.value as Priority })}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-secondary)]"
                >
                  <option value="high">高优 (P1)</option>
                  <option value="medium">中优 (P2)</option>
                  <option value="low">低优 (P3)</option>
                </select>

                <select
                  aria-label="修改项目标签"
                  value={
                    todo.projectId &&
                    (activeProjects.some((p) => p.id === todo.projectId) ||
                      assignedArchivedProject?.id === todo.projectId)
                      ? todo.projectId
                      : ''
                  }
                  onChange={(e) => onUpdate({ projectId: e.target.value || undefined })}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-secondary)]"
                >
                  <option value="">无项目标签</option>
                  {assignedArchivedProject && (
                    <option value={assignedArchivedProject.id}>
                      {assignedArchivedProject.name}（已归档）
                    </option>
                  )}
                  {activeProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="修改关联周目标"
                  value={todo.weeklyGoalId || ''}
                  onChange={(e) => onUpdate({ weeklyGoalId: e.target.value || undefined })}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-secondary)]"
                >
                  <option value="">不关联周目标</option>
                  {hasHistoricalGoal && goal && (
                    <option value={goal.id}>往周目标：{goal.title}</option>
                  )}
                  {weekGoals.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-[156px] flex-1 sm:max-w-[220px]">
                  <MiniCalendarPicker
                    id={`btn-todo-date-${todo.id}`}
                    mode="day"
                    value={todo.date}
                    today={today}
                    onChange={(nextDate) => onUpdate({ date: nextDate })}
                    data={data}
                    fullWidth
                    ariaLabel="调整待办日期"
                  />
                </div>
                {todo.date && (
                  <button
                    type="button"
                    onClick={() => onUpdate({ date: '' })}
                    title="移回待排期收集箱"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Inbox className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <span>移回收集箱</span>
                  </button>
                )}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-muted)]">
                备注
              </label>
              <textarea
                value={todo.notes}
                onChange={(e) => onUpdate({ notes: e.target.value })}
                rows={2}
                placeholder="补充上下文、链接或关键检查点…"
                className="w-full resize-y rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                <span>
                  子清单 {todo.subtasks.length > 0 ? `(${subtasksDone}/${todo.subtasks.length})` : ''}
                </span>
              </div>

              {todo.subtasks.length > 0 && (
                <ul className="mb-2 space-y-1">
                  {todo.subtasks.map((st) => {
                    const isEditingSubtask = editingSubtaskId === st.id
                    return (
                      <li
                        key={st.id}
                        className="group/sub flex items-center justify-between gap-2 rounded-md bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onToggleSubtask(st.id)}
                            aria-label={st.done ? '标记子项为未完成' : '标记子项为已完成'}
                            className="shrink-0"
                          >
                            {st.done ? (
                              <Check className="h-3.5 w-3.5 text-emerald-500" />
                            ) : (
                              <Circle className="h-3.5 w-3.5 text-[var(--border-strong)] hover:text-blue-500" />
                            )}
                          </button>
                          {isEditingSubtask ? (
                            <input
                              type="text"
                              autoFocus
                              value={editingSubtaskTitle}
                              onChange={(e) => setEditingSubtaskTitle(e.target.value)}
                              onBlur={() => {
                                if (subtaskCancelRef.current) {
                                  subtaskCancelRef.current = false
                                  return
                                }
                                commitEditSubtask(st.id, st.title)
                              }}
                              onKeyDown={(e) => {
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  e.currentTarget.blur()
                                } else if (e.key === 'Escape') {
                                  e.preventDefault()
                                  cancelEditSubtask()
                                }
                              }}
                              aria-label="编辑子项标题"
                              className="min-w-0 flex-1 rounded border border-blue-500 bg-[var(--bg-surface)] px-1.5 py-0.5 text-xs text-[var(--text-primary)] focus:outline-none"
                            />
                          ) : (
                            <span
                              onDoubleClick={() => startEditSubtask(st.id, st.title)}
                              title={onUpdateSubtask ? '双击编辑子项' : undefined}
                              className={`min-w-0 flex-1 truncate ${
                                onUpdateSubtask ? 'cursor-text' : ''
                              } ${
                                st.done
                                  ? 'text-[var(--text-muted)] line-through'
                                  : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {st.title}
                            </span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {onUpdateSubtask && !isEditingSubtask && (
                            <button
                              type="button"
                              onClick={() => startEditSubtask(st.id, st.title)}
                              className="rounded p-0.5 text-[var(--text-muted)] transition-opacity hover:text-[var(--text-primary)] [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/sub:opacity-100 [@media(hover:hover)]:focus:opacity-100"
                              aria-label="编辑子项"
                              title="编辑子项"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onDeleteSubtask(st.id)}
                            className="rounded p-0.5 text-[var(--text-muted)] hover:text-rose-500"
                            aria-label="删除子项"
                            title="删除子项"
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
                  value={subtaskDraft}
                  onChange={(e) => onSubtaskDraftChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    if (e.key === 'Enter' && subtaskDraft.trim()) {
                      e.preventDefault()
                      onAddSubtask(subtaskDraft)
                    }
                  }}
                  placeholder="添加子步骤，按 Enter 确认…"
                  className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!subtaskDraft.trim()}
                  onClick={() => onAddSubtask(subtaskDraft)}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                >
                  添加
                </button>
              </div>
            </div>

            {/* Task Attachments */}
            <div className="border-t border-[var(--border-hairline)] pt-3">
              <AttachmentSection
                label="任务附件与交付物"
                attachedIds={todo.attachmentIds || []}
                allAttachments={allAttachments}
                onUploadFile={onUploadFile}
                onAddExternalLink={onAddExternalLink}
                onLinkExisting={onLinkExisting}
                onUnlink={onUnlink}
                onPreview={onPreviewAttachment}
                onRetryUpload={onRetryUpload}
              />
            </div>
          </div>
        </div>
      )}
    </li>
  )
}

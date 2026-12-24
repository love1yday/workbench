import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  CheckSquare,
  Circle,
  Clock,
  CornerDownLeft,
  File as FileIcon,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderArchive,
  FolderKanban,
  Image as ImageIcon,
  Inbox,
  Link2,
  Lock,
  Moon,
  RefreshCw,
  Repeat,
  Search,
  StickyNote,
  Sun,
  Target,
  X,
} from 'lucide-react'
import type {
  ActiveTab,
  AttachmentCategory,
  AttachmentItem,
  Priority,
  ProjectTag,
  TodoItem,
  WeeklyGoal,
  WorkbenchData,
} from '../types'
import { PROJECT_COLORS } from '../utils/colors'
import { formatChineseDate, formatWeekRange, getOverdueDays } from '../utils/dates'
import { CATEGORY_LABELS, formatFileSize } from '../utils/fileHelpers'

export interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  data: WorkbenchData
  today: string
  isRepoConnected: boolean
  theme: 'light' | 'dark'
  onNavigateTab: (tab: ActiveTab) => void
  onJumpToDate: (dateStr: string, todoId?: string) => void
  onJumpToInbox: (todoId?: string) => void
  onJumpToWeek: (weekStart: string) => void
  onPreviewAttachment: (att: AttachmentItem) => void
  onSyncNow: () => void
  onOpenSyncSettings: () => void
  onToggleTheme: () => void
}

type PaletteFilterTab = 'all' | 'todo' | 'note' | 'weekly' | 'file' | 'command'

const FILTER_TABS: Array<{ id: PaletteFilterTab; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'todo', label: '待办' },
  { id: 'note', label: '随手记' },
  { id: 'weekly', label: '周目标与复盘' },
  { id: 'file', label: '文件' },
  { id: 'command', label: '命令' },
]

const PRIORITY_WEIGHT: Record<Priority, number> = {
  high: 0,
  medium: 1,
  low: 2,
}

interface PaletteResultItem {
  id: string
  section: string
  kind: 'command' | 'todo' | 'note' | 'goal' | 'retro' | 'file'
  title: string
  subtitle?: string
  meta?: string
  badge?: { text: string; tone: 'amber' | 'neutral' | 'blue' | 'emerald' }
  project?: ProjectTag
  todoStatus?: TodoItem['status']
  attachmentCategory?: AttachmentCategory
  commandIcon?: React.ComponentType<{ className?: string }>
  onSelect: () => void
}

function getAttachmentIcon(category: AttachmentCategory) {
  switch (category) {
    case 'image':
      return ImageIcon
    case 'pdf':
      return FileText
    case 'office':
      return FileSpreadsheet
    case 'text':
      return FileCode2
    case 'archive':
      return FileArchive
    case 'link':
      return Link2
    default:
      return FileIcon
  }
}

function extractExcerpt(raw: string, query: string, maxLen = 78): string {
  const clean = raw.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  if (!query) {
    return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
  }
  const lower = clean.toLowerCase()
  const idx = lower.indexOf(query)
  if (idx < 0) {
    return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
  }
  const start = Math.max(0, idx - 22)
  const end = Math.min(clean.length, start + maxLen)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < clean.length ? '…' : ''
  return `${prefix}${clean.slice(start, end)}${suffix}`
}

function computeGoalProgressText(goal: WeeklyGoal, linkedTodos: TodoItem[]): string {
  if (goal.progressMode === 'manual') {
    return `手动进度 ${goal.manualProgress}%`
  }
  if (goal.milestones.length > 0) {
    const done = goal.milestones.filter((m) => m.done).length
    const pct = Math.round((done / goal.milestones.length) * 100)
    return `${pct}% · ${done}/${goal.milestones.length} 里程碑`
  }
  if (linkedTodos.length > 0) {
    const done = linkedTodos.filter((t) => t.status === 'done').length
    const pct = Math.round((done / linkedTodos.length) * 100)
    return `${pct}% · ${done}/${linkedTodos.length} 关联待办`
  }
  return '0% · 自动追踪'
}

const CommandPaletteDialog: React.FC<CommandPaletteProps> = ({
  onClose,
  data,
  today,
  isRepoConnected,
  theme,
  onNavigateTab,
  onJumpToDate,
  onJumpToInbox,
  onJumpToWeek,
  onPreviewAttachment,
  onSyncNow,
  onOpenSyncSettings,
  onToggleTheme,
}) => {
  const [query, setQuery] = useState('')
  const [filterTab, setFilterTab] = useState<PaletteFilterTab>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Focus search input on mount
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Close on Escape globally while dialog is open
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', handleGlobalKeyDown)
    return () => document.removeEventListener('keydown', handleGlobalKeyDown)
  }, [onClose])

  const projectMap = useMemo(
    () => new Map(data.projects.map((p) => [p.id, p])),
    [data.projects],
  )

  const linkedTodosByGoal = useMemo(() => {
    const map = new Map<string, TodoItem[]>()
    for (const t of data.todos) {
      if (!t.weeklyGoalId) continue
      const list = map.get(t.weeklyGoalId)
      if (list) list.push(t)
      else map.set(t.weeklyGoalId, [t])
    }
    return map
  }, [data.todos])

  const commands = useMemo<
    Array<{
      id: string
      title: string
      subtitle: string
      keywords: string
      icon: React.ComponentType<{ className?: string }>
      run: () => void
    }>
  >(() => {
    const list: Array<{
      id: string
      title: string
      subtitle: string
      keywords: string
      icon: React.ComponentType<{ className?: string }>
      run: () => void
    }> = [
      {
        id: 'cmd-today',
        title: '回到今日工作台',
        subtitle: `切换到今日（${today}）待办与随手记`,
        keywords: 'today jinri 今日 工作台 首页 待办',
        icon: CheckSquare,
        run: () => onJumpToDate(today),
      },
      {
        id: 'cmd-weekly',
        title: '前往每周目标与复盘',
        subtitle: '查看本周核心目标、里程碑与复盘记录',
        keywords: 'weekly goal retro 周目标 复盘 每周',
        icon: Target,
        run: () => onNavigateTab('weekly'),
      },
      {
        id: 'cmd-files',
        title: '前往文件资料库',
        subtitle: '上传、检索并管理工作附件与网盘外链',
        keywords: 'files attachment 文件 资料库 附件 外链',
        icon: FolderArchive,
        run: () => onNavigateTab('files'),
      },
      {
        id: 'cmd-analytics',
        title: '前往完成度统计',
        subtitle: '查看工作日趋势、热力图与周报导出',
        keywords: 'analytics stats report 完成度 统计 报表 热力图',
        icon: BarChart3,
        run: () => onNavigateTab('analytics'),
      },
      {
        id: 'cmd-recurring',
        title: '前往周期重复任务',
        subtitle: '管理每日、工作日、每周及每月的重复规则',
        keywords: 'recurring repeat 周期 重复 规则 习惯',
        icon: Repeat,
        run: () => onNavigateTab('recurring'),
      },
      {
        id: 'cmd-projects',
        title: '前往项目与标签',
        subtitle: '整理项目分类、归档状态与关联统计',
        keywords: 'projects tags 项目 标签 分类 归档',
        icon: FolderKanban,
        run: () => onNavigateTab('projects'),
      },
    ]

    if (isRepoConnected) {
      list.push({
        id: 'cmd-sync-now',
        title: '立即云端同步',
        subtitle: '与 GitHub 私有仓库同步最新数据与暂存文件',
        keywords: 'sync push pull 同步 云端 推送 拉取',
        icon: RefreshCw,
        run: () => onSyncNow(),
      })
    }

    list.push(
      {
        id: 'cmd-sync-settings',
        title: '打开同步与备份设置',
        subtitle: isRepoConnected
          ? '管理私有仓库 Token、云端历史版本与 JSON 备份'
          : '配置 GitHub 私有仓库多端同步或导出 JSON 备份',
        keywords: 'sync settings backup token history 同步 设置 备份 历史 回溯',
        icon: Lock,
        run: () => onOpenSyncSettings(),
      },
      {
        id: 'cmd-toggle-theme',
        title: '切换浅色/深色外观',
        subtitle: theme === 'dark' ? '当前为深色模式，切换至浅色外观' : '当前为浅色模式，切换至深色外观',
        keywords: 'theme dark light appearance 主题 浅色 深色 夜间 外观',
        icon: theme === 'dark' ? Sun : Moon,
        run: () => onToggleTheme(),
      },
    )

    return list
  }, [
    isRepoConnected,
    onJumpToDate,
    onNavigateTab,
    onOpenSyncSettings,
    onSyncNow,
    onToggleTheme,
    theme,
    today,
  ])

  const results = useMemo<PaletteResultItem[]>(() => {
    const q = query.trim().toLowerCase()
    const items: PaletteResultItem[] = []

    const buildTodoResult = (t: TodoItem, section: string, matchQuery: string): PaletteResultItem => {
      const proj = t.projectId ? projectMap.get(t.projectId) : undefined
      const overdueDays =
        t.date && t.status !== 'done' ? getOverdueDays(t.date, today) : 0
      let badge: PaletteResultItem['badge']
      if (!t.date) {
        badge = { text: '收集箱', tone: 'neutral' }
      } else if (overdueDays > 0) {
        badge = { text: `逾期 ${overdueDays} 天`, tone: 'amber' }
      } else if (t.date === today) {
        badge = { text: '今日', tone: 'blue' }
      }

      let subtitle: string | undefined
      if (matchQuery) {
        const matchedSub = t.subtasks.find((s) => s.title.toLowerCase().includes(matchQuery))
        if (matchedSub && !t.title.toLowerCase().includes(matchQuery)) {
          subtitle = `子任务：${matchedSub.title}`
        } else if (t.notes.toLowerCase().includes(matchQuery) && !t.title.toLowerCase().includes(matchQuery)) {
          subtitle = `备注：${extractExcerpt(t.notes, matchQuery, 64)}`
        } else if (t.notes.trim()) {
          subtitle = extractExcerpt(t.notes, matchQuery, 64)
        }
      } else if (t.notes.trim()) {
        subtitle = extractExcerpt(t.notes, '', 64)
      }

      return {
        id: `todo-${t.id}`,
        section,
        kind: 'todo',
        title: t.title || '未命名待办',
        subtitle,
        meta: t.date || undefined,
        badge,
        project: proj,
        todoStatus: t.status,
        onSelect: () => {
          onClose()
          if (!t.date) {
            onJumpToInbox(t.id)
          } else {
            onJumpToDate(t.date, t.id)
          }
        },
      }
    }

    const buildCommandResult = (cmd: (typeof commands)[number]): PaletteResultItem => ({
      id: cmd.id,
      section: '快捷命令',
      kind: 'command',
      title: cmd.title,
      subtitle: cmd.subtitle,
      commandIcon: cmd.icon,
      onSelect: () => {
        onClose()
        cmd.run()
      },
    })

    // Empty query view: immediately useful defaults
    if (!q) {
      if (filterTab === 'all' || filterTab === 'command') {
        for (const cmd of commands) {
          items.push(buildCommandResult(cmd))
        }
      }

      if (filterTab === 'all' || filterTab === 'todo') {
        const todayPending = data.todos
          .filter((t) => t.date === today && t.status !== 'done')
          .sort(
            (a, b) =>
              PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority] ||
              a.order - b.order,
          )
          .slice(0, filterTab === 'all' ? 5 : 10)
        for (const t of todayPending) {
          items.push(buildTodoResult(t, '今日待办', ''))
        }

        const recentInbox = data.todos
          .filter((t) => t.date === '' && t.status !== 'done')
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, filterTab === 'all' ? 3 : 8)
        for (const t of recentInbox) {
          items.push(buildTodoResult(t, '收集箱', ''))
        }
      }

      if (filterTab === 'note') {
        const recentNotes = Object.entries(data.dailyNotes)
          .filter(([, n]) => Boolean(n?.content?.trim()))
          .sort(([a], [b]) => b.localeCompare(a))
          .slice(0, 10)
        for (const [dateKey, note] of recentNotes) {
          const noteDate = note.date || dateKey
          items.push({
            id: `note-${noteDate}`,
            section: '最近随手记',
            kind: 'note',
            title: `${noteDate} · ${formatChineseDate(noteDate)}`,
            subtitle: extractExcerpt(note.content, '', 80),
            onSelect: () => {
              onClose()
              onJumpToDate(noteDate)
            },
          })
        }
      }

      if (filterTab === 'weekly') {
        const recentGoals = [...data.weeklyGoals]
          .sort((a, b) => b.weekStart.localeCompare(a.weekStart) || b.createdAt.localeCompare(a.createdAt))
          .slice(0, 8)
        for (const g of recentGoals) {
          items.push({
            id: `goal-${g.id}`,
            section: '周目标',
            kind: 'goal',
            title: g.title || '未命名周目标',
            subtitle: computeGoalProgressText(g, linkedTodosByGoal.get(g.id) || []),
            meta: formatWeekRange(g.weekStart),
            project: g.projectId ? projectMap.get(g.projectId) : undefined,
            onSelect: () => {
              onClose()
              onJumpToWeek(g.weekStart)
            },
          })
        }
        const recentRetros = Object.entries(data.weeklyRetros)
          .filter(
            ([, r]) =>
              Boolean(
                r && (r.highlights.trim() || r.blockers.trim() || r.nextWeekFocus.trim()),
              ),
          )
          .sort(([a], [b]) => b.localeCompare(a))
          .slice(0, 5)
        for (const [wsKey, retro] of recentRetros) {
          const ws = retro.weekStart || wsKey
          const summary =
            retro.highlights.trim() || retro.blockers.trim() || retro.nextWeekFocus.trim()
          items.push({
            id: `retro-${ws}`,
            section: '周复盘',
            kind: 'retro',
            title: `${formatWeekRange(ws)} 周复盘`,
            subtitle: extractExcerpt(summary, '', 76),
            meta: ws,
            onSelect: () => {
              onClose()
              onJumpToWeek(ws)
            },
          })
        }
      }

      if (filterTab === 'file') {
        const recentFiles = data.attachments.slice(0, 12)
        for (const att of recentFiles) {
          items.push({
            id: `file-${att.id}`,
            section: '文件资料库',
            kind: 'file',
            title: att.name,
            subtitle: att.notes.trim() || (att.kind === 'link' ? att.externalUrl : undefined),
            meta:
              att.kind === 'link'
                ? '网盘外链'
                : `${CATEGORY_LABELS[att.category]} · ${formatFileSize(att.size)}`,
            project: att.projectId ? projectMap.get(att.projectId) : undefined,
            attachmentCategory: att.category,
            onSelect: () => {
              onClose()
              onPreviewAttachment(att)
            },
          })
        }
      }

      return items
    }

    // Search mode (case-insensitive across selected categories)
    if (filterTab === 'all' || filterTab === 'todo') {
      const matchedTodos = data.todos
        .filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.notes.toLowerCase().includes(q) ||
            t.subtasks.some((s) => s.title.toLowerCase().includes(q)),
        )
        .sort((a, b) => {
          // Prioritize pending over done, then title match, then newest date
          if ((a.status === 'done') !== (b.status === 'done')) {
            return a.status === 'done' ? 1 : -1
          }
          const aTitle = a.title.toLowerCase().includes(q) ? 0 : 1
          const bTitle = b.title.toLowerCase().includes(q) ? 0 : 1
          if (aTitle !== bTitle) return aTitle - bTitle
          return (b.date || '0000-00-00').localeCompare(a.date || '0000-00-00')
        })
        .slice(0, filterTab === 'all' ? 12 : 30)

      for (const t of matchedTodos) {
        items.push(buildTodoResult(t, '待办事项', q))
      }
    }

    if (filterTab === 'all' || filterTab === 'note') {
      const matchedNotes = Object.entries(data.dailyNotes)
        .filter(([dateKey, note]) => {
          if (!note?.content?.trim()) return false
          const d = note.date || dateKey
          return note.content.toLowerCase().includes(q) || d.toLowerCase().includes(q)
        })
        .sort(([a], [b]) => b.localeCompare(a))
        .slice(0, filterTab === 'all' ? 8 : 24)

      for (const [dateKey, note] of matchedNotes) {
        const noteDate = note.date || dateKey
        items.push({
          id: `note-${noteDate}`,
          section: '每日随手记',
          kind: 'note',
          title: `${noteDate} · ${formatChineseDate(noteDate)}`,
          subtitle: extractExcerpt(note.content, q, 82),
          onSelect: () => {
            onClose()
            onJumpToDate(noteDate)
          },
        })
      }
    }

    if (filterTab === 'all' || filterTab === 'weekly') {
      const matchedGoals = data.weeklyGoals
        .filter(
          (g) =>
            g.title.toLowerCase().includes(q) ||
            g.description.toLowerCase().includes(q) ||
            g.milestones.some((m) => m.title.toLowerCase().includes(q)),
        )
        .sort((a, b) => b.weekStart.localeCompare(a.weekStart))
        .slice(0, filterTab === 'all' ? 8 : 20)

      for (const g of matchedGoals) {
        const matchedMilestone = g.milestones.find((m) => m.title.toLowerCase().includes(q))
        const progressText = computeGoalProgressText(g, linkedTodosByGoal.get(g.id) || [])
        const extra =
          matchedMilestone && !g.title.toLowerCase().includes(q)
            ? `里程碑：${matchedMilestone.title}`
            : g.description.toLowerCase().includes(q) && !g.title.toLowerCase().includes(q)
              ? extractExcerpt(g.description, q, 64)
              : undefined

        items.push({
          id: `goal-${g.id}`,
          section: '周目标与复盘',
          kind: 'goal',
          title: g.title || '未命名周目标',
          subtitle: extra ? `${progressText} · ${extra}` : progressText,
          meta: formatWeekRange(g.weekStart),
          project: g.projectId ? projectMap.get(g.projectId) : undefined,
          onSelect: () => {
            onClose()
            onJumpToWeek(g.weekStart)
          },
        })
      }

      const matchedRetros = Object.entries(data.weeklyRetros)
        .filter(([wsKey, r]) => {
          if (!r) return false
          const ws = r.weekStart || wsKey
          const hasText = Boolean(
            r.highlights.trim() || r.blockers.trim() || r.nextWeekFocus.trim(),
          )
          if (!hasText) return false
          return (
            r.highlights.toLowerCase().includes(q) ||
            r.blockers.toLowerCase().includes(q) ||
            r.nextWeekFocus.toLowerCase().includes(q) ||
            ws.toLowerCase().includes(q)
          )
        })
        .sort(([a], [b]) => b.localeCompare(a))
        .slice(0, filterTab === 'all' ? 6 : 16)

      for (const [wsKey, retro] of matchedRetros) {
        const ws = retro.weekStart || wsKey
        let snippet = ''
        if (retro.highlights.toLowerCase().includes(q)) {
          snippet = `亮点：${extractExcerpt(retro.highlights, q, 68)}`
        } else if (retro.blockers.toLowerCase().includes(q)) {
          snippet = `卡点：${extractExcerpt(retro.blockers, q, 68)}`
        } else if (retro.nextWeekFocus.toLowerCase().includes(q)) {
          snippet = `下周重点：${extractExcerpt(retro.nextWeekFocus, q, 68)}`
        } else {
          const fallback =
            retro.highlights.trim() || retro.blockers.trim() || retro.nextWeekFocus.trim()
          snippet = extractExcerpt(fallback, '', 72)
        }

        items.push({
          id: `retro-${ws}`,
          section: '周目标与复盘',
          kind: 'retro',
          title: `${formatWeekRange(ws)} 周复盘`,
          subtitle: snippet,
          meta: ws,
          onSelect: () => {
            onClose()
            onJumpToWeek(ws)
          },
        })
      }
    }

    if (filterTab === 'all' || filterTab === 'file') {
      const matchedFiles = data.attachments
        .filter(
          (att) =>
            att.name.toLowerCase().includes(q) ||
            att.notes.toLowerCase().includes(q) ||
            (att.externalUrl ? att.externalUrl.toLowerCase().includes(q) : false),
        )
        .slice(0, filterTab === 'all' ? 8 : 24)

      for (const att of matchedFiles) {
        items.push({
          id: `file-${att.id}`,
          section: '文件资料库',
          kind: 'file',
          title: att.name,
          subtitle:
            att.notes.trim() ||
            (att.kind === 'link' && att.externalUrl ? att.externalUrl : undefined),
          meta:
            att.kind === 'link'
              ? '网盘外链'
              : `${CATEGORY_LABELS[att.category]} · ${formatFileSize(att.size)}`,
          project: att.projectId ? projectMap.get(att.projectId) : undefined,
          attachmentCategory: att.category,
          onSelect: () => {
            onClose()
            onPreviewAttachment(att)
          },
        })
      }
    }

    if (filterTab === 'all' || filterTab === 'command') {
      for (const cmd of commands) {
        if (
          cmd.title.toLowerCase().includes(q) ||
          cmd.subtitle.toLowerCase().includes(q) ||
          cmd.keywords.toLowerCase().includes(q)
        ) {
          items.push(buildCommandResult(cmd))
        }
      }
    }

    return items
  }, [
    commands,
    data.attachments,
    data.dailyNotes,
    data.todos,
    data.weeklyGoals,
    data.weeklyRetros,
    filterTab,
    linkedTodosByGoal,
    onClose,
    onJumpToDate,
    onJumpToInbox,
    onJumpToWeek,
    onPreviewAttachment,
    projectMap,
    query,
    today,
  ])

  const clampedIndex = results.length > 0 ? Math.min(activeIndex, results.length - 1) : 0

  const scrollIndexIntoView = (idx: number) => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-palette-idx="${idx}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (results.length === 0) return
      const next = (clampedIndex + 1) % results.length
      setActiveIndex(next)
      scrollIndexIntoView(next)
      return
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (results.length === 0) return
      const next = (clampedIndex - 1 + results.length) % results.length
      setActiveIndex(next)
      scrollIndexIntoView(next)
      return
    }

    if (e.key === 'Enter') {
      e.preventDefault()
      const selected = results[clampedIndex]
      if (selected) {
        selected.onSelect()
      }
      return
    }

    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  // Group results sequentially by section label while preserving flat index for keyboard nav
  const groupedSections = useMemo(() => {
    const groups: Array<{
      section: string
      entries: Array<{ item: PaletteResultItem; flatIndex: number }>
    }> = []
    for (let i = 0; i < results.length; i++) {
      const item = results[i]
      const last = groups[groups.length - 1]
      if (last && last.section === item.section) {
        last.entries.push({ item, flatIndex: i })
      } else {
        groups.push({ section: item.section, entries: [{ item, flatIndex: i }] })
      }
    }
    return groups
  }, [results])

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[10vh] pb-6 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        id="command-palette-modal"
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索与快捷命令"
        className="surface-card flex max-h-[76vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Header */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={inputRef}
            id="input-command-palette"
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="搜索待办、随手记、周目标与复盘、文件或输入快捷命令…"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('')
                setActiveIndex(0)
                inputRef.current?.focus()
              }}
              aria-label="清空搜索词"
              className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <kbd className="hidden rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] sm:inline-block">
            ESC
          </kbd>
        </div>

        {/* Category Filter Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-2">
          {FILTER_TABS.map((tab) => {
            const active = filterTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setFilterTab(tab.id)
                  setActiveIndex(0)
                  inputRef.current?.focus()
                }}
                className={`shrink-0 rounded-md px-2.5 py-1 text-xs transition-colors ${
                  active
                    ? 'bg-[var(--text-primary)] font-medium text-[var(--bg-surface)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            )
          })}
        </div>

        {/* Results List */}
        <div ref={listRef} className="flex-1 overflow-y-auto p-2">
          {results.length === 0 ? (
            <div className="px-4 py-12 text-center text-xs text-[var(--text-muted)]">
              {query.trim()
                ? `未找到与「${query.trim()}」匹配的内容`
                : '当前分类下暂无可展示内容'}
            </div>
          ) : (
            <div className="space-y-2">
              {groupedSections.map((group) => (
                <div key={group.section}>
                  <div className="px-2.5 pt-1 pb-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                    {group.section}
                  </div>
                  <div className="space-y-0.5">
                    {group.entries.map(({ item, flatIndex }) => {
                      const isActive = flatIndex === clampedIndex
                      const CommandIcon = item.commandIcon
                      const AttachmentIcon =
                        item.kind === 'file' && item.attachmentCategory
                          ? getAttachmentIcon(item.attachmentCategory)
                          : FileIcon

                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-palette-idx={flatIndex}
                          onMouseEnter={() => setActiveIndex(flatIndex)}
                          onClick={item.onSelect}
                          className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            isActive
                              ? 'bg-blue-500/12 text-[var(--text-primary)] ring-1 ring-blue-500/25'
                              : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          {/* Leading Icon / Status Indicator */}
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                            {item.kind === 'command' && CommandIcon ? (
                              <CommandIcon className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                            ) : item.kind === 'todo' ? (
                              item.todoStatus === 'done' ? (
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                              ) : item.todoStatus === 'in_progress' ? (
                                <Clock className="h-3.5 w-3.5 text-blue-500" />
                              ) : item.badge?.text === '收集箱' ? (
                                <Inbox className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                              ) : (
                                <Circle className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                              )
                            ) : item.kind === 'note' ? (
                              <StickyNote className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                            ) : item.kind === 'goal' ? (
                              <Target className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                            ) : item.kind === 'retro' ? (
                              <BookOpen className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <AttachmentIcon className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                            )}
                          </span>

                          {/* Primary & Secondary Text */}
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`truncate text-xs font-medium ${
                                  item.kind === 'todo' && item.todoStatus === 'done'
                                    ? 'text-[var(--text-muted)] line-through'
                                    : 'text-[var(--text-primary)]'
                                }`}
                              >
                                {item.title}
                              </span>

                              {item.badge && (
                                <span
                                  className={`shrink-0 rounded border px-1.5 py-0.2 text-[10px] font-medium ${
                                    item.badge.tone === 'amber'
                                      ? 'border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                                      : item.badge.tone === 'blue'
                                        ? 'border-blue-500/25 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                                        : item.badge.tone === 'emerald'
                                          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                          : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                                  }`}
                                >
                                  {item.badge.text}
                                </span>
                              )}

                              {item.project && (
                                <span
                                  className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.2 text-[10px] ${PROJECT_COLORS[item.project.color].badge}`}
                                >
                                  <span
                                    className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[item.project.color].dot}`}
                                  />
                                  {item.project.name}
                                </span>
                              )}
                            </div>

                            {item.subtitle && (
                              <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                                {item.subtitle}
                              </div>
                            )}
                          </div>

                          {/* Trailing Meta & Enter Hint */}
                          <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
                            {item.meta && <span className="hidden sm:inline">{item.meta}</span>}
                            {isActive && (
                              <CornerDownLeft className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                            )}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Keyboard Shortcut Footer */}
        <div className="flex items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-4 py-2 text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1 font-mono text-[10px]">
                ↑
              </kbd>
              <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1 font-mono text-[10px]">
                ↓
              </kbd>
              选择
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1 font-mono text-[10px]">
                Enter
              </kbd>
              打开
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1 font-mono text-[10px]">
                Esc
              </kbd>
              关闭
            </span>
          </div>
          <span className="tabular-nums">{results.length} 条结果</span>
        </div>
      </div>
    </div>
  )
}

export const CommandPalette: React.FC<CommandPaletteProps> = (props) => {
  if (!props.open) return null
  return <CommandPaletteDialog {...props} />
}

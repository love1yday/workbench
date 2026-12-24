import type { ProjectTag, TodoItem, WeeklyGoal, WorkbenchData } from '../types'
import {
  addDays,
  formatShortMonthDay,
  formatWeekRange,
  getISOWeekNumber,
  getWeekdayLabel,
  getWeekDates,
  getWeekendDatesOfWeek,
  getWeekStart,
  getWorkdaysOfWeek,
  isValidDateStr,
  isWeekend,
  isWorkday,
} from './dates'

export interface GoalProgressResult {
  percent: number
  mode: 'auto' | 'milestones' | 'slider'
  doneCount: number
  totalCount: number
  label: string
}

export function computeGoalProgress(goal: WeeklyGoal, todos: TodoItem[]): GoalProgressResult {
  if (goal.progressMode === 'auto') {
    const linked = todos.filter((t) => t.weeklyGoalId === goal.id)
    const done = linked.filter((t) => t.status === 'done').length
    const total = linked.length
    const percent = total === 0 ? 0 : Math.round((done / total) * 100)
    return {
      percent,
      mode: 'auto',
      doneCount: done,
      totalCount: total,
      label: total === 0 ? '暂无关联待办' : `${done}/${total} 项关联待办`,
    }
  }

  if (goal.milestones.length > 0) {
    const done = goal.milestones.filter((m) => m.done).length
    const total = goal.milestones.length
    const percent = Math.round((done / total) * 100)
    return {
      percent,
      mode: 'milestones',
      doneCount: done,
      totalCount: total,
      label: `${done}/${total} 个里程碑`,
    }
  }

  const rawManual = Number.isFinite(goal.manualProgress) ? goal.manualProgress : 0
  const clamped = Math.max(0, Math.min(100, Math.round(rawManual)))
  return {
    percent: clamped,
    mode: 'slider',
    doneCount: clamped === 100 ? 1 : 0,
    totalCount: 1,
    label: `手动进度 ${clamped}%`,
  }
}

export interface WeekWorkdayStats {
  weekStart: string
  workdayTotal: number
  workdayDone: number
  workdayInProgress: number
  workdayRate: number | null // null when 0 tasks scheduled on workdays
  weekendTotal: number
  weekendDone: number
}

export function computeWeekWorkdayStats(todos: TodoItem[], weekStart: string): WeekWorkdayStats {
  const workdaySet = new Set(getWorkdaysOfWeek(weekStart))
  const weekendSet = new Set(getWeekendDatesOfWeek(weekStart))

  let workdayTotal = 0
  let workdayDone = 0
  let workdayInProgress = 0
  let weekendTotal = 0
  let weekendDone = 0

  for (const t of todos) {
    if (!t.date) continue
    if (workdaySet.has(t.date)) {
      workdayTotal++
      if (t.status === 'done') workdayDone++
      else if (t.status === 'in_progress') workdayInProgress++
    } else if (weekendSet.has(t.date)) {
      weekendTotal++
      if (t.status === 'done') weekendDone++
    }
  }

  return {
    weekStart,
    workdayTotal,
    workdayDone,
    workdayInProgress,
    workdayRate: workdayTotal === 0 ? null : Math.round((workdayDone / workdayTotal) * 100),
    weekendTotal,
    weekendDone,
  }
}

export interface WeekGoalStats {
  totalGoals: number
  completedGoals: number
  averageProgress: number | null
}

export function computeWeekGoalStats(
  goals: WeeklyGoal[],
  todos: TodoItem[],
  weekStart: string,
): WeekGoalStats {
  const weekGoals = goals.filter((g) => g.weekStart === weekStart)
  if (weekGoals.length === 0) {
    return { totalGoals: 0, completedGoals: 0, averageProgress: null }
  }
  let sum = 0
  let completed = 0
  for (const g of weekGoals) {
    const p = computeGoalProgress(g, todos).percent
    sum += p
    if (p >= 100) completed++
  }
  return {
    totalGoals: weekGoals.length,
    completedGoals: completed,
    averageProgress: Math.round(sum / weekGoals.length),
  }
}

export interface DailyTrendPoint {
  date: string
  shortDate: string
  weekday: string
  done: number
  total: number
  rate: number | null
}

/** Last N workdays (Mon–Fri only) ending on or before referenceDate */
export function computeWorkdayTrend(
  todos: TodoItem[],
  referenceDate: string,
  count = 10,
): DailyTrendPoint[] {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  if (safeCount === 0 || !isValidDateStr(referenceDate)) return []

  const workdays: string[] = []
  let cursor = referenceDate
  const maxSteps = safeCount * 3 + 14
  let steps = 0
  while (workdays.length < safeCount && steps < maxSteps) {
    if (isWorkday(cursor)) {
      workdays.unshift(cursor)
    }
    cursor = addDays(cursor, -1)
    steps++
  }

  const byDate = new Map<string, { done: number; total: number }>()
  for (const t of todos) {
    if (!t.date) continue
    const cur = byDate.get(t.date) || { done: 0, total: 0 }
    cur.total++
    if (t.status === 'done') cur.done++
    byDate.set(t.date, cur)
  }

  return workdays.map((date) => {
    const stat = byDate.get(date) || { done: 0, total: 0 }
    return {
      date,
      shortDate: formatShortMonthDay(date),
      weekday: getWeekdayLabel(date),
      done: stat.done,
      total: stat.total,
      rate: stat.total === 0 ? null : Math.round((stat.done / stat.total) * 100),
    }
  })
}

export interface WeeklyTrendPoint {
  weekStart: string
  label: string
  rangeLabel: string
  workdayRate: number | null
  workdayDone: number
  workdayTotal: number
  goalRate: number | null
  goalCount: number
}

export function computeWeeklyTrend(
  todos: TodoItem[],
  goals: WeeklyGoal[],
  referenceWeekStart: string,
  weeks = 6,
): WeeklyTrendPoint[] {
  const result: WeeklyTrendPoint[] = []
  for (let i = weeks - 1; i >= 0; i--) {
    const ws = addDays(referenceWeekStart, -7 * i)
    const wdStats = computeWeekWorkdayStats(todos, ws)
    const gStats = computeWeekGoalStats(goals, todos, ws)
    const iso = getISOWeekNumber(ws)
    result.push({
      weekStart: ws,
      label: `W${iso.week}`,
      rangeLabel: formatWeekRange(ws),
      workdayRate: wdStats.workdayRate,
      workdayDone: wdStats.workdayDone,
      workdayTotal: wdStats.workdayTotal,
      goalRate: gStats.averageProgress,
      goalCount: gStats.totalGoals,
    })
  }
  return result
}

export interface HeatmapCell {
  date: string
  done: number
  total: number
  rate: number | null
  isWeekend: boolean
  isFuture: boolean
  level: 0 | 1 | 2 | 3 | 4
}

/** Build a Mon-Sun column grid covering `weeks` full weeks ending with the week of `todayStr` */
export function computeHeatmapColumns(
  todos: TodoItem[],
  todayStr: string,
  weeks = 12,
): HeatmapCell[][] {
  const currentWeekStart = getWeekStart(todayStr)
  const firstWeekStart = addDays(currentWeekStart, -7 * (weeks - 1))

  const byDate = new Map<string, { done: number; total: number }>()
  for (const t of todos) {
    if (!t.date) continue
    const cur = byDate.get(t.date) || { done: 0, total: 0 }
    cur.total++
    if (t.status === 'done') cur.done++
    byDate.set(t.date, cur)
  }

  const columns: HeatmapCell[][] = []
  for (let w = 0; w < weeks; w++) {
    const ws = addDays(firstWeekStart, w * 7)
    const dates = getWeekDates(ws)
    const col: HeatmapCell[] = dates.map((date) => {
      const stat = byDate.get(date) || { done: 0, total: 0 }
      const rate = stat.total === 0 ? null : Math.round((stat.done / stat.total) * 100)
      let level: 0 | 1 | 2 | 3 | 4 = 0
      if (stat.done > 0) {
        if (rate !== null && rate >= 95 && stat.done >= 3) level = 4
        else if ((rate !== null && rate >= 75) || stat.done >= 4) level = 3
        else if ((rate !== null && rate >= 45) || stat.done >= 2) level = 2
        else level = 1
      }
      return {
        date,
        done: stat.done,
        total: stat.total,
        rate,
        isWeekend: isWeekend(date),
        isFuture: date > todayStr,
        level,
      }
    })
    columns.push(col)
  }
  return columns
}

export interface ProjectStat {
  projectId: string | null
  name: string
  color: ProjectTag['color'] | 'slate'
  total: number
  done: number
  rate: number
}

export function computeProjectBreakdown(
  todos: TodoItem[],
  projects: ProjectTag[],
  weekStart?: string,
): ProjectStat[] {
  const allowedDates = weekStart ? new Set(getWorkdaysOfWeek(weekStart)) : null
  const filtered = allowedDates
    ? todos.filter((t) => Boolean(t.date) && allowedDates.has(t.date))
    : todos.filter((t) => Boolean(t.date))

  const projectMap = new Map(projects.map((p) => [p.id, p]))
  const buckets = new Map<string, { projectId: string | null; name: string; color: ProjectTag['color'] | 'slate'; total: number; done: number }>()

  for (const t of filtered) {
    const proj = t.projectId ? projectMap.get(t.projectId) : undefined
    const projName = proj ? proj.name.trim() : ''
    const key = proj && projName ? proj.id : '__none__'
    const cur = buckets.get(key) || {
      projectId: key === '__none__' ? null : proj!.id,
      name: key === '__none__' ? '未分类' : projName,
      color: key === '__none__' ? 'slate' : proj!.color,
      total: 0,
      done: 0,
    }
    cur.total++
    if (t.status === 'done') cur.done++
    buckets.set(key, cur)
  }

  return [...buckets.values()]
    .map((b) => ({
      ...b,
      rate: b.total === 0 ? 0 : Math.round((b.done / b.total) * 100),
    }))
    .sort((a, b) => b.total - a.total)
}

export function generateWeeklyMarkdownReport(data: WorkbenchData, weekStart: string): string {
  const iso = getISOWeekNumber(weekStart)
  const weekDates = new Set(getWeekDates(weekStart))
  const wdStats = computeWeekWorkdayStats(data.todos, weekStart)
  const gStats = computeWeekGoalStats(data.weeklyGoals, data.todos, weekStart)
  const weekGoals = data.weeklyGoals.filter((g) => g.weekStart === weekStart)
  const projectMap = new Map(data.projects.map((p) => [p.id, p.name.trim()]))
  const retro = data.weeklyRetros[weekStart]

  const lines: string[] = []
  lines.push(`# 周工作总结（${iso.year} 年第 ${iso.week} 周 · ${formatWeekRange(weekStart)}）`)
  lines.push('')
  lines.push('## 一、本周数据概览（周一至周五工作日口径）')
  lines.push(
    `- **工作日待办完成率**：${wdStats.workdayRate !== null ? `${wdStats.workdayRate}%` : '暂无数据'}（已完成 ${wdStats.workdayDone} / ${wdStats.workdayTotal} 项）`,
  )
  lines.push(
    `- **本周目标达成率**：${gStats.averageProgress !== null ? `${gStats.averageProgress}%` : '暂无目标'}（已达成 ${gStats.completedGoals} / ${gStats.totalGoals} 项）`,
  )
  if (wdStats.weekendTotal > 0) {
    lines.push(`- **周末额外完成**：${wdStats.weekendDone} / ${wdStats.weekendTotal} 项（不计入工作日完成率）`)
  }
  lines.push('')

  lines.push('## 二、本周目标进展')
  if (weekGoals.length === 0) {
    lines.push('- 本周未设定周目标')
  } else {
    for (const g of weekGoals) {
      const prog = computeGoalProgress(g, data.todos)
      const projName = g.projectId ? projectMap.get(g.projectId) : undefined
      const projLabel = projName ? `[${projName}] ` : ''
      const mark = prog.percent >= 100 ? '[x]' : '[ ]'
      lines.push(`- ${mark} ${projLabel}**${g.title}** — ${prog.percent}%（${prog.label}）`)
    }
  }
  lines.push('')

  lines.push('## 三、本周已完成事项')
  const doneTodos = data.todos
    .filter((t) => Boolean(t.date) && weekDates.has(t.date) && t.status === 'done')
    .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)

  if (doneTodos.length === 0) {
    lines.push('- 本周暂无已完成的待办记录')
    lines.push('')
  } else {
    const grouped = new Map<string, { name: string; items: TodoItem[] }>()
    for (const t of doneTodos) {
      const projName = t.projectId ? projectMap.get(t.projectId) : undefined
      const key = t.projectId && projName ? t.projectId : '__none__'
      const groupName = key === '__none__' ? '常规工作' : projName!
      const bucket = grouped.get(key) || { name: groupName, items: [] }
      bucket.items.push(t)
      grouped.set(key, bucket)
    }
    for (const { name: groupName, items } of grouped.values()) {
      lines.push(`### ${groupName}`)
      for (const item of items) {
        const suffix = isWeekend(item.date)
          ? `（周末 ${formatShortMonthDay(item.date)}）`
          : `（${formatShortMonthDay(item.date)}）`
        lines.push(`- ${item.title}${suffix}`)
      }
      lines.push('')
    }
  }

  const pendingTodos = data.todos
    .filter((t) => Boolean(t.date) && weekDates.has(t.date) && t.status !== 'done')
    .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)

  if (pendingTodos.length > 0) {
    lines.push('## 四、未完成 / 进行中事项')
    for (const item of pendingTodos) {
      const stateTag = item.status === 'in_progress' ? '进行中' : '待办'
      const suffix = isWeekend(item.date)
        ? `（周末 ${formatShortMonthDay(item.date)}）`
        : `（${formatShortMonthDay(item.date)}）`
      lines.push(`- [${stateTag}] ${item.title}${suffix}`)
    }
    lines.push('')
  }

  const attachmentMap = new Map(data.attachments.map((a) => [a.id, a.name]))
  const cleanExternalMarkdown = (md: string) =>
    md
      .replace(
        /!\[((?:[^[\]\n\\]|\\.|\[[^\]\n]*\])*)\]\(\s*wb-file:\/\/([^\s)]+)(?:\s+[^)]*)?\)/gi,
        (_m, alt: string, id: string) => {
          const label = attachmentMap.get(id) || alt.replace(/\\([[\]])/g, '$1') || '图片附件'
          return `[图片附件：${label}]`
        },
      )
      .replace(
        /\[((?:[^[\]\n\\]|\\.|\[[^\]\n]*\])*)\]\(\s*wb-file:\/\/([^\s)]+)(?:\s+[^)]*)?\)/gi,
        (_m, label: string, id: string) => {
          const name = attachmentMap.get(id) || label.replace(/\\([[\]])/g, '$1') || '文件附件'
          return `[附件：${name}]`
        },
      )
      .replace(/<?wb-file:\/\/([^\s)>'"]+)>?/gi, (_m, id: string) => {
        const name = attachmentMap.get(id)
        return name ? `[附件：${name}]` : '[内部附件]'
      })

  if (retro && (retro.highlights.trim() || retro.blockers.trim() || retro.nextWeekFocus.trim())) {
    lines.push(`## ${pendingTodos.length > 0 ? '五' : '四'}、周复盘与下周计划`)
    if (retro.highlights.trim()) {
      lines.push('### 本周亮点')
      lines.push(cleanExternalMarkdown(retro.highlights.trim()))
      lines.push('')
    }
    if (retro.blockers.trim()) {
      lines.push('### 遇到卡点')
      lines.push(cleanExternalMarkdown(retro.blockers.trim()))
      lines.push('')
    }
    if (retro.nextWeekFocus.trim()) {
      lines.push('### 下周重点')
      lines.push(cleanExternalMarkdown(retro.nextWeekFocus.trim()))
      lines.push('')
    }
  }

  return lines.join('\n').trim() + '\n'
}

import type { RecurringRule } from '../types'

const WEEKDAY_LABELS = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日']
const WEEKDAY_SHORT = ['', '一', '二', '三', '四', '五', '六', '日']

export function formatDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function parseDateStr(str: string): Date {
  const [y, m, d] = str.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}

export function getTodayStr(): string {
  return formatDateStr(new Date())
}

export function addDays(dateStr: string, delta: number): string {
  const d = parseDateStr(dateStr)
  d.setDate(d.getDate() + delta)
  return formatDateStr(d)
}

/** ISO weekday: 1 = Monday ... 7 = Sunday */
export function getWeekdayISO(dateStr: string): number {
  const day = parseDateStr(dateStr).getDay()
  return day === 0 ? 7 : day
}

export function isWorkday(dateStr: string): boolean {
  const wd = getWeekdayISO(dateStr)
  return wd >= 1 && wd <= 5
}

export function isWeekend(dateStr: string): boolean {
  return !isWorkday(dateStr)
}

export function getWeekdayLabel(dateStr: string): string {
  return WEEKDAY_LABELS[getWeekdayISO(dateStr)]
}

export function getWeekdayShort(isoDay: number): string {
  return WEEKDAY_SHORT[isoDay] || ''
}

/** Monday YYYY-MM-DD of the week containing dateStr */
export function getWeekStart(dateStr: string): string {
  const wd = getWeekdayISO(dateStr)
  return addDays(dateStr, -(wd - 1))
}

export function getWeekDates(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
}

export function getWorkdaysOfWeek(weekStart: string): string[] {
  return Array.from({ length: 5 }, (_, i) => addDays(weekStart, i))
}

export function getWeekendDatesOfWeek(weekStart: string): string[] {
  return [addDays(weekStart, 5), addDays(weekStart, 6)]
}

/**
 * Dates to check when prompting rollover on `dateStr`.
 * On Monday, checks Friday + Sat + Sun so weekend ad-hoc and Friday unfinished items are both caught.
 */
export function getRolloverSourceDates(dateStr: string): string[] {
  const wd = getWeekdayISO(dateStr)
  if (wd === 1) {
    return [addDays(dateStr, -3), addDays(dateStr, -2), addDays(dateStr, -1)]
  }
  return [addDays(dateStr, -1)]
}

/** Returns the next Mon–Fri workday strictly after `dateStr` */
export function getNextWorkday(dateStr: string): string {
  const base = isValidDateStr(dateStr) ? dateStr : getTodayStr()
  const wd = getWeekdayISO(base)
  if (wd === 5) return addDays(base, 3)
  if (wd === 6) return addDays(base, 2)
  return addDays(base, 1)
}

/** Integer calendar days between valid `dateStr` and `todayStr` (> 0 if overdue, else 0) */
export function getOverdueDays(dateStr: string, todayStr: string): number {
  if (!isValidDateStr(dateStr) || !isValidDateStr(todayStr)) return 0
  if (dateStr >= todayStr) return 0
  const [y1, m1, d1] = dateStr.split('-').map(Number)
  const [y2, m2, d2] = todayStr.split('-').map(Number)
  const utc1 = Date.UTC(y1, m1 - 1, d1)
  const utc2 = Date.UTC(y2, m2 - 1, d2)
  return Math.max(0, Math.round((utc2 - utc1) / 86_400_000))
}

export function getRolloverSourceLabel(dateStr: string): string {
  if (!isValidDateStr(dateStr)) return '昨日'
  const wd = getWeekdayISO(dateStr)
  if (wd === 1) return '上个工作日及周末'
  if (wd === 7) return '周六'
  if (wd === 6) return '周五'
  return '昨日'
}

export function formatChineseDate(dateStr: string): string {
  const d = parseDateStr(dateStr)
  return `${d.getMonth() + 1}月${d.getDate()}日 · ${getWeekdayLabel(dateStr)}`
}

export function formatShortMonthDay(dateStr: string): string {
  const d = parseDateStr(dateStr)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

export function formatWeekRange(weekStart: string): string {
  const start = parseDateStr(weekStart)
  const end = parseDateStr(addDays(weekStart, 6))
  const sText = `${start.getMonth() + 1}月${start.getDate()}日`
  const eText =
    start.getMonth() === end.getMonth()
      ? `${end.getDate()}日`
      : `${end.getMonth() + 1}月${end.getDate()}日`
  return `${sText} – ${eText}`
}

export function formatWorkdayRange(weekStart: string): string {
  const start = parseDateStr(weekStart)
  const fri = parseDateStr(addDays(weekStart, 4))
  return `${start.getMonth() + 1}/${start.getDate()} – ${fri.getMonth() + 1}/${fri.getDate()}`
}

export function getISOWeekNumber(dateStr: string): { year: number; week: number } {
  const d = parseDateStr(dateStr)
  const target = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  const dayNum = target.getUTCDay() || 7
  target.setUTCDate(target.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)
  return { year: target.getUTCFullYear(), week }
}

export function getDaysInMonth(year: number, monthIndex0: number): number {
  return new Date(year, monthIndex0 + 1, 0).getDate()
}

export function isValidDateStr(str: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false
  const d = parseDateStr(str)
  return !Number.isNaN(d.getTime()) && formatDateStr(d) === str
}

export function doesRuleMatchDate(rule: RecurringRule, dateStr: string): boolean {
  if (!isValidDateStr(dateStr)) return false
  if (rule.paused) return false
  if (rule.skippedDates.includes(dateStr)) return false

  let startDate: string | undefined
  if (rule.startDate && isValidDateStr(rule.startDate)) {
    startDate = rule.startDate
  } else if (rule.createdAt) {
    const created = new Date(rule.createdAt)
    if (!Number.isNaN(created.getTime())) {
      startDate = formatDateStr(created)
    }
  }
  if (startDate && dateStr < startDate) return false

  const wd = getWeekdayISO(dateStr)
  if (rule.frequency === 'daily') return true
  if (rule.frequency === 'workdays') return wd >= 1 && wd <= 5
  if (rule.frequency === 'weekly') {
    return (rule.weekdays || []).includes(wd)
  }
  if (rule.frequency === 'monthly') {
    const d = parseDateStr(dateStr)
    const lastDay = getDaysInMonth(d.getFullYear(), d.getMonth())
    const rawDay =
      typeof rule.monthDay === 'number' && Number.isFinite(rule.monthDay)
        ? Math.trunc(rule.monthDay)
        : 0
    const targetDay = rawDay <= 0 ? lastDay : Math.min(rawDay, lastDay)
    return d.getDate() === targetDay
  }
  return false
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return '从未'
  const ts = new Date(iso).getTime()
  if (!Number.isFinite(ts)) return '未知'
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 15) return '刚刚'
  if (diffSec < 60) return `${diffSec} 秒前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr} 小时前`
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function describeRuleFrequency(rule: RecurringRule): string {
  switch (rule.frequency) {
    case 'daily':
      return '每天'
    case 'workdays':
      return '每个工作日（周一至周五）'
    case 'weekly': {
      const days = [...(rule.weekdays || [])].sort((a, b) => a - b)
      if (days.length === 0) return '每周（未选日期）'
      return `每周 ${days.map((d) => WEEKDAY_LABELS[d]).join('、')}`
    }
    case 'monthly': {
      const rawDay =
        typeof rule.monthDay === 'number' && Number.isFinite(rule.monthDay)
          ? Math.trunc(rule.monthDay)
          : 0
      return rawDay <= 0 ? '每月最后一天' : `每月 ${Math.min(31, rawDay)} 日`
    }
  }
}

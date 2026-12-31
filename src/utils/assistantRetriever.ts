import type {
  AssistantCitation,
  AttachmentItem,
  DailyNote,
  Priority,
  ProjectTag,
  RecurringRule,
  TaskStatus,
  TodoItem,
  WeeklyGoal,
  WeeklyRetro,
  WorkbenchData,
} from '../types'
import {
  computeGoalProgress,
  computeProjectBreakdown,
  computeWeekGoalStats,
  computeWeekWorkdayStats,
} from './analytics'
import {
  addDays,
  describeRuleFrequency,
  doesRuleMatchDate,
  formatChineseDate,
  formatShortMonthDay,
  formatWeekRange,
  getDaysInMonth,
  getISOWeekNumber,
  getOverdueDays,
  getTodayStr,
  getWeekdayLabel,
  getWeekDates,
  getWeekStart,
  isValidDateStr,
  isWeekend,
  isWorkday,
} from './dates'
import { getCachedFile } from './fileCache'
import { CATEGORY_LABELS, formatFileSize } from './fileHelpers'

export interface RetrievedWorkContext {
  intentSummary: string
  promptContext: string
  instantReply: string
  citations: AssistantCitation[]
  matchedCount: number
}

const MAX_PROMPT_CONTEXT_CHARS = 2800
const MAX_CITATIONS = 8
const MAX_TEXT_ATTACHMENT_BYTES = 200 * 1024
const MAX_READ_TEXT_FILES = 3
const MAX_FILE_EXCERPT_CHARS = 600
const MAX_STRUCTURED_FILE_EXCERPT_CHARS = 500
const MAX_GENERIC_JSON_EXCERPT_CHARS = 450

const PRIORITY_RANK: Record<Priority, number> = {
  high: 0,
  medium: 1,
  low: 2,
}

const PRIORITY_LABEL: Record<Priority, string> = {
  high: '高优',
  medium: '中优',
  low: '低优',
}

const STATUS_LABEL: Record<TaskStatus, string> = {
  done: '已完成',
  in_progress: '进行中',
  todo: '待办',
}

const WEEKDAY_CHAR_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
}

const CN_DIGIT_MAP: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}

type TimeScope =
  | {
      kind: 'day'
      date: string
      label: string
      consumed: string[]
    }
  | {
      kind: 'week'
      weekStart: string
      startDate: string
      endDate: string
      label: string
      consumed: string[]
    }
  | {
      kind: 'range'
      startDate: string
      endDate: string
      label: string
      isMonth?: boolean
      consumed: string[]
    }

interface IntentFlags {
  asksOverdue: boolean
  asksInbox: boolean
  asksRecurring: boolean
  asksGoals: boolean
  asksRetro: boolean
  asksSummary: boolean
  asksFiles: boolean
  asksNotes: boolean
  asksPending: boolean
  asksDone: boolean
  isGreeting: boolean
  isBroadOverview: boolean
  priorityFilter: Priority | null
}

interface LookupMaps {
  projects: Map<string, ProjectTag>
  goals: Map<string, WeeklyGoal>
  attachments: Map<string, AttachmentItem>
  attachmentNames: Map<string, string>
}

interface LoadedTextAttachment {
  attachment: AttachmentItem
  content: string
  excerpt: string
  contentScore: number
}

interface CitationCollector {
  add: (citation: AssistantCitation) => void
  list: () => AssistantCitation[]
}

function normalizeQuery(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0)
    } else if (code === 0x3000) {
      out += ' '
    } else {
      out += raw[i]
    }
  }
  return out.replace(/\s+/g, ' ').trim()
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function parseYmd(dateStr: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateStr.split('-').map(Number)
  return { year: y, month: m, day: d }
}

function makeValidDateStr(year: number, month1: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month1) || !Number.isInteger(day)) return null
  if (year < 1970 || year > 2100 || month1 < 1 || month1 > 12 || day < 1 || day > 31) return null
  const candidate = `${year}-${pad2(month1)}-${pad2(day)}`
  return isValidDateStr(candidate) ? candidate : null
}

function shiftMonth(year: number, month1: number, deltaMonths: number): { year: number; month: number } {
  const total = year * 12 + (month1 - 1) + deltaMonths
  const nextYear = Math.floor(total / 12)
  const nextMonth = ((total % 12) + 12) % 12 + 1
  return { year: nextYear, month: nextMonth }
}

function diffCalendarDays(fromDate: string, toDate: string): number {
  const a = parseYmd(fromDate)
  const b = parseYmd(toDate)
  const utcA = Date.UTC(a.year, a.month - 1, a.day)
  const utcB = Date.UTC(b.year, b.month - 1, b.day)
  return Math.round((utcB - utcA) / 86_400_000)
}

function formatMonthDayCn(dateStr: string): string {
  const { month, day } = parseYmd(dateStr)
  return `${month}月${day}日`
}

function parseChineseNumber(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  if (/^\d+$/.test(s)) {
    const num = Number.parseInt(s, 10)
    return Number.isFinite(num) ? num : null
  }
  if (s === '十') return 10
  if (s.length === 1 && s in CN_DIGIT_MAP) {
    return CN_DIGIT_MAP[s]
  }
  const tenIdx = s.indexOf('十')
  if (tenIdx >= 0) {
    const left = s.slice(0, tenIdx)
    const right = s.slice(tenIdx + 1)
    const tens = left === '' ? 1 : left in CN_DIGIT_MAP ? CN_DIGIT_MAP[left] : null
    const ones = right === '' ? 0 : right in CN_DIGIT_MAP ? CN_DIGIT_MAP[right] : null
    if (tens === null || ones === null) return null
    return tens * 10 + ones
  }
  return null
}

function hasPastCue(q: string): boolean {
  return /做了|干了|做完|完成|回顾|复盘|总结|记录|写了|写过|上传|发了|处理了|推进了|解决|做了什|干了什|干了啥|做过|历史|之前|过去|以前|已做|上周|上月|上个月|去年|昨天|昨日|前天/.test(
    q,
  )
}

function hasFutureCue(q: string): boolean {
  return /要做|计划|安排|准备|打算|将要|待办|还剩|没做|未完成|明天|明日|后天|下周|下月|下个月|明年|即将/.test(
    q,
  )
}

function cleanInternalFileLinks(text: string, attachmentNames: Map<string, string>): string {
  return text
    .replace(
      /!\[((?:[^[\]\n\\]|\\.|\[[^\]\n]*\])*)\]\(\s*wb-file:\/\/([^\s)]+)(?:\s+[^)]*)?\)/gi,
      (_m, alt: string, id: string) => {
        const label = attachmentNames.get(id) || alt.replace(/\\([[\]])/g, '$1') || '图片附件'
        return `[图片附件：${label}]`
      },
    )
    .replace(
      /\[((?:[^[\]\n\\]|\\.|\[[^\]\n]*\])*)\]\(\s*wb-file:\/\/([^\s)]+)(?:\s+[^)]*)?\)/gi,
      (_m, label: string, id: string) => {
        const name = attachmentNames.get(id) || label.replace(/\\([[\]])/g, '$1') || '文件附件'
        return `[附件：${name}]`
      },
    )
    .replace(/<?wb-file:\/\/([^\s)>'"]+)>?/gi, (_m, id: string) => {
      const name = attachmentNames.get(id)
      return name ? `[附件：${name}]` : '[附件]'
    })
}

function extractReferencedAttachmentIds(text: string): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  const re = /wb-file:\/\/([^\s)>'"]+)/gi
  let m: RegExpExecArray | null = re.exec(text)
  while (m) {
    const id = m[1]
    if (id && !seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
    m = re.exec(text)
  }
  return ids
}

function truncateText(text: string, maxLen: number): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (normalized.length <= maxLen) return normalized
  return `${normalized.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

function truncateOneLine(text: string, maxLen: number): string {
  const single = text.replace(/\s+/g, ' ').trim()
  if (single.length <= maxLen) return single
  return `${single.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

function createCitationCollector(): CitationCollector {
  const items: AssistantCitation[] = []
  const seen = new Set<string>()

  const keyFor = (c: AssistantCitation): string => {
    switch (c.kind) {
      case 'date':
        return `date:${c.date ?? ''}`
      case 'todo':
        return `todo:${c.todoId ?? ''}`
      case 'inbox':
        return `inbox:${c.todoId ?? ''}`
      case 'week':
        return `week:${c.weekStart ?? ''}`
      case 'goal':
        return `goal:${c.weekStart ?? ''}:${c.label}`
      case 'file':
        return `file:${c.attachmentId ?? ''}`
    }
  }

  return {
    add(citation: AssistantCitation) {
      if (items.length >= MAX_CITATIONS) return
      const normalized: AssistantCitation = {
        ...citation,
        label: truncateOneLine(citation.label, 26),
      }
      const key = keyFor(normalized)
      if (seen.has(key)) return
      seen.add(key)
      items.push(normalized)
    },
    list() {
      return items
    },
  }
}

function todoToCitation(todo: TodoItem): AssistantCitation {
  if (!todo.date) {
    return {
      kind: 'inbox',
      label: `收集箱 · ${todo.title}`,
      todoId: todo.id,
    }
  }
  return {
    kind: 'todo',
    label: todo.title,
    date: todo.date,
    todoId: todo.id,
  }
}

function buildLookupMaps(data: WorkbenchData): LookupMaps {
  const projects = new Map<string, ProjectTag>()
  for (const p of data.projects) projects.set(p.id, p)

  const goals = new Map<string, WeeklyGoal>()
  for (const g of data.weeklyGoals) goals.set(g.id, g)

  const attachments = new Map<string, AttachmentItem>()
  const attachmentNames = new Map<string, string>()
  for (const a of data.attachments) {
    attachments.set(a.id, a)
    attachmentNames.set(a.id, a.name)
  }

  return { projects, goals, attachments, attachmentNames }
}

function buildPromptContext(today: string, intentSummary: string, sections: string[]): string {
  const header = `今天日期：${today}（${getWeekdayLabel(today)}）\n检索意图：${intentSummary}`
  const parts: string[] = [header]
  let currentLen = header.length

  for (const rawSection of sections) {
    const section = rawSection.trim()
    if (!section) continue
    const sep = '\n\n'
    if (currentLen + sep.length + section.length <= MAX_PROMPT_CONTEXT_CHARS) {
      parts.push(section)
      currentLen += sep.length + section.length
      continue
    }

    const remaining = MAX_PROMPT_CONTEXT_CHARS - currentLen - sep.length - 16
    if (remaining <= 40) break

    const lines = section.split('\n')
    const kept: string[] = []
    let used = 0
    for (const line of lines) {
      const addLen = (kept.length > 0 ? 1 : 0) + line.length
      if (used + addLen > remaining) {
        if (kept.length === 0) {
          kept.push(truncateOneLine(line, remaining))
        }
        break
      }
      kept.push(line)
      used += addLen
    }
    if (kept.length > 0) {
      parts.push(`${kept.join('\n')}\n…（其余内容已折叠）`)
    }
    break
  }

  return parts.join('\n\n')
}

function resolveMonthDayYear(
  month: number,
  day: number,
  today: string,
  yearPrefix: string | undefined,
  pastCue: boolean,
  futureCue: boolean,
): string | null {
  const { year: ty } = parseYmd(today)
  if (yearPrefix === '去年') return makeValidDateStr(ty - 1, month, day)
  if (yearPrefix === '明年') return makeValidDateStr(ty + 1, month, day)
  if (yearPrefix === '今年') return makeValidDateStr(ty, month, day)

  const currentYearCandidate = makeValidDateStr(ty, month, day)
  if (currentYearCandidate) {
    const diff = diffCalendarDays(today, currentYearCandidate)
    if (diff > 0 && ((pastCue && !futureCue) || (diff > 180 && !futureCue))) {
      const prevYearCandidate = makeValidDateStr(ty - 1, month, day)
      if (prevYearCandidate) return prevYearCandidate
    }
    if (diff < -180 && futureCue && !pastCue) {
      const nextYearCandidate = makeValidDateStr(ty + 1, month, day)
      if (nextYearCandidate) return nextYearCandidate
    }
    return currentYearCandidate
  }

  // Handle Feb 29 when current year is non-leap but previous year was leap
  if (pastCue && !futureCue) {
    return makeValidDateStr(ty - 1, month, day)
  }
  return null
}

function resolveWeekdayDate(
  prefix: string | undefined,
  weekdayIso: number,
  today: string,
  pastCue: boolean,
  futureCue: boolean,
): string {
  const thisWeekStart = getWeekStart(today)
  if (prefix) {
    if (prefix.startsWith('上')) {
      return addDays(thisWeekStart, -7 + weekdayIso - 1)
    }
    if (prefix.startsWith('下')) {
      return addDays(thisWeekStart, 7 + weekdayIso - 1)
    }
    if (prefix.startsWith('本') || prefix.startsWith('这')) {
      return addDays(thisWeekStart, weekdayIso - 1)
    }
  }

  const candidate = addDays(thisWeekStart, weekdayIso - 1)
  if (candidate > today && pastCue && !futureCue) {
    return addDays(candidate, -7)
  }
  if (candidate < today && futureCue && !pastCue) {
    return addDays(candidate, 7)
  }
  return candidate
}

const WEEKDAY_FRAGMENT_PATTERN =
  '(?:(?:本周|这周|这一周|上周|上一周|下周|下一周)(?:星期|礼拜)?|(?:这一|上一|下一|这个|上个|下个|本|这|上|下)?(?:星期|礼拜|周))[一二三四五六日天]'

const WEEKDAY_CAPTURE_RE =
  /(?<!每)(?<!每个)(?:(本周|这周|这一周|上周|上一周|下周|下一周)(?:星期|礼拜)?|(这一|上一|下一|这个|上个|下个|本|这|上|下)?(?:星期|礼拜|周))([一二三四五六日天])/

function parseSingleDateFragment(
  raw: string,
  today: string,
  pastCue: boolean,
  futureCue: boolean,
  contextYearMonth?: { year: number; month: number },
): { date: string; label: string } | null {
  const s = raw.trim()
  if (!s) return null

  const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s)
  if (isoMatch) {
    const d = makeValidDateStr(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]))
    if (d) return { date: d, label: formatMonthDayCn(d) }
    return null
  }

  const fullCnMatch = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?$/.exec(s)
  if (fullCnMatch) {
    const d = makeValidDateStr(Number(fullCnMatch[1]), Number(fullCnMatch[2]), Number(fullCnMatch[3]))
    if (d) return { date: d, label: formatMonthDayCn(d) }
    return null
  }

  const mdMatch = /^(去年|今年|明年)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]$/.exec(s)
  if (mdMatch) {
    const d = resolveMonthDayYear(
      Number(mdMatch[2]),
      Number(mdMatch[3]),
      today,
      mdMatch[1],
      pastCue,
      futureCue,
    )
    if (d) return { date: d, label: formatMonthDayCn(d) }
    return null
  }

  const wdMatch = new RegExp(`^${WEEKDAY_CAPTURE_RE.source}$`).exec(s)
  if (wdMatch) {
    const prefix = wdMatch[1] || wdMatch[2]
    const iso = WEEKDAY_CHAR_MAP[wdMatch[3]]
    if (iso) {
      const d = resolveWeekdayDate(prefix, iso, today, pastCue, futureCue)
      return { date: d, label: wdMatch[0] }
    }
  }

  if (/^大前天$/.test(s)) return { date: addDays(today, -3), label: '大前天' }
  if (/^前天$/.test(s)) return { date: addDays(today, -2), label: '前天' }
  if (/^(昨天|昨日)$/.test(s)) return { date: addDays(today, -1), label: '昨天' }
  if (/^(今天|今日|当天)$/.test(s)) return { date: today, label: '今天' }
  if (/^(明天|明日)$/.test(s)) return { date: addDays(today, 1), label: '明天' }
  if (/^后天$/.test(s)) return { date: addDays(today, 2), label: '后天' }
  if (/^大后天$/.test(s)) return { date: addDays(today, 3), label: '大后天' }

  const bareDayMatch = /^(\d{1,2})\s*[日号]$/.exec(s)
  if (bareDayMatch) {
    const day = Number(bareDayMatch[1])
    if (contextYearMonth) {
      const d = makeValidDateStr(contextYearMonth.year, contextYearMonth.month, day)
      if (d) return { date: d, label: formatMonthDayCn(d) }
      return null
    }
    const { year, month, day: todayDay } = parseYmd(today)
    if (day > todayDay && pastCue && !futureCue) {
      const prev = shiftMonth(year, month, -1)
      const d = makeValidDateStr(prev.year, prev.month, day)
      if (d) return { date: d, label: formatMonthDayCn(d) }
      return null
    }
    const d = makeValidDateStr(year, month, day)
    if (d) return { date: d, label: formatMonthDayCn(d) }
  }

  return null
}

function parseTimeScope(query: string, today: string): TimeScope | null {
  const pastCue = hasPastCue(query)
  const futureCue = hasFutureCue(query)
  const thisWeekStart = getWeekStart(today)
  const { year: ty, month: tm, day: td } = parseYmd(today)

  // 1. Explicit two-date range (e.g. 12月20号到24号 / 2026-12-20至2026-12-24 / 周一到周五 / 昨天和今天)
  const dateTokenPattern = `(?:\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{4}\\s*年\\s*\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]|(?:去年|今年|明年)?\\s*\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]|${WEEKDAY_FRAGMENT_PATTERN}|大前天|前天|昨天|昨日|今天|今日|明天|明日|后天|大后天|\\d{1,2}\\s*[日号])`
  const rangeBetweenRe = new RegExp(
    `(?<!每)(${dateTokenPattern})\\s*(?:到|至|~|—|–|和|与|及|跟)\\s*(${dateTokenPattern})`,
  )
  const twoDateMatch = rangeBetweenRe.exec(query)
  if (twoDateMatch) {
    const first = parseSingleDateFragment(twoDateMatch[1], today, pastCue, futureCue)
    if (first) {
      const firstYmd = parseYmd(first.date)
      const second = parseSingleDateFragment(twoDateMatch[2], today, pastCue, futureCue, {
        year: firstYmd.year,
        month: firstYmd.month,
      })
      if (second) {
        const [startDate, endDate] =
          first.date <= second.date ? [first.date, second.date] : [second.date, first.date]
        if (startDate === endDate) {
          return {
            kind: 'day',
            date: startDate,
            label: formatMonthDayCn(startDate),
            consumed: [twoDateMatch[0]],
          }
        }
        return {
          kind: 'range',
          startDate,
          endDate,
          label: `${formatMonthDayCn(startDate)} – ${formatMonthDayCn(endDate)}`,
          consumed: [twoDateMatch[0]],
        }
      }
    }
  }

  // 2. Weekend ranges (本周末 / 这周末 / 上周末 / 下周末)
  const weekendMatch = /(?<!每)(本周|这周|这一周|上周|上一周|下周|下一周)末/.exec(query)
  if (weekendMatch) {
    const p = weekendMatch[1]
    const baseWeekStart =
      p === '上周' || p === '上一周'
        ? addDays(thisWeekStart, -7)
        : p === '下周' || p === '下一周'
          ? addDays(thisWeekStart, 7)
          : thisWeekStart
    return {
      kind: 'range',
      startDate: addDays(baseWeekStart, 5),
      endDate: addDays(baseWeekStart, 6),
      label: `${p}末`,
      consumed: [weekendMatch[0]],
    }
  }

  // 3. Weekday references (checked BEFORE week range so 本周一 doesn't match 本周!)
  // Guard against recurring patterns like 每周一 / 每个周五 / 每周固定
  const wdMatch = WEEKDAY_CAPTURE_RE.exec(query)
  if (wdMatch) {
    const prefix = wdMatch[1] || wdMatch[2]
    const iso = WEEKDAY_CHAR_MAP[wdMatch[3]]
    if (iso) {
      const date = resolveWeekdayDate(prefix, iso, today, pastCue, futureCue)
      return {
        kind: 'day',
        date,
        label: wdMatch[0],
        consumed: [wdMatch[0]],
      }
    }
  }

  // 4. Explicit ISO / slash / dot date (YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD)
  const isoDateRe = /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/
  const isoMatch = isoDateRe.exec(query)
  if (isoMatch) {
    const d = makeValidDateStr(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]))
    if (d) {
      return {
        kind: 'day',
        date: d,
        label: formatMonthDayCn(d),
        consumed: [isoMatch[0]],
      }
    }
  }

  // 5. Explicit Chinese full date (YYYY年M月D日/号)
  const fullCnDateRe = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/
  const fullCnMatch = fullCnDateRe.exec(query)
  if (fullCnMatch) {
    const d = makeValidDateStr(Number(fullCnMatch[1]), Number(fullCnMatch[2]), Number(fullCnMatch[3]))
    if (d) {
      return {
        kind: 'day',
        date: d,
        label: `${fullCnMatch[1]}年${formatMonthDayCn(d)}`,
        consumed: [fullCnMatch[0]],
      }
    }
  }

  // 6. Chinese Month + Day (M月D日/号, supports Arabic or Chinese digits)
  const mdRe = /(去年|今年|明年)?\s*(\d{1,2}|[一二三四五六七八九十]{1,2})\s*月\s*(\d{1,2}|[一二三四五六七八九十]{1,3})\s*[日号]/
  const mdMatch = mdRe.exec(query)
  if (mdMatch) {
    const month = parseChineseNumber(mdMatch[2])
    const day = parseChineseNumber(mdMatch[3])
    if (month !== null && day !== null && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const d = resolveMonthDayYear(month, day, today, mdMatch[1], pastCue, futureCue)
      if (d) {
        return {
          kind: 'day',
          date: d,
          label: formatMonthDayCn(d),
          consumed: [mdMatch[0]],
        }
      }
    }
  }

  // 7. Relative single days (longer phrases before shorter ones)
  const relDayRules: Array<{ re: RegExp; delta: number; label: string }> = [
    { re: /大前天/, delta: -3, label: '大前天' },
    { re: /前天/, delta: -2, label: '前天' },
    { re: /昨天|昨日/, delta: -1, label: '昨天' },
    { re: /今天|今日|当天/, delta: 0, label: '今天' },
    { re: /大后天/, delta: 3, label: '大后天' },
    { re: /后天/, delta: 2, label: '后天' },
    { re: /明天|明日/, delta: 1, label: '明天' },
  ]
  for (const rule of relDayRules) {
    const m = rule.re.exec(query)
    if (m) {
      const date = addDays(today, rule.delta)
      return {
        kind: 'day',
        date,
        label: rule.label,
        consumed: [m[0]],
      }
    }
  }

  // 8. Recent N days / weeks / months (最近N天 / 近N天 / 过去N天 / 最近两周 / 最近半个月)
  const halfMonthMatch = /(?:最近|近|过去)\s*半\s*个?\s*月/.exec(query)
  if (halfMonthMatch) {
    return {
      kind: 'range',
      startDate: addDays(today, -14),
      endDate: today,
      label: '最近半个月（15天）',
      consumed: [halfMonthMatch[0]],
    }
  }

  const recentRe = /(?:最近|近|过去)\s*(\d+|[一二两兩三四五六七八九十]+)\s*(天|日|周|星期|个月)/
  const recentMatch = recentRe.exec(query)
  if (recentMatch) {
    const n = parseChineseNumber(recentMatch[1])
    const unit = recentMatch[2]
    if (n !== null && n >= 1) {
      if (unit === '天' || unit === '日') {
        const days = Math.min(365, n)
        return {
          kind: 'range',
          startDate: addDays(today, -(days - 1)),
          endDate: today,
          label: `最近 ${days} 天`,
          consumed: [recentMatch[0]],
        }
      }
      if (unit === '周' || unit === '星期') {
        const weeks = Math.min(52, n)
        return {
          kind: 'range',
          startDate: addDays(today, -(weeks * 7 - 1)),
          endDate: today,
          label: `最近 ${weeks} 周`,
          consumed: [recentMatch[0]],
        }
      }
      if (unit === '个月') {
        const months = Math.min(12, n)
        return {
          kind: 'range',
          startDate: addDays(today, -(months * 30 - 1)),
          endDate: today,
          label: `最近 ${months} 个月`,
          consumed: [recentMatch[0]],
        }
      }
    }
  }

  // 9. Week ranges (本周 / 这周 / 这一周 / 上周 / 上一周 / 下周 / 下一周)
  const weekRules: Array<{ re: RegExp; offsetWeeks: number; label: string }> = [
    { re: /(?<!每)(上一周|上周)(?!末)/, offsetWeeks: -1, label: '上周' },
    { re: /(?<!每)(下一周|下周)(?!末)(?!版本|方案|文档|初稿)/, offsetWeeks: 1, label: '下周' },
    { re: /(?<!每)(这一周|本周|这周|当周)(?!末)/, offsetWeeks: 0, label: '本周' },
  ]
  for (const rule of weekRules) {
    const m = rule.re.exec(query)
    if (m) {
      const ws = addDays(thisWeekStart, rule.offsetWeeks * 7)
      return {
        kind: 'week',
        weekStart: ws,
        startDate: ws,
        endDate: addDays(ws, 6),
        label: rule.label,
        consumed: [m[0]],
      }
    }
  }

  // 10. Month ranges (YYYY年M月 / 本月 / 这个月 / 上个月 / 上月 / 下个月 / 下月 / M月份 / M月)
  const fullMonthMatch = /(\d{4})\s*年\s*(\d{1,2})\s*月份?(?!\s*\d+\s*[日号])/.exec(query)
  if (fullMonthMatch) {
    const y = Number(fullMonthMatch[1])
    const m = Number(fullMonthMatch[2])
    if (y >= 1970 && y <= 2100 && m >= 1 && m <= 12) {
      const lastDay = getDaysInMonth(y, m - 1)
      return {
        kind: 'range',
        startDate: `${y}-${pad2(m)}-01`,
        endDate: `${y}-${pad2(m)}-${pad2(lastDay)}`,
        label: `${y}年${m}月`,
        isMonth: true,
        consumed: [fullMonthMatch[0]],
      }
    }
  }

  const relMonthRules: Array<{ re: RegExp; deltaMonths: number; labelPrefix: string }> = [
    { re: /(上个月|上月)(?!版本|方案|文档|初稿|设计|需求)/, deltaMonths: -1, labelPrefix: '上个月' },
    { re: /(下个月|下月)(?!版本|方案|文档|初稿|设计|需求)/, deltaMonths: 1, labelPrefix: '下个月' },
    { re: /(这个月|本月|当月)(?!版本|方案|文档|初稿|设计|需求)/, deltaMonths: 0, labelPrefix: '本月' },
  ]
  for (const rule of relMonthRules) {
    const m = rule.re.exec(query)
    if (m) {
      const shifted = shiftMonth(ty, tm, rule.deltaMonths)
      const lastDay = getDaysInMonth(shifted.year, shifted.month - 1)
      return {
        kind: 'range',
        startDate: `${shifted.year}-${pad2(shifted.month)}-01`,
        endDate: `${shifted.year}-${pad2(shifted.month)}-${pad2(lastDay)}`,
        label: `${rule.labelPrefix}（${shifted.year}年${shifted.month}月）`,
        isMonth: true,
        consumed: [m[0]],
      }
    }
  }

  const bareMonthRe =
    /(?<!每)(?<!最近)(?<!过去)(?<!近)(?<!\d)(去年|今年|明年)?\s*(\d{1,2})\s*月份?(?!\s*\d+\s*[日号])(?!\s*版本|\s*方案)/
  const bareMonthMatch = bareMonthRe.exec(query)
  if (bareMonthMatch) {
    const m = Number(bareMonthMatch[2])
    // Ensure not preceded by "个" like "3个月"
    const matchStart = bareMonthMatch.index
    const charBefore = matchStart > 0 ? query[matchStart - 1] : ''
    if (m >= 1 && m <= 12 && charBefore !== '个') {
      let y = ty
      if (bareMonthMatch[1] === '去年') y = ty - 1
      else if (bareMonthMatch[1] === '明年') y = ty + 1
      else if (bareMonthMatch[1] === '今年') y = ty
      else if (m > tm && pastCue && !futureCue) y = ty - 1
      else if (m < tm && futureCue && !pastCue && tm - m >= 6) y = ty + 1
      const lastDay = getDaysInMonth(y, m - 1)
      return {
        kind: 'range',
        startDate: `${y}-${pad2(m)}-01`,
        endDate: `${y}-${pad2(m)}-${pad2(lastDay)}`,
        label: y === ty ? `${m}月` : `${y}年${m}月`,
        isMonth: true,
        consumed: [bareMonthMatch[0]],
      }
    }
  }

  // 11. Bare day of month (e.g. 24号 / 15日) — not preceded by 月/每/# /第/digit
  const bareDayRe = /(?:^|[^\d月每#第])(\d{1,2})\s*[日号](?!\d)/
  const bareDayMatch = bareDayRe.exec(query)
  if (bareDayMatch) {
    const day = Number(bareDayMatch[1])
    if (day >= 1 && day <= 31) {
      let targetYear = ty
      let targetMonth = tm
      if (day > td && pastCue && !futureCue) {
        const prev = shiftMonth(ty, tm, -1)
        targetYear = prev.year
        targetMonth = prev.month
      }
      const d = makeValidDateStr(targetYear, targetMonth, day)
      if (d) {
        const consumedToken = bareDayMatch[0].replace(/^[^\d]+/, '')
        return {
          kind: 'day',
          date: d,
          label: formatMonthDayCn(d),
          consumed: [consumedToken],
        }
      }
    }
  }

  return null
}

function detectIntentFlags(query: string): IntentFlags {
  const q = query.trim()
  const asksOverdue = /逾期|拖延|积压|过期|超期|没按时|之前没做|之前未完|历史未完|遗留任务|未顺延|顺延/.test(q)
  const asksInbox = /收集箱|待排期|未排期|灵感池|灵感箱|inbox/i.test(q)
  const asksRecurring = /重复任务|周期任务|周期性|例行|固定任务|每天固定|每周固定|每月固定|重复规则|每天的重复|每周的重复|recurring/i.test(
    q,
  )
  const asksGoals = /周目标|本周目标|上周目标|下周目标|目标|里程碑|达成率|完成度|okr|kpi/i.test(q)
  const asksRetro = /复盘|亮点|卡点|阻塞|下周重点|下周计划|周报/.test(q)
  const asksSummary = /总结|汇总|周报|月报|概览|回顾|进展|情况|报告|完成率|完成度|统计|效率/.test(q)
  const asksFiles = /文件|附件|文档|资料|资料库|pdf|markdown|\.md|\.txt|\.csv|\.json|外链|网盘|链接|上传/i.test(
    q,
  )
  const asksNotes = /笔记|备忘|日记|随手记|写过|写了什么|纪要/.test(q)
  const asksPending = /还剩|没做|没完成|未完成|未做|待办|待处理|进行中|要做|剩下|还需要|未关闭|还没|未达成/.test(
    q,
  )
  const asksDone = /做了什么|做了啥|干了什么|干了啥|完成了|已完成|做完了|做过|产出|成果|重点/.test(q)
  const isGreeting =
    /^(你好|您好|hi|hello|hey|在吗|哈喽|嗨|早上好|下午好|晚上好|帮帮我|你可以做什么|你能做什么|怎么用)[！!？?。.,\s]*$/i.test(
      q,
    )
  const isBroadOverview =
    /^(最近工作情况|工作概览|整体情况|工作状态|当前状态|现状|工作看板|概览|总结一下工作|最近怎么样)[！!？?。.,\s]*$/i.test(
      q,
    )

  let priorityFilter: Priority | null = null
  if (/高优先级|高优(?:待办|任务|目标|事项)?/.test(q)) {
    priorityFilter = 'high'
  } else if (/低优先级|低优(?:待办|任务|目标|事项)?/.test(q)) {
    priorityFilter = 'low'
  }

  return {
    asksOverdue,
    asksInbox,
    asksRecurring,
    asksGoals,
    asksRetro,
    asksSummary,
    asksFiles,
    asksNotes,
    asksPending,
    asksDone,
    isGreeting,
    isBroadOverview,
    priorityFilter,
  }
}

function matchProjects(query: string, projects: ProjectTag[]): ProjectTag[] {
  const lower = query.toLowerCase()
  const sorted = [...projects]
    .filter((p) => p.name.trim().length > 0)
    .sort((a, b) => b.name.trim().length - a.name.trim().length)

  const matched: ProjectTag[] = []
  for (const project of sorted) {
    const name = project.name.trim()
    const lowerName = name.toLowerCase()
    if (name.length >= 2) {
      if (lower.includes(lowerName)) {
        matched.push(project)
      }
    } else if (
      lower.includes(`${lowerName}项目`) ||
      lower.includes(`项目${lowerName}`) ||
      new RegExp(`(?:^|[\\s「『"'【(])${escapeRegExp(lowerName)}(?:$|[\\s」』"'】)])`, 'i').test(query)
    ) {
      matched.push(project)
    }
  }
  return matched
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const STOP_PHRASES: readonly string[] = [
  '请帮我',
  '帮我查一下',
  '帮我找一下',
  '帮我看一下',
  '帮我搜一下',
  '帮我总结一下',
  '帮我梳理一下',
  '帮我整理一下',
  '帮我汇总一下',
  '帮我列出',
  '帮我查',
  '帮我找',
  '帮我看',
  '帮我搜',
  '帮我',
  '帮忙',
  '请问',
  '麻烦',
  '我想查',
  '我想看',
  '我想找',
  '我想知道',
  '我想',
  '我要',
  '给我看',
  '给我查',
  '给我',
  '查一下',
  '找一下',
  '搜一下',
  '看一下',
  '看下',
  '查查',
  '找找',
  '搜搜',
  '看看',
  '汇总一下',
  '总结一下',
  '梳理一下',
  '整理一下',
  '查询',
  '检索',
  '搜索',
  '查找',
  '查看',
  '列出',
  '展示',
  '告诉我',
  '有没有',
  '有哪些',
  '有什么',
  '是什么',
  '写了什么',
  '写了啥',
  '做了什么',
  '做了啥',
  '干了什么',
  '干了啥',
  '说了什么',
  '讲了什么',
  '包含什么',
  '里面写了',
  '里写了',
  '中写了',
  '是什么情况',
  '怎么样',
  '怎么',
  '如何',
  '为什么',
  '什么',
  '哪些',
  '哪里',
  '哪天',
  '多少',
  '几个',
  '全部',
  '所有',
  '一下',
  '关于',
  '有关',
  '相关的',
  '相关',
  '里面',
  '内容',
  '情况',
  '进展',
  '进度',
  '状态',
  '信息',
  '记录',
  '详情',
  '列表',
  '清单',
  '汇总',
  '总结',
  '概览',
  '回顾',
  '完成度',
  '完成率',
  '达成率',
  '高优先级',
  '低优先级',
  '高优',
  '低优',
  '工作台',
  '工作',
  '待办事项',
  '待办',
  '任务',
  '事项',
  '周目标',
  '目标',
  '里程碑',
  '周报',
  '月报',
  '复盘',
  '卡点',
  '亮点',
  '笔记',
  '日记',
  '备忘',
  '随手记',
  '文档',
  '文件',
  '附件',
  '资料库',
  '资料',
  '外链',
  '项目',
  '收集箱',
  '待排期',
  '未排期',
  '重复规则',
  '周期性',
  '周期',
  '例行',
  '固定',
  '每天',
  '每周',
  '每月',
  '已完成',
  '未完成',
  '没完成',
  '做完了',
  '做完',
  '完成',
  '做过',
  '做了',
  '干了',
  '写过',
  '写了',
  '上传过',
  '上传了',
  '上传',
  '还剩',
  '剩下',
  '没做',
  '未做',
  '还没',
  '进行中',
  '待处理',
  '逾期',
  '拖延',
  '积压',
  '过期',
  '之前',
  '最近',
  '目前',
  '当前',
  '现在',
  '重点',
  '安排',
  '计划',
  '我的',
  '自己',
  '这个',
  '那个',
  '这些',
  '那些',
]

const LEADING_STOP_CHARS = new Set([
  '我',
  '你',
  '他',
  '她',
  '它',
  '的',
  '了',
  '吗',
  '呢',
  '啊',
  '呀',
  '吧',
  '哦',
  '嘛',
  '么',
  '在',
  '是',
  '有',
  '和',
  '与',
  '及',
  '或',
  '跟',
  '对',
  '把',
  '被',
  '给',
  '从',
  '到',
  '都',
  '还',
  '就',
  '也',
  '很',
  '要',
  '会',
  '能',
])

const TRAILING_STOP_CHARS = new Set([
  ...LEADING_STOP_CHARS,
  '里',
  '中',
])

const GRAM_STOP_CHARS = new Set([
  '我',
  '你',
  '的',
  '了',
  '吗',
  '呢',
  '啊',
  '呀',
  '吧',
  '哦',
  '嘛',
  '么',
])

const EN_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'this',
  'that',
  'what',
  'how',
  'are',
  'was',
  'were',
  'have',
  'has',
  'had',
  'about',
  'show',
  'list',
  'find',
  'search',
  'todo',
  'todos',
  'task',
  'tasks',
  'file',
  'files',
  'note',
  'notes',
  'goal',
  'goals',
  'inbox',
])

function stripEdgeStopChars(token: string): string {
  let start = 0
  let end = token.length
  while (start < end && LEADING_STOP_CHARS.has(token[start])) start++
  while (end > start && TRAILING_STOP_CHARS.has(token[end - 1])) end--
  return token.slice(start, end)
}

function extractKeywords(
  query: string,
  consumedTimeStrings: string[],
  matchedProjects: ProjectTag[],
): string[] {
  let working = query

  // Remove matched time expressions
  for (const t of consumedTimeStrings) {
    if (t) working = working.replace(t, ' ')
  }
  // Remove matched project names
  for (const p of matchedProjects) {
    const name = p.name.trim()
    if (name) {
      working = working.replace(new RegExp(escapeRegExp(name), 'gi'), ' ')
    }
  }

  // Replace punctuation with spaces
  working = working.replace(/[？?！!。，,、；;：:""''「」『』【】()（）[\]{}<>《》·•—–~`@#$%^&*+=|\\/\n\r\t]/g, ' ')

  // Strip known Chinese stop phrases (sorted longest first so longer idioms strip cleanly)
  const sortedStop = [...STOP_PHRASES].sort((a, b) => b.length - a.length)
  for (const phrase of sortedStop) {
    working = working.replace(new RegExp(escapeRegExp(phrase), 'g'), ' ')
  }

  // Split by whitespace and also separate ASCII/alphanumeric runs from CJK runs
  const rawChunks = working.split(/\s+/).filter(Boolean)
  const keywords: string[] = []
  const seen = new Set<string>()

  const pushToken = (rawToken: string) => {
    const cleaned = stripEdgeStopChars(rawToken.trim())
    if (!cleaned) return
    const lower = cleaned.toLowerCase()
    if (/^[a-z0-9._-]+$/i.test(cleaned)) {
      if (cleaned.length < 2) return
      if (EN_STOP_WORDS.has(lower)) return
      if (!seen.has(lower)) {
        seen.add(lower)
        keywords.push(lower)
      }
      return
    }
    if (cleaned.length < 2) return
    if (!seen.has(lower)) {
      seen.add(lower)
      keywords.push(cleaned)
    }
  }

  for (const chunk of rawChunks) {
    // Split only on pure particles/conjunctions that do not shatter Chinese compound tech nouns
    const subParts = chunk.split(/[的和与及或跟吗呢吧啊呀嘛么]/).filter(Boolean)
    for (const part of subParts) {
      // Split ASCII/number runs from CJK runs (e.g. "P95延迟" -> "P95", "延迟")
      const segments = part.match(/[a-zA-Z0-9._-]+|[^\sa-zA-Z0-9._-]+/g) || []
      for (const seg of segments) {
        pushToken(seg)
      }
    }
  }

  return keywords.slice(0, 8)
}

function scoreTextMatch(text: string, keywords: string[]): number {
  if (!text || keywords.length === 0) return 0
  const lower = text.toLowerCase()
  let score = 0

  for (const kw of keywords) {
    const lowerKw = kw.toLowerCase()
    if (/^[a-z0-9._-]+$/.test(lowerKw)) {
      if (lowerKw.length <= 2) {
        const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(lowerKw)}(?![a-z0-9])`, 'i')
        if (re.test(lower)) score += 10
      } else if (lower.includes(lowerKw)) {
        score += 10
      }
      continue
    }

    if (lower.includes(lowerKw)) {
      score += lowerKw.length >= 4 ? 12 : 10
      continue
    }

    // For longer Chinese phrases (4+ chars), allow partial bi-gram match when >= 50% coverage & >= 2 distinct grams
    if (lowerKw.length >= 4) {
      const grams = new Set<string>()
      for (let i = 0; i < lowerKw.length - 1; i++) {
        const g = lowerKw.slice(i, i + 2)
        if (!GRAM_STOP_CHARS.has(g[0]) && !GRAM_STOP_CHARS.has(g[1])) {
          grams.add(g)
        }
      }
      if (grams.size >= 2) {
        let hits = 0
        for (const g of grams) {
          if (lower.includes(g)) hits++
        }
        const ratio = hits / grams.size
        if (hits >= 2 && ratio >= 0.5) {
          score += Math.round(6 * ratio)
        }
      }
    }
  }

  return score
}

function extractMatchedExcerpt(text: string, keywords: string[], maxChars: number): string {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized) return ''
  if (keywords.length === 0) return truncateText(normalized, maxChars)

  const lines = normalized.split('\n')
  const matchedIdx: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (scoreTextMatch(lines[i], keywords) > 0) {
      matchedIdx.push(i)
    }
  }

  if (matchedIdx.length === 0) {
    return truncateText(normalized, maxChars)
  }

  const keepLines = new Set<number>()
  for (const idx of matchedIdx) {
    if (idx > 0 && lines[idx - 1].trim()) keepLines.add(idx - 1)
    keepLines.add(idx)
    const isHeading = /^#{1,6}\s/.test(lines[idx].trim())
    const lookAhead = isHeading ? 8 : 2
    let addedAfter = 0
    for (let j = idx + 1; j < lines.length && addedAfter < lookAhead; j++) {
      if (!lines[j].trim()) continue
      // Stop expanding a section heading if we hit the next top-level heading after collecting body lines
      if (isHeading && addedAfter >= 2 && /^#\s/.test(lines[j].trim())) break
      keepLines.add(j)
      addedAfter++
    }
  }

  const sortedIndices = [...keepLines].sort((a, b) => a - b)
  const outLines: string[] = []
  let prev = -2
  let length = 0
  for (const idx of sortedIndices) {
    const line = lines[idx].trimEnd()
    if (!line.trim()) continue
    if (prev >= 0 && idx > prev + 1 && outLines.length > 0) {
      outLines.push('…')
      length += 2
    }
    if (length + line.length + 1 > maxChars) {
      if (outLines.length === 0) {
        outLines.push(truncateOneLine(line, maxChars))
      }
      break
    }
    outLines.push(line)
    length += line.length + 1
    prev = idx
  }

  const result = outLines.join('\n')
  // If only a short title/header matched while the document has much more body, include the opening content
  if (result.length < Math.min(maxChars, 160) && normalized.length > result.length + 40) {
    return truncateText(normalized, maxChars)
  }
  return result
}

const OPENAPI_HTTP_METHODS = [
  'get',
  'post',
  'put',
  'delete',
  'patch',
  'head',
  'options',
] as const

interface OpenApiEndpointEntry {
  method: string
  path: string
  summary: string
  searchText: string
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonAttachment(att: AttachmentItem): boolean {
  return /\.json$/i.test(att.name) || att.mimeType.toLowerCase().includes('json')
}

function isStructuredTextAttachment(att: AttachmentItem): boolean {
  return isJsonAttachment(att) || /\.(yaml|yml|csv|log)$/i.test(att.name)
}

function isCandidateTextAttachment(att: AttachmentItem): boolean {
  if (att.kind !== 'file') return false
  if (!Number.isFinite(att.size) || att.size <= 0 || att.size > MAX_TEXT_ATTACHMENT_BYTES) {
    return false
  }
  const lowerMime = att.mimeType.toLowerCase()
  return (
    att.category === 'text' ||
    /\.(md|markdown|txt|csv|json|log|yaml|yml)$/i.test(att.name) ||
    lowerMime.startsWith('text/') ||
    lowerMime.includes('json')
  )
}

function summarizeOpenApiSpec(
  doc: Record<string, unknown>,
  keywords: string[],
  maxChars: number,
): string | null {
  const openapiVer = typeof doc.openapi === 'string' ? doc.openapi.trim() : ''
  const swaggerVer = typeof doc.swagger === 'string' ? doc.swagger.trim() : ''
  if (!openapiVer && !swaggerVer) return null
  if (!isJsonRecord(doc.paths)) return null

  const specLabel = openapiVer ? `OpenAPI ${openapiVer}` : `Swagger ${swaggerVer}`
  const info = isJsonRecord(doc.info) ? doc.info : null
  const rawTitle = info && typeof info.title === 'string' ? info.title.trim() : ''
  const rawVersion = info && typeof info.version === 'string' ? info.version.trim() : ''
  const title = rawTitle ? truncateOneLine(rawTitle, 48) : '未命名接口文档'
  const versionText = rawVersion
    ? /^\d/.test(rawVersion)
      ? `v${rawVersion}`
      : rawVersion
    : ''
  const versionSuffix = versionText ? `（${truncateOneLine(versionText, 24)}）` : ''

  const endpoints: OpenApiEndpointEntry[] = []
  for (const [pathKey, pathItem] of Object.entries(doc.paths)) {
    if (!isJsonRecord(pathItem)) continue
    for (const method of OPENAPI_HTTP_METHODS) {
      const op = pathItem[method]
      if (!isJsonRecord(op)) continue
      const rawSummary =
        typeof op.summary === 'string' && op.summary.trim()
          ? op.summary.trim()
          : typeof op.operationId === 'string' && op.operationId.trim()
            ? op.operationId.trim()
            : typeof op.description === 'string' && op.description.trim()
              ? op.description.trim()
              : ''
      const tags = Array.isArray(op.tags)
        ? op.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).join(' ')
        : ''
      const upperMethod = method.toUpperCase()
      endpoints.push({
        method: upperMethod,
        path: pathKey,
        summary: rawSummary ? truncateOneLine(rawSummary, 44) : '',
        searchText: `${upperMethod} ${pathKey} ${rawSummary} ${tags}`,
      })
    }
  }

  const orderedEndpoints =
    keywords.length > 0
      ? [...endpoints].sort(
          (a, b) => scoreTextMatch(b.searchText, keywords) - scoreTextMatch(a.searchText, keywords),
        )
      : endpoints

  const header = `接口文档摘要（${specLabel}）：${title}${versionSuffix}，共 ${endpoints.length} 个接口`
  if (orderedEndpoints.length === 0) {
    const desc =
      info && typeof info.description === 'string' && info.description.trim()
        ? `\n说明：${truncateOneLine(info.description, 120)}`
        : ''
    return truncateText(`${header}${desc}`, maxChars)
  }

  const lines: string[] = [`${header}：`]
  let usedLen = lines[0].length
  const moreFooterReserve = 18
  let listedCount = 0

  for (const ep of orderedEndpoints) {
    const line = ep.summary
      ? `- ${ep.method} ${ep.path} — ${ep.summary}`
      : `- ${ep.method} ${ep.path}`
    const remainingCount = orderedEndpoints.length - (listedCount + 1)
    const needed = 1 + line.length + (remainingCount > 0 ? moreFooterReserve : 0)
    if (usedLen + needed > maxChars) {
      if (listedCount === 0) {
        const room = Math.max(
          24,
          maxChars - usedLen - 1 - (remainingCount > 0 ? moreFooterReserve : 0),
        )
        const clipped = truncateOneLine(line, room)
        lines.push(clipped)
        usedLen += 1 + clipped.length
        listedCount++
      }
      break
    }
    lines.push(line)
    usedLen += 1 + line.length
    listedCount++
  }

  if (listedCount < orderedEndpoints.length) {
    const footer = `…其余 ${orderedEndpoints.length - listedCount} 个接口已省略`
    if (usedLen + 1 + footer.length <= maxChars) {
      lines.push(footer)
    } else {
      lines.push('…')
    }
  }

  return truncateText(lines.join('\n'), maxChars)
}

function collectShallowJsonText(value: unknown, out: string[], limit = 30): void {
  if (out.length >= limit || value === null || value === undefined) return
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed) out.push(trimmed.slice(0, 60))
    return
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    out.push(String(value))
    return
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length && out.length < limit; i++) {
      collectShallowJsonText(value[i], out, limit)
    }
    return
  }
  if (isJsonRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (out.length >= limit) break
      out.push(k)
      collectShallowJsonText(v, out, limit)
    }
  }
}

function describeJsonValueBrief(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  if (typeof value === 'string') {
    const clean = value.trim()
    return clean ? truncateOneLine(clean, 48) : '空字符串'
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '空数组'
    const primitives = value
      .slice(0, 4)
      .filter(
        (v): v is string | number | boolean =>
          typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean',
      )
      .map((v) => truncateOneLine(String(v), 20))
      .filter(Boolean)
    if (primitives.length > 0 && primitives.length === Math.min(value.length, 4)) {
      const more = value.length > primitives.length ? ' 等' : ''
      return `数组（${value.length} 项：${primitives.join('、')}${more}）`
    }
    const firstObj = value.find(isJsonRecord)
    if (firstObj) {
      const sampleKeys = Object.keys(firstObj).slice(0, 4)
      const keysHint = sampleKeys.length > 0 ? `，含字段 ${sampleKeys.join('、')}` : ''
      return `数组（${value.length} 项对象${keysHint}）`
    }
    return `数组（${value.length} 项）`
  }
  if (isJsonRecord(value)) {
    const subKeys = Object.keys(value)
    if (subKeys.length === 0) return '空对象'
    const preview = subKeys.slice(0, 5).join('、')
    const more = subKeys.length > 5 ? ' 等' : ''
    return `对象（${subKeys.length} 个字段：${preview}${more}）`
  }
  return ''
}

function formatJsonArrayItemSummary(item: unknown): string {
  if (isJsonRecord(item)) {
    const pairs: string[] = []
    for (const [k, v] of Object.entries(item)) {
      if (pairs.length >= 3) break
      if (typeof v === 'string' && v.trim()) {
        pairs.push(`${k}=${truncateOneLine(v, 24)}`)
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        pairs.push(`${k}=${String(v)}`)
      }
    }
    if (pairs.length > 0) return pairs.join('，')
    const keys = Object.keys(item).slice(0, 4)
    return keys.length > 0 ? `对象（字段：${keys.join('、')}）` : '空对象'
  }
  return describeJsonValueBrief(item)
}

function summarizeGenericJson(parsed: unknown, keywords: string[], maxChars: number): string {
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return 'JSON 数组摘要：共 0 项。'
    }

    const sampleKeysSet = new Set<string>()
    let hasObjectItem = false
    for (let i = 0; i < Math.min(parsed.length, 5); i++) {
      const el = parsed[i]
      if (isJsonRecord(el)) {
        hasObjectItem = true
        for (const k of Object.keys(el)) {
          if (sampleKeysSet.size >= 6) break
          sampleKeysSet.add(k)
        }
      }
    }

    if (!hasObjectItem) {
      const previewItems = parsed
        .slice(0, 12)
        .map((item) => describeJsonValueBrief(item))
        .filter(Boolean)
      const more = parsed.length > previewItems.length ? ' 等' : ''
      return truncateText(
        `JSON 数组摘要：共 ${parsed.length} 项，示例：${previewItems.join('、')}${more}`,
        maxChars,
      )
    }

    const fieldList = [...sampleKeysSet]
    const fieldHint = fieldList.length > 0 ? `（字段：${fieldList.join('、')}）` : ''
    const header = `JSON 数组摘要：共 ${parsed.length} 项${fieldHint}：`

    const scanCap = Math.min(parsed.length, 200)
    const entries = parsed.slice(0, scanCap).map((item) => {
      const summary = formatJsonArrayItemSummary(item)
      let score = 0
      if (keywords.length > 0) {
        const tokens: string[] = [summary]
        collectShallowJsonText(item, tokens, 20)
        score = scoreTextMatch(tokens.join(' '), keywords)
      }
      return { summary, score }
    })
    const ordered =
      keywords.length > 0 ? [...entries].sort((a, b) => b.score - a.score) : entries

    const lines: string[] = [header]
    let usedLen = header.length
    const moreFooterReserve = 16
    let listedCount = 0

    for (const entry of ordered) {
      const line = `- ${entry.summary}`
      const remaining = parsed.length - (listedCount + 1)
      const needed = 1 + line.length + (remaining > 0 ? moreFooterReserve : 0)
      if (usedLen + needed > maxChars) {
        if (listedCount === 0) {
          const room = Math.max(20, maxChars - usedLen - 1 - (remaining > 0 ? moreFooterReserve : 0))
          const clipped = truncateOneLine(line, room)
          lines.push(clipped)
          usedLen += 1 + clipped.length
          listedCount++
        }
        break
      }
      lines.push(line)
      usedLen += 1 + line.length
      listedCount++
    }

    if (listedCount < parsed.length) {
      const footer = `…其余 ${parsed.length - listedCount} 项已省略`
      if (usedLen + 1 + footer.length <= maxChars) {
        lines.push(footer)
      } else {
        lines.push('…')
      }
    }

    return truncateText(lines.join('\n'), maxChars)
  }

  if (isJsonRecord(parsed)) {
    const keys = Object.keys(parsed)
    if (keys.length === 0) {
      return 'JSON 对象摘要：空对象（0 个字段）。'
    }

    const entries = keys.map((key) => {
      const val = parsed[key]
      const brief = describeJsonValueBrief(val)
      let score = 0
      if (keywords.length > 0) {
        const tokens: string[] = [key, brief]
        collectShallowJsonText(val, tokens, 30)
        score = scoreTextMatch(tokens.join(' '), keywords)
      }
      return { key, brief, score }
    })
    const ordered =
      keywords.length > 0 ? [...entries].sort((a, b) => b.score - a.score) : entries

    const header = `JSON 结构摘要（共 ${keys.length} 个顶层字段）：`
    const lines: string[] = [header]
    let usedLen = header.length
    const moreFooterReserve = 18
    let listedCount = 0

    for (const entry of ordered) {
      const line = `- ${entry.key}：${entry.brief}`
      const remaining = keys.length - (listedCount + 1)
      const needed = 1 + line.length + (remaining > 0 ? moreFooterReserve : 0)
      if (usedLen + needed > maxChars) {
        if (listedCount === 0) {
          const room = Math.max(20, maxChars - usedLen - 1 - (remaining > 0 ? moreFooterReserve : 0))
          const clipped = truncateOneLine(line, room)
          lines.push(clipped)
          usedLen += 1 + clipped.length
          listedCount++
        }
        break
      }
      lines.push(line)
      usedLen += 1 + line.length
      listedCount++
    }

    if (listedCount < keys.length) {
      const footer = `…其余 ${keys.length - listedCount} 个字段已省略`
      if (usedLen + 1 + footer.length <= maxChars) {
        lines.push(footer)
      } else {
        lines.push('…')
      }
    }

    return truncateText(lines.join('\n'), maxChars)
  }

  return truncateText(`JSON 摘要：${describeJsonValueBrief(parsed)}`, maxChars)
}

export function summarizeJsonAttachmentContent(
  rawText: string,
  keywords: string[] = [],
  openApiMaxChars = MAX_STRUCTURED_FILE_EXCERPT_CHARS,
  genericMaxChars = MAX_GENERIC_JSON_EXCERPT_CHARS,
): string | null {
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (isJsonRecord(parsed)) {
      const openApiSummary = summarizeOpenApiSpec(parsed, keywords, openApiMaxChars)
      if (openApiSummary) return openApiSummary
    }
    return summarizeGenericJson(parsed, keywords, genericMaxChars)
  } catch {
    return null
  }
}

async function readLocalTextAttachment(att: AttachmentItem): Promise<string | null> {
  if (!isCandidateTextAttachment(att)) return null
  try {
    const blob = await getCachedFile(att.id)
    if (!blob || blob.size <= 0 || blob.size > MAX_TEXT_ATTACHMENT_BYTES) return null
    const buffer = await blob.arrayBuffer()
    const rawText = new TextDecoder('utf-8', { fatal: false }).decode(buffer)
    const stripped = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
    // Guard against mislabeled binary files containing null bytes
    if (stripped.slice(0, 1024).includes('\0')) return null
    const trimmed = stripped.trim()
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

async function loadRelevantTextAttachments(
  candidates: AttachmentItem[],
  keywords: string[],
  maxFiles = MAX_READ_TEXT_FILES,
): Promise<LoadedTextAttachment[]> {
  const results: LoadedTextAttachment[] = []
  const seen = new Set<string>()
  let attempted = 0

  for (const att of candidates) {
    if (attempted >= maxFiles) break
    if (seen.has(att.id) || !isCandidateTextAttachment(att)) continue
    seen.add(att.id)
    attempted++

    const content = await readLocalTextAttachment(att)
    if (!content) continue
    const contentScore = keywords.length > 0 ? scoreTextMatch(content, keywords) : 0
    // If every keyword already matches the filename itself, user is asking about this whole document
    const bodyOnlyKeywords = keywords.filter((kw) => scoreTextMatch(att.name, [kw]) === 0)

    let excerpt: string
    if (isJsonAttachment(att)) {
      const jsonSummary = summarizeJsonAttachmentContent(
        content,
        bodyOnlyKeywords,
        MAX_STRUCTURED_FILE_EXCERPT_CHARS,
        MAX_GENERIC_JSON_EXCERPT_CHARS,
      )
      if (jsonSummary) {
        excerpt = jsonSummary
      } else {
        const compacted = content
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .join(' ')
        excerpt =
          keywords.length === 0 || bodyOnlyKeywords.length === 0
            ? truncateText(compacted, MAX_GENERIC_JSON_EXCERPT_CHARS)
            : extractMatchedExcerpt(content, bodyOnlyKeywords, MAX_GENERIC_JSON_EXCERPT_CHARS)
      }
    } else {
      const maxExcerptChars = isStructuredTextAttachment(att)
        ? MAX_STRUCTURED_FILE_EXCERPT_CHARS
        : MAX_FILE_EXCERPT_CHARS
      excerpt =
        keywords.length === 0 || bodyOnlyKeywords.length === 0
          ? truncateText(content, maxExcerptChars)
          : extractMatchedExcerpt(content, bodyOnlyKeywords, maxExcerptChars)
    }

    results.push({
      attachment: att,
      content,
      excerpt,
      contentScore,
    })
  }

  return results
}

function sortTodosDefault(todos: TodoItem[]): TodoItem[] {
  return [...todos].sort(
    (a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      a.date.localeCompare(b.date) ||
      a.order - b.order,
  )
}

function sortTodosByDateDesc(todos: TodoItem[]): TodoItem[] {
  return [...todos].sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      a.order - b.order,
  )
}

function formatTodoBullet(
  todo: TodoItem,
  maps: LookupMaps,
  options?: {
    showDate?: boolean
    showOverdueFrom?: string
    showNotes?: boolean
    showSubtasksDetail?: boolean
  },
): string {
  const parts: string[] = []
  parts.push(`[${STATUS_LABEL[todo.status]}]`)
  if (todo.priority === 'high') parts.push(`[${PRIORITY_LABEL.high}]`)

  const meta: string[] = []
  if (options?.showDate) {
    if (!todo.date) {
      meta.push('收集箱')
    } else if (options.showOverdueFrom && todo.date < options.showOverdueFrom) {
      const days = getOverdueDays(todo.date, options.showOverdueFrom)
      meta.push(`${formatShortMonthDay(todo.date)} · 逾期 ${days} 天`)
    } else {
      meta.push(formatShortMonthDay(todo.date))
    }
  }

  if (todo.projectId) {
    const proj = maps.projects.get(todo.projectId)
    if (proj && proj.name.trim()) {
      meta.push(`项目：${proj.name.trim()}`)
    }
  }

  if (todo.weeklyGoalId) {
    const goal = maps.goals.get(todo.weeklyGoalId)
    if (goal) {
      meta.push(`目标：${truncateOneLine(goal.title, 18)}`)
    }
  }

  if (todo.subtasks.length > 0) {
    const doneCount = todo.subtasks.filter((s) => s.done).length
    meta.push(`子任务 ${doneCount}/${todo.subtasks.length}`)
  }

  if (todo.attachmentIds && todo.attachmentIds.length > 0) {
    const names = todo.attachmentIds
      .map((id) => maps.attachmentNames.get(id))
      .filter((n): n is string => Boolean(n))
    if (names.length > 0) {
      meta.push(`附件：${names.slice(0, 2).join('、')}`)
    }
  }

  const metaSuffix = meta.length > 0 ? `（${meta.join('；')}）` : ''
  let line = `- ${parts.join('')} ${todo.title}${metaSuffix}`

  if (options?.showNotes && todo.notes.trim()) {
    const cleanNote = truncateOneLine(cleanInternalFileLinks(todo.notes, maps.attachmentNames), 90)
    if (cleanNote) {
      line += `\n  - 备注：${cleanNote}`
    }
  }

  if (options?.showSubtasksDetail && todo.subtasks.length > 0) {
    const pendingSubs = todo.subtasks.filter((s) => !s.done)
    if (pendingSubs.length > 0 && todo.status !== 'done') {
      const preview = pendingSubs
        .slice(0, 2)
        .map((s) => s.title)
        .join('；')
      const more = pendingSubs.length > 2 ? ` 等 ${pendingSubs.length} 项` : ''
      line += `\n  - 待完成子任务：${preview}${more}`
    }
  }

  return line
}

function formatAttachmentBullet(att: AttachmentItem, maps: LookupMaps): string {
  const cat = CATEGORY_LABELS[att.category] || '文件'
  const proj = att.projectId ? maps.projects.get(att.projectId)?.name.trim() : undefined
  const meta: string[] = [cat]
  if (att.kind === 'file' && att.size > 0) meta.push(formatFileSize(att.size))
  if (att.date) meta.push(formatShortMonthDay(att.date))
  if (proj) meta.push(`项目：${proj}`)
  const noteSnippet = att.notes.trim() ? ` — ${truncateOneLine(att.notes, 60)}` : ''
  return `- **${att.name}**（${meta.join(' · ')}）${noteSnippet}`
}

function filterByProjects<T extends { projectId?: string }>(items: T[], projectIds: Set<string>): T[] {
  if (projectIds.size === 0) return items
  return items.filter((item) => Boolean(item.projectId && projectIds.has(item.projectId)))
}

function filterTodosByPriority(todos: TodoItem[], priorityFilter: Priority | null): TodoItem[] {
  if (!priorityFilter) return todos
  return todos.filter((t) => t.priority === priorityFilter)
}

function buildProjectFilterLabel(matchedProjects: ProjectTag[]): string {
  if (matchedProjects.length === 0) return ''
  return `（限定项目：${matchedProjects.map((p) => p.name.trim()).join('、')}）`
}

function formatLoadedTextSections(loaded: LoadedTextAttachment[], maxCharsPerFile: number): string[] {
  const lines: string[] = []
  for (const item of loaded) {
    lines.push(`#### 本地文档内容：${item.attachment.name}`)
    lines.push(truncateText(item.excerpt, maxCharsPerFile))
  }
  return lines
}

async function buildDayResult(
  targetDate: string,
  dayLabel: string,
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
  matchedProjects: ProjectTag[],
  keywords: string[],
  flags: IntentFlags,
): Promise<RetrievedWorkContext> {
  const citations = createCitationCollector()
  const projectIds = new Set(matchedProjects.map((p) => p.id))
  const projNote = buildProjectFilterLabel(matchedProjects)
  const isToday = targetDate === today
  const headingDate = `${formatChineseDate(targetDate)}${isToday ? '（今天）' : ''}`

  citations.add({
    kind: 'date',
    label: isToday ? `今天（${formatMonthDayCn(targetDate)}）` : formatMonthDayCn(targetDate),
    date: targetDate,
  })

  let dayTodos = filterByProjects(
    data.todos.filter((t) => t.date === targetDate),
    projectIds,
  )
  const totalBeforePriority = dayTodos.length
  if (flags.priorityFilter) {
    const filtered = filterTodosByPriority(dayTodos, flags.priorityFilter)
    if (filtered.length > 0) dayTodos = filtered
  }

  // If keywords were also given on a specific day, compute matches so we can highlight them
  const keywordMatchedTodos =
    keywords.length > 0
      ? dayTodos.filter((t) => {
          const text = [t.title, t.notes, ...t.subtasks.map((s) => s.title)].join(' ')
          return scoreTextMatch(text, keywords) > 0
        })
      : []

  const effectiveTodos = keywordMatchedTodos.length > 0 ? keywordMatchedTodos : dayTodos

  const doneTodos = sortTodosDefault(effectiveTodos.filter((t) => t.status === 'done'))
  const inProgressTodos = sortTodosDefault(effectiveTodos.filter((t) => t.status === 'in_progress'))
  const todoTodos = sortTodosDefault(effectiveTodos.filter((t) => t.status === 'todo'))
  const pendingTodos = [...inProgressTodos, ...todoTodos]

  const dailyNote: DailyNote | undefined = data.dailyNotes[targetDate]
  const cleanNoteText =
    dailyNote && dailyNote.content.trim()
      ? cleanInternalFileLinks(dailyNote.content.trim(), maps.attachmentNames)
      : ''

  // Attachments uploaded on that date OR referenced in that day's todos / note
  const linkedAttIds = new Set<string>()
  for (const t of effectiveTodos) {
    for (const id of t.attachmentIds || []) linkedAttIds.add(id)
  }
  if (dailyNote?.content) {
    for (const id of extractReferencedAttachmentIds(dailyNote.content)) linkedAttIds.add(id)
  }

  const dayAttachments = data.attachments.filter((a) => {
    const matchesDate = a.date === targetDate && (projectIds.size === 0 || (a.projectId && projectIds.has(a.projectId)))
    const matchesLinked = linkedAttIds.has(a.id)
    return matchesDate || matchesLinked
  })

  // Load local cached text attachments when asking about files/notes/keywords or when day has text attachments
  const shouldReadDayFiles =
    dayAttachments.some(isCandidateTextAttachment) &&
    (flags.asksFiles || flags.asksNotes || keywords.length > 0 || (effectiveTodos.length === 0 && !cleanNoteText))
  const loadedFiles = shouldReadDayFiles
    ? await loadRelevantTextAttachments(dayAttachments, keywords, MAX_READ_TEXT_FILES)
    : []

  // For future dates with no materialized todos, check recurring rules that match that date
  const futureRecurring =
    targetDate > today
      ? filterByProjects(
          data.recurringRules.filter((r) => doesRuleMatchDate(r, targetDate)),
          projectIds,
        )
      : []

  const matchedCount =
    effectiveTodos.length +
    (cleanNoteText ? 1 : 0) +
    dayAttachments.length +
    futureRecurring.length

  // Populate citations
  const citationTodoOrder = flags.asksPending && !flags.asksDone ? [...pendingTodos, ...doneTodos] : [...doneTodos, ...pendingTodos]
  for (const t of citationTodoOrder.slice(0, 5)) {
    citations.add(todoToCitation(t))
  }
  for (const a of dayAttachments.slice(0, 2)) {
    citations.add({ kind: 'file', label: a.name, attachmentId: a.id })
  }

  const intentSummary = `查询 ${targetDate}（${dayLabel}）的工作记录${projNote}${
    flags.asksPending && !flags.asksDone ? '（侧重未完成待办）' : ''
  }${keywords.length > 0 ? `（关键词：${keywords.join('、')}）` : ''}`

  if (matchedCount === 0) {
    const emptyMsg = `在 **${headingDate}**（\`${targetDate}\`）${projNote}暂无待办、每日笔记或附件记录。`
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, [
        `日期：${targetDate}（${getWeekdayLabel(targetDate)}）`,
        `查询结果：当日${projNote}无任何待办、笔记或附件记录。`,
      ]),
      instantReply: emptyMsg,
      citations: citations.list(),
      matchedCount: 0,
    }
  }

  const replyLines: string[] = []
  const ctxSections: string[] = []

  replyLines.push(`### ${headingDate}${projNote}`)
  const summaryParts: string[] = []
  if (effectiveTodos.length > 0) {
    summaryParts.push(
      `待办共 **${effectiveTodos.length}** 项（已完成 ${doneTodos.length}、进行中 ${inProgressTodos.length}、待办 ${todoTodos.length}）`,
    )
  } else {
    summaryParts.push('当日暂无待办事项')
  }
  if (cleanNoteText) summaryParts.push('有当日笔记')
  if (dayAttachments.length > 0) summaryParts.push(`关联文件/外链 ${dayAttachments.length} 项`)
  if (flags.priorityFilter && effectiveTodos.length < totalBeforePriority) {
    summaryParts.push(`已按${PRIORITY_LABEL[flags.priorityFilter]}筛选，当日全部共 ${totalBeforePriority} 项`)
  }
  if (keywords.length > 0 && keywordMatchedTodos.length === 0 && dayTodos.length > 0) {
    summaryParts.push(`未在当日待办中直接匹配「${keywords.join('、')}」，以下列出当日全部记录`)
  }
  replyLines.push(summaryParts.join('；') + '。')

  ctxSections.push(
    `目标日期：${targetDate}（${getWeekdayLabel(targetDate)}）${isToday ? ' [今天]' : ''}${projNote}\n统计：待办 ${effectiveTodos.length} 项（已完成 ${doneTodos.length}、进行中 ${inProgressTodos.length}、待办 ${todoTodos.length}），笔记 ${cleanNoteText ? '有' : '无'}，附件 ${dayAttachments.length} 项。`,
  )

  const renderPendingSection = () => {
    if (pendingTodos.length === 0) return
    const header = '#### 未完成 / 进行中'
    const items = pendingTodos.map((t) =>
      formatTodoBullet(t, maps, { showNotes: true, showSubtasksDetail: true }),
    )
    replyLines.push('', header, ...items)
    ctxSections.push(`未完成待办（${pendingTodos.length} 项）：\n${items.join('\n')}`)
  }

  const renderDoneSection = () => {
    if (doneTodos.length === 0) return
    const header = '#### 已完成事项'
    const items = doneTodos.map((t) => formatTodoBullet(t, maps, { showNotes: true }))
    replyLines.push('', header, ...items)
    ctxSections.push(`已完成待办（${doneTodos.length} 项）：\n${items.join('\n')}`)
  }

  if (flags.asksPending && !flags.asksDone) {
    if (pendingTodos.length === 0 && doneTodos.length > 0) {
      replyLines.push('', `当日所有 ${doneTodos.length} 项待办均已完成。`)
    }
    renderPendingSection()
    renderDoneSection()
  } else {
    renderDoneSection()
    renderPendingSection()
  }

  if (futureRecurring.length > 0) {
    const recLines = futureRecurring.map(
      (r) => `- [例行规则] ${r.title}（${describeRuleFrequency(r)}）`,
    )
    replyLines.push('', '#### 当日预计触发的重复任务', ...recLines)
    ctxSections.push(`预计重复任务：\n${recLines.join('\n')}`)
  }

  if (cleanNoteText) {
    const noteExcerpt = extractMatchedExcerpt(cleanNoteText, keywords, 600)
    replyLines.push('', '#### 当日笔记', noteExcerpt)
    ctxSections.push(`当日笔记：\n${truncateText(noteExcerpt, 550)}`)
  }

  if (dayAttachments.length > 0) {
    const attLines = dayAttachments.slice(0, 6).map((a) => formatAttachmentBullet(a, maps))
    replyLines.push('', '#### 当日文件与附件', ...attLines)
    ctxSections.push(`关联文件/外链：\n${attLines.join('\n')}`)
  }

  if (loadedFiles.length > 0) {
    const fileSections = formatLoadedTextSections(loadedFiles, 600)
    replyLines.push('', ...fileSections)
    ctxSections.push(formatLoadedTextSections(loadedFiles, 450).join('\n'))
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, ctxSections),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount,
  }
}

async function buildWeekResult(
  weekStart: string,
  weekLabel: string,
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
  matchedProjects: ProjectTag[],
  keywords: string[],
  flags: IntentFlags,
): Promise<RetrievedWorkContext> {
  const citations = createCitationCollector()
  const projectIds = new Set(matchedProjects.map((p) => p.id))
  const projNote = buildProjectFilterLabel(matchedProjects)
  const iso = getISOWeekNumber(weekStart)
  const rangeLabel = formatWeekRange(weekStart)
  const weekDates = getWeekDates(weekStart)
  const weekDateSet = new Set(weekDates)
  const startDate = weekDates[0]
  const endDate = weekDates[6]

  citations.add({
    kind: 'week',
    label: `${weekLabel}（${rangeLabel}）`,
    weekStart,
  })

  const scopedTodosAll = filterByProjects(data.todos, projectIds)
  const wdStats = computeWeekWorkdayStats(scopedTodosAll, weekStart)
  const weekGoalsAll = filterByProjects(
    data.weeklyGoals.filter((g) => g.weekStart === weekStart),
    projectIds,
  )
  const gStats = computeWeekGoalStats(weekGoalsAll, data.todos, weekStart)
  const breakdown = computeProjectBreakdown(scopedTodosAll, data.projects, weekStart)

  let weekTodos = scopedTodosAll.filter((t) => Boolean(t.date) && weekDateSet.has(t.date))
  if (flags.priorityFilter) {
    const filtered = filterTodosByPriority(weekTodos, flags.priorityFilter)
    if (filtered.length > 0) weekTodos = filtered
  }
  if (keywords.length > 0) {
    const kwMatched = weekTodos.filter(
      (t) => scoreTextMatch([t.title, t.notes, ...t.subtasks.map((s) => s.title)].join(' '), keywords) > 0,
    )
    if (kwMatched.length > 0) weekTodos = kwMatched
  }

  const doneTodos = sortTodosDefault(weekTodos.filter((t) => t.status === 'done'))
  const pendingTodos = sortTodosDefault(weekTodos.filter((t) => t.status !== 'done'))

  const retro: WeeklyRetro | undefined = data.weeklyRetros[weekStart]
  const hasRetro = Boolean(
    retro && (retro.highlights.trim() || retro.blockers.trim() || retro.nextWeekFocus.trim()),
  )

  // If asking about next week, also pull current week's nextWeekFocus from retro!
  const thisWeekStart = getWeekStart(today)
  const carryOverFocus =
    weekStart === addDays(thisWeekStart, 7)
      ? data.weeklyRetros[thisWeekStart]?.nextWeekFocus?.trim() || ''
      : ''

  const weekNotes: Array<{ date: string; content: string }> = []
  for (const d of [...weekDates].reverse()) {
    const note = data.dailyNotes[d]
    if (note && note.content.trim()) {
      weekNotes.push({
        date: d,
        content: cleanInternalFileLinks(note.content.trim(), maps.attachmentNames),
      })
    }
  }

  const weekAttachments = filterByProjects(
    data.attachments.filter((a) => a.date >= startDate && a.date <= endDate),
    projectIds,
  )

  const loadedFiles =
    flags.asksFiles && weekAttachments.some(isCandidateTextAttachment)
      ? await loadRelevantTextAttachments(weekAttachments, keywords, MAX_READ_TEXT_FILES)
      : []

  const matchedCount =
    weekTodos.length +
    weekGoalsAll.length +
    (hasRetro ? 1 : 0) +
    (carryOverFocus ? 1 : 0) +
    weekNotes.length +
    weekAttachments.length

  // Populate citations
  for (const g of weekGoalsAll.slice(0, 3)) {
    citations.add({ kind: 'goal', label: g.title, weekStart })
  }
  const citeTodos = flags.asksPending && !flags.asksDone ? pendingTodos : [...doneTodos, ...pendingTodos]
  for (const t of citeTodos.slice(0, 3)) {
    citations.add(todoToCitation(t))
  }
  for (const a of weekAttachments.slice(0, 2)) {
    citations.add({ kind: 'file', label: a.name, attachmentId: a.id })
  }

  const intentSummary = `${weekLabel}（${iso.year}年 W${iso.week} · ${rangeLabel}）工作总结与目标进度${projNote}`

  if (matchedCount === 0) {
    const emptyMsg = `**${weekLabel}（${iso.year} 年第 ${iso.week} 周 · ${rangeLabel}）**${projNote}暂无待办、周目标、复盘或笔记记录。`
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, [
        `周期：${weekLabel}（${startDate} 至 ${endDate}）${projNote}`,
        '查询结果：该周暂无任何待办、周目标、复盘或笔记记录。',
      ]),
      instantReply: emptyMsg,
      citations: citations.list(),
      matchedCount: 0,
    }
  }

  const replyLines: string[] = []
  const ctxSections: string[] = []

  const workdayRateStr = wdStats.workdayRate !== null ? `${wdStats.workdayRate}%` : '暂无数据'
  const goalRateStr = gStats.averageProgress !== null ? `${gStats.averageProgress}%` : '暂无目标'

  replyLines.push(`### ${weekLabel}概览（${iso.year} 年第 ${iso.week} 周 · ${rangeLabel}）${projNote}`)
  const overviewBullets = [
    `- **工作日待办完成率**：${workdayRateStr}（已完成 ${wdStats.workdayDone} / ${wdStats.workdayTotal} 项${wdStats.workdayInProgress > 0 ? `，进行中 ${wdStats.workdayInProgress} 项` : ''}）`,
    `- **周目标平均进度**：${goalRateStr}（已达成 ${gStats.completedGoals} / ${gStats.totalGoals} 项）`,
  ]
  if (wdStats.weekendTotal > 0) {
    overviewBullets.push(`- **周末事项**：已完成 ${wdStats.weekendDone} / ${wdStats.weekendTotal} 项（不计入工作日完成率）`)
  }
  replyLines.push(...overviewBullets)

  ctxSections.push(
    `周期：${weekLabel}（${iso.year}年第${iso.week}周，${startDate} ~ ${endDate}）${projNote}\n${overviewBullets.join('\n')}`,
  )

  // Weekly goals section
  const renderGoals = () => {
    if (weekGoalsAll.length === 0) {
      if (flags.asksGoals) {
        replyLines.push('', '#### 周目标进展', `- ${weekLabel}暂未设定周目标。`)
      }
      return
    }
    const goalLines: string[] = []
    for (const g of weekGoalsAll) {
      const prog = computeGoalProgress(g, data.todos)
      const proj = g.projectId ? maps.projects.get(g.projectId)?.name.trim() : undefined
      const projTag = proj ? `[${proj}] ` : ''
      let line = `- ${projTag}**${g.title}** — **${prog.percent}%**（${prog.label}）`
      if (g.milestones.length > 0) {
        const undoneMs = g.milestones.filter((m) => !m.done).map((m) => m.title)
        if (undoneMs.length > 0) {
          line += `\n  - 未完成里程碑：${undoneMs.slice(0, 2).join('；')}`
        }
      }
      goalLines.push(line)
    }
    replyLines.push('', '#### 周目标进展', ...goalLines)
    ctxSections.push(`周目标（${weekGoalsAll.length} 项）：\n${goalLines.join('\n')}`)
  }

  // Project breakdown
  const renderBreakdown = () => {
    if (breakdown.length === 0 || matchedProjects.length === 1) return
    const items = breakdown
      .slice(0, 6)
      .map((b) => `- ${b.name}：完成 ${b.done}/${b.total} 项（${b.rate}%）`)
    replyLines.push('', '#### 项目分布（工作日口径）', ...items)
    ctxSections.push(`项目分布（工作日）：\n${items.join('\n')}`)
  }

  // Retro section
  const renderRetro = () => {
    if (!hasRetro && !carryOverFocus) return
    const retroLines: string[] = []
    if (retro?.highlights.trim()) {
      retroLines.push(`- **本周亮点**：${truncateOneLine(cleanInternalFileLinks(retro.highlights, maps.attachmentNames), 180)}`)
    }
    if (retro?.blockers.trim()) {
      retroLines.push(`- **遇到卡点**：${truncateOneLine(cleanInternalFileLinks(retro.blockers, maps.attachmentNames), 180)}`)
    }
    if (retro?.nextWeekFocus.trim()) {
      retroLines.push(`- **下周重点**：${truncateOneLine(cleanInternalFileLinks(retro.nextWeekFocus, maps.attachmentNames), 180)}`)
    }
    if (carryOverFocus) {
      retroLines.push(`- **来自本周复盘的下周重点**：${truncateOneLine(cleanInternalFileLinks(carryOverFocus, maps.attachmentNames), 180)}`)
    }
    replyLines.push('', '#### 周复盘记录', ...retroLines)
    ctxSections.push(`周复盘：\n${retroLines.join('\n')}`)
  }

  // Todos sections
  const renderPendingTodos = () => {
    if (pendingTodos.length === 0) return
    const maxShow = flags.asksPending ? 12 : 8
    const items = pendingTodos
      .slice(0, maxShow)
      .map((t) => formatTodoBullet(t, maps, { showDate: true, showOverdueFrom: today }))
    if (pendingTodos.length > maxShow) {
      items.push(`- …其余 ${pendingTodos.length - maxShow} 项未完成事项`)
    }
    replyLines.push('', `#### 未完成 / 进行中（${pendingTodos.length} 项）`, ...items)
    ctxSections.push(`未完成事项（${pendingTodos.length} 项）：\n${items.slice(0, 8).join('\n')}`)
  }

  const renderDoneTodos = () => {
    if (doneTodos.length === 0) return
    const maxShow = flags.asksDone ? 12 : 8
    const items = doneTodos
      .slice(0, maxShow)
      .map((t) =>
        formatTodoBullet(t, maps, { showDate: true }) + (isWeekend(t.date) ? ' [周末]' : ''),
      )
    if (doneTodos.length > maxShow) {
      items.push(`- …其余 ${doneTodos.length - maxShow} 项已完成事项`)
    }
    replyLines.push('', `#### 已完成事项（${doneTodos.length} 项）`, ...items)
    ctxSections.push(`已完成事项（${doneTodos.length} 项）：\n${items.slice(0, 8).join('\n')}`)
  }

  if (flags.asksRetro) {
    renderRetro()
    renderGoals()
    renderDoneTodos()
    renderPendingTodos()
  } else if (flags.asksPending && !flags.asksDone) {
    renderPendingTodos()
    renderGoals()
    renderDoneTodos()
    renderRetro()
  } else {
    renderGoals()
    renderBreakdown()
    renderDoneTodos()
    renderPendingTodos()
    renderRetro()
  }

  if (weekNotes.length > 0) {
    const noteLines = weekNotes
      .slice(0, 3)
      .map((n) => `- **${formatShortMonthDay(n.date)}（${getWeekdayLabel(n.date)}）**：${truncateOneLine(n.content, 120)}`)
    replyLines.push('', '#### 本周笔记摘录', ...noteLines)
    ctxSections.push(`周内笔记摘录：\n${noteLines.join('\n')}`)
  }

  if (weekAttachments.length > 0) {
    const attLines = weekAttachments.slice(0, 5).map((a) => formatAttachmentBullet(a, maps))
    replyLines.push('', '#### 本周新增资料', ...attLines)
    ctxSections.push(`周内资料：\n${attLines.join('\n')}`)
  }

  if (loadedFiles.length > 0) {
    replyLines.push('', ...formatLoadedTextSections(loadedFiles, 500))
    ctxSections.push(formatLoadedTextSections(loadedFiles, 400).join('\n'))
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, ctxSections),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount,
  }
}

async function buildRangeResult(
  startDate: string,
  endDate: string,
  rangeLabel: string,
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
  matchedProjects: ProjectTag[],
  keywords: string[],
  flags: IntentFlags,
): Promise<RetrievedWorkContext> {
  const citations = createCitationCollector()
  const projectIds = new Set(matchedProjects.map((p) => p.id))
  const projNote = buildProjectFilterLabel(matchedProjects)

  let rangeTodos = filterByProjects(
    data.todos.filter((t) => Boolean(t.date) && t.date >= startDate && t.date <= endDate),
    projectIds,
  )
  if (flags.priorityFilter) {
    const filtered = filterTodosByPriority(rangeTodos, flags.priorityFilter)
    if (filtered.length > 0) rangeTodos = filtered
  }
  if (keywords.length > 0) {
    const kwMatched = rangeTodos.filter(
      (t) => scoreTextMatch([t.title, t.notes, ...t.subtasks.map((s) => s.title)].join(' '), keywords) > 0,
    )
    if (kwMatched.length > 0) rangeTodos = kwMatched
  }

  const doneTodos = sortTodosByDateDesc(rangeTodos.filter((t) => t.status === 'done'))
  const pendingTodos = sortTodosDefault(rangeTodos.filter((t) => t.status !== 'done'))

  const workdayTodos = rangeTodos.filter((t) => isWorkday(t.date))
  const workdayDone = workdayTodos.filter((t) => t.status === 'done').length
  const workdayRate =
    workdayTodos.length === 0 ? null : Math.round((workdayDone / workdayTodos.length) * 100)
  const overallRate =
    rangeTodos.length === 0 ? null : Math.round((doneTodos.length / rangeTodos.length) * 100)

  // Project breakdown inside the range
  const breakdown = computeProjectBreakdown(rangeTodos, data.projects)

  // Overlapping weekly goals
  const rangeGoals = filterByProjects(
    data.weeklyGoals.filter((g) => g.weekStart <= endDate && addDays(g.weekStart, 6) >= startDate),
    projectIds,
  ).sort((a, b) => b.weekStart.localeCompare(a.weekStart))

  // Overlapping retros
  const rangeRetros: WeeklyRetro[] = Object.values(data.weeklyRetros)
    .filter((r) => r.weekStart <= endDate && addDays(r.weekStart, 6) >= startDate)
    .filter((r) => r.highlights.trim() || r.blockers.trim() || r.nextWeekFocus.trim())
    .sort((a, b) => b.weekStart.localeCompare(a.weekStart))

  // Daily notes in range
  const rangeNotes = Object.values(data.dailyNotes)
    .filter((n) => n.date >= startDate && n.date <= endDate && n.content.trim().length > 0)
    .sort((a, b) => b.date.localeCompare(a.date))

  const rangeAttachments = filterByProjects(
    data.attachments.filter((a) => a.date >= startDate && a.date <= endDate),
    projectIds,
  ).sort((a, b) => b.date.localeCompare(a.date))

  const loadedFiles =
    flags.asksFiles && rangeAttachments.some(isCandidateTextAttachment)
      ? await loadRelevantTextAttachments(rangeAttachments, keywords, MAX_READ_TEXT_FILES)
      : []

  const matchedCount =
    rangeTodos.length +
    rangeGoals.length +
    rangeRetros.length +
    rangeNotes.length +
    rangeAttachments.length

  // Populate citations
  if (rangeGoals.length > 0) {
    citations.add({
      kind: 'week',
      label: `周目标（${formatWeekRange(rangeGoals[0].weekStart)}）`,
      weekStart: rangeGoals[0].weekStart,
    })
  }
  const topTodos = flags.asksPending && !flags.asksDone ? pendingTodos : [...doneTodos, ...pendingTodos]
  for (const t of topTodos.slice(0, 4)) {
    citations.add(todoToCitation(t))
  }
  for (const a of rangeAttachments.slice(0, 2)) {
    citations.add({ kind: 'file', label: a.name, attachmentId: a.id })
  }
  if (rangeNotes.length > 0) {
    citations.add({
      kind: 'date',
      label: `${formatMonthDayCn(rangeNotes[0].date)} 笔记`,
      date: rangeNotes[0].date,
    })
  }

  const intentSummary = `${rangeLabel}（${startDate} 至 ${endDate}）工作汇总${projNote}`

  if (matchedCount === 0) {
    const emptyMsg = `在 **${rangeLabel}**（\`${startDate}\` 至 \`${endDate}\`）${projNote}暂无待办、目标、笔记或文件记录。`
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, [
        `时间范围：${startDate} 至 ${endDate}（${rangeLabel}）${projNote}`,
        '查询结果：该时间段内无任何记录。',
      ]),
      instantReply: emptyMsg,
      citations: citations.list(),
      matchedCount: 0,
    }
  }

  const replyLines: string[] = []
  const ctxSections: string[] = []

  replyLines.push(`### ${rangeLabel}工作汇总（${startDate} 至 ${endDate}）${projNote}`)
  const metricLines = [
    `- **待办总数**：共 ${rangeTodos.length} 项，已完成 **${doneTodos.length}** 项，未完成 ${pendingTodos.length} 项（总完成率 ${overallRate !== null ? `${overallRate}%` : '—'}）`,
    `- **工作日完成率**：${workdayRate !== null ? `${workdayRate}%` : '暂无数据'}（${workdayDone} / ${workdayTodos.length} 项）`,
  ]
  if (rangeGoals.length > 0) {
    const avg = Math.round(
      rangeGoals.reduce((sum, g) => sum + computeGoalProgress(g, data.todos).percent, 0) /
        rangeGoals.length,
    )
    metricLines.push(`- **覆盖周目标**：${rangeGoals.length} 项（平均进度 ${avg}%）`)
  }
  replyLines.push(...metricLines)
  ctxSections.push(`区间：${rangeLabel}（${startDate} ~ ${endDate}）${projNote}\n${metricLines.join('\n')}`)

  if (breakdown.length > 0 && matchedProjects.length !== 1) {
    const projLines = breakdown
      .slice(0, 6)
      .map((b) => `- ${b.name}：${b.done}/${b.total} 项（${b.rate}%）`)
    replyLines.push('', '#### 项目分布', ...projLines)
    ctxSections.push(`项目分布：\n${projLines.join('\n')}`)
  }

  if (rangeGoals.length > 0) {
    const goalLines = rangeGoals.slice(0, 6).map((g) => {
      const prog = computeGoalProgress(g, data.todos)
      return `- [${formatWeekRange(g.weekStart)}] **${g.title}** — ${prog.percent}%（${prog.label}）`
    })
    replyLines.push('', '#### 相关周目标', ...goalLines)
    ctxSections.push(`周目标：\n${goalLines.join('\n')}`)
  }

  if (flags.asksPending && !flags.asksDone) {
    if (pendingTodos.length > 0) {
      const items = pendingTodos
        .slice(0, 12)
        .map((t) => formatTodoBullet(t, maps, { showDate: true, showOverdueFrom: today }))
      if (pendingTodos.length > 12) items.push(`- …其余 ${pendingTodos.length - 12} 项`)
      replyLines.push('', `#### 未完成事项（${pendingTodos.length} 项）`, ...items)
      ctxSections.push(`未完成事项：\n${items.slice(0, 8).join('\n')}`)
    }
  } else {
    if (doneTodos.length > 0) {
      const items = doneTodos
        .slice(0, 10)
        .map((t) => formatTodoBullet(t, maps, { showDate: true }))
      if (doneTodos.length > 10) items.push(`- …其余 ${doneTodos.length - 10} 项已完成事项`)
      replyLines.push('', `#### 已完成重点（${doneTodos.length} 项）`, ...items)
      ctxSections.push(`已完成事项（最新前 8 项）：\n${items.slice(0, 8).join('\n')}`)
    }
    if (pendingTodos.length > 0) {
      const items = pendingTodos
        .slice(0, 6)
        .map((t) => formatTodoBullet(t, maps, { showDate: true, showOverdueFrom: today }))
      if (pendingTodos.length > 6) items.push(`- …其余 ${pendingTodos.length - 6} 项未完成`)
      replyLines.push('', `#### 仍未完成（${pendingTodos.length} 项）`, ...items)
      ctxSections.push(`未完成事项：\n${items.slice(0, 6).join('\n')}`)
    }
  }

  if (rangeRetros.length > 0) {
    const retroLines = rangeRetros.slice(0, 2).map((r) => {
      const pieces: string[] = []
      if (r.highlights.trim()) {
        pieces.push(`亮点：${truncateOneLine(cleanInternalFileLinks(r.highlights, maps.attachmentNames), 90)}`)
      }
      if (r.blockers.trim()) {
        pieces.push(`卡点：${truncateOneLine(cleanInternalFileLinks(r.blockers, maps.attachmentNames), 90)}`)
      }
      return `- **${formatWeekRange(r.weekStart)}**：${pieces.join('；')}`
    })
    replyLines.push('', '#### 周复盘摘要', ...retroLines)
    ctxSections.push(`周复盘：\n${retroLines.join('\n')}`)
  }

  if (rangeNotes.length > 0) {
    const noteLines = rangeNotes.slice(0, 3).map((n) => {
      const clean = cleanInternalFileLinks(n.content, maps.attachmentNames)
      return `- **${formatShortMonthDay(n.date)}**：${truncateOneLine(clean, 100)}`
    })
    replyLines.push('', '#### 笔记摘录', ...noteLines)
    ctxSections.push(`笔记摘录：\n${noteLines.join('\n')}`)
  }

  if (rangeAttachments.length > 0) {
    const attLines = rangeAttachments.slice(0, 5).map((a) => formatAttachmentBullet(a, maps))
    replyLines.push('', '#### 区间新增资料', ...attLines)
    ctxSections.push(`资料：\n${attLines.join('\n')}`)
  }

  if (loadedFiles.length > 0) {
    replyLines.push('', ...formatLoadedTextSections(loadedFiles, 450))
    ctxSections.push(formatLoadedTextSections(loadedFiles, 380).join('\n'))
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, ctxSections),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount,
  }
}

function buildOverdueResult(
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
  matchedProjects: ProjectTag[],
  timeScope: TimeScope | null,
  keywords: string[],
): RetrievedWorkContext {
  const citations = createCitationCollector()
  const projectIds = new Set(matchedProjects.map((p) => p.id))
  const projNote = buildProjectFilterLabel(matchedProjects)

  let overdue = filterByProjects(
    data.todos.filter((t) => t.date !== '' && t.date < today && t.status !== 'done'),
    projectIds,
  )

  if (timeScope) {
    if (timeScope.kind === 'day') {
      overdue = overdue.filter((t) => t.date === timeScope.date)
    } else {
      overdue = overdue.filter((t) => t.date >= timeScope.startDate && t.date <= timeScope.endDate)
    }
  }

  if (keywords.length > 0) {
    const kwMatched = overdue.filter(
      (t) => scoreTextMatch([t.title, t.notes, ...t.subtasks.map((s) => s.title)].join(' '), keywords) > 0,
    )
    if (kwMatched.length > 0) overdue = kwMatched
  }

  const intentSummary = `查询逾期未完成任务${projNote}${timeScope ? `（${timeScope.label}）` : ''}`

  if (overdue.length === 0) {
    const reply = `太棒了！截至 **${today}**${projNote}，目前没有逾期未完成的待办事项。`
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, [
        `截至 ${today}${projNote}：逾期未完成任务 0 项。`,
      ]),
      instantReply: reply,
      citations: [{ kind: 'date', label: '今日待办', date: today }],
      matchedCount: 0,
    }
  }

  // Group by date ascending (longest overdue first so nothing critical is buried)
  const grouped = new Map<string, TodoItem[]>()
  for (const t of overdue) {
    const arr = grouped.get(t.date) || []
    arr.push(t)
    grouped.set(t.date, arr)
  }
  const sortedDates = [...grouped.keys()].sort((a, b) => a.localeCompare(b))
  const maxOverdueDays = getOverdueDays(sortedDates[0], today)

  const replyLines: string[] = [
    `### 逾期未完成待办${projNote}`,
    `共 **${overdue.length}** 项逾期任务，分布在 ${sortedDates.length} 个日期（最长已逾期 **${maxOverdueDays} 天**）：`,
  ]
  const ctxLines: string[] = [
    `逾期未完成任务共 ${overdue.length} 项（最长逾期 ${maxOverdueDays} 天）：`,
  ]

  let shownCount = 0
  const maxShow = 16
  for (const date of sortedDates) {
    const items = sortTodosDefault(grouped.get(date) || [])
    const days = getOverdueDays(date, today)
    const groupHeader = `#### ${formatChineseDate(date)}（逾期 ${days} 天 · ${items.length} 项）`
    if (shownCount < maxShow) {
      replyLines.push('', groupHeader)
      ctxLines.push(`${date}（逾期${days}天）：`)
    }
    citations.add({ kind: 'date', label: `${formatMonthDayCn(date)}（逾期${days}天）`, date })

    for (const item of items) {
      if (shownCount < maxShow) {
        const bullet = formatTodoBullet(item, maps, { showNotes: true })
        replyLines.push(bullet)
        if (shownCount < 12) {
          ctxLines.push(formatTodoBullet(item, maps))
        }
        shownCount++
      }
    }
  }

  if (overdue.length > maxShow) {
    replyLines.push('', `> 其余 ${overdue.length - maxShow} 项逾期任务已折叠，可点击上方日期逐日查看或批量顺延。`)
  }

  // Add top high-priority / oldest todo citations
  const topTodoCites = [...overdue]
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.date.localeCompare(b.date))
    .slice(0, 5)
  for (const t of topTodoCites) {
    citations.add(todoToCitation(t))
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, [ctxLines.join('\n')]),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount: overdue.length,
  }
}

function buildInboxResult(
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
  matchedProjects: ProjectTag[],
  keywords: string[],
): RetrievedWorkContext {
  const citations = createCitationCollector()
  const projectIds = new Set(matchedProjects.map((p) => p.id))
  const projNote = buildProjectFilterLabel(matchedProjects)

  let inboxAll = filterByProjects(
    data.todos.filter((t) => t.date === ''),
    projectIds,
  )
  if (keywords.length > 0) {
    const kwMatched = inboxAll.filter(
      (t) => scoreTextMatch([t.title, t.notes, ...t.subtasks.map((s) => s.title)].join(' '), keywords) > 0,
    )
    if (kwMatched.length > 0) inboxAll = kwMatched
  }

  const pending = sortTodosDefault(inboxAll.filter((t) => t.status !== 'done'))
  const doneCount = inboxAll.filter((t) => t.status === 'done').length
  const intentSummary = `查询收集箱待排期事项${projNote}`

  if (inboxAll.length === 0) {
    const reply = `收集箱${projNote}目前为空，所有事项均已排期或清理。`
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, [`收集箱${projNote}：共 0 项。`]),
      instantReply: reply,
      citations: [],
      matchedCount: 0,
    }
  }

  const replyLines: string[] = [
    `### 收集箱（待排期事项）${projNote}`,
    `当前有 **${pending.length}** 项未完成待排期事项${doneCount > 0 ? `（另有 ${doneCount} 项已标记完成）` : ''}：`,
  ]
  const ctxLines: string[] = [
    `收集箱${projNote}：未完成 ${pending.length} 项，已完成 ${doneCount} 项。`,
  ]

  if (pending.length === 0) {
    replyLines.push('', '- 所有收集箱事项均已完成。')
  } else {
    const shown = pending.slice(0, 15)
    for (const item of shown) {
      replyLines.push(formatTodoBullet(item, maps, { showNotes: true }))
      ctxLines.push(formatTodoBullet(item, maps))
      citations.add(todoToCitation(item))
    }
    if (pending.length > shown.length) {
      replyLines.push(`- …其余 ${pending.length - shown.length} 项待排期事项`)
    }
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, [ctxLines.join('\n')]),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount: inboxAll.length,
  }
}

function buildRecurringResult(
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
  matchedProjects: ProjectTag[],
  keywords: string[],
): RetrievedWorkContext {
  const citations = createCitationCollector()
  const projectIds = new Set(matchedProjects.map((p) => p.id))
  const projNote = buildProjectFilterLabel(matchedProjects)

  let rules: RecurringRule[] = filterByProjects(data.recurringRules, projectIds)
  if (keywords.length > 0) {
    const kwMatched = rules.filter((r) => scoreTextMatch(`${r.title} ${r.notes}`, keywords) > 0)
    if (kwMatched.length > 0) rules = kwMatched
  }

  const active = rules.filter((r) => !r.paused)
  const paused = rules.filter((r) => r.paused)
  const todayRecurringTodos = data.todos.filter((t) => t.date === today && Boolean(t.recurringRuleId))
  const todayRecByRule = new Map(todayRecurringTodos.map((t) => [t.recurringRuleId!, t]))

  const intentSummary = `查询重复任务规则${projNote}`

  if (rules.length === 0) {
    const reply = `当前${projNote}还没有配置任何重复任务规则。`
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, [`重复任务规则${projNote}：0 条。`]),
      instantReply: reply,
      citations: [],
      matchedCount: 0,
    }
  }

  const formatRuleLine = (r: RecurringRule): string => {
    const proj = r.projectId ? maps.projects.get(r.projectId)?.name.trim() : undefined
    const freq = describeRuleFrequency(r)
    const tags: string[] = [freq]
    if (r.priority === 'high') tags.push('高优')
    if (proj) tags.push(`项目：${proj}`)

    if (r.paused) {
      tags.push('已暂停')
    } else if (r.skippedDates.includes(today)) {
      tags.push('今日已跳过')
    } else {
      const todayTodo = todayRecByRule.get(r.id)
      if (todayTodo) {
        tags.push(`今日已生成·${STATUS_LABEL[todayTodo.status]}`)
      } else if (r.materializedDates.includes(today)) {
        tags.push('今日已生成')
      } else if (doesRuleMatchDate(r, today)) {
        tags.push('今日应触发')
      }
    }

    const note = r.notes.trim() ? `\n  - 备注：${truncateOneLine(r.notes, 80)}` : ''
    return `- **${r.title}**（${tags.join('；')}）${note}`
  }

  const replyLines: string[] = [
    `### 重复任务规则${projNote}`,
    `共 **${rules.length}** 条规则（启用中 ${active.length} 条，已暂停 ${paused.length} 条）：`,
  ]
  const ctxLines: string[] = [`重复任务规则共 ${rules.length} 条（启用 ${active.length}、暂停 ${paused.length}）：`]

  if (active.length > 0) {
    replyLines.push('', '#### 启用中')
    for (const r of active) {
      const line = formatRuleLine(r)
      replyLines.push(line)
      ctxLines.push(line)
    }
  }
  if (paused.length > 0) {
    replyLines.push('', '#### 已暂停')
    for (const r of paused) {
      const line = formatRuleLine(r)
      replyLines.push(line)
      ctxLines.push(line)
    }
  }

  citations.add({ kind: 'date', label: '今日待办', date: today })
  for (const t of todayRecurringTodos.slice(0, 4)) {
    citations.add(todoToCitation(t))
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, [ctxLines.join('\n')]),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount: rules.length,
  }
}

async function buildProjectResult(
  matchedProjects: ProjectTag[],
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
  keywords: string[],
  flags: IntentFlags,
): Promise<RetrievedWorkContext> {
  const citations = createCitationCollector()
  const projectIds = new Set(matchedProjects.map((p) => p.id))
  const projTitle = matchedProjects
    .map((p) => `${p.name.trim()}${p.archived ? '（已归档）' : ''}`)
    .join('、')

  let projTodos = filterByProjects(data.todos, projectIds)
  if (flags.priorityFilter) {
    const filtered = filterTodosByPriority(projTodos, flags.priorityFilter)
    if (filtered.length > 0) projTodos = filtered
  }
  if (keywords.length > 0) {
    const kwMatched = projTodos.filter(
      (t) => scoreTextMatch([t.title, t.notes, ...t.subtasks.map((s) => s.title)].join(' '), keywords) > 0,
    )
    if (kwMatched.length > 0) projTodos = kwMatched
  }

  const overdueTodos = sortTodosDefault(
    projTodos.filter((t) => t.date !== '' && t.date < today && t.status !== 'done'),
  )
  const upcomingTodos = sortTodosDefault(
    projTodos.filter((t) => t.date >= today && t.status !== 'done'),
  )
  const inboxTodos = sortTodosDefault(projTodos.filter((t) => t.date === '' && t.status !== 'done'))
  const doneTodos = sortTodosByDateDesc(projTodos.filter((t) => t.status === 'done'))
  const unfinishedCount = overdueTodos.length + upcomingTodos.length + inboxTodos.length
  const rate = projTodos.length === 0 ? null : Math.round((doneTodos.length / projTodos.length) * 100)

  const projGoals = filterByProjects(data.weeklyGoals, projectIds).sort((a, b) =>
    b.weekStart.localeCompare(a.weekStart),
  )
  const projAttachments = filterByProjects(data.attachments, projectIds).sort((a, b) =>
    b.date.localeCompare(a.date),
  )

  const shouldReadFiles =
    projAttachments.some(isCandidateTextAttachment) &&
    (flags.asksFiles || flags.asksNotes || keywords.length > 0)
  const loadedFiles = shouldReadFiles
    ? await loadRelevantTextAttachments(projAttachments, keywords, MAX_READ_TEXT_FILES)
    : []

  const matchedCount = projTodos.length + projGoals.length + projAttachments.length
  const intentSummary = `查询项目「${projTitle}」进展与关联资料${
    keywords.length > 0 ? `（关键词：${keywords.join('、')}）` : ''
  }`

  if (matchedCount === 0) {
    const emptyMsg = `项目 **${projTitle}** 目前暂无关联的待办、周目标或文件资料。`
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, [
        `项目：${projTitle}\n查询结果：暂无关联待办、周目标或文件。`,
      ]),
      instantReply: emptyMsg,
      citations: [],
      matchedCount: 0,
    }
  }

  const replyLines: string[] = [
    `### 项目进展：${projTitle}`,
    `- **待办总览**：共 ${projTodos.length} 项（已完成 ${doneTodos.length}、未完成 ${unfinishedCount}${overdueTodos.length > 0 ? `，含逾期 ${overdueTodos.length} 项` : ''}；完成率 ${rate !== null ? `${rate}%` : '—'}）`,
    `- **关联目标与资料**：周目标 ${projGoals.length} 项，文件/外链 ${projAttachments.length} 项`,
  ]

  const ctxSections: string[] = [
    `项目：${projTitle}\n统计：待办 ${projTodos.length} 项（已完成 ${doneTodos.length}、未完成 ${unfinishedCount}、逾期 ${overdueTodos.length}），周目标 ${projGoals.length} 项，附件 ${projAttachments.length} 项。`,
  ]

  const activePending = [...overdueTodos, ...upcomingTodos, ...inboxTodos]
  if (activePending.length > 0) {
    const items = activePending
      .slice(0, 10)
      .map((t) => formatTodoBullet(t, maps, { showDate: true, showOverdueFrom: today, showNotes: true }))
    if (activePending.length > 10) items.push(`- …其余 ${activePending.length - 10} 项未完成`)
    replyLines.push('', `#### 未完成待办（${activePending.length} 项）`, ...items)
    ctxSections.push(
      `未完成待办：\n${activePending
        .slice(0, 8)
        .map((t) => formatTodoBullet(t, maps, { showDate: true, showOverdueFrom: today }))
        .join('\n')}`,
    )
    for (const t of activePending.slice(0, 4)) citations.add(todoToCitation(t))
  }

  if (projGoals.length > 0) {
    const goalLines = projGoals.slice(0, 5).map((g) => {
      const prog = computeGoalProgress(g, data.todos)
      return `- [${formatWeekRange(g.weekStart)}] **${g.title}** — ${prog.percent}%（${prog.label}）`
    })
    replyLines.push('', '#### 关联周目标', ...goalLines)
    ctxSections.push(`关联周目标：\n${goalLines.join('\n')}`)
    for (const g of projGoals.slice(0, 2)) {
      citations.add({ kind: 'goal', label: g.title, weekStart: g.weekStart })
    }
  }

  if (doneTodos.length > 0 && !(flags.asksPending && !flags.asksDone)) {
    const recentDone = doneTodos.slice(0, 6).map((t) => formatTodoBullet(t, maps, { showDate: true }))
    replyLines.push('', `#### 最近已完成（${doneTodos.length} 项）`, ...recentDone)
    ctxSections.push(`最近已完成：\n${recentDone.join('\n')}`)
    if (activePending.length === 0) {
      for (const t of doneTodos.slice(0, 3)) citations.add(todoToCitation(t))
    }
  }

  if (projAttachments.length > 0) {
    const attLines = projAttachments.slice(0, 6).map((a) => formatAttachmentBullet(a, maps))
    replyLines.push('', '#### 关联文件与外链', ...attLines)
    ctxSections.push(`关联资料：\n${attLines.join('\n')}`)
    for (const a of projAttachments.slice(0, 2)) {
      citations.add({ kind: 'file', label: a.name, attachmentId: a.id })
    }
  }

  if (loadedFiles.length > 0) {
    replyLines.push('', ...formatLoadedTextSections(loadedFiles, 500))
    ctxSections.push(formatLoadedTextSections(loadedFiles, 400).join('\n'))
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, ctxSections),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount,
  }
}

async function buildKeywordSearchResult(
  keywords: string[],
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
  matchedProjects: ProjectTag[],
  flags: IntentFlags,
): Promise<RetrievedWorkContext> {
  const citations = createCitationCollector()
  const projectIds = new Set(matchedProjects.map((p) => p.id))
  const projNote = buildProjectFilterLabel(matchedProjects)
  const kwDisplay = keywords.join('、')

  // 1. Todos search
  const scoredTodos = filterByProjects(data.todos, projectIds)
    .map((todo) => {
      const projName = todo.projectId ? maps.projects.get(todo.projectId)?.name || '' : ''
      const titleScore = scoreTextMatch(todo.title, keywords) * 2
      const detailScore = scoreTextMatch(
        [todo.notes, ...todo.subtasks.map((s) => s.title), projName].join(' '),
        keywords,
      )
      return { todo, score: titleScore + detailScore }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.todo.date.localeCompare(a.todo.date))

  // 2. Weekly goals search
  const scoredGoals = filterByProjects(data.weeklyGoals, projectIds)
    .map((goal) => {
      const titleScore = scoreTextMatch(goal.title, keywords) * 2
      const detailScore = scoreTextMatch(
        [goal.description, ...goal.milestones.map((m) => m.title)].join(' '),
        keywords,
      )
      return { goal, score: titleScore + detailScore }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.goal.weekStart.localeCompare(a.goal.weekStart))

  // 3. Daily notes search
  const scoredNotes = Object.values(data.dailyNotes)
    .map((note) => {
      const clean = cleanInternalFileLinks(note.content, maps.attachmentNames)
      const score = scoreTextMatch(clean, keywords)
      return { note, clean, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.note.date.localeCompare(a.note.date))

  // 4. Weekly retros search
  const scoredRetros = Object.values(data.weeklyRetros)
    .map((retro) => {
      const combined = cleanInternalFileLinks(
        [retro.highlights, retro.blockers, retro.nextWeekFocus].filter(Boolean).join('\n'),
        maps.attachmentNames,
      )
      const score = scoreTextMatch(combined, keywords)
      return { retro, combined, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.retro.weekStart.localeCompare(a.retro.weekStart))

  // 5. Attachments metadata search + local cached small text attachment reading (max 3 files, zero GitHub calls!)
  const scopedAttachments = filterByProjects(data.attachments, projectIds)
  const metaMatchedAttachments = scopedAttachments
    .map((att) => {
      const nameScore = scoreTextMatch(att.name, keywords) * 2
      const detailScore = scoreTextMatch(`${att.notes} ${att.externalUrl || ''}`, keywords)
      return { att, score: nameScore + detailScore }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.att.date.localeCompare(a.att.date))

  // Prioritize reading cached text attachments:
  // (a) metadata-matched text attachments first,
  // (b) attachments linked to matched todos/goals,
  // (c) most recent small text attachments so body-only matches (e.g. "零拷贝", "185ms") are found too!
  const linkedAttIds = new Set<string>()
  for (const { todo } of scoredTodos.slice(0, 5)) {
    for (const id of todo.attachmentIds || []) linkedAttIds.add(id)
  }
  for (const { goal } of scoredGoals.slice(0, 3)) {
    for (const id of goal.attachmentIds || []) linkedAttIds.add(id)
  }

  const candidateOrder: AttachmentItem[] = [
    ...metaMatchedAttachments.map((x) => x.att).filter(isCandidateTextAttachment),
    ...scopedAttachments.filter((a) => linkedAttIds.has(a.id) && isCandidateTextAttachment(a)),
    ...[...scopedAttachments]
      .filter(isCandidateTextAttachment)
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
  ]

  const loadedRaw = await loadRelevantTextAttachments(candidateOrder, keywords, MAX_READ_TEXT_FILES)
  const metaMatchedIdSet = new Set(metaMatchedAttachments.map((x) => x.att.id))
  const relevantLoadedFiles = loadedRaw.filter(
    (item) =>
      item.contentScore > 0 ||
      metaMatchedIdSet.has(item.attachment.id) ||
      (flags.asksFiles && linkedAttIds.has(item.attachment.id)),
  )

  // Merge metadata-matched attachments + body-matched cached files without duplicates
  const matchedAttachmentsMap = new Map<string, { att: AttachmentItem; score: number }>()
  for (const m of metaMatchedAttachments) {
    matchedAttachmentsMap.set(m.att.id, m)
  }
  for (const loaded of relevantLoadedFiles) {
    const prev = matchedAttachmentsMap.get(loaded.attachment.id)
    const nextScore = (prev?.score || 0) + loaded.contentScore + 4
    matchedAttachmentsMap.set(loaded.attachment.id, { att: loaded.attachment, score: nextScore })
  }
  const finalAttachments = [...matchedAttachmentsMap.values()].sort(
    (a, b) => b.score - a.score || b.att.date.localeCompare(a.att.date),
  )

  const matchedCount =
    scoredTodos.length +
    scoredGoals.length +
    scoredNotes.length +
    scoredRetros.length +
    finalAttachments.length

  const intentSummary = `关键词检索「${kwDisplay}」${projNote}`

  if (matchedCount === 0) {
    const reply = `未在当前工作台数据${projNote}中找到与 **「${kwDisplay}」** 匹配的待办、目标、笔记或本地文件记录。\n\n你可以尝试换个更简短的关键词，或直接问我「今天还有什么没做」「本周目标进度」「有哪些逾期任务」。`
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, [
        `检索关键词：${kwDisplay}${projNote}`,
        '检索结果：在待办、周目标、每日笔记、周复盘及本地缓存文本文档中均未找到匹配记录。',
      ]),
      instantReply: reply,
      citations: [],
      matchedCount: 0,
    }
  }

  const replyLines: string[] = [
    `### 检索结果：「${kwDisplay}」${projNote}`,
    `共匹配 **${matchedCount}** 条记录（待办 ${scoredTodos.length}、周目标 ${scoredGoals.length}、笔记 ${scoredNotes.length}、复盘 ${scoredRetros.length}、文件/外链 ${finalAttachments.length}）：`,
  ]
  const ctxSections: string[] = [
    `关键词「${kwDisplay}」${projNote}共命中 ${matchedCount} 条（待办 ${scoredTodos.length}、目标 ${scoredGoals.length}、笔记 ${scoredNotes.length}、复盘 ${scoredRetros.length}、文件 ${finalAttachments.length}）。`,
  ]

  // If the user explicitly asks about files/documents or a cached file matched strongly, show files right away
  const showFilesFirst = flags.asksFiles || (finalAttachments.length > 0 && relevantLoadedFiles.length > 0 && scoredTodos.length === 0)

  const renderFilesBlock = () => {
    if (finalAttachments.length === 0) return
    const attLines = finalAttachments.slice(0, 5).map((x) => formatAttachmentBullet(x.att, maps))
    replyLines.push('', `#### 相关文件与外链（${finalAttachments.length} 项）`, ...attLines)
    ctxSections.push(`相关文件：\n${attLines.join('\n')}`)
    for (const x of finalAttachments.slice(0, 3)) {
      citations.add({ kind: 'file', label: x.att.name, attachmentId: x.att.id })
    }
    if (relevantLoadedFiles.length > 0) {
      replyLines.push('', ...formatLoadedTextSections(relevantLoadedFiles, 650))
      ctxSections.push(formatLoadedTextSections(relevantLoadedFiles, 500).join('\n'))
    }
  }

  const renderTodosBlock = () => {
    if (scoredTodos.length === 0) return
    const items = scoredTodos
      .slice(0, 8)
      .map((x) =>
        formatTodoBullet(x.todo, maps, { showDate: true, showOverdueFrom: today, showNotes: true }),
      )
    if (scoredTodos.length > 8) items.push(`- …其余 ${scoredTodos.length - 8} 项匹配待办`)
    replyLines.push('', `#### 相关待办（${scoredTodos.length} 项）`, ...items)
    ctxSections.push(
      `相关待办：\n${scoredTodos
        .slice(0, 6)
        .map((x) => formatTodoBullet(x.todo, maps, { showDate: true, showNotes: true }))
        .join('\n')}`,
    )
    for (const x of scoredTodos.slice(0, 4)) {
      citations.add(todoToCitation(x.todo))
    }
  }

  const renderGoalsBlock = () => {
    if (scoredGoals.length === 0) return
    const items = scoredGoals.slice(0, 4).map((x) => {
      const prog = computeGoalProgress(x.goal, data.todos)
      const desc = x.goal.description.trim()
        ? `\n  - 说明：${truncateOneLine(x.goal.description, 100)}`
        : ''
      return `- [${formatWeekRange(x.goal.weekStart)}] **${x.goal.title}** — ${prog.percent}%（${prog.label}）${desc}`
    })
    replyLines.push('', `#### 相关周目标（${scoredGoals.length} 项）`, ...items)
    ctxSections.push(`相关周目标：\n${items.join('\n')}`)
    for (const x of scoredGoals.slice(0, 2)) {
      citations.add({ kind: 'goal', label: x.goal.title, weekStart: x.goal.weekStart })
    }
  }

  const renderNotesBlock = () => {
    if (scoredNotes.length === 0) return
    const items = scoredNotes.slice(0, 4).map((x) => {
      const excerpt = extractMatchedExcerpt(x.clean, keywords, 220)
      return `- **${formatChineseDate(x.note.date)}**：${truncateOneLine(excerpt, 180)}`
    })
    replyLines.push('', `#### 相关每日笔记（${scoredNotes.length} 篇）`, ...items)
    ctxSections.push(`相关笔记：\n${items.join('\n')}`)
    for (const x of scoredNotes.slice(0, 2)) {
      citations.add({
        kind: 'date',
        label: `${formatMonthDayCn(x.note.date)} 笔记`,
        date: x.note.date,
      })
    }
  }

  const renderRetrosBlock = () => {
    if (scoredRetros.length === 0) return
    const items = scoredRetros.slice(0, 2).map((x) => {
      const excerpt = extractMatchedExcerpt(x.combined, keywords, 200)
      return `- **${formatWeekRange(x.retro.weekStart)} 周复盘**：${truncateOneLine(excerpt, 180)}`
    })
    replyLines.push('', `#### 相关周复盘（${scoredRetros.length} 篇）`, ...items)
    ctxSections.push(`相关周复盘：\n${items.join('\n')}`)
    for (const x of scoredRetros.slice(0, 1)) {
      citations.add({
        kind: 'week',
        label: `周复盘（${formatWeekRange(x.retro.weekStart)}）`,
        weekStart: x.retro.weekStart,
      })
    }
  }

  if (showFilesFirst) {
    renderFilesBlock()
    renderTodosBlock()
    renderGoalsBlock()
    renderNotesBlock()
    renderRetrosBlock()
  } else {
    renderTodosBlock()
    renderGoalsBlock()
    renderNotesBlock()
    renderRetrosBlock()
    renderFilesBlock()
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, ctxSections),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount,
  }
}

async function buildFilesOverviewResult(
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
): Promise<RetrievedWorkContext> {
  const citations = createCitationCollector()
  const sorted = [...data.attachments].sort(
    (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
  )
  const intentSummary = '查看文件资料库清单与本地文本文档摘录'

  if (sorted.length === 0) {
    const reply = '文件资料库目前还没有上传的文件或外链资料。'
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, ['文件资料库：共 0 项。']),
      instantReply: reply,
      citations: [],
      matchedCount: 0,
    }
  }

  const fileCount = sorted.filter((a) => a.kind === 'file').length
  const linkCount = sorted.filter((a) => a.kind === 'link').length
  const loaded = await loadRelevantTextAttachments(sorted, [], MAX_READ_TEXT_FILES)

  const replyLines: string[] = [
    '### 文件资料库概览',
    `共 **${sorted.length}** 项资料（本地/仓库文件 ${fileCount} 项，外链 ${linkCount} 项）：`,
    '',
    ...sorted.slice(0, 10).map((a) => formatAttachmentBullet(a, maps)),
  ]
  if (sorted.length > 10) {
    replyLines.push(`- …其余 ${sorted.length - 10} 项资料`)
  }

  const ctxSections: string[] = [
    `文件资料库共 ${sorted.length} 项（文件 ${fileCount}、外链 ${linkCount}）：\n${sorted
      .slice(0, 10)
      .map((a) => formatAttachmentBullet(a, maps))
      .join('\n')}`,
  ]

  if (loaded.length > 0) {
    replyLines.push('', ...formatLoadedTextSections(loaded, 400))
    ctxSections.push(formatLoadedTextSections(loaded, 350).join('\n'))
  }

  for (const a of sorted.slice(0, 6)) {
    citations.add({ kind: 'file', label: a.name, attachmentId: a.id })
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, ctxSections),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount: sorted.length,
  }
}

function buildNotesOverviewResult(
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
): RetrievedWorkContext {
  const citations = createCitationCollector()
  const notes = Object.values(data.dailyNotes)
    .filter((n) => n.content.trim().length > 0)
    .sort((a, b) => b.date.localeCompare(a.date))

  const retros = Object.values(data.weeklyRetros)
    .filter((r) => r.highlights.trim() || r.blockers.trim() || r.nextWeekFocus.trim())
    .sort((a, b) => b.weekStart.localeCompare(a.weekStart))

  const intentSummary = '查看最近的每日笔记与周复盘记录'
  const matchedCount = notes.length + retros.length

  if (matchedCount === 0) {
    const reply = '目前还没有填写每日笔记或周复盘记录。'
    return {
      intentSummary,
      promptContext: buildPromptContext(today, intentSummary, ['每日笔记 0 篇，周复盘 0 篇。']),
      instantReply: reply,
      citations: [],
      matchedCount: 0,
    }
  }

  const replyLines: string[] = [
    '### 最近笔记与复盘',
    `共有 **${notes.length}** 篇每日笔记、**${retros.length}** 篇周复盘：`,
  ]
  const ctxSections: string[] = [`每日笔记 ${notes.length} 篇，周复盘 ${retros.length} 篇。`]

  if (notes.length > 0) {
    const noteLines = notes.slice(0, 5).map((n) => {
      const clean = cleanInternalFileLinks(n.content, maps.attachmentNames)
      return `- **${formatChineseDate(n.date)}**：${truncateOneLine(clean, 150)}`
    })
    replyLines.push('', '#### 最近每日笔记', ...noteLines)
    ctxSections.push(`最近每日笔记：\n${noteLines.join('\n')}`)
    for (const n of notes.slice(0, 5)) {
      citations.add({ kind: 'date', label: `${formatMonthDayCn(n.date)} 笔记`, date: n.date })
    }
  }

  if (retros.length > 0) {
    const retroLines = retros.slice(0, 2).map((r) => {
      const parts: string[] = []
      if (r.highlights.trim()) {
        parts.push(`亮点：${truncateOneLine(cleanInternalFileLinks(r.highlights, maps.attachmentNames), 80)}`)
      }
      if (r.blockers.trim()) {
        parts.push(`卡点：${truncateOneLine(cleanInternalFileLinks(r.blockers, maps.attachmentNames), 80)}`)
      }
      if (r.nextWeekFocus.trim()) {
        parts.push(`下周重点：${truncateOneLine(cleanInternalFileLinks(r.nextWeekFocus, maps.attachmentNames), 80)}`)
      }
      return `- **${formatWeekRange(r.weekStart)}**：${parts.join('；')}`
    })
    replyLines.push('', '#### 最近周复盘', ...retroLines)
    ctxSections.push(`最近周复盘：\n${retroLines.join('\n')}`)
    for (const r of retros.slice(0, 2)) {
      citations.add({
        kind: 'week',
        label: `周复盘（${formatWeekRange(r.weekStart)}）`,
        weekStart: r.weekStart,
      })
    }
  }

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, ctxSections),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount,
  }
}

function buildOverviewResult(
  data: WorkbenchData,
  today: string,
  maps: LookupMaps,
  flags: IntentFlags,
): RetrievedWorkContext {
  const citations = createCitationCollector()
  const thisWeekStart = getWeekStart(today)
  const wdStats = computeWeekWorkdayStats(data.todos, thisWeekStart)
  const gStats = computeWeekGoalStats(data.weeklyGoals, data.todos, thisWeekStart)
  const weekGoals = data.weeklyGoals.filter((g) => g.weekStart === thisWeekStart)

  const todayTodos = sortTodosDefault(data.todos.filter((t) => t.date === today))
  const todayPending = todayTodos.filter((t) => t.status !== 'done')
  const todayDone = todayTodos.filter((t) => t.status === 'done')

  const overdueTodos = sortTodosDefault(
    data.todos.filter((t) => t.date !== '' && t.date < today && t.status !== 'done'),
  )
  const inboxPending = sortTodosDefault(
    data.todos.filter((t) => t.date === '' && t.status !== 'done'),
  )

  const intentSummary = flags.asksPending
    ? '汇总当前未完成事项（今日 + 逾期 + 收集箱）与本周目标'
    : '工作台实时概览（今日待办、逾期提醒、收集箱与本周进度）'

  citations.add({ kind: 'date', label: `今天（${formatMonthDayCn(today)}）`, date: today })
  citations.add({
    kind: 'week',
    label: `本周目标（${formatWeekRange(thisWeekStart)}）`,
    weekStart: thisWeekStart,
  })
  for (const t of todayPending.slice(0, 3)) citations.add(todoToCitation(t))
  for (const t of overdueTodos.slice(0, 2)) citations.add(todoToCitation(t))

  const workdayRateStr = wdStats.workdayRate !== null ? `${wdStats.workdayRate}%` : '暂无数据'
  const goalRateStr = gStats.averageProgress !== null ? `${gStats.averageProgress}%` : '暂无目标'

  const replyLines: string[] = []
  if (flags.isGreeting) {
    replyLines.push(
      '你好！我是你的本地工作台助手，所有检索都在本地数据中直接完成。这是你当前的工作概况：',
      '',
    )
  }

  replyLines.push(`### 工作台概览（${formatChineseDate(today)}）`)
  const statLines = [
    `- **今日待办**：已完成 ${todayDone.length} 项，待完成 **${todayPending.length}** 项（共 ${todayTodos.length} 项）`,
    `- **逾期未完成**：**${overdueTodos.length}** 项`,
    `- **收集箱待排期**：**${inboxPending.length}** 项`,
    `- **本周进展（${formatWeekRange(thisWeekStart)}）**：工作日完成率 ${workdayRateStr}（${wdStats.workdayDone}/${wdStats.workdayTotal}），周目标平均进度 ${goalRateStr}（已达成 ${gStats.completedGoals}/${gStats.totalGoals}）`,
  ]
  replyLines.push(...statLines)

  const ctxSections: string[] = [
    `工作台概览（${today}）：\n${statLines.join('\n')}`,
  ]

  if (todayPending.length > 0) {
    const items = todayPending.slice(0, 5).map((t) => formatTodoBullet(t, maps))
    replyLines.push('', '#### 今日待推进', ...items)
    ctxSections.push(`今日待完成（${todayPending.length} 项）：\n${items.join('\n')}`)
  }

  if (overdueTodos.length > 0) {
    const items = overdueTodos
      .slice(0, 4)
      .map((t) => formatTodoBullet(t, maps, { showDate: true, showOverdueFrom: today }))
    if (overdueTodos.length > 4) items.push(`- …其余 ${overdueTodos.length - 4} 项逾期任务`)
    replyLines.push('', '#### 逾期提醒', ...items)
    ctxSections.push(`逾期未完成（${overdueTodos.length} 项）：\n${items.join('\n')}`)
  }

  if (flags.asksPending && inboxPending.length > 0) {
    const items = inboxPending.slice(0, 4).map((t) => formatTodoBullet(t, maps))
    replyLines.push('', `#### 收集箱待排期（${inboxPending.length} 项）`, ...items)
    ctxSections.push(`收集箱待排期：\n${items.join('\n')}`)
  }

  if (weekGoals.length > 0) {
    const gLines = weekGoals.slice(0, 4).map((g) => {
      const prog = computeGoalProgress(g, data.todos)
      return `- **${g.title}** — ${prog.percent}%（${prog.label}）`
    })
    replyLines.push('', '#### 本周目标', ...gLines)
    ctxSections.push(`本周目标：\n${gLines.join('\n')}`)
  }

  if (flags.isGreeting) {
    replyLines.push(
      '',
      '> 你可以直接问我：「昨天干了啥」「12月24号做了什么」「本周目标和完成度」「有哪些逾期任务」「某个项目进展」或「查一下某文档里写了什么」。',
    )
  }

  const matchedCount =
    todayTodos.length + overdueTodos.length + inboxPending.length + weekGoals.length

  return {
    intentSummary,
    promptContext: buildPromptContext(today, intentSummary, ctxSections),
    instantReply: replyLines.join('\n'),
    citations: citations.list(),
    matchedCount,
  }
}

export async function retrieveWorkContext(
  query: string,
  data: WorkbenchData,
  today: string,
): Promise<RetrievedWorkContext> {
  const safeToday = isValidDateStr(today) ? today : getTodayStr()
  const normalized = normalizeQuery(query)
  const maps = buildLookupMaps(data)
  const flags = detectIntentFlags(normalized)

  if (!normalized || flags.isGreeting || flags.isBroadOverview) {
    return buildOverviewResult(data, safeToday, maps, flags)
  }

  const timeScope = parseTimeScope(normalized, safeToday)
  const matchedProjects = matchProjects(normalized, data.projects)
  const keywords = extractKeywords(
    normalized,
    timeScope ? timeScope.consumed : [],
    matchedProjects,
  )

  // 1. Overdue queries (highest specificity when user asks about overdue/backlog)
  if (flags.asksOverdue) {
    return buildOverdueResult(data, safeToday, maps, matchedProjects, timeScope, keywords)
  }

  // 2. Recurring rules queries
  if (flags.asksRecurring && !timeScope) {
    return buildRecurringResult(data, safeToday, maps, matchedProjects, keywords)
  }

  // 3. Inbox queries
  if (flags.asksInbox && !timeScope) {
    return buildInboxResult(data, safeToday, maps, matchedProjects, keywords)
  }

  // 4. Specific Day query
  if (timeScope?.kind === 'day') {
    return buildDayResult(
      timeScope.date,
      timeScope.label,
      data,
      safeToday,
      maps,
      matchedProjects,
      keywords,
      flags,
    )
  }

  // 5. Week query (explicit week range, or asking about weekly goals / retro without another scope/keyword)
  if (timeScope?.kind === 'week') {
    return buildWeekResult(
      timeScope.weekStart,
      timeScope.label,
      data,
      safeToday,
      maps,
      matchedProjects,
      keywords,
      flags,
    )
  }
  if (!timeScope && (flags.asksGoals || flags.asksRetro) && matchedProjects.length === 0 && keywords.length === 0) {
    return buildWeekResult(
      getWeekStart(safeToday),
      '本周',
      data,
      safeToday,
      maps,
      matchedProjects,
      keywords,
      flags,
    )
  }

  // 6. Date Range / Month query
  if (timeScope?.kind === 'range') {
    return buildRangeResult(
      timeScope.startDate,
      timeScope.endDate,
      timeScope.label,
      data,
      safeToday,
      maps,
      matchedProjects,
      keywords,
      flags,
    )
  }

  // 7. Project query
  if (matchedProjects.length > 0 && keywords.length === 0) {
    return buildProjectResult(matchedProjects, data, safeToday, maps, keywords, flags)
  }

  // 8. Keyword search across todos, goals, notes, retros, attachments + local cached text files
  if (keywords.length > 0) {
    return buildKeywordSearchResult(keywords, data, safeToday, maps, matchedProjects, flags)
  }

  // 9. Pure File Library listing
  if (flags.asksFiles) {
    return buildFilesOverviewResult(data, safeToday, maps)
  }

  // 10. Pure Notes listing
  if (flags.asksNotes) {
    return buildNotesOverviewResult(data, safeToday, maps)
  }

  // 11. Fallback overview (also serves "还有什么没做的" with asksPending highlight!)
  return buildOverviewResult(data, safeToday, maps, flags)
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { WorkbenchData } from '../types'
import {
  addDays,
  formatDateStr,
  formatShortMonthDay,
  formatWeekRange,
  getISOWeekNumber,
  getTodayStr,
  getWeekdayISO,
  getWeekStart,
  isValidDateStr,
  isWorkday,
  parseDateStr,
} from '../utils/dates'

interface MiniCalendarPickerProps {
  id?: string
  value: string // YYYY-MM-DD (in 'week' mode, Monday weekStart YYYY-MM-DD; may be '' in 'todo' mode)
  onChange: (dateStr: string) => void
  data: WorkbenchData
  today?: string
  mode?: 'day' | 'week' | 'todo'
  triggerLabel?: string
  fullWidth?: boolean
  ariaLabel?: string
}

interface DaySummary {
  total: number
  done: number
  hasNote: boolean
}

interface AnchorLayout {
  isMobile: boolean
  left: number
  top?: number
  bottom?: number
}

const WEEKDAY_HEADERS = ['一', '二', '三', '四', '五', '六', '日']
const MONTH_LABELS = [
  '1月',
  '2月',
  '3月',
  '4月',
  '5月',
  '6月',
  '7月',
  '8月',
  '9月',
  '10月',
  '11月',
  '12月',
]

const POPOVER_WIDTH = 296
const EST_POPOVER_HEIGHT = 348

function isSameLayout(a: AnchorLayout, b: AnchorLayout): boolean {
  return (
    a.isMobile === b.isMobile &&
    a.left === b.left &&
    a.top === b.top &&
    a.bottom === b.bottom
  )
}

export const MiniCalendarPicker: React.FC<MiniCalendarPickerProps> = ({
  id,
  value,
  onChange,
  data,
  today: todayProp,
  mode = 'day',
  triggerLabel,
  fullWidth = false,
  ariaLabel = '选择日期',
}) => {
  const today = todayProp || getTodayStr()
  const thisWeekStart = getWeekStart(today)
  const hasValidValue = isValidDateStr(value)
  const anchorDate = hasValidValue ? value : today

  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const [open, setOpen] = useState(false)
  const [pickerView, setPickerView] = useState<'days' | 'months'>('days')
  const [viewYear, setViewYear] = useState(() => parseDateStr(anchorDate).getFullYear())
  const [viewMonth, setViewMonth] = useState(() => parseDateStr(anchorDate).getMonth())
  const [hoveredDate, setHoveredDate] = useState<string | null>(null)
  const [layout, setLayout] = useState<AnchorLayout>({ isMobile: false, left: 0, top: 0 })

  const computeLayout = useCallback((): { layout: AnchorLayout; outOfView: boolean } => {
    if (typeof window === 'undefined') {
      return { layout: { isMobile: false, left: 0, top: 0 }, outOfView: false }
    }
    const isMobile = window.innerWidth < 640
    if (isMobile || !triggerRef.current) {
      return { layout: { isMobile: true, left: 0, top: 0 }, outOfView: false }
    }
    const rect = triggerRef.current.getBoundingClientRect()
    const outOfView =
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight ||
      rect.right <= 0 ||
      rect.left >= window.innerWidth

    const left = Math.max(
      12,
      Math.min(window.innerWidth - POPOVER_WIDTH - 12, rect.right - POPOVER_WIDTH),
    )
    const spaceBelow = window.innerHeight - rect.bottom
    if (spaceBelow < EST_POPOVER_HEIGHT && rect.top >= EST_POPOVER_HEIGHT) {
      return {
        layout: {
          isMobile: false,
          left,
          bottom: Math.max(12, window.innerHeight - rect.top + 6),
        },
        outOfView,
      }
    }
    const maxTop = Math.max(12, window.innerHeight - EST_POPOVER_HEIGHT - 12)
    return {
      layout: {
        isMobile: false,
        left,
        top: Math.max(12, Math.min(maxTop, rect.bottom + 6)),
      },
      outOfView,
    }
  }, [])

  const handleToggleOpen = () => {
    if (open) {
      setOpen(false)
      return
    }
    const parsed = parseDateStr(hasValidValue ? value : today)
    setViewYear(parsed.getFullYear())
    setViewMonth(parsed.getMonth())
    setPickerView('days')
    setHoveredDate(null)
    setLayout(computeLayout().layout)
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return

    const handleReposition = () => {
      const next = computeLayout()
      if (!next.layout.isMobile && next.outOfView) {
        setOpen(false)
        return
      }
      setLayout((prev) => (isSameLayout(prev, next.layout) ? prev : next.layout))
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
      }
    }

    const handlePointerDown = (e: PointerEvent) => {
      if (window.innerWidth < 640) return
      const target = e.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      setOpen(false)
    }

    const vv = window.visualViewport
    window.addEventListener('resize', handleReposition)
    window.addEventListener('scroll', handleReposition, true)
    vv?.addEventListener('resize', handleReposition)
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)

    return () => {
      window.removeEventListener('resize', handleReposition)
      window.removeEventListener('scroll', handleReposition, true)
      vv?.removeEventListener('resize', handleReposition)
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [open, computeLayout])

  // Precompute per-day todo & note indicators (skipping unscheduled Inbox items)
  const daySummaryMap = useMemo(() => {
    const map = new Map<string, DaySummary>()
    for (const t of data.todos) {
      if (!t.date || !isValidDateStr(t.date)) continue
      const cur = map.get(t.date) || { total: 0, done: 0, hasNote: false }
      cur.total++
      if (t.status === 'done') cur.done++
      map.set(t.date, cur)
    }
    for (const [dateStr, note] of Object.entries(data.dailyNotes)) {
      if (!dateStr || !isValidDateStr(dateStr)) continue
      if (note.content && note.content.trim()) {
        const cur = map.get(dateStr) || { total: 0, done: 0, hasNote: false }
        cur.hasNote = true
        map.set(dateStr, cur)
      }
    }
    return map
  }, [data.todos, data.dailyNotes])

  const weekGoalCountMap = useMemo(() => {
    const map = new Map<string, number>()
    for (const g of data.weeklyGoals) {
      map.set(g.weekStart, (map.get(g.weekStart) || 0) + 1)
    }
    return map
  }, [data.weeklyGoals])

  // Build 6 fixed Monday-Sun rows (42 days) for stable popover height across months
  const weekRows = useMemo(() => {
    const firstOfMonth = formatDateStr(new Date(viewYear, viewMonth, 1))
    const firstIso = getWeekdayISO(firstOfMonth) // 1 = Mon .. 7 = Sun
    const gridStart = addDays(firstOfMonth, -(firstIso - 1))

    const rows: Array<{
      weekStart: string
      days: Array<{
        date: string
        dayNumber: number
        inMonth: boolean
        isWeekend: boolean
      }>
    }> = []

    for (let r = 0; r < 6; r++) {
      const rowWeekStart = addDays(gridStart, r * 7)
      const days = Array.from({ length: 7 }, (_, c) => {
        const date = addDays(rowWeekStart, c)
        const parsed = parseDateStr(date)
        return {
          date,
          dayNumber: parsed.getDate(),
          inMonth: parsed.getFullYear() === viewYear && parsed.getMonth() === viewMonth,
          isWeekend: c >= 5,
        }
      })
      rows.push({ weekStart: rowWeekStart, days })
    }
    return rows
  }, [viewYear, viewMonth])

  const stepPrev = () => {
    if (pickerView === 'months') {
      setViewYear((y) => y - 1)
      return
    }
    if (viewMonth === 0) {
      setViewYear((y) => y - 1)
      setViewMonth(11)
    } else {
      setViewMonth((m) => m - 1)
    }
  }

  const stepNext = () => {
    if (pickerView === 'months') {
      setViewYear((y) => y + 1)
      return
    }
    if (viewMonth === 11) {
      setViewYear((y) => y + 1)
      setViewMonth(0)
    } else {
      setViewMonth((m) => m + 1)
    }
  }

  const handleSelectDate = (dateStr: string) => {
    if (mode === 'week') {
      onChange(getWeekStart(dateStr))
    } else {
      onChange(dateStr)
    }
    setOpen(false)
  }

  const hoveredSummaryText = useMemo(() => {
    if (!hoveredDate) return null
    if (mode === 'week') {
      const ws = getWeekStart(hoveredDate)
      const iso = getISOWeekNumber(ws)
      const goals = weekGoalCountMap.get(ws) || 0
      let wdTotal = 0
      let wdDone = 0
      for (let i = 0; i < 5; i++) {
        const d = addDays(ws, i)
        const s = daySummaryMap.get(d)
        if (s) {
          wdTotal += s.total
          wdDone += s.done
        }
      }
      const parts = [`第${iso.week}周 (${formatWeekRange(ws)})`]
      if (goals > 0) parts.push(`${goals}项目标`)
      if (wdTotal > 0) parts.push(`待办 ${wdDone}/${wdTotal}`)
      return parts.join(' · ')
    }

    const stat = daySummaryMap.get(hoveredDate)
    const label = formatShortMonthDay(hoveredDate)
    if (!stat || (stat.total === 0 && !stat.hasNote)) {
      return `${label} · 暂无记录`
    }
    const parts = [label]
    if (stat.total > 0) {
      parts.push(`已完成 ${stat.done}/${stat.total} 项`)
    }
    if (stat.hasNote) {
      parts.push('有随手记')
    }
    return parts.join(' · ')
  }, [hoveredDate, mode, daySummaryMap, weekGoalCountMap])

  const renderDot = (dateStr: string, isSelectedFill: boolean) => {
    const stat = daySummaryMap.get(dateStr)
    if (!stat || (stat.total === 0 && !stat.hasNote)) {
      return <span className="h-1 w-1 rounded-full" />
    }
    if (stat.total > 0 && stat.done === stat.total) {
      return (
        <span
          className={`h-1 w-1 rounded-full ${
            isSelectedFill ? 'bg-emerald-200' : 'bg-emerald-500'
          }`}
        />
      )
    }
    if (stat.total > 0 && stat.done < stat.total) {
      const isPastUnfinished = dateStr < today
      return (
        <span
          className={`h-1 w-1 rounded-full ${
            isSelectedFill
              ? isPastUnfinished
                ? 'bg-amber-200'
                : 'bg-white'
              : isPastUnfinished
                ? 'bg-amber-500'
                : 'bg-blue-500'
          }`}
        />
      )
    }
    return (
      <span
        className={`h-1 w-1 rounded-full ${
          isSelectedFill ? 'bg-white/80' : 'bg-zinc-400 dark:bg-zinc-500'
        }`}
      />
    )
  }

  const getCellTooltip = (dateStr: string): string => {
    const stat = daySummaryMap.get(dateStr)
    const tag = isWorkday(dateStr) ? '' : '（周末）'
    if (!stat || (stat.total === 0 && !stat.hasNote)) {
      return `${dateStr}${tag}`
    }
    const parts = [`${dateStr}${tag}`]
    if (stat.total > 0) parts.push(`已完成 ${stat.done}/${stat.total} 项`)
    if (stat.hasNote) parts.push('有随手记')
    return parts.join(' · ')
  }

  const hoveredWeekStart = hoveredDate && mode === 'week' ? getWeekStart(hoveredDate) : null
  const todayDateObj = parseDateStr(today)
  const selectedDateObj = hasValidValue ? parseDateStr(value) : null
  const isCompactTrigger = mode === 'todo'

  const calendarCard = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-modal={layout.isMobile ? 'true' : undefined}
      aria-label={
        mode === 'week' ? '按周跳转日历' : mode === 'todo' ? '选择任务排期日历' : '按日跳转日历'
      }
      onClick={(e) => e.stopPropagation()}
      className="surface-card z-50 max-h-[85dvh] overflow-y-auto rounded-xl p-3.5 shadow-2xl"
      style={
        layout.isMobile
          ? { width: 'min(316px, calc(100vw - 32px))' }
          : {
              position: 'fixed',
              width: `${POPOVER_WIDTH}px`,
              left: `${layout.left}px`,
              top: layout.top !== undefined ? `${layout.top}px` : undefined,
              bottom: layout.bottom !== undefined ? `${layout.bottom}px` : undefined,
            }
      }
    >
      {/* Top Month / Year Header */}
      <div className="mb-2.5 flex items-center justify-between">
        <button
          type="button"
          onClick={stepPrev}
          aria-label={pickerView === 'months' ? '上一年' : '上个月'}
          className="rounded-lg p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => setPickerView((v) => (v === 'days' ? 'months' : 'days'))}
          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] tabular-nums"
        >
          <span>
            {pickerView === 'days' ? `${viewYear}年 ${viewMonth + 1}月` : `${viewYear} 年`}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 text-[var(--text-muted)] transition-transform ${
              pickerView === 'months' ? 'rotate-180' : ''
            }`}
          />
        </button>

        <button
          type="button"
          onClick={stepNext}
          aria-label={pickerView === 'months' ? '下一年' : '下个月'}
          className="rounded-lg p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {pickerView === 'months' ? (
        <div className="grid grid-cols-3 gap-1.5 py-2">
          {MONTH_LABELS.map((mLabel, mIdx) => {
            const isSelectedMonth = Boolean(
              selectedDateObj &&
                selectedDateObj.getFullYear() === viewYear &&
                selectedDateObj.getMonth() === mIdx,
            )
            const isCurrentMonth =
              todayDateObj.getFullYear() === viewYear && todayDateObj.getMonth() === mIdx
            return (
              <button
                key={mLabel}
                type="button"
                onClick={() => {
                  setViewMonth(mIdx)
                  setPickerView('days')
                }}
                className={`rounded-lg py-2.5 text-xs font-medium transition-colors ${
                  isSelectedMonth
                    ? 'bg-blue-600 text-white'
                    : isCurrentMonth
                      ? 'font-semibold text-blue-600 ring-1 ring-blue-500/35 dark:text-blue-400'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {mLabel}
              </button>
            )
          })}
        </div>
      ) : (
        <>
          {/* Weekday Column Headers (Monday First) */}
          <div className="mb-1 grid grid-cols-7 text-center text-[11px] font-medium">
            {WEEKDAY_HEADERS.map((wd, idx) => (
              <div
                key={wd}
                className={
                  idx >= 5
                    ? 'py-1 text-[var(--text-muted)] opacity-70'
                    : 'py-1 text-[var(--text-muted)]'
                }
              >
                {wd}
              </div>
            ))}
          </div>

          {/* 6 Week Rows */}
          <div
            className="space-y-0.5"
            onMouseLeave={() => setHoveredDate(null)}
          >
            {weekRows.map((row) => {
              const isWeekSelected = mode === 'week' && hasValidValue && row.weekStart === value
              const isWeekHovered = mode === 'week' && hoveredWeekStart === row.weekStart

              return (
                <div
                  key={row.weekStart}
                  className={`grid grid-cols-7 gap-0.5 rounded-lg transition-colors ${
                    mode === 'week'
                      ? isWeekSelected
                        ? 'bg-blue-600/12 ring-1 ring-blue-500/40 dark:bg-blue-500/18'
                        : isWeekHovered
                          ? 'bg-[var(--bg-hover)]'
                          : ''
                      : ''
                  }`}
                >
                  {row.days.map((cell) => {
                    const isSelectedDay = mode !== 'week' && hasValidValue && cell.date === value
                    const isTodayCell = cell.date === today

                    const cellColors = isSelectedDay
                      ? 'bg-blue-600 font-semibold text-white shadow-xs'
                      : mode === 'week' && isWeekSelected
                        ? 'font-semibold text-blue-700 dark:text-blue-300'
                        : isTodayCell
                          ? 'font-semibold text-blue-600 ring-1 ring-blue-500/40 dark:text-blue-400 hover:bg-[var(--bg-hover)]'
                          : !cell.inMonth
                            ? 'text-[var(--text-muted)] opacity-38 hover:opacity-75 hover:bg-[var(--bg-hover)]'
                            : cell.isWeekend
                              ? 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)]'
                              : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'

                    return (
                      <button
                        key={cell.date}
                        type="button"
                        title={getCellTooltip(cell.date)}
                        onMouseEnter={() => setHoveredDate(cell.date)}
                        onClick={() => handleSelectDate(cell.date)}
                        className={`flex h-8.5 w-full flex-col items-center justify-center gap-0.5 rounded-lg text-xs tabular-nums transition-colors ${cellColors}`}
                      >
                        <span className="leading-none">{cell.dayNumber}</span>
                        {renderDot(cell.date, isSelectedDay)}
                      </button>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </>
      )}

      {/* Footer Status / Legend + Quick Jump */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5">
        <div className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-muted)] tabular-nums">
          {hoveredSummaryText ? (
            <span className="text-[var(--text-secondary)]">{hoveredSummaryText}</span>
          ) : (
            <span className="inline-flex items-center gap-2 text-[10.5px]">
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                全成
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                待办
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                逾期
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-zinc-400 dark:bg-zinc-500" />
                笔记
              </span>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            onChange(mode === 'week' ? thisWeekStart : today)
            setOpen(false)
          }}
          className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-blue-600 transition-colors hover:bg-blue-500/10 dark:text-blue-400"
        >
          {mode === 'week' ? '回到本周' : '回到今天'}
        </button>
      </div>
    </div>
  )

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={handleToggleOpen}
        className={`inline-flex items-center border bg-[var(--bg-surface)] transition-colors hover:bg-[var(--bg-hover)] ${
          isCompactTrigger
            ? 'gap-1 rounded-md px-2 py-1 text-[11px]'
            : 'gap-1.5 rounded-lg px-2.5 py-1.5 text-xs'
        } ${fullWidth ? 'w-full justify-between' : ''} ${
          open
            ? 'border-blue-500 text-[var(--text-primary)] ring-2 ring-blue-500/15'
            : 'border-[var(--border-hairline)] text-[var(--text-secondary)]'
        }`}
      >
        <span
          className={`inline-flex items-center truncate ${isCompactTrigger ? 'gap-1' : 'gap-1.5'}`}
        >
          <Calendar
            className={`${isCompactTrigger ? 'h-3 w-3' : 'h-3.5 w-3.5'} shrink-0 text-[var(--text-muted)]`}
          />
          <span className="truncate tabular-nums">
            {triggerLabel ?? (hasValidValue ? value : '选日期')}
          </span>
        </span>
        <ChevronDown
          className={`${isCompactTrigger ? 'h-2.5 w-2.5' : 'h-3 w-3'} shrink-0 text-[var(--text-muted)] transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          layout.isMobile ? (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
              onClick={(e) => {
                if (e.target === e.currentTarget) setOpen(false)
              }}
            >
              {calendarCard}
            </div>
          ) : (
            calendarCard
          ),
          document.body,
        )}
    </>
  )
}

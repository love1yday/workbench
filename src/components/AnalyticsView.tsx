import React, { useMemo, useState } from 'react'
import { BarChart3, CalendarDays, CheckCircle2, FolderKanban, Target } from 'lucide-react'
import type { WorkbenchData } from '../types'
import {
  computeHeatmapColumns,
  computeProjectBreakdown,
  computeWeekGoalStats,
  computeWeeklyTrend,
  computeWeekWorkdayStats,
  computeWorkdayTrend,
} from '../utils/analytics'
import { PROJECT_COLORS } from '../utils/colors'
import { formatChineseDate, formatWorkdayRange, getTodayStr, getWeekStart } from '../utils/dates'

interface AnalyticsViewProps {
  data: WorkbenchData
  today?: string
  onJumpToDate: (dateStr: string) => void
}

const HEATMAP_ROW_LABELS = ['一', '二', '三', '四', '五', '六', '日']

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  data,
  today: todayProp,
  onJumpToDate,
}) => {
  const today = todayProp || getTodayStr()
  const thisWeekStart = getWeekStart(today)

  const [hoveredWorkdayIdx, setHoveredWorkdayIdx] = useState<number | null>(null)
  const [hoveredCell, setHoveredCell] = useState<{
    date: string
    done: number
    total: number
    rate: number | null
    isWeekend: boolean
  } | null>(null)
  const [projectScope, setProjectScope] = useState<'week' | 'all'>('week')

  const thisWeekWorkday = useMemo(
    () => computeWeekWorkdayStats(data.todos, thisWeekStart),
    [data.todos, thisWeekStart],
  )
  const thisWeekGoals = useMemo(
    () => computeWeekGoalStats(data.weeklyGoals, data.todos, thisWeekStart),
    [data.weeklyGoals, data.todos, thisWeekStart],
  )
  const workdayTrend = useMemo(
    () => computeWorkdayTrend(data.todos, today, 10),
    [data.todos, today],
  )
  const weeklyTrend = useMemo(
    () => computeWeeklyTrend(data.todos, data.weeklyGoals, thisWeekStart, 6),
    [data.todos, data.weeklyGoals, thisWeekStart],
  )
  const heatmapCols = useMemo(() => computeHeatmapColumns(data.todos, today, 12), [data.todos, today])
  const projectBreakdown = useMemo(
    () =>
      computeProjectBreakdown(
        data.todos,
        data.projects,
        projectScope === 'week' ? thisWeekStart : undefined,
      ),
    [data.todos, data.projects, projectScope, thisWeekStart],
  )

  const avg10Workdays = useMemo(() => {
    const valid = workdayTrend.filter((d) => d.rate !== null)
    if (valid.length === 0) return null
    const sum = valid.reduce((acc, d) => acc + (d.rate || 0), 0)
    return Math.round(sum / valid.length)
  }, [workdayTrend])

  const totalCompletedAllTime = useMemo(
    () => data.todos.filter((t) => t.status === 'done').length,
    [data.todos],
  )

  return (
    <div className="space-y-6">
      <header className="border-b border-[var(--border-hairline)] pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
          完成度统计
        </h1>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          周完成率与趋势均按「周一至周五工作日」口径统计（当前周：{formatWorkdayRange(thisWeekStart)}）；周末临时完成项单独记录，不拉低工作日指标。
        </p>
      </header>

      {/* Dual Core KPI Row + Secondary Context */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="surface-card rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>本周工作日完成率</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
            <span className="text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              {thisWeekWorkday.workdayRate !== null ? `${thisWeekWorkday.workdayRate}%` : '—'}
            </span>
            <span className="text-xs text-[var(--text-muted)]">
              {thisWeekWorkday.workdayDone}/{thisWeekWorkday.workdayTotal} 项
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${thisWeekWorkday.workdayRate ?? 0}%` }}
            />
          </div>
          {thisWeekWorkday.weekendTotal > 0 && (
            <p className="mt-2 text-[11px] text-[var(--text-muted)] tabular-nums">
              周末另完成 {thisWeekWorkday.weekendDone}/{thisWeekWorkday.weekendTotal} 项
            </p>
          )}
        </div>

        <div className="surface-card rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>本周目标达成率</span>
            <Target className="h-4 w-4 text-blue-500" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
            <span className="text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              {thisWeekGoals.averageProgress !== null ? `${thisWeekGoals.averageProgress}%` : '—'}
            </span>
            <span className="text-xs text-[var(--text-muted)]">
              {thisWeekGoals.completedGoals}/{thisWeekGoals.totalGoals} 项达成
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
            <div
              className="h-full rounded-full bg-blue-500 transition-all duration-300"
              style={{ width: `${thisWeekGoals.averageProgress ?? 0}%` }}
            />
          </div>
        </div>

        <div className="surface-card rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>近 10 个工作日均值</span>
            <BarChart3 className="h-4 w-4 text-[var(--text-muted)]" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
            <span className="text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              {avg10Workdays !== null ? `${avg10Workdays}%` : '—'}
            </span>
            <span className="text-xs text-[var(--text-muted)]">有效工作日均值</span>
          </div>
          <p className="mt-3 text-[11px] text-[var(--text-muted)]">
            仅统计已安排任务的周一至周五
          </p>
        </div>

        <div className="surface-card rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>累计已完成待办</span>
            <CalendarDays className="h-4 w-4 text-[var(--text-muted)]" />
          </div>
          <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
            <span className="text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
              {totalCompletedAllTime}
            </span>
            <span className="text-xs text-[var(--text-muted)]">项</span>
          </div>
          <p className="mt-3 text-[11px] text-[var(--text-muted)] tabular-nums">
            总记录 {data.todos.length} 项 · 重复规则 {data.recurringRules.filter((r) => !r.paused).length} 条
          </p>
        </div>
      </section>

      {/* Trend Charts Row */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Recent 10 Workdays Bar Chart */}
        <div className="surface-card rounded-xl p-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                近 10 个工作日完成率
              </h2>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                点击柱状条可跳转查看当日记录
              </p>
            </div>
            <div className="h-5 text-right text-xs text-[var(--text-secondary)] tabular-nums">
              {hoveredWorkdayIdx !== null && workdayTrend[hoveredWorkdayIdx] ? (
                <span>
                  {workdayTrend[hoveredWorkdayIdx].shortDate} ({workdayTrend[hoveredWorkdayIdx].weekday}
                  )：
                  <strong className="font-semibold text-[var(--text-primary)]">
                    {workdayTrend[hoveredWorkdayIdx].rate !== null
                      ? `${workdayTrend[hoveredWorkdayIdx].rate}%`
                      : '无任务'}
                  </strong>{' '}
                  ({workdayTrend[hoveredWorkdayIdx].done}/{workdayTrend[hoveredWorkdayIdx].total})
                </span>
              ) : (
                <span className="text-[var(--text-muted)]">悬停查看明细</span>
              )}
            </div>
          </div>

          <div className="flex h-44 items-end gap-2 pt-4">
            {workdayTrend.map((point, idx) => {
              const heightPct = point.rate !== null ? Math.max(6, point.rate) : 4
              const isTodayBar = point.date === today
              return (
                <button
                  key={point.date}
                  type="button"
                  onMouseEnter={() => setHoveredWorkdayIdx(idx)}
                  onMouseLeave={() => setHoveredWorkdayIdx(null)}
                  onClick={() => onJumpToDate(point.date)}
                  className="group flex h-full flex-1 flex-col items-center justify-end gap-1.5"
                >
                  <span className="text-[10px] text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100 tabular-nums">
                    {point.rate !== null ? `${point.rate}%` : '—'}
                  </span>
                  <div className="flex h-32 w-full items-end justify-center rounded-md bg-[var(--bg-subtle)]/70 p-0.5">
                    <div
                      className={`w-full rounded-sm transition-all duration-200 ${
                        point.rate === null
                          ? 'bg-zinc-300/40 dark:bg-zinc-700/40'
                          : isTodayBar
                            ? 'bg-blue-500'
                            : point.rate >= 80
                              ? 'bg-emerald-500'
                              : point.rate >= 50
                                ? 'bg-blue-500/80'
                                : 'bg-amber-500/85'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                  <span
                    className={`text-[10px] tabular-nums ${
                      isTodayBar
                        ? 'font-semibold text-blue-600 dark:text-blue-400'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {point.shortDate}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Last 6 Weeks Dual Metrics Comparison */}
        <div className="surface-card rounded-xl p-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                近 6 周双指标趋势
              </h2>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                对比工作日待办完成率与每周目标达成率
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-xs bg-emerald-500" />
                工作日待办
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-xs bg-blue-500" />
                周目标达成
              </span>
            </div>
          </div>

          <div className="flex h-44 items-end gap-3 pt-4">
            {weeklyTrend.map((wk) => {
              const wdH = wk.workdayRate !== null ? Math.max(6, wk.workdayRate) : 4
              const gH = wk.goalRate !== null ? Math.max(6, wk.goalRate) : 4
              const isCurrent = wk.weekStart === thisWeekStart
              return (
                <div
                  key={wk.weekStart}
                  title={`${wk.label} (${wk.rangeLabel}) · 待办 ${wk.workdayRate !== null ? `${wk.workdayRate}%` : '—'} (${wk.workdayDone}/${wk.workdayTotal}) · 目标 ${wk.goalRate !== null ? `${wk.goalRate}%` : '—'}`}
                  className="flex h-full flex-1 flex-col items-center justify-end gap-1.5"
                >
                  <div className="flex h-32 w-full items-end justify-center gap-1 rounded-md bg-[var(--bg-subtle)]/55 px-1.5 py-1">
                    <div
                      className={`w-1/2 rounded-sm transition-all ${
                        wk.workdayRate === null
                          ? 'bg-zinc-300/40 dark:bg-zinc-700/40'
                          : 'bg-emerald-500'
                      }`}
                      style={{ height: `${wdH}%` }}
                    />
                    <div
                      className={`w-1/2 rounded-sm transition-all ${
                        wk.goalRate === null
                          ? 'bg-zinc-300/40 dark:bg-zinc-700/40'
                          : 'bg-blue-500'
                      }`}
                      style={{ height: `${gH}%` }}
                    />
                  </div>
                  <div className="text-center">
                    <div
                      className={`text-[11px] tabular-nums ${
                        isCurrent
                          ? 'font-semibold text-blue-600 dark:text-blue-400'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {wk.label}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] tabular-nums">
                      {wk.workdayRate !== null ? `${wk.workdayRate}%` : '—'}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* Bottom Row: Activity Heatmap + Project Breakdown */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* 12-Week Calendar Heatmap */}
        <div className="surface-card rounded-xl p-5 lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                近 12 周活跃与完成热力图
              </h2>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                {hoveredCell
                  ? `${formatChineseDate(hoveredCell.date)}${hoveredCell.isWeekend ? '（周末）' : ''}：已完成 ${hoveredCell.done} / ${hoveredCell.total} 项${hoveredCell.rate !== null ? ` (${hoveredCell.rate}%)` : ''}`
                  : '深绿色代表工作日高完成率，周末行以虚线区分；点击任意格子跳转该日。'}
              </p>
            </div>
            <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
              <span>少</span>
              <span className="h-3 w-3 rounded-[3px] bg-[var(--bg-subtle)]" />
              <span className="h-3 w-3 rounded-[3px] bg-emerald-500/25" />
              <span className="h-3 w-3 rounded-[3px] bg-emerald-500/50" />
              <span className="h-3 w-3 rounded-[3px] bg-emerald-500/75" />
              <span className="h-3 w-3 rounded-[3px] bg-emerald-600" />
              <span>多</span>
            </div>
          </div>

          <div className="overflow-x-auto pb-1">
            <div className="inline-flex items-start gap-2">
              {/* Row weekday labels */}
              <div className="grid grid-rows-7 gap-1.5 pt-0.5 text-[10px] text-[var(--text-muted)]">
                {HEATMAP_ROW_LABELS.map((lbl, idx) => (
                  <div
                    key={lbl}
                    className={`flex h-4 items-center ${idx >= 5 ? 'opacity-50' : ''}`}
                  >
                    {lbl}
                  </div>
                ))}
              </div>

              {/* 12 week columns */}
              <div className="flex gap-1.5">
                {heatmapCols.map((col, colIdx) => (
                  <div key={colIdx} className="grid grid-rows-7 gap-1.5">
                    {col.map((cell) => {
                      const colorClass = cell.isFuture
                        ? 'bg-transparent border border-dashed border-[var(--border-hairline)] opacity-40'
                        : cell.isWeekend
                          ? cell.done > 0
                            ? 'bg-amber-500/45 border border-amber-500/30'
                            : 'bg-[var(--bg-subtle)]/40 border border-dashed border-[var(--border-hairline)]'
                          : cell.level === 4
                            ? 'bg-emerald-600'
                            : cell.level === 3
                              ? 'bg-emerald-500/75'
                              : cell.level === 2
                                ? 'bg-emerald-500/50'
                                : cell.level === 1
                                  ? 'bg-emerald-500/25'
                                  : 'bg-[var(--bg-subtle)]'

                      return (
                        <button
                          key={cell.date}
                          type="button"
                          disabled={cell.isFuture}
                          onMouseEnter={() => setHoveredCell(cell)}
                          onMouseLeave={() => setHoveredCell(null)}
                          onClick={() => onJumpToDate(cell.date)}
                          aria-label={`${cell.date} 已完成 ${cell.done}/${cell.total}`}
                          className={`h-4 w-4 rounded-[3px] transition-transform hover:scale-115 disabled:pointer-events-none ${colorClass} ${
                            cell.date === today ? 'ring-2 ring-blue-500 ring-offset-1 ring-offset-[var(--bg-surface)]' : ''
                          }`}
                        />
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Project / Tag Distribution */}
        <div className="surface-card rounded-xl p-5 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
              <FolderKanban className="h-4 w-4 text-[var(--text-muted)]" />
              项目 / 标签分布
            </h2>
            <div className="flex items-center rounded-lg bg-[var(--bg-subtle)] p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setProjectScope('week')}
                className={`rounded-md px-2 py-0.5 ${
                  projectScope === 'week'
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                本周工作日
              </button>
              <button
                type="button"
                onClick={() => setProjectScope('all')}
                className={`rounded-md px-2 py-0.5 ${
                  projectScope === 'all'
                    ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                全部记录
              </button>
            </div>
          </div>

          {projectBreakdown.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              当前范围暂无任务统计数据。
            </div>
          ) : (
            <div className="space-y-3.5">
              {projectBreakdown.map((item) => {
                const colorStyle = PROJECT_COLORS[item.color] || PROJECT_COLORS.slate
                return (
                  <div key={item.projectId || '__none__'} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                        <span className={`h-2 w-2 rounded-full ${colorStyle.dot}`} />
                        {item.name}
                      </span>
                      <span className="text-[var(--text-muted)] tabular-nums">
                        {item.done}/{item.total} 项 ·{' '}
                        <strong className="font-semibold text-[var(--text-primary)]">
                          {item.rate}%
                        </strong>
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${colorStyle.bar}`}
                        style={{ width: `${item.rate}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

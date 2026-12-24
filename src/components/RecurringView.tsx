import React, { useMemo, useState } from 'react'
import { Pause, Pencil, Play, Plus, Repeat, RotateCcw, SkipForward, Trash2 } from 'lucide-react'
import type { Priority, RecurrenceFrequency, RecurringRule, WorkbenchData } from '../types'
import { PRIORITY_META, PROJECT_COLORS } from '../utils/colors'
import {
  describeRuleFrequency,
  doesRuleMatchDate,
  getTodayStr,
  getWeekdayShort,
} from '../utils/dates'

type RecurringRulePatch = Partial<
  Pick<
    RecurringRule,
    'title' | 'priority' | 'projectId' | 'notes' | 'frequency' | 'weekdays' | 'monthDay'
  >
>

interface RecurringViewProps {
  data: WorkbenchData
  today?: string
  onAddRule: (input: {
    title: string
    priority: Priority
    projectId?: string
    notes?: string
    frequency: RecurrenceFrequency
    weekdays?: number[]
    monthDay?: number
  }) => void
  onUpdateRule?: (id: string, patch: RecurringRulePatch) => void
  onTogglePause: (id: string) => void
  onSkipDate: (ruleId: string, dateStr: string) => void
  onUnskipDate?: (id: string, dateStr: string) => void
  onDeleteRule: (id: string) => void
}

interface RuleEditDraft {
  id: string
  title: string
  priority: Priority
  projectId: string
  notes: string
  frequency: RecurrenceFrequency
  weekdays: number[]
  monthDayMode: 'day' | 'last'
  monthDayDraft: string
}

const FREQUENCY_OPTIONS: Array<{ id: RecurrenceFrequency; label: string }> = [
  { id: 'daily', label: '每天' },
  { id: 'workdays', label: '每个工作日（周一至周五）' },
  { id: 'weekly', label: '每周指定星期几' },
  { id: 'monthly', label: '每月指定日期' },
]

function parseClampedMonthDay(raw: string): number {
  const parsed = Number.parseInt(raw.trim(), 10)
  if (!Number.isFinite(parsed)) return 1
  return Math.max(1, Math.min(31, Math.trunc(parsed)))
}

export const RecurringView: React.FC<RecurringViewProps> = ({
  data,
  today: todayProp,
  onAddRule,
  onUpdateRule,
  onTogglePause,
  onSkipDate,
  onUnskipDate,
  onDeleteRule,
}) => {
  const today = todayProp || getTodayStr()
  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState<Priority>('medium')
  const [projectId, setProjectId] = useState('')
  const [notes, setNotes] = useState('')
  const [frequency, setFrequency] = useState<RecurrenceFrequency>('workdays')
  const [weekdays, setWeekdays] = useState<number[]>([5])
  const [monthDayMode, setMonthDayMode] = useState<'day' | 'last'>('day')
  const [monthDayDraft, setMonthDayDraft] = useState<string>('1')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<RuleEditDraft | null>(null)

  const projectMap = useMemo(
    () => new Map(data.projects.map((p) => [p.id, p])),
    [data.projects],
  )

  const activeProjects = useMemo(
    () => data.projects.filter((p) => !p.archived),
    [data.projects],
  )

  const effectiveProjectId =
    projectId && activeProjects.some((p) => p.id === projectId) ? projectId : ''

  const doneTodayRuleIds = useMemo(() => {
    const set = new Set<string>()
    for (const t of data.todos) {
      if (t.date === today && t.status === 'done' && t.recurringRuleId) {
        set.add(t.recurringRuleId)
      }
    }
    return set
  }, [data.todos, today])

  const toggleWeekday = (isoDay: number) => {
    setWeekdays((prev) =>
      prev.includes(isoDay) ? prev.filter((d) => d !== isoDay) : [...prev, isoDay].sort(),
    )
  }

  const startEditRule = (rule: RecurringRule) => {
    const rawMonthDay =
      typeof rule.monthDay === 'number' && Number.isFinite(rule.monthDay)
        ? Math.trunc(rule.monthDay)
        : 1
    const isLastDay = rule.frequency === 'monthly' && rawMonthDay <= 0
    setConfirmDeleteId(null)
    setEditDraft({
      id: rule.id,
      title: rule.title,
      priority: rule.priority,
      projectId: rule.projectId || '',
      notes: rule.notes || '',
      frequency: rule.frequency,
      weekdays:
        rule.weekdays && rule.weekdays.length > 0
          ? [...rule.weekdays].sort((a, b) => a - b)
          : [1],
      monthDayMode: isLastDay ? 'last' : 'day',
      monthDayDraft: isLastDay ? '1' : String(Math.max(1, Math.min(31, rawMonthDay || 1))),
    })
  }

  const toggleEditWeekday = (isoDay: number) => {
    setEditDraft((prev) => {
      if (!prev) return null
      const next = prev.weekdays.includes(isoDay)
        ? prev.weekdays.filter((d) => d !== isoDay)
        : [...prev.weekdays, isoDay].sort((a, b) => a - b)
      return { ...prev, weekdays: next }
    })
  }

  const saveEditRule = (e: React.FormEvent) => {
    e.preventDefault()
    if (!editDraft || !onUpdateRule) return
    const cleanTitle = editDraft.title.trim()
    if (!cleanTitle) return
    if (editDraft.frequency === 'weekly' && editDraft.weekdays.length === 0) return

    const safeMonthDay = parseClampedMonthDay(editDraft.monthDayDraft)
    const validProjectId =
      editDraft.projectId && projectMap.has(editDraft.projectId) ? editDraft.projectId : undefined

    onUpdateRule(editDraft.id, {
      title: cleanTitle,
      priority: editDraft.priority,
      projectId: validProjectId,
      notes: editDraft.notes,
      frequency: editDraft.frequency,
      weekdays: editDraft.frequency === 'weekly' ? editDraft.weekdays : undefined,
      monthDay:
        editDraft.frequency === 'monthly'
          ? editDraft.monthDayMode === 'last'
            ? 0
            : safeMonthDay
          : undefined,
    })
    setEditDraft(null)
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    if (frequency === 'weekly' && weekdays.length === 0) return

    const safeMonthDay = parseClampedMonthDay(monthDayDraft)
    if (frequency === 'monthly' && monthDayMode === 'day') {
      setMonthDayDraft(String(safeMonthDay))
    }

    onAddRule({
      title,
      priority,
      projectId: effectiveProjectId || undefined,
      notes,
      frequency,
      weekdays: frequency === 'weekly' ? weekdays : undefined,
      monthDay:
        frequency === 'monthly' ? (monthDayMode === 'last' ? 0 : safeMonthDay) : undefined,
    })

    setTitle('')
    setNotes('')
  }

  return (
    <div className="space-y-6">
      <header className="border-b border-[var(--border-hairline)] pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
          周期性重复任务
        </h1>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          命中规则的日期打开工作台时会自动生成独立待办实例；勾选或编辑单日实例不会影响模板或其他日期。
        </p>
      </header>

      {/* Rule Creator */}
      <form onSubmit={handleSubmit} className="surface-card space-y-4 rounded-xl p-5">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
          <Plus className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          新建重复任务规则
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <input
            id="input-recurring-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：周五下午整理本周复盘并发送周报"
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none sm:col-span-6"
          />

          <select
            aria-label="重复优先级"
            value={priority}
            onChange={(e) => setPriority(e.target.value as Priority)}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-secondary)] sm:col-span-3"
          >
            <option value="high">高优 (P1)</option>
            <option value="medium">中优 (P2)</option>
            <option value="low">低优 (P3)</option>
          </select>

          <select
            aria-label="重复项目标签"
            value={effectiveProjectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-secondary)] sm:col-span-3"
          >
            <option value="">无项目标签</option>
            {activeProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* Frequency Selector */}
        <div className="flex flex-wrap items-center gap-2">
          {FREQUENCY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setFrequency(opt.id)}
              className={`rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                frequency === opt.id
                  ? 'border-blue-500/40 bg-blue-500/10 font-medium text-blue-700 dark:text-blue-300'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {frequency === 'weekly' && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-[var(--text-muted)]">选择星期：</span>
            {[1, 2, 3, 4, 5, 6, 7].map((day) => {
              const active = weekdays.includes(day)
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => toggleWeekday(day)}
                  className={`h-8 w-8 rounded-lg border text-xs font-medium transition-colors ${
                    active
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {getWeekdayShort(day)}
                </button>
              )
            })}
          </div>
        )}

        {frequency === 'monthly' && (
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
              <input
                type="radio"
                name="monthDayMode"
                checked={monthDayMode === 'day'}
                onChange={() => setMonthDayMode('day')}
                className="accent-blue-600"
              />
              每月第
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                aria-label="每月第几日"
                value={monthDayDraft}
                disabled={monthDayMode !== 'day'}
                onChange={(e) => {
                  const digitsOnly = e.target.value.replace(/[^\d]/g, '').slice(0, 2)
                  setMonthDayDraft(digitsOnly)
                }}
                onBlur={() => setMonthDayDraft(String(parseClampedMonthDay(monthDayDraft)))}
                className="w-16 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-center text-xs text-[var(--text-primary)] tabular-nums disabled:opacity-50"
              />
              日
            </label>

            <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
              <input
                type="radio"
                name="monthDayMode"
                checked={monthDayMode === 'last'}
                onChange={() => setMonthDayMode('last')}
                className="accent-blue-600"
              />
              每月最后一天
            </label>
          </div>
        )}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="可选默认备注（生成每日实例时自动带入）"
            className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
          />
          <button
            id="btn-add-recurring-rule"
            type="submit"
            disabled={!title.trim() || (frequency === 'weekly' && weekdays.length === 0)}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            保存规则
          </button>
        </div>
      </form>

      {/* Rules List */}
      <div className="surface-card overflow-hidden rounded-xl">
        <div className="border-b border-[var(--border-hairline)] px-4 py-3 text-xs font-semibold text-[var(--text-secondary)]">
          已配置规则 ({data.recurringRules.length})
        </div>

        {data.recurringRules.length === 0 ? (
          <div className="px-4 py-12 text-center text-xs text-[var(--text-muted)]">
            还没有周期性重复任务。可以把每天晨会、每周例会、周五周报或月初巡检配置在这里。
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {data.recurringRules.map((rule) => {
              const proj = rule.projectId ? projectMap.get(rule.projectId) : undefined
              const projColor = proj ? PROJECT_COLORS[proj.color] || PROJECT_COLORS.slate : null
              const prioMeta = PRIORITY_META[rule.priority] || PRIORITY_META.medium
              const matchesToday = doesRuleMatchDate(rule, today)
              const skippedToday = rule.skippedDates.includes(today)
              const doneToday = doneTodayRuleIds.has(rule.id)
              const isEditing = editDraft?.id === rule.id

              if (isEditing && editDraft) {
                const archivedAssignedProject =
                  proj && proj.archived ? proj : undefined

                return (
                  <li key={rule.id} className="bg-[var(--bg-subtle)]/35 px-4 py-4">
                    <form
                      onSubmit={saveEditRule}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          setEditDraft(null)
                        }
                      }}
                      className="space-y-3"
                    >
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                        <input
                          type="text"
                          autoFocus
                          aria-label="编辑重复任务标题"
                          value={editDraft.title}
                          onChange={(e) =>
                            setEditDraft((prev) => (prev ? { ...prev, title: e.target.value } : null))
                          }
                          placeholder="重复任务标题"
                          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none sm:col-span-6"
                        />

                        <select
                          aria-label="编辑重复优先级"
                          value={editDraft.priority}
                          onChange={(e) =>
                            setEditDraft((prev) =>
                              prev ? { ...prev, priority: e.target.value as Priority } : null,
                            )
                          }
                          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] sm:col-span-3"
                        >
                          <option value="high">高优 (P1)</option>
                          <option value="medium">中优 (P2)</option>
                          <option value="low">低优 (P3)</option>
                        </select>

                        <select
                          aria-label="编辑重复项目标签"
                          value={editDraft.projectId}
                          onChange={(e) =>
                            setEditDraft((prev) =>
                              prev ? { ...prev, projectId: e.target.value } : null,
                            )
                          }
                          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] sm:col-span-3"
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
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {FREQUENCY_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              setEditDraft((prev) =>
                                prev ? { ...prev, frequency: opt.id } : null,
                              )
                            }
                            className={`rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                              editDraft.frequency === opt.id
                                ? 'border-blue-500/40 bg-blue-500/10 font-medium text-blue-700 dark:text-blue-300'
                                : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      {editDraft.frequency === 'weekly' && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="mr-1 text-xs text-[var(--text-muted)]">选择星期：</span>
                          {[1, 2, 3, 4, 5, 6, 7].map((day) => {
                            const active = editDraft.weekdays.includes(day)
                            return (
                              <button
                                key={day}
                                type="button"
                                onClick={() => toggleEditWeekday(day)}
                                className={`h-7 w-7 rounded-lg border text-xs font-medium transition-colors ${
                                  active
                                    ? 'border-blue-600 bg-blue-600 text-white'
                                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                                }`}
                              >
                                {getWeekdayShort(day)}
                              </button>
                            )
                          })}
                        </div>
                      )}

                      {editDraft.frequency === 'monthly' && (
                        <div className="flex flex-wrap items-center gap-3 text-xs">
                          <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <input
                              type="radio"
                              name={`editMonthDayMode-${rule.id}`}
                              checked={editDraft.monthDayMode === 'day'}
                              onChange={() =>
                                setEditDraft((prev) =>
                                  prev ? { ...prev, monthDayMode: 'day' } : null,
                                )
                              }
                              className="accent-blue-600"
                            />
                            每月第
                            <input
                              type="text"
                              inputMode="numeric"
                              pattern="[0-9]*"
                              aria-label="编辑每月第几日"
                              value={editDraft.monthDayDraft}
                              disabled={editDraft.monthDayMode !== 'day'}
                              onChange={(e) => {
                                const digitsOnly = e.target.value.replace(/[^\d]/g, '').slice(0, 2)
                                setEditDraft((prev) =>
                                  prev ? { ...prev, monthDayDraft: digitsOnly } : null,
                                )
                              }}
                              onBlur={() =>
                                setEditDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        monthDayDraft: String(
                                          parseClampedMonthDay(prev.monthDayDraft),
                                        ),
                                      }
                                    : null,
                                )
                              }
                              className="w-16 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-center text-xs text-[var(--text-primary)] tabular-nums disabled:opacity-50"
                            />
                            日
                          </label>

                          <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <input
                              type="radio"
                              name={`editMonthDayMode-${rule.id}`}
                              checked={editDraft.monthDayMode === 'last'}
                              onChange={() =>
                                setEditDraft((prev) =>
                                  prev ? { ...prev, monthDayMode: 'last' } : null,
                                )
                              }
                              className="accent-blue-600"
                            />
                            每月最后一天
                          </label>
                        </div>
                      )}

                      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <input
                          type="text"
                          aria-label="编辑默认备注"
                          value={editDraft.notes}
                          onChange={(e) =>
                            setEditDraft((prev) =>
                              prev ? { ...prev, notes: e.target.value } : null,
                            )
                          }
                          placeholder="可选默认备注（生成每日实例时自动带入）"
                          className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                        />
                        <div className="flex shrink-0 items-center justify-end gap-1.5">
                          <button
                            type="submit"
                            disabled={
                              !editDraft.title.trim() ||
                              (editDraft.frequency === 'weekly' && editDraft.weekdays.length === 0)
                            }
                            className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditDraft(null)}
                            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    </form>
                  </li>
                )
              }

              return (
                <li
                  key={rule.id}
                  className={`flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between ${
                    rule.paused ? 'opacity-60' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Repeat className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      <span className="text-sm font-medium text-[var(--text-primary)]">
                        {rule.title}
                      </span>
                      {rule.paused && (
                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                          已暂停
                        </span>
                      )}
                      {doneToday && (
                        <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                          今日已完成
                        </span>
                      )}
                      {!doneToday && skippedToday && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                          <span>今日已跳过</span>
                          {onUnskipDate && (
                            <button
                              type="button"
                              onClick={() => onUnskipDate(rule.id, today)}
                              className="inline-flex items-center gap-0.5 rounded px-1 font-medium text-amber-800 underline decoration-amber-500/50 underline-offset-2 transition-colors hover:bg-amber-500/15 dark:text-amber-200"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              恢复今日
                            </button>
                          )}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pl-5 text-[11px] text-[var(--text-muted)]">
                      <span className="font-medium text-[var(--text-secondary)]">
                        {describeRuleFrequency(rule)}
                      </span>
                      <span>·</span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${prioMeta.badge}`}
                      >
                        {prioMeta.short}
                      </span>
                      {proj && projColor && (
                        <span
                          title={proj.archived ? '该项目已归档' : undefined}
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${projColor.badge} ${
                            proj.archived ? 'opacity-75' : ''
                          }`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${projColor.dot}`} />
                          {proj.name}
                          {proj.archived ? '（已归档）' : ''}
                        </span>
                      )}
                      {rule.notes && <span className="truncate">· {rule.notes}</span>}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-5 sm:pl-0">
                    {matchesToday && !skippedToday && !doneToday && (
                      <button
                        type="button"
                        onClick={() => onSkipDate(rule.id, today)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <SkipForward className="h-3.5 w-3.5" />
                        跳过今日
                      </button>
                    )}

                    {onUpdateRule && (
                      <button
                        type="button"
                        onClick={() => startEditRule(rule)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        编辑
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onTogglePause(rule.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      {rule.paused ? (
                        <>
                          <Play className="h-3.5 w-3.5 text-emerald-500" />
                          恢复
                        </>
                      ) : (
                        <>
                          <Pause className="h-3.5 w-3.5" />
                          暂停
                        </>
                      )}
                    </button>

                    {confirmDeleteId === rule.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteRule(rule.id)
                            setConfirmDeleteId(null)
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
                        onClick={() => setConfirmDeleteId(rule.id)}
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                        aria-label="删除重复规则"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

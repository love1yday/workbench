import type {
  AssistantCitation,
  AssistantMessage,
  AttachmentItem,
  DailyNote,
  GoalMilestone,
  PendingRepoDelete,
  ProjectTag,
  RecurringRule,
  Subtask,
  TaskStatus,
  TodoItem,
  WeeklyGoal,
  WeeklyRetro,
  WorkbenchData,
} from '../types'
import { describeRuleFrequency } from './dates'
import { MAX_ASSISTANT_MESSAGES } from './storage'

export interface DiffItemSummary {
  id: string
  label: string
  detail?: string
}

export interface CategoryDiff {
  localOnly: DiffItemSummary[]
  remoteOnly: DiffItemSummary[]
  modified: DiffItemSummary[]
}

export interface WorkbenchDiffSummary {
  todos: CategoryDiff
  weeklyGoals: CategoryDiff
  dailyNotes: CategoryDiff
  weeklyRetros: CategoryDiff
  projects: CategoryDiff
  recurringRules: CategoryDiff
  attachments: CategoryDiff
  assistantMessages: CategoryDiff
  totalChanges: number
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: '待办',
  in_progress: '进行中',
  done: '已完成',
}

function parseTimestamp(iso?: string): number {
  if (!iso) return 0
  const ts = Date.parse(iso)
  return Number.isFinite(ts) ? ts : 0
}

function normalizedStringArray(list?: string[]): string[] {
  return list ? [...list] : []
}

function stringArraysEqual(a?: string[], b?: string[]): boolean {
  const aa = normalizedStringArray(a)
  const bb = normalizedStringArray(b)
  if (aa.length !== bb.length) return false
  for (let i = 0; i < aa.length; i++) {
    if (aa[i] !== bb[i]) return false
  }
  return true
}

function sortedStringSetsEqual(a?: string[], b?: string[]): boolean {
  const aa = [...new Set(a || [])].sort()
  const bb = [...new Set(b || [])].sort()
  return stringArraysEqual(aa, bb)
}

function sortedNumberArraysEqual(a?: number[], b?: number[]): boolean {
  const aa = [...new Set(a || [])].sort((x, y) => x - y)
  const bb = [...new Set(b || [])].sort((x, y) => x - y)
  if (aa.length !== bb.length) return false
  for (let i = 0; i < aa.length; i++) {
    if (aa[i] !== bb[i]) return false
  }
  return true
}

function subtasksEqual(a: Subtask[], b: Subtask[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].title !== b[i].title || a[i].done !== b[i].done) {
      return false
    }
  }
  return true
}

function milestonesEqual(a: GoalMilestone[], b: GoalMilestone[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].title !== b[i].title || a[i].done !== b[i].done) {
      return false
    }
  }
  return true
}

function isRetroNonEmpty(retro?: WeeklyRetro): boolean {
  if (!retro) return false
  return Boolean(
    retro.highlights.trim() || retro.blockers.trim() || retro.nextWeekFocus.trim(),
  )
}

function describeTodoDate(date: string): string {
  return date || '收集箱'
}

function diffTodos(local: TodoItem[], remote: TodoItem[]): CategoryDiff {
  const localMap = new Map(local.map((t) => [t.id, t]))
  const remoteMap = new Map(remote.map((t) => [t.id, t]))
  const localOnly: DiffItemSummary[] = []
  const remoteOnly: DiffItemSummary[] = []
  const modified: DiffItemSummary[] = []

  for (const l of local) {
    const r = remoteMap.get(l.id)
    if (!r) {
      localOnly.push({
        id: l.id,
        label: l.title || '未命名待办',
        detail: `${describeTodoDate(l.date)} · ${STATUS_LABELS[l.status]}`,
      })
      continue
    }

    const changes: string[] = []
    if (l.status !== r.status) {
      changes.push(`状态：本地${STATUS_LABELS[l.status]} / 云端${STATUS_LABELS[r.status]}`)
    }
    if (l.date !== r.date) {
      changes.push(`日期：本地${describeTodoDate(l.date)} / 云端${describeTodoDate(r.date)}`)
    }
    if (l.title !== r.title) changes.push('标题已修改')
    if (l.priority !== r.priority) changes.push('优先级已修改')
    if (l.notes !== r.notes) changes.push('备注已修改')
    if (!subtasksEqual(l.subtasks, r.subtasks)) changes.push('子任务已变更')
    if (!stringArraysEqual(l.attachmentIds, r.attachmentIds)) changes.push('附件关联已变更')
    if ((l.projectId || '') !== (r.projectId || '') || (l.weeklyGoalId || '') !== (r.weeklyGoalId || '')) {
      changes.push('项目或目标关联已变更')
    }

    const metaChanged =
      changes.length === 0 &&
      (l.order !== r.order ||
        (l.rolledOverFrom || '') !== (r.rolledOverFrom || '') ||
        (l.recurringRuleId || '') !== (r.recurringRuleId || ''))

    if (changes.length > 0 || metaChanged) {
      modified.push({
        id: l.id,
        label: l.title || r.title || '未命名待办',
        detail:
          changes.length > 0
            ? changes.slice(0, 3).join('；')
            : `${describeTodoDate(l.date)} · 排序或属性已变更`,
      })
    }
  }

  for (const r of remote) {
    if (!localMap.has(r.id)) {
      remoteOnly.push({
        id: r.id,
        label: r.title || '未命名待办',
        detail: `${describeTodoDate(r.date)} · ${STATUS_LABELS[r.status]}`,
      })
    }
  }

  return { localOnly, remoteOnly, modified }
}

function describeGoalDetail(g: WeeklyGoal): string {
  if (g.progressMode === 'auto') {
    return `${g.weekStart} 周 · 自动追踪`
  }
  if (g.milestones.length > 0) {
    const done = g.milestones.filter((m) => m.done).length
    return `${g.weekStart} 周 · ${done}/${g.milestones.length} 里程碑`
  }
  return `${g.weekStart} 周 · 手动进度 ${g.manualProgress}%`
}

function diffWeeklyGoals(local: WeeklyGoal[], remote: WeeklyGoal[]): CategoryDiff {
  const localMap = new Map(local.map((g) => [g.id, g]))
  const remoteMap = new Map(remote.map((g) => [g.id, g]))
  const localOnly: DiffItemSummary[] = []
  const remoteOnly: DiffItemSummary[] = []
  const modified: DiffItemSummary[] = []

  for (const l of local) {
    const r = remoteMap.get(l.id)
    if (!r) {
      localOnly.push({
        id: l.id,
        label: l.title || '未命名周目标',
        detail: describeGoalDetail(l),
      })
      continue
    }

    const changes: string[] = []
    if (l.title !== r.title) changes.push('标题已修改')
    if (l.description !== r.description) changes.push('描述已修改')
    if (l.weekStart !== r.weekStart) changes.push(`所属周：本地 ${l.weekStart} / 云端 ${r.weekStart}`)
    if (l.progressMode !== r.progressMode || l.manualProgress !== r.manualProgress) {
      changes.push('进度设置已变更')
    }
    if (!milestonesEqual(l.milestones, r.milestones)) changes.push('里程碑已变更')
    if (!stringArraysEqual(l.attachmentIds, r.attachmentIds)) changes.push('附件关联已变更')
    if (l.priority !== r.priority || (l.projectId || '') !== (r.projectId || '')) {
      changes.push('优先级或项目已变更')
    }

    if (changes.length > 0) {
      modified.push({
        id: l.id,
        label: l.title || r.title || '未命名周目标',
        detail: changes.slice(0, 3).join('；'),
      })
    }
  }

  for (const r of remote) {
    if (!localMap.has(r.id)) {
      remoteOnly.push({
        id: r.id,
        label: r.title || '未命名周目标',
        detail: describeGoalDetail(r),
      })
    }
  }

  return { localOnly, remoteOnly, modified }
}

function diffDailyNotes(
  local: Record<string, DailyNote>,
  remote: Record<string, DailyNote>,
): CategoryDiff {
  const keys = [...new Set([...Object.keys(local), ...Object.keys(remote)])]
    .filter((k) => !FORBIDDEN_KEYS.has(k))
    .sort()

  const localOnly: DiffItemSummary[] = []
  const remoteOnly: DiffItemSummary[] = []
  const modified: DiffItemSummary[] = []

  for (const date of keys) {
    const lContent = (local[date]?.content || '').trim()
    const rContent = (remote[date]?.content || '').trim()
    if (!lContent && !rContent) continue

    if (lContent && !rContent) {
      localOnly.push({
        id: date,
        label: `${date} 日记`,
        detail: `${lContent.length} 字`,
      })
    } else if (!lContent && rContent) {
      remoteOnly.push({
        id: date,
        label: `${date} 日记`,
        detail: `${rContent.length} 字`,
      })
    } else if (lContent !== rContent) {
      modified.push({
        id: date,
        label: `${date} 日记`,
        detail: `本地 ${lContent.length} 字 / 云端 ${rContent.length} 字`,
      })
    }
  }

  return { localOnly, remoteOnly, modified }
}

function describeRetroSections(retro: WeeklyRetro): string {
  const sections: string[] = []
  if (retro.highlights.trim()) sections.push('亮点')
  if (retro.blockers.trim()) sections.push('卡点')
  if (retro.nextWeekFocus.trim()) sections.push('下周重点')
  return sections.length > 0 ? `包含：${sections.join('、')}` : '空复盘'
}

function diffWeeklyRetros(
  local: Record<string, WeeklyRetro>,
  remote: Record<string, WeeklyRetro>,
): CategoryDiff {
  const keys = [...new Set([...Object.keys(local), ...Object.keys(remote)])]
    .filter((k) => !FORBIDDEN_KEYS.has(k))
    .sort()

  const localOnly: DiffItemSummary[] = []
  const remoteOnly: DiffItemSummary[] = []
  const modified: DiffItemSummary[] = []

  for (const weekStart of keys) {
    const l = local[weekStart]
    const r = remote[weekStart]
    const lNonEmpty = isRetroNonEmpty(l)
    const rNonEmpty = isRetroNonEmpty(r)
    if (!lNonEmpty && !rNonEmpty) continue

    if (lNonEmpty && !rNonEmpty) {
      localOnly.push({
        id: weekStart,
        label: `${weekStart} 周复盘`,
        detail: describeRetroSections(l),
      })
    } else if (!lNonEmpty && rNonEmpty) {
      remoteOnly.push({
        id: weekStart,
        label: `${weekStart} 周复盘`,
        detail: describeRetroSections(r),
      })
    } else if (l && r) {
      const changed: string[] = []
      if (l.highlights.trim() !== r.highlights.trim()) changed.push('本周亮点')
      if (l.blockers.trim() !== r.blockers.trim()) changed.push('遇到卡点')
      if (l.nextWeekFocus.trim() !== r.nextWeekFocus.trim()) changed.push('下周重点')
      if (changed.length > 0) {
        modified.push({
          id: weekStart,
          label: `${weekStart} 周复盘`,
          detail: `差异项：${changed.join('、')}`,
        })
      }
    }
  }

  return { localOnly, remoteOnly, modified }
}

function diffProjects(local: ProjectTag[], remote: ProjectTag[]): CategoryDiff {
  const localMap = new Map(local.map((p) => [p.id, p]))
  const remoteMap = new Map(remote.map((p) => [p.id, p]))
  const localOnly: DiffItemSummary[] = []
  const remoteOnly: DiffItemSummary[] = []
  const modified: DiffItemSummary[] = []

  for (const l of local) {
    const r = remoteMap.get(l.id)
    if (!r) {
      localOnly.push({
        id: l.id,
        label: l.name,
        detail: l.archived ? '已归档项目' : '活跃项目',
      })
      continue
    }

    const changes: string[] = []
    if (l.name !== r.name) changes.push(`名称：本地「${l.name}」/ 云端「${r.name}」`)
    if (l.color !== r.color) changes.push('颜色已修改')
    if (Boolean(l.archived) !== Boolean(r.archived)) {
      changes.push(l.archived ? '本地已归档 / 云端活跃' : '本地活跃 / 云端已归档')
    }
    if (changes.length > 0) {
      modified.push({
        id: l.id,
        label: l.name || r.name,
        detail: changes.join('；'),
      })
    }
  }

  for (const r of remote) {
    if (!localMap.has(r.id)) {
      remoteOnly.push({
        id: r.id,
        label: r.name,
        detail: r.archived ? '已归档项目' : '活跃项目',
      })
    }
  }

  return { localOnly, remoteOnly, modified }
}

function diffRecurringRules(local: RecurringRule[], remote: RecurringRule[]): CategoryDiff {
  const localMap = new Map(local.map((r) => [r.id, r]))
  const remoteMap = new Map(remote.map((r) => [r.id, r]))
  const localOnly: DiffItemSummary[] = []
  const remoteOnly: DiffItemSummary[] = []
  const modified: DiffItemSummary[] = []

  for (const l of local) {
    const r = remoteMap.get(l.id)
    if (!r) {
      localOnly.push({
        id: l.id,
        label: l.title || '未命名重复规则',
        detail: `${describeRuleFrequency(l)}${l.paused ? '（已暂停）' : ''}`,
      })
      continue
    }

    const changes: string[] = []
    if (l.title !== r.title) changes.push('标题已修改')
    if (
      l.frequency !== r.frequency ||
      !sortedNumberArraysEqual(l.weekdays, r.weekdays) ||
      l.monthDay !== r.monthDay
    ) {
      changes.push('重复频率已修改')
    }
    if (l.paused !== r.paused) changes.push(l.paused ? '本地已暂停 / 云端启用' : '本地启用 / 云端已暂停')
    if (l.priority !== r.priority || (l.projectId || '') !== (r.projectId || '') || l.notes !== r.notes) {
      changes.push('属性或备注已修改')
    }
    if (!sortedStringSetsEqual(l.skippedDates, r.skippedDates)) changes.push('跳过日期已变更')
    if (!sortedStringSetsEqual(l.materializedDates, r.materializedDates)) {
      changes.push('生成记录已变更')
    }

    if (changes.length > 0) {
      modified.push({
        id: l.id,
        label: l.title || r.title || '未命名重复规则',
        detail: changes.slice(0, 3).join('；'),
      })
    }
  }

  for (const r of remote) {
    if (!localMap.has(r.id)) {
      remoteOnly.push({
        id: r.id,
        label: r.title || '未命名重复规则',
        detail: `${describeRuleFrequency(r)}${r.paused ? '（已暂停）' : ''}`,
      })
    }
  }

  return { localOnly, remoteOnly, modified }
}

function diffAttachments(local: AttachmentItem[], remote: AttachmentItem[]): CategoryDiff {
  const localMap = new Map(local.map((a) => [a.id, a]))
  const remoteMap = new Map(remote.map((a) => [a.id, a]))
  const localOnly: DiffItemSummary[] = []
  const remoteOnly: DiffItemSummary[] = []
  const modified: DiffItemSummary[] = []

  for (const l of local) {
    const r = remoteMap.get(l.id)
    if (!r) {
      localOnly.push({
        id: l.id,
        label: l.name,
        detail: l.kind === 'link' ? '网盘外链' : `${l.date} · 文件`,
      })
      continue
    }

    const changes: string[] = []
    if (l.name !== r.name) changes.push('名称已修改')
    if (l.notes !== r.notes) changes.push('备注已修改')
    if ((l.projectId || '') !== (r.projectId || '')) changes.push('关联项目已变更')
    if ((l.externalUrl || '') !== (r.externalUrl || '')) changes.push('外链地址已修改')
    if (l.category !== r.category || l.date !== r.date) changes.push('分类或日期已修改')
    if (
      l.syncStatus !== r.syncStatus ||
      (l.repoPath || '') !== (r.repoPath || '') ||
      (l.gitSha || '') !== (r.gitSha || '')
    ) {
      changes.push('云端同步状态不同')
    }

    if (changes.length > 0) {
      modified.push({
        id: l.id,
        label: l.name || r.name,
        detail: changes.slice(0, 3).join('；'),
      })
    }
  }

  for (const r of remote) {
    if (!localMap.has(r.id)) {
      remoteOnly.push({
        id: r.id,
        label: r.name,
        detail: r.kind === 'link' ? '网盘外链' : `${r.date} · 文件`,
      })
    }
  }

  return { localOnly, remoteOnly, modified }
}

function citationsEqual(a?: AssistantCitation[], b?: AssistantCitation[]): boolean {
  const aa = a || []
  const bb = b || []
  if (aa.length !== bb.length) return false
  for (let i = 0; i < aa.length; i++) {
    if (
      aa[i].kind !== bb[i].kind ||
      aa[i].label !== bb[i].label ||
      (aa[i].date || '') !== (bb[i].date || '') ||
      (aa[i].todoId || '') !== (bb[i].todoId || '') ||
      (aa[i].weekStart || '') !== (bb[i].weekStart || '') ||
      (aa[i].attachmentId || '') !== (bb[i].attachmentId || '')
    ) {
      return false
    }
  }
  return true
}

function describeAssistantMessageLabel(msg: AssistantMessage): string {
  const prefix = msg.role === 'user' ? '我' : '小助手'
  const clean = msg.content.replace(/\s+/g, ' ').trim()
  if (!clean) return `${prefix}：空消息`
  const preview = clean.length > 28 ? `${clean.slice(0, 28)}…` : clean
  return `${prefix}：${preview}`
}

function describeAssistantMessageDetail(msg: AssistantMessage): string {
  const stamp = msg.createdAt.length >= 16 ? msg.createdAt.slice(0, 16).replace('T', ' ') : msg.createdAt
  return msg.modelLabel ? `${stamp} · ${msg.modelLabel}` : `${stamp} · ${msg.content.trim().length} 字`
}

function diffAssistantMessages(
  local: AssistantMessage[],
  remote: AssistantMessage[],
): CategoryDiff {
  const localMap = new Map(local.map((m) => [m.id, m]))
  const remoteMap = new Map(remote.map((m) => [m.id, m]))
  const localOnly: DiffItemSummary[] = []
  const remoteOnly: DiffItemSummary[] = []
  const modified: DiffItemSummary[] = []

  for (const l of local) {
    const r = remoteMap.get(l.id)
    if (!r) {
      localOnly.push({
        id: l.id,
        label: describeAssistantMessageLabel(l),
        detail: describeAssistantMessageDetail(l),
      })
      continue
    }

    const changes: string[] = []
    if (l.role !== r.role) changes.push('角色已变更')
    if (l.content !== r.content) changes.push('内容已修改')
    if ((l.engine || '') !== (r.engine || '') || (l.modelLabel || '') !== (r.modelLabel || '')) {
      changes.push('模型信息已变更')
    }
    if (!citationsEqual(l.citations, r.citations)) changes.push('引用来源已变更')

    if (changes.length > 0) {
      modified.push({
        id: l.id,
        label: describeAssistantMessageLabel(l),
        detail: changes.slice(0, 3).join('；'),
      })
    }
  }

  for (const r of remote) {
    if (!localMap.has(r.id)) {
      remoteOnly.push({
        id: r.id,
        label: describeAssistantMessageLabel(r),
        detail: describeAssistantMessageDetail(r),
      })
    }
  }

  return { localOnly, remoteOnly, modified }
}

function countCategoryChanges(cat: CategoryDiff): number {
  return cat.localOnly.length + cat.remoteOnly.length + cat.modified.length
}

export function computeWorkbenchDiff(
  local: WorkbenchData,
  remote: WorkbenchData,
): WorkbenchDiffSummary {
  const todos = diffTodos(local.todos, remote.todos)
  const weeklyGoals = diffWeeklyGoals(local.weeklyGoals, remote.weeklyGoals)
  const dailyNotes = diffDailyNotes(local.dailyNotes, remote.dailyNotes)
  const weeklyRetros = diffWeeklyRetros(local.weeklyRetros, remote.weeklyRetros)
  const projects = diffProjects(local.projects, remote.projects)
  const recurringRules = diffRecurringRules(local.recurringRules, remote.recurringRules)
  const attachments = diffAttachments(local.attachments, remote.attachments)
  const assistantMessages = diffAssistantMessages(
    local.assistantMessages || [],
    remote.assistantMessages || [],
  )

  const totalChanges =
    countCategoryChanges(todos) +
    countCategoryChanges(weeklyGoals) +
    countCategoryChanges(dailyNotes) +
    countCategoryChanges(weeklyRetros) +
    countCategoryChanges(projects) +
    countCategoryChanges(recurringRules) +
    countCategoryChanges(attachments) +
    countCategoryChanges(assistantMessages)

  return {
    todos,
    weeklyGoals,
    dailyNotes,
    weeklyRetros,
    projects,
    recurringRules,
    attachments,
    assistantMessages,
    totalChanges,
  }
}

function mergeSubtasks(primary: Subtask[], secondary: Subtask[]): Subtask[] {
  const secMap = new Map(secondary.map((s) => [s.id, s]))
  const seen = new Set<string>()
  const merged: Subtask[] = []

  for (const p of primary) {
    seen.add(p.id)
    const s = secMap.get(p.id)
    if (s) {
      merged.push({
        id: p.id,
        title: p.title || s.title,
        done: p.done || s.done,
      })
    } else {
      merged.push({ ...p })
    }
  }

  for (const s of secondary) {
    if (!seen.has(s.id)) {
      merged.push({ ...s })
    }
  }

  return merged
}

function mergeMilestones(primary: GoalMilestone[], secondary: GoalMilestone[]): GoalMilestone[] {
  const secMap = new Map(secondary.map((m) => [m.id, m]))
  const seen = new Set<string>()
  const merged: GoalMilestone[] = []

  for (const p of primary) {
    seen.add(p.id)
    const s = secMap.get(p.id)
    if (s) {
      merged.push({
        id: p.id,
        title: p.title || s.title,
        done: p.done || s.done,
      })
    } else {
      merged.push({ ...p })
    }
  }

  for (const s of secondary) {
    if (!seen.has(s.id)) {
      merged.push({ ...s })
    }
  }

  return merged
}

function mergeTodoNotes(primaryNotes: string, secondaryNotes: string): string {
  const pTrim = primaryNotes.trim()
  const sTrim = secondaryNotes.trim()
  if (!pTrim) return secondaryNotes
  if (!sTrim) return primaryNotes
  if (pTrim === sTrim || pTrim.includes(sTrim)) return primaryNotes
  if (sTrim.includes(pTrim)) return secondaryNotes
  if (pTrim.length + sTrim.length <= 500) {
    return `${pTrim}\n---\n${sTrim}`
  }
  return primaryNotes
}

function mergeMarkdownField(first: string, second: string, separator: string): string {
  const fTrim = first.trim()
  const sTrim = second.trim()
  if (!fTrim) return second
  if (!sTrim) return first
  if (fTrim === sTrim || fTrim.includes(sTrim)) return first
  if (sTrim.includes(fTrim)) return second
  return `${fTrim}${separator}${sTrim}`
}

function pickPrimaryTodo(
  localItem: TodoItem,
  remoteItem: TodoItem,
  preferLocal: boolean,
  localUpdatedTs: number,
  remoteUpdatedTs: number,
): {
  primary: TodoItem
  secondary: TodoItem
  status: TaskStatus
  completedAt: string | undefined
} {
  const primary = preferLocal ? localItem : remoteItem
  const secondary = preferLocal ? remoteItem : localItem
  const localDone = localItem.status === 'done'
  const remoteDone = remoteItem.status === 'done'

  let status: TaskStatus = primary.status
  let completedAt: string | undefined = primary.completedAt

  if (localDone !== remoteDone) {
    if (primary.status === 'done') {
      status = 'done'
      completedAt = primary.completedAt
    } else {
      const doneCompletedTs = parseTimestamp(secondary.completedAt)
      const otherDatasetUpdatedTs = preferLocal ? localUpdatedTs : remoteUpdatedTs
      if (doneCompletedTs > 0 && doneCompletedTs >= otherDatasetUpdatedTs) {
        status = 'done'
        completedAt = secondary.completedAt
      }
    }
  }

  return { primary, secondary, status, completedAt }
}

function isAttachmentSyncedToCloud(a: AttachmentItem): boolean {
  return a.kind === 'file' && a.syncStatus === 'synced' && Boolean(a.repoPath || a.gitSha)
}

function mergeAttachmentPair(
  localAtt: AttachmentItem,
  remoteAtt: AttachmentItem,
  preferLocal: boolean,
): AttachmentItem {
  const primary = preferLocal ? localAtt : remoteAtt
  const secondary = preferLocal ? remoteAtt : localAtt

  if (primary.kind === 'link' && secondary.kind === 'link') {
    return {
      ...primary,
      name: primary.name || secondary.name,
      notes: primary.notes,
      projectId: primary.projectId,
      externalUrl: primary.externalUrl || secondary.externalUrl,
      category: 'link',
      syncStatus: 'synced',
    }
  }

  const base: AttachmentItem = {
    ...primary,
    name: primary.name || secondary.name,
    notes: primary.notes,
    projectId: primary.projectId,
    externalUrl: primary.externalUrl,
    category: primary.category,
  }

  if (isAttachmentSyncedToCloud(primary)) {
    return {
      ...base,
      repoPath: primary.repoPath,
      gitSha: primary.gitSha,
      syncStatus: 'synced',
      syncError: undefined,
    }
  }
  if (isAttachmentSyncedToCloud(secondary)) {
    return {
      ...base,
      size: primary.size > 0 ? primary.size : secondary.size,
      mimeType: primary.mimeType || secondary.mimeType,
      repoPath: secondary.repoPath,
      gitSha: secondary.gitSha,
      syncStatus: 'synced',
      syncError: undefined,
    }
  }

  return {
    ...base,
    repoPath: primary.repoPath || secondary.repoPath,
    gitSha: primary.gitSha || secondary.gitSha,
  }
}

function cloneAssistantMessage(msg: AssistantMessage): AssistantMessage {
  const cloned: AssistantMessage = {
    id: msg.id,
    role: msg.role,
    content: msg.content,
    createdAt: msg.createdAt,
  }
  if (msg.engine !== undefined) cloned.engine = msg.engine
  if (msg.modelLabel !== undefined) cloned.modelLabel = msg.modelLabel
  if (msg.citations && msg.citations.length > 0) {
    cloned.citations = msg.citations.map((c) => ({ ...c }))
  }
  return cloned
}

function pickMergedAssistantMessage(
  localMsg: AssistantMessage,
  remoteMsg: AssistantMessage,
  preferLocal: boolean,
): AssistantMessage {
  const lTs = parseTimestamp(localMsg.createdAt)
  const rTs = parseTimestamp(remoteMsg.createdAt)
  if (lTs !== rTs) {
    return cloneAssistantMessage(lTs > rTs ? localMsg : remoteMsg)
  }
  const lLen = localMsg.content.trim().length
  const rLen = remoteMsg.content.trim().length
  if (lLen !== rLen) {
    return cloneAssistantMessage(lLen > rLen ? localMsg : remoteMsg)
  }
  const lCitations = localMsg.citations?.length || 0
  const rCitations = remoteMsg.citations?.length || 0
  if (lCitations !== rCitations) {
    return cloneAssistantMessage(lCitations > rCitations ? localMsg : remoteMsg)
  }
  return cloneAssistantMessage(preferLocal ? localMsg : remoteMsg)
}

export function mergeWorkbenchData(
  local: WorkbenchData,
  remote: WorkbenchData,
): WorkbenchData {
  const localUpdatedTs = parseTimestamp(local.updatedAt)
  const remoteUpdatedTs = parseTimestamp(remote.updatedAt)
  const preferLocal = localUpdatedTs >= remoteUpdatedTs

  // 1. Projects
  const remoteProjectMap = new Map(remote.projects.map((p) => [p.id, p]))
  const seenProjects = new Set<string>()
  const mergedProjects: ProjectTag[] = []
  for (const l of local.projects) {
    seenProjects.add(l.id)
    const r = remoteProjectMap.get(l.id)
    mergedProjects.push(r ? { ...(preferLocal ? l : r) } : { ...l })
  }
  for (const r of remote.projects) {
    if (!seenProjects.has(r.id)) {
      mergedProjects.push({ ...r })
    }
  }

  // 2. Todos
  const remoteTodoMap = new Map(remote.todos.map((t) => [t.id, t]))
  const seenTodos = new Set<string>()
  const mergedTodos: TodoItem[] = []
  for (const l of local.todos) {
    seenTodos.add(l.id)
    const r = remoteTodoMap.get(l.id)
    if (!r) {
      mergedTodos.push({
        ...l,
        subtasks: l.subtasks.map((s) => ({ ...s })),
        attachmentIds: [...(l.attachmentIds || [])],
      })
      continue
    }
    const { primary, secondary, status, completedAt } = pickPrimaryTodo(
      l,
      r,
      preferLocal,
      localUpdatedTs,
      remoteUpdatedTs,
    )
    mergedTodos.push({
      ...primary,
      status,
      completedAt,
      notes: mergeTodoNotes(primary.notes, secondary.notes),
      subtasks: mergeSubtasks(primary.subtasks, secondary.subtasks),
      attachmentIds: [
        ...new Set([...(primary.attachmentIds || []), ...(secondary.attachmentIds || [])]),
      ],
    })
  }
  for (const r of remote.todos) {
    if (!seenTodos.has(r.id)) {
      mergedTodos.push({
        ...r,
        subtasks: r.subtasks.map((s) => ({ ...s })),
        attachmentIds: [...(r.attachmentIds || [])],
      })
    }
  }

  // 3. Weekly Goals
  const remoteGoalMap = new Map(remote.weeklyGoals.map((g) => [g.id, g]))
  const seenGoals = new Set<string>()
  const mergedGoals: WeeklyGoal[] = []
  for (const l of local.weeklyGoals) {
    seenGoals.add(l.id)
    const r = remoteGoalMap.get(l.id)
    if (!r) {
      mergedGoals.push({
        ...l,
        milestones: l.milestones.map((m) => ({ ...m })),
        attachmentIds: [...(l.attachmentIds || [])],
      })
      continue
    }
    const primary = preferLocal ? l : r
    const secondary = preferLocal ? r : l
    mergedGoals.push({
      ...primary,
      description: primary.description.trim() ? primary.description : secondary.description,
      milestones: mergeMilestones(primary.milestones, secondary.milestones),
      attachmentIds: [
        ...new Set([...(primary.attachmentIds || []), ...(secondary.attachmentIds || [])]),
      ],
    })
  }
  for (const r of remote.weeklyGoals) {
    if (!seenGoals.has(r.id)) {
      mergedGoals.push({
        ...r,
        milestones: r.milestones.map((m) => ({ ...m })),
        attachmentIds: [...(r.attachmentIds || [])],
      })
    }
  }

  // 4. Recurring Rules
  const remoteRuleMap = new Map(remote.recurringRules.map((r) => [r.id, r]))
  const seenRules = new Set<string>()
  const mergedRules: RecurringRule[] = []
  for (const l of local.recurringRules) {
    seenRules.add(l.id)
    const r = remoteRuleMap.get(l.id)
    if (!r) {
      mergedRules.push({
        ...l,
        weekdays: l.weekdays ? [...l.weekdays] : undefined,
        skippedDates: [...l.skippedDates],
        materializedDates: [...l.materializedDates],
      })
      continue
    }
    const primary = preferLocal ? l : r
    mergedRules.push({
      ...primary,
      weekdays: primary.weekdays ? [...primary.weekdays] : undefined,
      skippedDates: [...new Set([...l.skippedDates, ...r.skippedDates])].sort(),
      materializedDates: [...new Set([...l.materializedDates, ...r.materializedDates])].sort(),
    })
  }
  for (const r of remote.recurringRules) {
    if (!seenRules.has(r.id)) {
      mergedRules.push({
        ...r,
        weekdays: r.weekdays ? [...r.weekdays] : undefined,
        skippedDates: [...r.skippedDates],
        materializedDates: [...r.materializedDates],
      })
    }
  }

  // 5. Attachments
  const remoteAttMap = new Map(remote.attachments.map((a) => [a.id, a]))
  const seenAtts = new Set<string>()
  const mergedAttachments: AttachmentItem[] = []
  for (const l of local.attachments) {
    seenAtts.add(l.id)
    const r = remoteAttMap.get(l.id)
    mergedAttachments.push(r ? mergeAttachmentPair(l, r, preferLocal) : { ...l })
  }
  for (const r of remote.attachments) {
    if (!seenAtts.has(r.id)) {
      mergedAttachments.push({ ...r })
    }
  }

  // 6. Daily Notes
  const mergedDailyNotes: Record<string, DailyNote> = {}
  const noteKeys = [...new Set([...Object.keys(local.dailyNotes), ...Object.keys(remote.dailyNotes)])]
    .filter((k) => !FORBIDDEN_KEYS.has(k))
    .sort()
  for (const date of noteKeys) {
    const l = local.dailyNotes[date]
    const r = remote.dailyNotes[date]
    const lHas = Boolean(l?.content?.trim())
    const rHas = Boolean(r?.content?.trim())
    if (!lHas && !rHas) continue
    if (lHas && !rHas && l) {
      mergedDailyNotes[date] = { ...l }
      continue
    }
    if (!lHas && rHas && r) {
      mergedDailyNotes[date] = { ...r }
      continue
    }
    if (l && r) {
      const lTs = parseTimestamp(l.updatedAt)
      const rTs = parseTimestamp(r.updatedAt)
      const localFirst = lTs === rTs ? preferLocal : lTs > rTs
      const first = localFirst ? l : r
      const second = localFirst ? r : l
      const latestUpdatedAt = lTs >= rTs ? l.updatedAt : r.updatedAt
      mergedDailyNotes[date] = {
        date,
        content: mergeMarkdownField(
          first.content,
          second.content,
          '\n\n---\n<!-- 合并自另一端 -->\n\n',
        ),
        updatedAt: latestUpdatedAt,
      }
    }
  }

  // 7. Weekly Retros
  const mergedWeeklyRetros: Record<string, WeeklyRetro> = {}
  const retroKeys = [
    ...new Set([...Object.keys(local.weeklyRetros), ...Object.keys(remote.weeklyRetros)]),
  ]
    .filter((k) => !FORBIDDEN_KEYS.has(k))
    .sort()
  for (const weekStart of retroKeys) {
    const l = local.weeklyRetros[weekStart]
    const r = remote.weeklyRetros[weekStart]
    const lHas = isRetroNonEmpty(l)
    const rHas = isRetroNonEmpty(r)
    if (!lHas && !rHas) continue
    if (lHas && !rHas && l) {
      mergedWeeklyRetros[weekStart] = { ...l }
      continue
    }
    if (!lHas && rHas && r) {
      mergedWeeklyRetros[weekStart] = { ...r }
      continue
    }
    if (l && r) {
      const lTs = parseTimestamp(l.updatedAt)
      const rTs = parseTimestamp(r.updatedAt)
      const localFirst = lTs === rTs ? preferLocal : lTs > rTs
      const first = localFirst ? l : r
      const second = localFirst ? r : l
      const latestUpdatedAt = lTs >= rTs ? l.updatedAt : r.updatedAt
      mergedWeeklyRetros[weekStart] = {
        weekStart,
        highlights: mergeMarkdownField(first.highlights, second.highlights, '\n\n---\n'),
        blockers: mergeMarkdownField(first.blockers, second.blockers, '\n\n---\n'),
        nextWeekFocus: mergeMarkdownField(first.nextWeekFocus, second.nextWeekFocus, '\n\n---\n'),
        updatedAt: latestUpdatedAt,
      }
    }
  }

  // 8. Dismissed Rollover Dates
  const mergedDismissed = [
    ...new Set([...local.dismissedRolloverDates, ...remote.dismissedRolloverDates]),
  ].sort()

  // 9. Pending Repo Deletes (exclude any path still referenced by merged attachments)
  const activeRepoPaths = new Set(
    mergedAttachments
      .map((a) => a.repoPath)
      .filter((p): p is string => typeof p === 'string' && p.length > 0),
  )
  const pendingDeleteMap = new Map<string, PendingRepoDelete>()
  for (const entry of [...(remote.pendingRepoDeletes || []), ...(local.pendingRepoDeletes || [])]) {
    if (!entry.repoPath || activeRepoPaths.has(entry.repoPath)) continue
    const prev = pendingDeleteMap.get(entry.repoPath)
    pendingDeleteMap.set(entry.repoPath, {
      repoPath: entry.repoPath,
      gitSha: entry.gitSha || prev?.gitSha,
    })
  }
  const mergedPendingDeletes = Array.from(pendingDeleteMap.values())

  // 10. Assistant Messages (union by id, chronological by createdAt then id, capped)
  const assistantMsgMap = new Map<string, AssistantMessage>()
  for (const l of local.assistantMessages || []) {
    const existing = assistantMsgMap.get(l.id)
    assistantMsgMap.set(
      l.id,
      existing ? pickMergedAssistantMessage(existing, l, false) : cloneAssistantMessage(l),
    )
  }
  for (const r of remote.assistantMessages || []) {
    const existing = assistantMsgMap.get(r.id)
    assistantMsgMap.set(
      r.id,
      existing ? pickMergedAssistantMessage(existing, r, preferLocal) : cloneAssistantMessage(r),
    )
  }
  const mergedAssistantMessages = Array.from(assistantMsgMap.values())
    .sort((a, b) => {
      const tsDiff = parseTimestamp(a.createdAt) - parseTimestamp(b.createdAt)
      if (tsDiff !== 0) return tsDiff
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    .slice(-MAX_ASSISTANT_MESSAGES)

  const merged: WorkbenchData = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    projects: mergedProjects,
    todos: mergedTodos,
    weeklyGoals: mergedGoals,
    dailyNotes: mergedDailyNotes,
    weeklyRetros: mergedWeeklyRetros,
    recurringRules: mergedRules,
    attachments: mergedAttachments,
    dismissedRolloverDates: mergedDismissed,
    compressImages: local.compressImages,
  }
  if (mergedPendingDeletes.length > 0) {
    merged.pendingRepoDeletes = mergedPendingDeletes
  }
  if (mergedAssistantMessages.length > 0) {
    merged.assistantMessages = mergedAssistantMessages
  }
  return merged
}

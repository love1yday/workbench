import React, { useMemo, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  GitMerge,
  Laptop,
  Loader2,
  Lock,
} from 'lucide-react'
import type { ConflictResolution, SyncConflict } from '../types'
import { computeWorkbenchDiff, type CategoryDiff } from '../utils/conflictMerge'
import { downloadJsonBackup } from '../utils/storage'

interface ConflictModalProps {
  conflict: SyncConflict | null
  onResolve: (resolution: ConflictResolution) => Promise<void> | void
}

type DiffCategoryKey =
  | 'todos'
  | 'weeklyGoals'
  | 'dailyNotes'
  | 'weeklyRetros'
  | 'projects'
  | 'recurringRules'
  | 'attachments'
  | 'assistantMessages'

const DIFF_CATEGORIES: Array<{ key: DiffCategoryKey; label: string }> = [
  { key: 'todos', label: '待办事项' },
  { key: 'weeklyGoals', label: '每周目标' },
  { key: 'dailyNotes', label: '每日随手记' },
  { key: 'weeklyRetros', label: '每周复盘' },
  { key: 'projects', label: '项目标签' },
  { key: 'recurringRules', label: '周期重复任务' },
  { key: 'attachments', label: '资料与附件' },
  { key: 'assistantMessages', label: 'AI 小助手对话' },
]

function formatIsoFull(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime()) || d.getFullYear() < 2000) return '初始空数据'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function getCategoryChangeCount(cat: CategoryDiff): number {
  return cat.localOnly.length + cat.remoteOnly.length + cat.modified.length
}

const ConflictModalInner: React.FC<{
  conflict: SyncConflict
  onResolve: (resolution: ConflictResolution) => Promise<void> | void
}> = ({ conflict, onResolve }) => {
  const [resolvingChoice, setResolvingChoice] = useState<ConflictResolution | null>(null)
  const [expandedKeys, setExpandedKeys] = useState<Set<DiffCategoryKey>>(() => new Set())

  const { localData, remoteData } = conflict

  const diff = useMemo(
    () => computeWorkbenchDiff(localData, remoteData),
    [localData, remoteData],
  )

  const changedCategories = useMemo(
    () =>
      DIFF_CATEGORIES.map((meta) => ({
        ...meta,
        cat: diff[meta.key],
        count: getCategoryChangeCount(diff[meta.key]),
      })).filter((entry) => entry.count > 0),
    [diff],
  )

  const resolving = resolvingChoice !== null

  const toggleCategory = (key: DiffCategoryKey) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const allExpanded =
    changedCategories.length > 0 && changedCategories.every((c) => expandedKeys.has(c.key))

  const handleToggleAll = () => {
    if (allExpanded) {
      setExpandedKeys(new Set())
    } else {
      setExpandedKeys(new Set(changedCategories.map((c) => c.key)))
    }
  }

  const handleChoose = async (choice: ConflictResolution) => {
    if (resolving) return
    setResolvingChoice(choice)
    try {
      await onResolve(choice)
    } finally {
      setResolvingChoice(null)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]">
      <div
        id="sync-conflict-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sync-conflict-modal-title"
        className="surface-card flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start gap-3 border-b border-[var(--border-hairline)] px-6 py-4">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="sync-conflict-modal-title"
              className="text-base font-semibold text-[var(--text-primary)]"
            >
              检测到本地与私有仓库数据冲突
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              另一台设备更新了私有仓库中的 <code>data/workbench-data.json</code>，同时当前浏览器也有未同步改动。以下为逐项差异比对，推荐使用「智能合并」保留双方改动。
            </p>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
          {/* Local vs Remote Overview */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="surface-subtle rounded-xl p-3.5 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Laptop className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                当前本地版本
              </div>
              <div className="mt-2 space-y-1 text-[var(--text-secondary)] tabular-nums">
                <div>更新：{formatIsoFull(localData.updatedAt)}</div>
                <div>
                  待办 {localData.todos.length} 条 · 周目标 {localData.weeklyGoals.length} 个 · 附件{' '}
                  {localData.attachments.length} 项
                </div>
              </div>
            </div>

            <div className="surface-subtle rounded-xl p-3.5 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <Lock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                云端私有仓库版本
              </div>
              <div className="mt-2 space-y-1 text-[var(--text-secondary)] tabular-nums">
                <div>更新：{formatIsoFull(remoteData.updatedAt)}</div>
                <div>
                  待办 {remoteData.todos.length} 条 · 周目标 {remoteData.weeklyGoals.length} 个 · 附件{' '}
                  {remoteData.attachments.length} 项
                </div>
              </div>
            </div>
          </div>

          {/* Item-level Diff Summary across all 8 categories */}
          <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-2.5">
              <div className="text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                差异明细（共 {diff.totalChanges} 处变更）
              </div>
              {changedCategories.length > 0 && (
                <button
                  type="button"
                  onClick={handleToggleAll}
                  className="text-[11px] text-blue-600 hover:underline dark:text-blue-400"
                >
                  {allExpanded ? '全部收起' : '展开全部'}
                </button>
              )}
            </div>

            {changedCategories.length === 0 ? (
              <div className="px-4 py-4 text-center text-xs text-[var(--text-muted)]">
                业务条目无明显内容差异（可能仅为元信息或时间戳差异），可直接选择智能合并。
              </div>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)]">
                {changedCategories.map(({ key, label, cat }) => {
                  const isOpen = expandedKeys.has(key)
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        onClick={() => toggleCategory(key)}
                        className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left text-xs transition-colors hover:bg-[var(--bg-hover)]/60"
                      >
                        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                          {isOpen ? (
                            <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                          )}
                          {label}
                        </span>

                        <span className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums">
                          {cat.localOnly.length > 0 && (
                            <span className="rounded border border-blue-500/25 bg-blue-500/10 px-1.5 py-0.5 font-medium text-blue-700 dark:text-blue-300">
                              仅本地 +{cat.localOnly.length}
                            </span>
                          )}
                          {cat.remoteOnly.length > 0 && (
                            <span className="rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                              仅云端 +{cat.remoteOnly.length}
                            </span>
                          )}
                          {cat.modified.length > 0 && (
                            <span className="rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 font-medium text-amber-700 dark:text-amber-300">
                              双方修改 {cat.modified.length}
                            </span>
                          )}
                        </span>
                      </button>

                      {isOpen && (
                        <div className="space-y-1.5 border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-4 py-2.5 text-[11px]">
                          {cat.localOnly.map((item) => (
                            <div
                              key={`local-${item.id}`}
                              className="flex items-start gap-2 rounded-md bg-[var(--bg-surface)] px-2.5 py-1.5"
                            >
                              <span className="mt-0.5 shrink-0 rounded border border-blue-500/25 bg-blue-500/10 px-1.5 py-0.2 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                                仅本地
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium text-[var(--text-primary)]">
                                  {item.label}
                                </div>
                                {item.detail && (
                                  <div className="text-[10px] text-[var(--text-muted)]">
                                    {item.detail}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}

                          {cat.remoteOnly.map((item) => (
                            <div
                              key={`remote-${item.id}`}
                              className="flex items-start gap-2 rounded-md bg-[var(--bg-surface)] px-2.5 py-1.5"
                            >
                              <span className="mt-0.5 shrink-0 rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.2 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                仅云端
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium text-[var(--text-primary)]">
                                  {item.label}
                                </div>
                                {item.detail && (
                                  <div className="text-[10px] text-[var(--text-muted)]">
                                    {item.detail}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}

                          {cat.modified.map((item) => (
                            <div
                              key={`mod-${item.id}`}
                              className="flex items-start gap-2 rounded-md bg-[var(--bg-surface)] px-2.5 py-1.5"
                            >
                              <span className="mt-0.5 shrink-0 rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.2 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                双方修改
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="truncate font-medium text-[var(--text-primary)]">
                                  {item.label}
                                </div>
                                {item.detail && (
                                  <div className="text-[10px] text-[var(--text-muted)]">
                                    {item.detail}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Footer Actions */}
        <div className="space-y-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] px-6 py-4">
          {/* Primary Recommended Smart Merge CTA */}
          <div className="space-y-1">
            <button
              id="btn-conflict-merge"
              type="button"
              disabled={resolving}
              onClick={() => void handleChoose('merge')}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
            >
              {resolvingChoice === 'merge' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <GitMerge className="h-3.5 w-3.5" />
              )}
              {resolvingChoice === 'merge' ? '正在智能合并并同步…' : '智能合并（推荐）'}
            </button>
            <p className="text-center text-[11px] text-[var(--text-muted)]">
              保留双方新增项、冲突项取较新修改、同日笔记完整保留不覆盖。
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              id="btn-conflict-use-remote"
              type="button"
              disabled={resolving}
              onClick={() => void handleChoose('use_remote')}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              {resolvingChoice === 'use_remote' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              采用云端版本
            </button>
            <button
              id="btn-conflict-use-local"
              type="button"
              disabled={resolving}
              onClick={() => void handleChoose('use_local')}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-blue-500/35 bg-blue-500/10 px-3.5 py-2 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-500/15 disabled:opacity-50 dark:text-blue-300"
            >
              {resolvingChoice === 'use_local' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              用本地覆盖云端
            </button>
          </div>

          <div className="flex justify-center pt-0.5">
            <button
              type="button"
              disabled={resolving}
              onClick={() => downloadJsonBackup(localData)}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <Download className="h-3 w-3" />
              先下载本地 JSON 备份
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export const ConflictModal: React.FC<ConflictModalProps> = ({ conflict, onResolve }) => {
  if (!conflict) return null
  return <ConflictModalInner conflict={conflict} onResolve={onResolve} />
}

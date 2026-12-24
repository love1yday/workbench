import React, { useState } from 'react'
import { AlertTriangle, Download, Laptop, Lock } from 'lucide-react'
import type { SyncConflict } from '../types'
import { downloadJsonBackup } from '../utils/storage'

interface ConflictModalProps {
  conflict: SyncConflict | null
  onResolve: (choice: 'use_remote' | 'use_local') => Promise<void>
}

function formatIsoFull(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime()) || d.getFullYear() < 2000) return '初始空数据'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

export const ConflictModal: React.FC<ConflictModalProps> = ({ conflict, onResolve }) => {
  const [resolving, setResolving] = useState(false)

  if (!conflict) return null

  const { localData, remoteData } = conflict

  const handleChoose = async (choice: 'use_remote' | 'use_local') => {
    if (resolving) return
    setResolving(true)
    try {
      await onResolve(choice)
    } finally {
      setResolving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]">
      <div
        id="sync-conflict-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sync-conflict-modal-title"
        className="surface-card w-full max-w-lg rounded-2xl p-6 shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div>
            <h2
              id="sync-conflict-modal-title"
              className="text-base font-semibold text-[var(--text-primary)]"
            >
              检测到本地与私有仓库数据冲突
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              另一台设备刚刚更新了私有仓库中的 <code>data/workbench-data.json</code>，同时当前浏览器也有未同步改动。为避免误覆盖，请选择要保留的版本。
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="surface-subtle rounded-xl p-3.5 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
              <Laptop className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              当前本地版本
            </div>
            <div className="mt-2 space-y-1 text-[var(--text-secondary)] tabular-nums">
              <div>更新：{formatIsoFull(localData.updatedAt)}</div>
              <div>待办：{localData.todos.length} 条</div>
              <div>周目标：{localData.weeklyGoals.length} 个</div>
              <div>资料附件：{localData.attachments.length} 项</div>
            </div>
          </div>

          <div className="surface-subtle rounded-xl p-3.5 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
              <Lock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              云端私有仓库版本
            </div>
            <div className="mt-2 space-y-1 text-[var(--text-secondary)] tabular-nums">
              <div>更新：{formatIsoFull(remoteData.updatedAt)}</div>
              <div>待办：{remoteData.todos.length} 条</div>
              <div>周目标：{remoteData.weeklyGoals.length} 个</div>
              <div>资料附件：{remoteData.attachments.length} 项</div>
            </div>
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-2">
          <button
            type="button"
            disabled={resolving}
            onClick={() => downloadJsonBackup(localData)}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            先下载当前本地 JSON 备份
          </button>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              id="btn-conflict-use-remote"
              type="button"
              disabled={resolving}
              onClick={() => void handleChoose('use_remote')}
              className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
            >
              采用云端版本
            </button>
            <button
              id="btn-conflict-use-local"
              type="button"
              disabled={resolving}
              onClick={() => void handleChoose('use_local')}
              className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
            >
              保留本地并覆盖云端
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

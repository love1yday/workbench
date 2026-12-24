import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  CloudOff,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Lock,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type { SyncConfig, SyncState, WorkbenchData } from '../types'
import { formatRelativeTime } from '../utils/dates'
import { DEFAULT_SYNC_OWNER, DEFAULT_SYNC_REPO, downloadJsonBackup } from '../utils/storage'

interface SyncSettingsModalProps {
  open: boolean
  onClose: () => void
  data: WorkbenchData
  syncConfig: SyncConfig
  syncState: SyncState
  syncError: string | null
  onConnect: (
    token: string,
    owner: string,
    repo: string,
  ) => Promise<{ action: string; login: string; fullName: string; isPrivate: boolean }>
  onDisconnect: () => void
  onToggleAutoSync: (enabled: boolean) => void
  onPull: () => Promise<void>
  onPush: () => Promise<void>
  onImportJson: (jsonText: string) => boolean
  onLoadSample: () => void
  onClearAll: () => void
}

export const SyncSettingsModal: React.FC<SyncSettingsModalProps> = ({
  open,
  onClose,
  data,
  syncConfig,
  syncState,
  syncError,
  onConnect,
  onDisconnect,
  onToggleAutoSync,
  onPull,
  onPush,
  onImportJson,
  onLoadSample,
  onClearAll,
}) => {
  const [tokenInput, setTokenInput] = useState(syncConfig.token || '')
  const [ownerInput, setOwnerInput] = useState(syncConfig.owner || DEFAULT_SYNC_OWNER)
  const [repoInput, setRepoInput] = useState(syncConfig.repo || DEFAULT_SYNC_REPO)
  const [showToken, setShowToken] = useState(false)
  const [showGuide, setShowGuide] = useState(!syncConfig.token)
  const [connecting, setConnecting] = useState(false)
  const [syncFeedback, setSyncFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [localFeedback, setLocalFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  const pendingFileCount = useMemo(
    () =>
      data.attachments.filter(
        (a) => a.kind === 'file' && (a.syncStatus === 'local_only' || a.syncStatus === 'error'),
      ).length,
    [data.attachments],
  )

  if (!open) return null

  const isConnected = Boolean(syncConfig.token && syncConfig.owner && syncConfig.repo)

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault()
    setSyncFeedback(null)
    setConnecting(true)
    try {
      const res = await onConnect(tokenInput, ownerInput, repoInput)
      const label =
        res.action === 'initialized'
          ? `已连接 ${res.fullName} 并初始化数据与暂存文件`
          : res.action === 'pulled'
            ? `已连接 ${res.fullName} 并拉取云端工作台数据`
            : res.action === 'conflict'
              ? `已连接 ${res.fullName}，检测到云端与本地数据不一致，请在冲突弹窗中选择`
              : `已连接 ${res.fullName} 并同步本地数据与文件`
      setSyncFeedback({ type: 'ok', text: label })
    } catch (err) {
      setSyncFeedback({ type: 'err', text: err instanceof Error ? err.message : '连接私有仓库失败' })
    } finally {
      setConnecting(false)
    }
  }

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setLocalFeedback(null)
    const reader = new FileReader()
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : ''
      const ok = onImportJson(text)
      setLocalFeedback(
        ok
          ? { type: 'ok', text: `已成功从 ${file.name} 导入工作台数据` }
          : { type: 'err', text: '文件格式无效，请选择本工作台导出的 JSON 备份文件' },
      )
    }
    reader.onerror = () => {
      setLocalFeedback({ type: 'err', text: `读取文件「${file.name}」失败，请检查文件权限后重试` })
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        id="sync-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sync-settings-modal-title"
        className="surface-card max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Lock className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h2
              id="sync-settings-modal-title"
              className="text-base font-semibold text-[var(--text-primary)]"
            >
              私有仓库同步与数据管理
            </h2>
          </div>
          <button
            id="btn-close-sync-modal"
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            aria-label="关闭弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-6 p-6">
          {/* Private Repo Sync Section */}
          <section className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  GitHub 私有仓库多端同步（数据 + 附件）
                </h3>
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-muted)]">
                  工作台数据与 ≤20MB 工作文件统一存入私有仓库，严格鉴权保护；Token 仅保存在当前浏览器本地。
                </p>
              </div>
              {isConnected ? (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  已连接
                </span>
              ) : (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-xs text-[var(--text-muted)]">
                  仅本地存储
                </span>
              )}
            </div>

            {isConnected ? (
              <div className="surface-subtle space-y-3 rounded-xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                      <span>私有仓库：</span>
                      <code className="font-mono font-medium text-[var(--text-primary)]">
                        {syncConfig.owner}/{syncConfig.repo}
                      </code>
                      <a
                        href={`https://github.com/${encodeURIComponent(syncConfig.owner)}/${encodeURIComponent(syncConfig.repo)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-blue-600 hover:underline dark:text-blue-400"
                      >
                        打开
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                    <div className="text-[var(--text-muted)]">
                      认证账号：@{syncConfig.githubLogin || syncConfig.owner} · 上次同步：
                      {formatRelativeTime(syncConfig.lastSyncedAt)}
                    </div>
                    {pendingFileCount > 0 && (
                      <div className="text-amber-600 dark:text-amber-400">
                        尚有 {pendingFileCount} 个本地暂存文件待上传，点击「立即推送」将自动同步。
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      id="btn-sync-pull"
                      type="button"
                      disabled={syncState === 'syncing'}
                      onClick={() => {
                        setSyncFeedback(null)
                        void onPull()
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${syncState === 'syncing' ? 'animate-spin' : ''}`}
                      />
                      拉取云端
                    </button>
                    <button
                      id="btn-sync-push"
                      type="button"
                      disabled={syncState === 'syncing'}
                      onClick={() => {
                        setSyncFeedback(null)
                        void onPush()
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                    >
                      立即推送
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-[var(--border-hairline)] pt-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <input
                      id="checkbox-auto-sync"
                      type="checkbox"
                      checked={syncConfig.autoSync}
                      onChange={(e) => onToggleAutoSync(e.target.checked)}
                      className="h-3.5 w-3.5 rounded accent-blue-600"
                    />
                    自动防抖同步（停顿 2.5 秒自动推送，切回自动检查更新）
                  </label>

                  <button
                    id="btn-disconnect-repo"
                    type="button"
                    onClick={() => {
                      onDisconnect()
                      setTokenInput('')
                      setOwnerInput(DEFAULT_SYNC_OWNER)
                      setRepoInput(DEFAULT_SYNC_REPO)
                      setShowToken(false)
                      setShowGuide(true)
                      setSyncFeedback({ type: 'ok', text: '已断开私有仓库同步并清除本地 Token' })
                    }}
                    className="inline-flex items-center gap-1 text-xs text-rose-600 hover:underline dark:text-rose-400"
                  >
                    <CloudOff className="h-3.5 w-3.5" />
                    断开并清除 Token
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleConnect} className="space-y-3">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="input-repo-owner"
                      className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                    >
                      GitHub 用户名
                    </label>
                    <input
                      id="input-repo-owner"
                      type="text"
                      value={ownerInput}
                      onChange={(e) => setOwnerInput(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="input-repo-name"
                      className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                    >
                      私有数据仓库名
                    </label>
                    <input
                      id="input-repo-name"
                      type="text"
                      value={repoInput}
                      onChange={(e) => setRepoInput(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="input-github-token"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    GitHub Fine-grained Personal Access Token
                  </label>
                  <div className="relative">
                    <input
                      id="input-github-token"
                      type={showToken ? 'text' : 'password'}
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="粘贴 github_pat_...（仅授权 workbench-data 单仓库 Contents 读写）"
                      autoComplete="off"
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] py-2 pr-9 pl-3 font-mono text-xs text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      aria-label={showToken ? '隐藏 Token' : '显示 Token'}
                    >
                      {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    onClick={() => setShowGuide((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    如何生成仅限此私有仓库的最小权限 Token？
                    {showGuide ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    id="btn-connect-repo"
                    type="submit"
                    disabled={connecting || !tokenInput.trim() || !ownerInput.trim() || !repoInput.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                  >
                    {connecting ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" />
                    )}
                    {connecting ? '正在验证并连接…' : '验证并启用同步'}
                  </button>
                </div>

                {showGuide && (
                  <div className="surface-subtle space-y-1.5 rounded-xl p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    <p className="font-medium text-[var(--text-primary)]">
                      30 秒创建单仓库最小权限 Fine-grained Token：
                    </p>
                    <ol className="list-decimal space-y-1 pl-4">
                      <li>
                        打开{' '}
                        <a
                          href="https://github.com/settings/personal-access-tokens/new"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-600 underline dark:text-blue-400"
                        >
                          GitHub Fine-grained Token 创建页
                        </a>
                        ，Token 名称填 <code>workbench-data-sync</code>。
                      </li>
                      <li>
                        在 <strong>Repository access</strong> 中选择{' '}
                        <strong>Only select repositories</strong>，仅勾选{' '}
                        <code>
                          {ownerInput || DEFAULT_SYNC_OWNER}/{repoInput || DEFAULT_SYNC_REPO}
                        </code>
                        。
                      </li>
                      <li>
                        在 <strong>Permissions → Repository permissions → Contents</strong> 选择{' '}
                        <strong>Read and write</strong>，点击 Generate token 复制粘贴到上方即可。
                      </li>
                      <li>
                        换手机或其他电脑时，在同样位置粘贴同一个 Token 即可自动拉取全部待办、周目标与私有文件。
                      </li>
                    </ol>
                  </div>
                )}
              </form>
            )}

            {syncError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
              >
                {syncError}
              </div>
            )}

            {syncFeedback && !syncError && (
              <div
                role="alert"
                className={`rounded-lg border px-3 py-2 text-xs ${
                  syncFeedback.type === 'ok'
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                }`}
              >
                {syncFeedback.text}
              </div>
            )}
          </section>

          <hr className="border-[var(--border-hairline)]" />

          {/* Local Backup & Dataset Controls */}
          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">本地备份与数据操作</h3>
              {isConnected && (
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  提示：已连接云端仓库时，「加载演示示例数据」或「清空全部本地数据」均会自动暂停云端自动同步，不会覆盖或删除云端私有仓库数据。
                </p>
              )}
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                id="btn-export-json"
                type="button"
                onClick={() => {
                  downloadJsonBackup(data)
                  setLocalFeedback({ type: 'ok', text: '已下载本地 JSON 备份文件' })
                }}
                className="flex items-center justify-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                导出 JSON 备份
              </button>

              <button
                id="btn-import-json"
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center justify-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                从 JSON 恢复数据
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={handleImportFile}
              />

              <button
                id="btn-modal-load-sample"
                type="button"
                onClick={() => {
                  onLoadSample()
                  setConfirmClear(false)
                  setLocalFeedback({
                    type: 'ok',
                    text: isConnected
                      ? '已加载示例数据，并已暂停自动同步以免覆盖云端私有仓库'
                      : '已加载一组示例数据（含示例文档与外链），随时可一键清空',
                  })
                }}
                className="flex items-center justify-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Sparkles className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                加载演示示例数据
              </button>

              {!confirmClear ? (
                <button
                  id="btn-clear-all-data"
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="flex items-center justify-center gap-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3.5 py-2.5 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-500/10 dark:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  仅清空本机数据与缓存
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    id="btn-confirm-clear-all"
                    type="button"
                    onClick={() => {
                      onClearAll()
                      setConfirmClear(false)
                      setLocalFeedback({
                        type: 'ok',
                        text: isConnected
                          ? '已清空本机数据与缓存并暂停自动同步（云端私有仓库数据未受影响）'
                          : '已清空本机数据与本地文件缓存',
                      })
                    }}
                    className="flex-1 rounded-lg bg-rose-600 px-3 py-2.5 text-xs font-medium text-white hover:bg-rose-700"
                  >
                    确认清空本机
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="rounded-lg border border-[var(--border-hairline)] px-3 py-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    取消
                  </button>
                </div>
              )}
            </div>

            {confirmClear && (
              <p className="text-[11px] text-rose-600 dark:text-rose-400">
                说明：仅清空本机缓存并暂停自动同步（不删除云端私有仓库），清空后如需恢复可点击上方「拉取云端」。
              </p>
            )}

            {localFeedback && (
              <div
                role="alert"
                className={`rounded-lg border px-3 py-2 text-xs ${
                  localFeedback.type === 'ok'
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                }`}
              >
                {localFeedback.text}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

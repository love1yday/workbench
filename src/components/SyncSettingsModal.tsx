import React, { useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type { SyncConfig, SyncState, WorkbenchData } from '../types'
import { formatRelativeTime } from '../utils/dates'
import { downloadJsonBackup } from '../utils/storage'

interface SyncSettingsModalProps {
  open: boolean
  onClose: () => void
  data: WorkbenchData
  syncConfig: SyncConfig
  syncState: SyncState
  syncError: string | null
  onConnect: (token: string, gistId?: string) => Promise<{ action: string; login: string; gistId: string }>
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
  const [gistIdInput, setGistIdInput] = useState(syncConfig.gistId || '')
  const [showToken, setShowToken] = useState(false)
  const [showGuide, setShowGuide] = useState(!syncConfig.token)
  const [connecting, setConnecting] = useState(false)
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  if (!open) return null

  const isConnected = Boolean(syncConfig.token && syncConfig.gistId)

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault()
    setFeedback(null)
    setConnecting(true)
    try {
      const res = await onConnect(tokenInput, gistIdInput)
      setGistIdInput(res.gistId)
      const label =
        res.action === 'created'
          ? `已登录 @${res.login} 并新建私有 Gist 同步成功`
          : res.action === 'pulled'
            ? `已登录 @${res.login} 并从云端私有 Gist 拉取数据`
            : res.action === 'conflict'
              ? `已连接 @${res.login}，检测到云端与本地数据不一致，请在冲突弹窗中选择`
              : `已连接 @${res.login} 并推送本地数据至私有 Gist`
      setFeedback({ type: 'ok', text: label })
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '连接失败' })
    } finally {
      setConnecting(false)
    }
  }

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : ''
      const ok = onImportJson(text)
      setFeedback(
        ok
          ? { type: 'ok', text: `已成功从 ${file.name} 导入工作台数据` }
          : { type: 'err', text: '文件格式无效，请选择本工作台导出的 JSON 备份文件' },
      )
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
        className="surface-card max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Cloud className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              云端同步与数据管理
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
          {/* Private Gist Sync Section */}
          <section className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  GitHub 私有 Gist 多端同步
                </h3>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  Token 仅存于当前浏览器本地，数据写入你的私有（Secret）Gist，公开网页不含任何隐私。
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
                    <div className="text-[var(--text-secondary)]">
                      账号：
                      <span className="font-medium text-[var(--text-primary)]">
                        @{syncConfig.githubLogin || 'GitHub'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
                      <span>Gist ID：</span>
                      <code className="font-mono text-[11px] text-[var(--text-secondary)]">
                        {syncConfig.gistId.slice(0, 12)}…
                      </code>
                      <a
                        href={`https://gist.github.com/${syncConfig.gistId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-blue-600 hover:underline dark:text-blue-400"
                      >
                        查看
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                    <div className="text-[var(--text-muted)]">
                      上次同步：{formatRelativeTime(syncConfig.lastSyncedAt)}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      id="btn-sync-pull"
                      type="button"
                      disabled={syncState === 'syncing'}
                      onClick={() => void onPull()}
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
                      onClick={() => void onPush()}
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
                    自动防抖推送（编辑停顿 2.5 秒同步，切回窗口自动检查更新）
                  </label>

                  <button
                    id="btn-disconnect-gist"
                    type="button"
                    onClick={() => {
                      onDisconnect()
                      setTokenInput('')
                      setGistIdInput('')
                      setFeedback({ type: 'ok', text: '已断开云端同步并清除本地 Token' })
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
                <div>
                  <label
                    htmlFor="input-github-token"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    GitHub Personal Access Token
                  </label>
                  <div className="relative">
                    <input
                      id="input-github-token"
                      type={showToken ? 'text' : 'password'}
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="粘贴 ghp_... 或 github_pat_..."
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

                <div>
                  <label
                    htmlFor="input-gist-id"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    私有 Gist ID（可选）
                  </label>
                  <input
                    id="input-gist-id"
                    type="text"
                    value={gistIdInput}
                    onChange={(e) => setGistIdInput(e.target.value)}
                    placeholder="留空即可：将自动查找已有工作台 Gist，或为你新建一个私有 Gist"
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    onClick={() => setShowGuide((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    如何生成仅限 Gist 权限的 Token？
                    {showGuide ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    id="btn-connect-gist"
                    type="submit"
                    disabled={connecting || !tokenInput.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                  >
                    {connecting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                    {connecting ? '正在验证并连接…' : '验证并启用同步'}
                  </button>
                </div>

                {showGuide && (
                  <div className="surface-subtle space-y-1.5 rounded-xl p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    <p className="font-medium text-[var(--text-primary)]">30 秒创建最小权限 Token：</p>
                    <ol className="list-decimal space-y-1 pl-4">
                      <li>
                        打开{' '}
                        <a
                          href="https://github.com/settings/tokens/new?description=Workbench+Private+Sync&scopes=gist"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-600 underline dark:text-blue-400"
                        >
                          GitHub Classic Token 创建页
                        </a>
                        （或 Fine-grained Token 中仅勾选 <code>Account → Gists: Read and write</code>）。
                      </li>
                      <li>仅勾选 <code>gist</code> 一项权限（无需任何仓库代码权限），生成后复制。</li>
                      <li>粘贴到上方输入框即可；换新设备时只需粘贴同一个 Token，会自动识别你的云端 Gist。</li>
                    </ol>
                  </div>
                )}
              </form>
            )}

            {(feedback || syncError) && (
              <div
                role="alert"
                className={`rounded-lg border px-3 py-2 text-xs ${
                  feedback?.type === 'ok' && !syncError
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                }`}
              >
                {syncError || feedback?.text}
              </div>
            )}
          </section>

          <hr className="border-[var(--border-hairline)]" />

          {/* Local Backup & Dataset Controls */}
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">本地备份与数据操作</h3>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                id="btn-export-json"
                type="button"
                onClick={() => {
                  downloadJsonBackup(data)
                  setFeedback({ type: 'ok', text: '已下载本地 JSON 备份文件' })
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
                  setFeedback({ type: 'ok', text: '已加载一组示例数据，随时可一键清空' })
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
                  清空全部本地数据
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    id="btn-confirm-clear-all"
                    type="button"
                    onClick={() => {
                      onClearAll()
                      setConfirmClear(false)
                      setFeedback({ type: 'ok', text: '已清空全部本地工作台数据' })
                    }}
                    className="flex-1 rounded-lg bg-rose-600 px-3 py-2.5 text-xs font-medium text-white hover:bg-rose-700"
                  >
                    确认清空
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
          </section>
        </div>
      </div>
    </div>
  )
}

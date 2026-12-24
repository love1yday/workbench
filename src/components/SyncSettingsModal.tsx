import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  CloudOff,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  History,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type { DataCommitHistoryItem, SyncConfig, SyncState, WorkbenchData } from '../types'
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
  onPull: () => Promise<string | void>
  onPush: () => Promise<string | void>
  onImportJson: (jsonText: string) => boolean
  onLoadSample: () => void
  onClearAll: () => void
  onUpdateToken?: (newToken: string) => Promise<{ ok: boolean; error?: string }>
  onFetchCloudHistory?: (
    limit?: number,
  ) => Promise<{ ok: boolean; commits?: DataCommitHistoryItem[]; error?: string }>
  onPreviewCloudCommit?: (
    commitSha: string,
  ) => Promise<{ ok: boolean; data?: WorkbenchData; error?: string }>
  onRestoreFromCloudCommit?: (commitSha: string) => Promise<{ ok: boolean; error?: string }>
}

function formatCommitDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso || '未知时间'
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const h = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${h}:${min}`
}

function countNonEmptyNotes(snapshot: WorkbenchData): number {
  return Object.values(snapshot.dailyNotes).filter((n) => Boolean(n?.content?.trim())).length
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
  onUpdateToken,
  onFetchCloudHistory,
  onPreviewCloudCommit,
  onRestoreFromCloudCommit,
}) => {
  const [tokenInput, setTokenInput] = useState(syncConfig.token || '')
  const [ownerInput, setOwnerInput] = useState(syncConfig.owner || DEFAULT_SYNC_OWNER)
  const [repoInput, setRepoInput] = useState(syncConfig.repo || DEFAULT_SYNC_REPO)
  const [showToken, setShowToken] = useState(false)
  const [showGuide, setShowGuide] = useState(!syncConfig.token)
  const [connecting, setConnecting] = useState(false)
  const [syncFeedback, setSyncFeedback] = useState<{
    type: 'ok' | 'info' | 'err'
    text: string
  } | null>(null)
  const [manualAction, setManualAction] = useState<{
    kind: 'pull' | 'push'
    done: boolean
  } | null>(null)
  const manualActionSeqRef = useRef(0)

  // In-place token rotation state
  const [showRotateToken, setShowRotateToken] = useState(false)
  const [rotateTokenInput, setRotateTokenInput] = useState('')
  const [showRotateTokenText, setShowRotateTokenText] = useState(false)
  const [updatingToken, setUpdatingToken] = useState(false)
  const [rotateTokenError, setRotateTokenError] = useState<string | null>(null)

  // Cloud version history & rollback state
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyLoadedOnce, setHistoryLoadedOnce] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [commits, setCommits] = useState<DataCommitHistoryItem[]>([])
  const [previewBySha, setPreviewBySha] = useState<Record<string, WorkbenchData>>({})
  const [previewLoadingSha, setPreviewLoadingSha] = useState<string | null>(null)
  const [previewErrorBySha, setPreviewErrorBySha] = useState<Record<string, string>>({})
  const [expandedPreviewSha, setExpandedPreviewSha] = useState<string | null>(null)
  const [confirmRestoreSha, setConfirmRestoreSha] = useState<string | null>(null)
  const [restoringSha, setRestoringSha] = useState<string | null>(null)
  const [historyFeedback, setHistoryFeedback] = useState<{
    type: 'ok' | 'err'
    text: string
  } | null>(null)

  const [localFeedback, setLocalFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  )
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

  const effectiveSyncFeedback =
    syncFeedback ??
    (manualAction?.done && syncState === 'synced' && !syncError
      ? {
          type: 'ok' as const,
          text:
            manualAction.kind === 'pull'
              ? '已从云端拉取最新数据'
              : '已推送至云端私有仓库',
        }
      : null)

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault()
    manualActionSeqRef.current += 1
    setSyncFeedback(null)
    setManualAction(null)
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
      setSyncFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '连接私有仓库失败',
      })
    } finally {
      setConnecting(false)
    }
  }

  const handleManualPull = async () => {
    const actionSeq = ++manualActionSeqRef.current
    setSyncFeedback(null)
    setManualAction({ kind: 'pull', done: false })
    try {
      const outcome = await onPull()
      if (manualActionSeqRef.current !== actionSeq) return
      if (outcome === 'synced') {
        setManualAction(null)
        setSyncFeedback({ type: 'ok', text: '已从云端拉取最新数据' })
      } else if (outcome === 'busy') {
        setManualAction(null)
        setSyncFeedback({ type: 'info', text: '当前后台正在同步，请稍后再试' })
      } else if (outcome === 'queued') {
        setManualAction(null)
        setSyncFeedback({ type: 'info', text: '已有同步任务进行中，本次推送已加入队列' })
      } else if (outcome === 'conflict' || outcome === 'error' || outcome === 'unconfigured') {
        setManualAction(null)
      } else if (outcome === undefined) {
        setManualAction((prev) => (prev?.kind === 'pull' ? { kind: 'pull', done: true } : prev))
      } else {
        setManualAction(null)
      }
    } catch (err) {
      if (manualActionSeqRef.current !== actionSeq) return
      setManualAction(null)
      setSyncFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '拉取云端数据失败',
      })
    }
  }

  const handleManualPush = async () => {
    const actionSeq = ++manualActionSeqRef.current
    setSyncFeedback(null)
    setManualAction({ kind: 'push', done: false })
    try {
      const outcome = await onPush()
      if (manualActionSeqRef.current !== actionSeq) return
      if (outcome === 'synced') {
        setManualAction(null)
        setSyncFeedback({ type: 'ok', text: '已推送至云端私有仓库' })
      } else if (outcome === 'busy') {
        setManualAction(null)
        setSyncFeedback({ type: 'info', text: '当前后台正在同步，请稍后再试' })
      } else if (outcome === 'queued') {
        setManualAction(null)
        setSyncFeedback({ type: 'info', text: '已有同步任务进行中，本次推送已加入队列' })
      } else if (outcome === 'conflict' || outcome === 'error' || outcome === 'unconfigured') {
        setManualAction(null)
      } else if (outcome === undefined) {
        setManualAction((prev) => (prev?.kind === 'push' ? { kind: 'push', done: true } : prev))
      } else {
        setManualAction(null)
      }
    } catch (err) {
      if (manualActionSeqRef.current !== actionSeq) return
      setManualAction(null)
      setSyncFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '推送到云端失败',
      })
    }
  }

  const handleUpdateTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!onUpdateToken || updatingToken || syncState === 'syncing') return
    const clean = rotateTokenInput.trim()
    if (!clean) {
      setRotateTokenError('请输入新的 GitHub Fine-grained Personal Access Token')
      return
    }
    manualActionSeqRef.current += 1
    setRotateTokenError(null)
    setSyncFeedback(null)
    setManualAction(null)
    setUpdatingToken(true)
    try {
      const res = await onUpdateToken(clean)
      if (res.ok) {
        setRotateTokenInput('')
        setShowRotateTokenText(false)
        setShowRotateToken(false)
        setSyncFeedback({ type: 'ok', text: 'GitHub Token 已验证并更新，仓库配置保持不变' })
      } else {
        setRotateTokenError(res.error || 'Token 验证失败，请检查权限后重试')
      }
    } catch (err) {
      setRotateTokenError(err instanceof Error ? err.message : 'Token 验证失败')
    } finally {
      setUpdatingToken(false)
    }
  }

  const loadCloudHistory = async () => {
    if (!onFetchCloudHistory || historyLoading) return
    setHistoryLoading(true)
    setHistoryError(null)
    setHistoryFeedback(null)
    try {
      const res = await onFetchCloudHistory(20)
      if (res.ok) {
        setCommits(res.commits || [])
        setHistoryLoadedOnce(true)
      } else {
        setHistoryError(res.error || '获取云端历史提交记录失败')
      }
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : '获取云端历史提交记录失败')
    } finally {
      setHistoryLoading(false)
    }
  }

  const handleToggleHistory = () => {
    const nextOpen = !historyOpen
    setHistoryOpen(nextOpen)
    if (nextOpen && !historyLoadedOnce && !historyLoading) {
      void loadCloudHistory()
    }
  }

  const handleToggleCommitPreview = async (commitSha: string) => {
    if (!onPreviewCloudCommit) return
    if (expandedPreviewSha === commitSha) {
      setExpandedPreviewSha(null)
      return
    }
    if (previewBySha[commitSha]) {
      setExpandedPreviewSha(commitSha)
      return
    }
    if (previewLoadingSha) return

    setPreviewLoadingSha(commitSha)
    setPreviewErrorBySha((prev) => {
      if (!(commitSha in prev)) return prev
      const next = { ...prev }
      delete next[commitSha]
      return next
    })
    try {
      const res = await onPreviewCloudCommit(commitSha)
      if (res.ok && res.data) {
        const snapshot = res.data
        setPreviewBySha((prev) => ({ ...prev, [commitSha]: snapshot }))
        setExpandedPreviewSha(commitSha)
      } else {
        setPreviewErrorBySha((prev) => ({
          ...prev,
          [commitSha]: res.error || '加载该版本快照失败',
        }))
      }
    } catch (err) {
      setPreviewErrorBySha((prev) => ({
        ...prev,
        [commitSha]: err instanceof Error ? err.message : '加载该版本快照失败',
      }))
    } finally {
      setPreviewLoadingSha(null)
    }
  }

  const handleConfirmRestore = async (commit: DataCommitHistoryItem) => {
    if (!onRestoreFromCloudCommit || restoringSha) return
    manualActionSeqRef.current += 1
    setRestoringSha(commit.sha)
    setHistoryFeedback(null)
    setManualAction(null)
    try {
      const res = await onRestoreFromCloudCommit(commit.sha)
      if (res.ok) {
        setConfirmRestoreSha(null)
        setHistoryFeedback({
          type: 'ok',
          text: `已回溯至云端版本 ${commit.shortSha}，并已自动暂停云端自动同步；核对无误后可点击「立即推送」，也可通过撤销提示恢复回溯前状态。`,
        })
      } else {
        setHistoryFeedback({
          type: 'err',
          text: res.error || '回溯云端版本失败，请稍后重试',
        })
      }
    } catch (err) {
      setHistoryFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '回溯云端版本失败',
      })
    } finally {
      setRestoringSha(null)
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
          ? {
              type: 'ok',
              text: isConnected
                ? `已成功从 ${file.name} 导入工作台数据，并已暂停云端自动同步（确认无误后再手动推送）`
                : `已成功从 ${file.name} 导入工作台数据`,
            }
          : { type: 'err', text: '文件格式无效，请选择本工作台导出的 JSON 备份文件' },
      )
    }
    reader.onerror = () => {
      setLocalFeedback({
        type: 'err',
        text: `读取文件「${file.name}」失败，请检查文件权限后重试`,
      })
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
              <div className="space-y-3">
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
                        onClick={() => void handleManualPull()}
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
                        onClick={() => void handleManualPush()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                      >
                        立即推送
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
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

                    <div className="flex items-center gap-3">
                      {onUpdateToken && (
                        <button
                          id="btn-toggle-rotate-token"
                          type="button"
                          onClick={() => {
                            setShowRotateToken((v) => !v)
                            setRotateTokenError(null)
                          }}
                          className="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          更换 Token
                        </button>
                      )}

                      <button
                        id="btn-disconnect-repo"
                        type="button"
                        onClick={() => {
                          manualActionSeqRef.current += 1
                          onDisconnect()
                          setTokenInput('')
                          setOwnerInput(DEFAULT_SYNC_OWNER)
                          setRepoInput(DEFAULT_SYNC_REPO)
                          setShowToken(false)
                          setShowGuide(true)
                          setShowRotateToken(false)
                          setRotateTokenInput('')
                          setRotateTokenError(null)
                          setManualAction(null)
                          setHistoryOpen(false)
                          setHistoryLoadedOnce(false)
                          setCommits([])
                          setPreviewBySha({})
                          setExpandedPreviewSha(null)
                          setConfirmRestoreSha(null)
                          setHistoryFeedback(null)
                          setSyncFeedback({ type: 'ok', text: '已断开私有仓库同步并清除本地 Token' })
                        }}
                        className="inline-flex items-center gap-1 text-xs text-rose-600 hover:underline dark:text-rose-400"
                      >
                        <CloudOff className="h-3.5 w-3.5" />
                        断开并清除 Token
                      </button>
                    </div>
                  </div>

                  {/* In-Place Token Rotation Form */}
                  {showRotateToken && onUpdateToken && (
                    <form
                      onSubmit={handleUpdateTokenSubmit}
                      className="space-y-2 border-t border-[var(--border-hairline)] pt-3"
                    >
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        Token 过期或轮换时可在此直接更新，无需断开当前仓库配置：
                      </div>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <div className="relative flex-1">
                          <input
                            id="input-rotate-github-token"
                            type={showRotateTokenText ? 'text' : 'password'}
                            value={rotateTokenInput}
                            onChange={(e) => {
                              setRotateTokenInput(e.target.value)
                              if (rotateTokenError) setRotateTokenError(null)
                            }}
                            placeholder="粘贴新的 github_pat_..."
                            autoComplete="off"
                            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] py-1.5 pr-8 pl-3 font-mono text-xs text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowRotateTokenText((v) => !v)}
                            className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            aria-label={showRotateTokenText ? '隐藏新 Token' : '显示新 Token'}
                          >
                            {showRotateTokenText ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            id="btn-submit-rotate-token"
                            type="submit"
                            disabled={updatingToken || syncState === 'syncing' || !rotateTokenInput.trim()}
                            title={
                              syncState === 'syncing'
                                ? '当前正在同步，请等待同步完成后再更换 Token'
                                : undefined
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                          >
                            {updatingToken || syncState === 'syncing' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            {updatingToken ? '验证中…' : syncState === 'syncing' ? '同步中…' : '验证并更新'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowRotateToken(false)
                              setRotateTokenInput('')
                              setRotateTokenError(null)
                            }}
                            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                      {rotateTokenError && (
                        <div
                          role="alert"
                          className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300"
                        >
                          {rotateTokenError}
                        </div>
                      )}
                    </form>
                  )}
                </div>

                {/* Cloud Version History & One-Click Rollback */}
                {onFetchCloudHistory && (
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                    <div className="flex items-center justify-between px-4 py-2.5">
                      <button
                        id="btn-toggle-cloud-history"
                        type="button"
                        onClick={handleToggleHistory}
                        className="flex flex-1 items-center gap-2 text-left text-xs font-medium text-[var(--text-primary)] hover:text-blue-600 dark:hover:text-blue-400"
                      >
                        <History className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        <span>云端版本历史与回溯</span>
                        {historyOpen ? (
                          <ChevronUp className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        )}
                      </button>

                      {historyOpen && (
                        <button
                          type="button"
                          disabled={historyLoading}
                          onClick={() => void loadCloudHistory()}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${historyLoading ? 'animate-spin' : ''}`}
                          />
                          刷新
                        </button>
                      )}
                    </div>

                    {historyOpen && (
                      <div className="space-y-2.5 border-t border-[var(--border-hairline)] p-3.5">
                        {historyFeedback && (
                          <div
                            role="alert"
                            className={`rounded-lg border px-3 py-2 text-xs ${
                              historyFeedback.type === 'ok'
                                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                            }`}
                          >
                            {historyFeedback.text}
                          </div>
                        )}

                        {historyLoading ? (
                          <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--text-muted)]">
                            <Loader2 className="h-4 w-4 animate-spin text-blue-500" />
                            正在读取私有仓库历史版本…
                          </div>
                        ) : historyError ? (
                          <div
                            role="alert"
                            className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
                          >
                            <span>{historyError}</span>
                            <button
                              type="button"
                              onClick={() => void loadCloudHistory()}
                              className="shrink-0 font-medium underline"
                            >
                              重试
                            </button>
                          </div>
                        ) : commits.length === 0 ? (
                          <div className="py-5 text-center text-xs text-[var(--text-muted)]">
                            云端仓库暂无历史提交记录。
                          </div>
                        ) : (
                          <ul className="max-h-64 space-y-2 overflow-y-auto pr-0.5">
                            {commits.map((commit) => {
                              const snapshot = previewBySha[commit.sha]
                              const isPreviewOpen =
                                expandedPreviewSha === commit.sha && Boolean(snapshot)
                              const isLoadingPreview = previewLoadingSha === commit.sha
                              const previewErr = previewErrorBySha[commit.sha]
                              const isConfirmingRestore = confirmRestoreSha === commit.sha
                              const isRestoringThis = restoringSha === commit.sha

                              return (
                                <li
                                  key={commit.sha}
                                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 p-2.5 text-xs"
                                >
                                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                    <div className="min-w-0 flex-1 space-y-0.5">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <code className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-600 ring-1 ring-[var(--border-hairline)] dark:text-blue-400">
                                          {commit.shortSha}
                                        </code>
                                        <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                                          {formatCommitDateTime(commit.date)}
                                        </span>
                                      </div>
                                      <div className="truncate text-xs text-[var(--text-primary)]">
                                        {commit.message || 'sync workbench data'}
                                      </div>
                                    </div>

                                    <div className="flex shrink-0 items-center gap-1.5">
                                      {onPreviewCloudCommit && (
                                        <button
                                          type="button"
                                          disabled={isLoadingPreview}
                                          onClick={() => void handleToggleCommitPreview(commit.sha)}
                                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                        >
                                          {isLoadingPreview ? (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                          ) : (
                                            <Eye className="h-3 w-3" />
                                          )}
                                          {isPreviewOpen ? '收起摘要' : '查看摘要'}
                                        </button>
                                      )}

                                      {onRestoreFromCloudCommit && !isConfirmingRestore && (
                                        <button
                                          type="button"
                                          disabled={Boolean(restoringSha)}
                                          onClick={() => setConfirmRestoreSha(commit.sha)}
                                          className="inline-flex items-center gap-1 rounded-md border border-blue-500/30 bg-blue-500/10 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-500/15 disabled:opacity-50 dark:text-blue-300"
                                        >
                                          <RotateCcw className="h-3 w-3" />
                                          回溯到此版本
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  {previewErr && (
                                    <div
                                      role="alert"
                                      className="mt-2 rounded-md border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300"
                                    >
                                      {previewErr}
                                    </div>
                                  )}

                                  {isPreviewOpen && snapshot && (
                                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-[11px]">
                                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--text-secondary)] tabular-nums">
                                        <span>待办：{snapshot.todos.length}</span>
                                        <span>周目标：{snapshot.weeklyGoals.length}</span>
                                        <span>随手记：{countNonEmptyNotes(snapshot)}</span>
                                        <span>附件：{snapshot.attachments.length}</span>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => downloadJsonBackup(snapshot)}
                                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                      >
                                        <Download className="h-3 w-3" />
                                        下载此版本 JSON
                                      </button>
                                    </div>
                                  )}

                                  {isConfirmingRestore && (
                                    <div
                                      role="alert"
                                      className="mt-2 space-y-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-200"
                                    >
                                      <div className="flex items-start gap-1.5">
                                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                        <span>
                                          回溯到 <code>{commit.shortSha}</code> 后将自动暂停云端自动同步，以便你核对无误后再手动推送；当前本地数据也会自动存入「撤销」记录，可随时一键恢复。
                                        </span>
                                      </div>
                                      <div className="flex items-center justify-end gap-1.5">
                                        <button
                                          type="button"
                                          disabled={isRestoringThis}
                                          onClick={() => setConfirmRestoreSha(null)}
                                          className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                        >
                                          取消
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isRestoringThis}
                                          onClick={() => void handleConfirmRestore(commit)}
                                          className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                                        >
                                          {isRestoringThis && (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                          )}
                                          {isRestoringThis ? '正在回溯…' : '确认回溯'}
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </li>
                              )
                            })}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                )}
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

            {effectiveSyncFeedback && !syncError && (
              <div
                role="alert"
                className={`rounded-lg border px-3 py-2 text-xs ${
                  effectiveSyncFeedback.type === 'ok'
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : effectiveSyncFeedback.type === 'info'
                      ? 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                }`}
              >
                {effectiveSyncFeedback.text}
              </div>
            )}
          </section>

          <hr className="border-[var(--border-hairline)]" />

          {/* Local Backup & Dataset Controls */}
          <section className="space-y-3">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">本地备份与数据操作</h3>
              <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                JSON 导出仅含结构化数据与附件元信息（不含未同步的本地实体文件）；导入 JSON 时会自动暂停云端自动同步，确认无误后再手动推送。
              </p>
              {isConnected && (
                <p className="text-[11px] text-[var(--text-muted)]">
                  提示：已连接云端仓库时，「加载演示示例数据」或「清空全部本地数据」同样会自动暂停云端自动同步，不会覆盖或删除云端私有仓库数据。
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

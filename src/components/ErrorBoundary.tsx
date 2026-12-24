import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { AlertTriangle, Download, RefreshCw, Trash2 } from 'lucide-react'

const LOCAL_DATA_KEY = 'workbench_data_v1'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  errorMessage: string
  confirmReset: boolean
  feedback: { kind: 'info' | 'error'; text: string } | null
}

function getLocalDateStamp(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    confirmReset: false,
    feedback: null,
  }

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    const message =
      error instanceof Error && error.message
        ? error.message
        : typeof error === 'string' && error.trim()
          ? error
          : '页面渲染时发生未知异常'

    return {
      hasError: true,
      errorMessage: message,
      confirmReset: false,
      feedback: null,
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack)
  }

  private handleExportRawBackup = (): void => {
    try {
      const raw = localStorage.getItem(LOCAL_DATA_KEY)
      if (!raw) {
        this.setState({
          feedback: {
            kind: 'info',
            text: `当前浏览器中未找到本地数据缓存（${LOCAL_DATA_KEY} 为空）。`,
          },
        })
        return
      }

      const blob = new Blob([raw], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `workbench-raw-backup-${getLocalDateStamp()}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)

      this.setState({
        feedback: {
          kind: 'info',
          text: '已导出本地原始 JSON 备份，请妥善保存后再进行清理或恢复。',
        },
      })
    } catch (err) {
      this.setState({
        feedback: {
          kind: 'error',
          text:
            err instanceof Error && err.message
              ? `导出本地原始备份失败：${err.message}`
              : '导出本地原始备份失败，当前浏览器可能禁止访问本地存储。',
        },
      })
    }
  }

  private handleReload = (): void => {
    window.location.reload()
  }

  private handleConfirmClearCache = (): void => {
    try {
      localStorage.removeItem(LOCAL_DATA_KEY)
    } catch {
      // Ignore storage access errors and still attempt reload
    }
    window.location.reload()
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children
    }

    const { errorMessage, confirmReset, feedback } = this.state

    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-page)] p-4 text-[var(--text-primary)]">
        <div
          role="alert"
          className="surface-card w-full max-w-lg rounded-2xl p-6 shadow-sm"
        >
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-base font-semibold text-[var(--text-primary)]">
                工作台页面遇到意外错误
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                渲染已安全中止以避免数据继续损坏。你可以先导出本地原始 JSON 备份，再尝试刷新或仅清理本机缓存。
              </p>
            </div>
          </div>

          <div className="surface-subtle mt-4 rounded-xl px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">错误信息</div>
            <p className="mt-1 break-words font-mono text-xs leading-relaxed text-[var(--text-primary)]">
              {errorMessage}
            </p>
          </div>

          {feedback && (
            <div
              role="status"
              className={`mt-3 rounded-xl border px-3.5 py-2 text-xs leading-relaxed ${
                feedback.kind === 'error'
                  ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                  : 'border-blue-500/25 bg-blue-500/10 text-blue-700 dark:text-blue-300'
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="mt-5 flex flex-col gap-2">
            <button
              type="button"
              onClick={this.handleExportRawBackup}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              <Download className="h-3.5 w-3.5" />
              导出本地原始 JSON 备份
            </button>

            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新重试
            </button>

            {!confirmReset ? (
              <button
                type="button"
                onClick={() => this.setState({ confirmReset: true })}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/5 px-3.5 py-2 text-xs font-medium text-red-600 transition-colors hover:bg-red-500/10 dark:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                清空损坏的本地缓存并重启
              </button>
            ) : (
              <div className="mt-1 rounded-xl border border-red-500/30 bg-red-500/5 p-3">
                <p className="text-xs leading-relaxed text-red-700 dark:text-red-300">
                  此操作仅移除当前浏览器的本地数据缓存（<code>{LOCAL_DATA_KEY}</code>），
                  <strong>不会删除 GitHub 私有仓库中的云端数据</strong>
                  ，也不会清除同步配置。若尚未备份，建议先点击上方导出。
                </p>
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => this.setState({ confirmReset: false })}
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={this.handleConfirmClearCache}
                    className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700"
                  >
                    确认清空并重启
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }
}

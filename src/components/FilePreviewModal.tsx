import React, { useEffect, useState } from 'react'
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react'
import type { AttachmentItem, ProjectTag } from '../types'
import { PROJECT_COLORS } from '../utils/colors'
import { CATEGORY_LABELS, formatFileSize, triggerBlobDownload } from '../utils/fileHelpers'
import { MarkdownView } from './MarkdownView'

interface FilePreviewModalProps {
  attachment: AttachmentItem | null
  project?: ProjectTag
  onClose: () => void
  resolveBlob: (attachment: AttachmentItem) => Promise<Blob>
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  attachment,
  project,
  onClose,
  resolveBlob,
}) => {
  const [loaded, setLoaded] = useState<{
    id: string
    blob: Blob | null
    objectUrl: string | null
    textContent: string | null
    error: string | null
  }>({ id: '', blob: null, objectUrl: null, textContent: null, error: null })
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [mdRender, setMdRender] = useState(true)
  const [zoomed, setZoomed] = useState(false)
  const [copiedText, setCopiedText] = useState(false)

  useEffect(() => {
    if (!attachment || attachment.kind === 'link') return

    let cancelled = false
    let createdUrl: string | null = null
    const targetId = attachment.id

    void resolveBlob(attachment)
      .then(async (loadedBlob) => {
        if (cancelled) return
        let url: string | null = null
        let text: string | null = null
        if (attachment.category === 'image' || attachment.category === 'pdf') {
          createdUrl = URL.createObjectURL(loadedBlob)
          url = createdUrl
        } else if (attachment.category === 'text') {
          text = await loadedBlob.text()
        }
        if (!cancelled) {
          setLoaded({ id: targetId, blob: loadedBlob, objectUrl: url, textContent: text, error: null })
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoaded({
            id: targetId,
            blob: null,
            objectUrl: null,
            textContent: null,
            error: err instanceof Error ? err.message : '加载文件内容失败',
          })
        }
      })

    return () => {
      cancelled = true
      if (createdUrl) URL.revokeObjectURL(createdUrl)
    }
  }, [attachment, resolveBlob])

  if (!attachment) return null

  const isCurrent = loaded.id === attachment.id
  const loading = attachment.kind === 'file' && !isCurrent
  const blob = isCurrent ? loaded.blob : null
  const objectUrl = isCurrent ? loaded.objectUrl : null
  const textContent = isCurrent ? loaded.textContent : null
  const error = downloadError || (isCurrent ? loaded.error : null)

  const isMarkdown =
    attachment.category === 'text' &&
    (attachment.name.toLowerCase().endsWith('.md') ||
      attachment.name.toLowerCase().endsWith('.markdown') ||
      attachment.mimeType.includes('markdown'))

  const handleDownload = async () => {
    setDownloadError(null)
    try {
      const targetBlob = blob || (await resolveBlob(attachment))
      triggerBlobDownload(targetBlob, attachment.name)
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : '下载失败')
    }
  }

  const handleCopyText = async () => {
    if (textContent === null) return
    try {
      await navigator.clipboard.writeText(textContent)
      setCopiedText(true)
      window.setTimeout(() => setCopiedText(false), 1800)
    } catch {
      // ignore
    }
  }

  const CategoryIcon =
    attachment.category === 'image'
      ? ImageIcon
      : attachment.category === 'pdf'
        ? FileText
        : attachment.category === 'office'
          ? FileSpreadsheet
          : attachment.category === 'text'
            ? FileCode2
            : attachment.category === 'archive'
              ? FileArchive
              : Link2

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        id="file-preview-modal"
        className="surface-card flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <CategoryIcon className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                {attachment.name}
              </h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
                <span>{CATEGORY_LABELS[attachment.category]}</span>
                {attachment.kind === 'file' && (
                  <>
                    <span>·</span>
                    <span>{formatFileSize(attachment.size)}</span>
                  </>
                )}
                <span>·</span>
                <span>{attachment.date}</span>
                {project && (
                  <span
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.2 text-[10px] ${PROJECT_COLORS[project.color].badge}`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[project.color].dot}`} />
                    {project.name}
                  </span>
                )}
                {attachment.kind === 'file' && (
                  <span className="inline-flex items-center gap-1 text-[10px]">
                    <Lock className="h-2.5 w-2.5" />
                    {attachment.syncStatus === 'synced' ? '私有仓库已同步' : '本地暂存'}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {attachment.category === 'image' && objectUrl && (
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {zoomed ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                {zoomed ? '适应窗口' : '放大原图'}
              </button>
            )}

            {isMarkdown && textContent !== null && (
              <div className="flex items-center rounded-lg bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setMdRender(true)}
                  className={`rounded-md px-2 py-1 ${
                    mdRender
                      ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  渲染
                </button>
                <button
                  type="button"
                  onClick={() => setMdRender(false)}
                  className={`rounded-md px-2 py-1 ${
                    !mdRender
                      ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  源码
                </button>
              </div>
            )}

            {attachment.category === 'text' && textContent !== null && (
              <button
                type="button"
                onClick={() => void handleCopyText()}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {copiedText ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedText ? '已复制' : '复制'}
              </button>
            )}

            {attachment.category === 'pdf' && objectUrl && (
              <a
                href={objectUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                新标签打开
              </a>
            )}

            {attachment.kind === 'file' ? (
              <button
                id="btn-preview-download"
                type="button"
                onClick={() => void handleDownload()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
              >
                <Download className="h-3.5 w-3.5" />
                下载
              </button>
            ) : (
              attachment.externalUrl && (
                <a
                  href={attachment.externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  打开外部链接
                </a>
              )
            )}

            <button
              id="btn-close-preview-modal"
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              aria-label="关闭预览"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Preview Body */}
        <div className="flex-1 overflow-auto bg-[var(--bg-page)] p-5">
          {loading ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="h-5 w-5 animate-spin text-blue-500" />
              正在通过鉴权通道加载文件…
            </div>
          ) : error ? (
            <div
              role="alert"
              className="mx-auto max-w-md rounded-xl border border-rose-500/25 bg-rose-500/10 p-5 text-center text-xs leading-relaxed text-rose-700 dark:text-rose-300"
            >
              {error}
            </div>
          ) : attachment.kind === 'link' ? (
            <div className="surface-card mx-auto max-w-lg space-y-3 rounded-xl p-6">
              <div className="text-xs font-medium text-[var(--text-muted)]">外部网盘 / 文档链接</div>
              <a
                href={attachment.externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="block break-all text-sm font-medium text-blue-600 underline decoration-blue-500/40 underline-offset-2 hover:decoration-blue-500 dark:text-blue-400"
              >
                {attachment.externalUrl}
              </a>
              {attachment.notes && (
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  {attachment.notes}
                </p>
              )}
            </div>
          ) : attachment.category === 'image' && objectUrl ? (
            <div className="flex min-h-[300px] items-center justify-center">
              <img
                src={objectUrl}
                alt={attachment.name}
                className={`rounded-lg border border-[var(--border-hairline)] shadow-sm transition-all ${
                  zoomed ? 'max-w-none' : 'max-h-[70vh] max-w-full object-contain'
                }`}
              />
            </div>
          ) : attachment.category === 'pdf' && objectUrl ? (
            <iframe
              src={objectUrl}
              title={attachment.name}
              className="h-[72vh] w-full rounded-xl border border-[var(--border-hairline)] bg-white"
            />
          ) : attachment.category === 'text' && textContent !== null ? (
            isMarkdown && mdRender ? (
              <div className="surface-card mx-auto max-w-3xl rounded-xl p-6">
                <MarkdownView content={textContent} />
              </div>
            ) : (
              <pre className="surface-card overflow-x-auto whitespace-pre-wrap rounded-xl p-5 font-mono text-xs leading-relaxed text-[var(--text-primary)]">
                {textContent}
              </pre>
            )
          ) : (
            <div className="surface-card mx-auto max-w-md space-y-4 rounded-xl p-6 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                <CategoryIcon className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  {attachment.name}
                </div>
                <p className="text-xs text-[var(--text-muted)]">
                  {CATEGORY_LABELS[attachment.category]} · {formatFileSize(attachment.size)} · 该格式不支持浏览器直接渲染，请点击下载后用本地软件打开。
                </p>
              </div>
              {attachment.repoPath && (
                <div className="rounded-lg bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-[11px] text-[var(--text-muted)]">
                  {attachment.repoPath}
                </div>
              )}
              <button
                type="button"
                onClick={() => void handleDownload()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                <Download className="h-3.5 w-3.5" />
                下载到本地打开
              </button>
            </div>
          )}
        </div>

        {attachment.notes && attachment.kind === 'file' && (
          <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] px-5 py-2.5 text-xs text-[var(--text-secondary)]">
            备注：{attachment.notes}
          </div>
        )}
      </div>
    </div>
  )
}

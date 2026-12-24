import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  File as FileIcon,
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
import {
  CATEGORY_LABELS,
  formatFileSize,
  isSafeHttpUrl,
  isValidPdfBlob,
  triggerBlobDownload,
} from '../utils/fileHelpers'
import { MarkdownView } from './MarkdownView'

const MAX_TEXT_PREVIEW_BYTES = 512 * 1024 // 512 KB cap to prevent UI freeze on large logs

const SAFE_RASTER_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/avif',
])

const RASTER_EXT_MIMES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

function resolveSafeRasterMime(blobType: string, attMime: string, attName: string): string | null {
  const normBlob = blobType.split(';')[0].trim().toLowerCase()
  if (normBlob && normBlob !== 'application/octet-stream') {
    return SAFE_RASTER_IMAGE_MIMES.has(normBlob) ? normBlob : null
  }
  const normAtt = attMime.split(';')[0].trim().toLowerCase()
  if (normAtt && normAtt !== 'application/octet-stream') {
    return SAFE_RASTER_IMAGE_MIMES.has(normAtt) ? normAtt : null
  }
  const dot = attName.lastIndexOf('.')
  const ext = dot >= 0 ? attName.slice(dot + 1).toLowerCase() : ''
  return RASTER_EXT_MIMES[ext] ?? null
}

function isSvgAttachment(attachment?: AttachmentItem | null): boolean {
  if (!attachment) return false
  return (
    attachment.mimeType.toLowerCase().includes('svg') ||
    attachment.name.toLowerCase().endsWith('.svg')
  )
}

function buildSandboxedSvgDoc(svgSource: string): string {
  // Rendered inside <iframe sandbox=""> (no allow-scripts, no allow-same-origin) + strict CSP
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;" />
    <style>
      html, body {
        margin: 0;
        padding: 16px;
        width: 100%;
        height: 100%;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        justify-content: center;
        background: transparent;
        overflow: auto;
      }
      svg {
        max-width: 100%;
        max-height: 100%;
        height: auto;
      }
    </style>
  </head>
  <body>${svgSource}</body>
</html>`
}

interface FilePreviewModalProps {
  attachment: AttachmentItem | null
  project?: ProjectTag
  attachments?: AttachmentItem[]
  onPreviewAttachment?: (attachment: AttachmentItem) => void
  onClose: () => void
  resolveBlob: (attachment: AttachmentItem) => Promise<Blob>
}

interface LoadedPreviewState {
  loadKey: string
  blob: Blob | null
  objectUrl: string | null
  textContent: string | null
  textTruncated: boolean
  svgSource: string | null
  svgTruncated: boolean
  pdfInvalid: boolean
  error: string | null
}

const EMPTY_LOADED: LoadedPreviewState = {
  loadKey: '',
  blob: null,
  objectUrl: null,
  textContent: null,
  textTruncated: false,
  svgSource: null,
  svgTruncated: false,
  pdfInvalid: false,
  error: null,
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  attachment,
  project,
  attachments = [],
  onPreviewAttachment,
  onClose,
  resolveBlob,
}) => {
  const [loaded, setLoaded] = useState<LoadedPreviewState>(EMPTY_LOADED)
  const [actionError, setActionError] = useState<string | null>(null)
  const [mdRender, setMdRender] = useState(true)
  const [svgViewMode, setSvgViewMode] = useState<'preview' | 'source'>('preview')
  const [zoomed, setZoomed] = useState(false)
  const [copiedText, setCopiedText] = useState(false)

  const copyTimerRef = useRef<number | null>(null)
  const attachmentRef = useRef(attachment)
  useEffect(() => {
    attachmentRef.current = attachment
  }, [attachment])

  const attId = attachment?.id ?? ''
  const attKind = attachment?.kind ?? ''
  const attCategory = attachment?.category ?? ''
  const attGitSha = attachment?.gitSha ?? ''
  const attRepoPath = attachment?.repoPath ?? ''
  const attMime = attachment?.mimeType ?? ''
  const attName = attachment?.name ?? ''
  const svgFlag = isSvgAttachment(attachment)
  const loadKey = attId ? `${attId}|${attKind}|${attCategory}|${attGitSha}|${attRepoPath}` : ''

  // Close on Escape
  useEffect(() => {
    if (!attId) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [attId, onClose])

  // Clean up clipboard feedback timeout on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  // Load file blob using stable content fields only (never reloads on notes/syncStatus edits)
  useEffect(() => {
    const current = attachmentRef.current
    if (!current || !attId || attKind === 'link') return

    let cancelled = false
    let createdUrl: string | null = null

    void resolveBlob(current)
      .then(async (loadedBlob) => {
        if (cancelled) return

        const isRuntimeSvg = svgFlag || loadedBlob.type.toLowerCase().includes('svg')

        if (attCategory === 'image' && isRuntimeSvg) {
          // Never create same-origin image/svg+xml blob URLs; read text for sandboxed iframe / source view
          const truncated = loadedBlob.size > MAX_TEXT_PREVIEW_BYTES
          const slice = truncated ? loadedBlob.slice(0, MAX_TEXT_PREVIEW_BYTES) : loadedBlob
          const srcText = await slice.text()
          if (!cancelled) {
            setLoaded({
              loadKey,
              blob: loadedBlob,
              objectUrl: null,
              textContent: null,
              textTruncated: false,
              svgSource: srcText,
              svgTruncated: truncated,
              pdfInvalid: false,
              error: null,
            })
          }
          return
        }

        if (attCategory === 'image') {
          const safeMime = resolveSafeRasterMime(loadedBlob.type, attMime, attName)
          if (!safeMime) {
            if (!cancelled) {
              setLoaded({
                loadKey,
                blob: loadedBlob,
                objectUrl: null,
                textContent: null,
                textTruncated: false,
                svgSource: null,
                svgTruncated: false,
                pdfInvalid: false,
                error: null,
              })
            }
            return
          }
          const safeImgBlob =
            loadedBlob.type === safeMime ? loadedBlob : new Blob([loadedBlob], { type: safeMime })
          createdUrl = URL.createObjectURL(safeImgBlob)
          if (!cancelled) {
            setLoaded({
              loadKey,
              blob: loadedBlob,
              objectUrl: createdUrl,
              textContent: null,
              textTruncated: false,
              svgSource: null,
              svgTruncated: false,
              pdfInvalid: false,
              error: null,
            })
          }
          return
        }

        if (attCategory === 'pdf') {
          const validPdf = await isValidPdfBlob(loadedBlob)
          if (cancelled) return
          if (!validPdf) {
            setLoaded({
              loadKey,
              blob: loadedBlob,
              objectUrl: null,
              textContent: null,
              textTruncated: false,
              svgSource: null,
              svgTruncated: false,
              pdfInvalid: true,
              error: null,
            })
            return
          }
          const pdfBlob = new Blob([loadedBlob], { type: 'application/pdf' })
          createdUrl = URL.createObjectURL(pdfBlob)
          if (!cancelled) {
            setLoaded({
              loadKey,
              blob: pdfBlob,
              objectUrl: createdUrl,
              textContent: null,
              textTruncated: false,
              svgSource: null,
              svgTruncated: false,
              pdfInvalid: false,
              error: null,
            })
          }
          return
        }

        if (attCategory === 'text') {
          const truncated = loadedBlob.size > MAX_TEXT_PREVIEW_BYTES
          const slice = truncated ? loadedBlob.slice(0, MAX_TEXT_PREVIEW_BYTES) : loadedBlob
          const text = await slice.text()
          if (!cancelled) {
            setLoaded({
              loadKey,
              blob: loadedBlob,
              objectUrl: null,
              textContent: text,
              textTruncated: truncated,
              svgSource: null,
              svgTruncated: false,
              pdfInvalid: false,
              error: null,
            })
          }
          return
        }

        if (!cancelled) {
          setLoaded({
            loadKey,
            blob: loadedBlob,
            objectUrl: null,
            textContent: null,
            textTruncated: false,
            svgSource: null,
            svgTruncated: false,
            pdfInvalid: false,
            error: null,
          })
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoaded({
            ...EMPTY_LOADED,
            loadKey,
            error: err instanceof Error ? err.message : '加载文件内容失败',
          })
        }
      })

    return () => {
      cancelled = true
      if (createdUrl) URL.revokeObjectURL(createdUrl)
    }
  }, [attId, attKind, attCategory, attGitSha, attRepoPath, attMime, attName, svgFlag, loadKey, resolveBlob])

  const svgSrcDoc = useMemo(() => {
    if (!loaded.svgSource || loaded.loadKey !== loadKey) return null
    return buildSandboxedSvgDoc(loaded.svgSource)
  }, [loaded.svgSource, loaded.loadKey, loadKey])

  if (!attachment) return null

  const isCurrent = loaded.loadKey === loadKey
  const loading = attachment.kind === 'file' && !isCurrent
  const blob = isCurrent ? loaded.blob : null
  const objectUrl = isCurrent ? loaded.objectUrl : null
  const textContent = isCurrent ? loaded.textContent : null
  const textTruncated = isCurrent ? loaded.textTruncated : false
  const svgSource = isCurrent ? loaded.svgSource : null
  const svgTruncated = isCurrent ? loaded.svgTruncated : false
  const pdfInvalid = isCurrent ? loaded.pdfInvalid : false
  const loadError = isCurrent ? loaded.error : null
  const safeExternalUrl =
    attachment.kind === 'link' && isSafeHttpUrl(attachment.externalUrl)
      ? attachment.externalUrl
      : null

  const isMarkdown =
    attachment.category === 'text' &&
    (attachment.name.toLowerCase().endsWith('.md') ||
      attachment.name.toLowerCase().endsWith('.markdown') ||
      attachment.mimeType.includes('markdown'))

  const handleDownload = async () => {
    setActionError(null)
    try {
      const targetBlob = blob || (await resolveBlob(attachment))
      triggerBlobDownload(targetBlob, attachment.name)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '下载失败')
    }
  }

  const handleOpenPdfInNewTab = () => {
    if (!blob || pdfInvalid) return
    setActionError(null)
    const pdfBlob = new Blob([blob], { type: 'application/pdf' })
    const tabUrl = URL.createObjectURL(pdfBlob)
    const a = document.createElement('a')
    a.href = tabUrl
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.setTimeout(() => URL.revokeObjectURL(tabUrl), 60_000)
  }

  const handleCopyText = async () => {
    const copyable = textContent ?? svgSource
    if (copyable === null) return
    setActionError(null)
    try {
      await navigator.clipboard.writeText(copyable)
      setCopiedText(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedText(false)
        copyTimerRef.current = null
      }, 1800)
    } catch {
      setActionError('复制到剪贴板失败（浏览器拒绝了剪贴板权限），请手动选中文本复制。')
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
              : attachment.category === 'link'
                ? Link2
                : FileIcon

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        id="file-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="file-preview-modal-title"
        className="surface-card flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <CategoryIcon className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <div className="min-w-0">
              <h2
                id="file-preview-modal-title"
                className="truncate text-sm font-semibold text-[var(--text-primary)]"
              >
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
                    {attachment.syncStatus === 'synced'
                      ? '私有仓库已同步'
                      : attachment.syncStatus === 'uploading'
                        ? '上传中'
                        : attachment.syncStatus === 'error'
                          ? '上传失败（本地暂存）'
                          : '本地暂存'}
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

            {svgSource !== null && (
              <div className="flex items-center rounded-lg bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSvgViewMode('preview')}
                  className={`rounded-md px-2 py-1 ${
                    svgViewMode === 'preview'
                      ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  沙箱预览
                </button>
                <button
                  type="button"
                  onClick={() => setSvgViewMode('source')}
                  className={`rounded-md px-2 py-1 ${
                    svgViewMode === 'source'
                      ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  源码
                </button>
              </div>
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

            {(textContent !== null || svgSource !== null) && (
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

            {attachment.category === 'pdf' && objectUrl && !pdfInvalid && (
              <button
                type="button"
                onClick={handleOpenPdfInNewTab}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                新标签打开
              </button>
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
              safeExternalUrl && (
                <a
                  href={safeExternalUrl}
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

        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-5 py-2 text-xs text-amber-700 dark:text-amber-300"
          >
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="关闭提示"
              className="rounded p-0.5 hover:bg-amber-500/15"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Preview Body */}
        <div className="flex-1 overflow-auto bg-[var(--bg-page)] p-5">
          {loading ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="h-5 w-5 animate-spin text-blue-500" />
              正在通过鉴权通道加载文件…
            </div>
          ) : loadError ? (
            <div
              role="alert"
              className="mx-auto max-w-md rounded-xl border border-rose-500/25 bg-rose-500/10 p-5 text-center text-xs leading-relaxed text-rose-700 dark:text-rose-300"
            >
              {loadError}
            </div>
          ) : attachment.kind === 'link' ? (
            <div className="surface-card mx-auto max-w-lg space-y-3 rounded-xl p-6">
              <div className="text-xs font-medium text-[var(--text-muted)]">外部网盘 / 文档链接</div>
              {safeExternalUrl ? (
                <a
                  href={safeExternalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block break-all text-sm font-medium text-blue-600 underline decoration-blue-500/40 underline-offset-2 hover:decoration-blue-500 dark:text-blue-400"
                >
                  {safeExternalUrl}
                </a>
              ) : (
                <div className="space-y-2">
                  <div
                    role="alert"
                    className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
                  >
                    该外部链接不是有效的 <code>http://</code> 或 <code>https://</code> 网址，出于安全原因已禁止直接跳转。
                  </div>
                  {attachment.externalUrl && (
                    <code className="block break-all rounded-lg bg-[var(--bg-subtle)] p-2.5 text-xs text-[var(--text-secondary)]">
                      {attachment.externalUrl}
                    </code>
                  )}
                </div>
              )}
              {attachment.notes && (
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  {attachment.notes}
                </p>
              )}
            </div>
          ) : svgSource !== null ? (
            <div className="space-y-3">
              {svgTruncated && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
                >
                  该 SVG 文件超过 512 KB（共 {formatFileSize(attachment.size)}），为保障性能仅截取前 512 KB 展示，请点击「下载」查看完整文件。
                </div>
              )}
              {svgViewMode === 'preview' && svgSrcDoc ? (
                <iframe
                  sandbox=""
                  srcDoc={svgSrcDoc}
                  title={attachment.name}
                  className="h-[68vh] w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
                />
              ) : (
                <pre className="surface-card overflow-x-auto whitespace-pre-wrap rounded-xl p-5 font-mono text-xs leading-relaxed text-[var(--text-primary)]">
                  {svgSource}
                </pre>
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
          ) : attachment.category === 'pdf' && pdfInvalid ? (
            <div className="surface-card mx-auto max-w-md space-y-4 rounded-xl p-6 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                <AlertTriangle className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  已阻止非标准 PDF 内嵌预览
                </div>
                <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                  文件「{attachment.name}」未通过 <code>%PDF-</code> 文件头校验，出于安全防护原因禁止在页面中直接渲染。如确认文件可信，请下载后在本地查看。
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleDownload()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                <Download className="h-3.5 w-3.5" />
                下载到本地
              </button>
            </div>
          ) : attachment.category === 'pdf' && objectUrl ? (
            <iframe
              src={objectUrl}
              title={attachment.name}
              className="h-[72vh] w-full rounded-xl border border-[var(--border-hairline)] bg-white"
            />
          ) : attachment.category === 'text' && textContent !== null ? (
            <div className="space-y-3">
              {textTruncated && (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
                >
                  文件较大（{formatFileSize(attachment.size)}），为避免卡顿仅展示前 512 KB 预览；完整内容请点击右上角「下载」查看。
                </div>
              )}
              {isMarkdown && mdRender ? (
                <div className="surface-card mx-auto max-w-3xl rounded-xl p-6">
                  <MarkdownView
                    content={textContent}
                    attachments={attachments}
                    resolveBlob={resolveBlob}
                    onPreviewAttachment={onPreviewAttachment}
                  />
                </div>
              ) : (
                <pre className="surface-card overflow-x-auto whitespace-pre-wrap rounded-xl p-5 font-mono text-xs leading-relaxed text-[var(--text-primary)]">
                  {textContent}
                </pre>
              )}
            </div>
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

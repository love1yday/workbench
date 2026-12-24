import React, { useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  File as FileIcon,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderPlus,
  Image as ImageIcon,
  Link2,
  Loader2,
  Paperclip,
  RefreshCw,
  Search,
  Upload,
  X,
} from 'lucide-react'
import type { AttachmentItem } from '../types'
import { formatFileSize, normalizeSafeHttpUrl } from '../utils/fileHelpers'

interface AttachmentSectionProps {
  label?: string
  attachedIds: string[]
  allAttachments: AttachmentItem[]
  onUploadFile: (file: File) => Promise<AttachmentItem>
  onAddExternalLink: (name: string, url: string) => AttachmentItem | null | void
  onLinkExisting: (attachmentId: string) => void
  onUnlink: (attachmentId: string) => void
  onPreview: (attachment: AttachmentItem) => void
  onRetryUpload?: (attachmentId: string) => Promise<{ ok: boolean; error?: string }>
}

function getCategoryIcon(category: AttachmentItem['category']) {
  switch (category) {
    case 'image':
      return ImageIcon
    case 'pdf':
      return FileText
    case 'office':
      return FileSpreadsheet
    case 'text':
      return FileCode2
    case 'archive':
      return FileArchive
    case 'link':
      return Link2
    default:
      return FileIcon
  }
}

export const AttachmentSection: React.FC<AttachmentSectionProps> = ({
  label = '附件与资料',
  attachedIds,
  allAttachments,
  onUploadFile,
  onAddExternalLink,
  onLinkExisting,
  onUnlink,
  onPreview,
  onRetryUpload,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadingRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [showLinkForm, setShowLinkForm] = useState(false)
  const [showLibraryPicker, setShowLibraryPicker] = useState(false)
  const [libraryQuery, setLibraryQuery] = useState('')
  const [linkName, setLinkName] = useState('')
  const [linkUrl, setLinkUrl] = useState('')
  const [retryingIds, setRetryingIds] = useState<Set<string>>(() => new Set())
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({})

  const attMap = useMemo(() => new Map(allAttachments.map((a) => [a.id, a])), [allAttachments])

  const attachedItems = useMemo(
    () =>
      attachedIds
        .map((id) => attMap.get(id))
        .filter((item): item is AttachmentItem => Boolean(item)),
    [attachedIds, attMap],
  )

  const erroredAttachedItems = useMemo(
    () => attachedItems.filter((item) => item.kind === 'file' && item.syncStatus === 'error'),
    [attachedItems],
  )

  const unlinkedItems = useMemo(() => {
    const set = new Set(attachedIds)
    return allAttachments.filter((a) => !set.has(a.id))
  }, [allAttachments, attachedIds])

  const filteredUnlinkedItems = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase()
    if (!q) return unlinkedItems
    return unlinkedItems.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.notes.toLowerCase().includes(q) ||
        item.date.includes(q) ||
        (item.externalUrl ? item.externalUrl.toLowerCase().includes(q) : false),
    )
  }, [unlinkedItems, libraryQuery])

  const handleFilesSelected = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return
    if (uploadingRef.current) {
      setError('当前正在处理上传，请稍候完成后再试。')
      return
    }
    uploadingRef.current = true
    setError(null)
    setUploading(true)
    const errors: string[] = []
    try {
      for (const file of Array.from(files)) {
        try {
          await onUploadFile(file)
        } catch (err) {
          errors.push(err instanceof Error ? err.message : `${file.name} 上传失败`)
        }
      }
      if (errors.length > 0) {
        setError(errors.join('；'))
      }
    } finally {
      uploadingRef.current = false
      setUploading(false)
    }
  }

  const handleRetryItem = async (attachmentId: string) => {
    if (!onRetryUpload || retryingIds.has(attachmentId)) return
    setRetryingIds((prev) => {
      const next = new Set(prev)
      next.add(attachmentId)
      return next
    })
    setRetryErrors((prev) => {
      if (!(attachmentId in prev)) return prev
      const next = { ...prev }
      delete next[attachmentId]
      return next
    })
    try {
      const res = await onRetryUpload(attachmentId)
      if (!res.ok) {
        setRetryErrors((prev) => ({
          ...prev,
          [attachmentId]: res.error || '重试上传失败，请稍后再试',
        }))
      }
    } catch (err) {
      setRetryErrors((prev) => ({
        ...prev,
        [attachmentId]: err instanceof Error ? err.message : '重试上传失败，请稍后再试',
      }))
    } finally {
      setRetryingIds((prev) => {
        const next = new Set(prev)
        next.delete(attachmentId)
        return next
      })
    }
  }

  const handleSubmitLink = (e: React.FormEvent) => {
    e.preventDefault()
    setLinkError(null)
    const cleanName = linkName.trim()
    const normalizedUrl = normalizeSafeHttpUrl(linkUrl)
    if (!cleanName) {
      setLinkError('请输入文件或文档标题')
      return
    }
    if (!normalizedUrl) {
      setLinkError('请输入有效的 http:// 或 https:// 网址（不支持 javascript:、file: 等非网页协议）')
      return
    }
    const added = onAddExternalLink(cleanName, normalizedUrl)
    if (added === null) {
      setLinkError('链接保存失败，请检查网址格式后重试')
      return
    }
    setLinkName('')
    setLinkUrl('')
    setLinkError(null)
    setShowLinkForm(false)
  }

  return (
    <div
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.stopPropagation()
        if (!uploadingRef.current) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragging(false)
        }
      }}
      onDrop={(e) => {
        setDragging(false)
        if (!e.dataTransfer.files?.length) return
        e.preventDefault()
        e.stopPropagation()
        void handleFilesSelected(e.dataTransfer.files)
      }}
      className={`space-y-2 rounded-lg transition-colors ${
        dragging
          ? 'bg-blue-500/[0.06] p-2 ring-1 ring-blue-500/60 ring-dashed'
          : ''
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
          <Paperclip className="h-3 w-3" />
          {label} {attachedItems.length > 0 ? `(${attachedItems.length})` : ''}
        </span>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            {uploading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Upload className="h-3 w-3" />
            )}
            上传文件
          </button>

          {unlinkedItems.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setShowLibraryPicker((v) => {
                  if (v) setLibraryQuery('')
                  return !v
                })
                setShowLinkForm(false)
                setLinkError(null)
              }}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <FolderPlus className="h-3 w-3" />
              从资料库关联
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setShowLinkForm((v) => !v)
              setShowLibraryPicker(false)
              setLibraryQuery('')
              setLinkError(null)
            }}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Link2 className="h-3 w-3" />
            外链
          </button>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void handleFilesSelected(e.target.files)
              e.target.value = ''
            }}
          />
        </div>
      </div>

      {dragging && (
        <div className="flex items-center justify-center gap-1.5 rounded-md border border-dashed border-blue-500/50 bg-blue-500/10 px-3 py-2 text-[11px] font-medium text-blue-700 dark:text-blue-300">
          <Upload className="h-3.5 w-3.5" />
          松开鼠标即可上传并关联到当前项
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => {
              setError(null)
              setShowLinkForm(true)
            }}
            className="shrink-0 font-medium underline"
          >
            改挂外链
          </button>
        </div>
      )}

      {showLinkForm && (
        <div className="space-y-1.5">
          <form
            onSubmit={handleSubmitLink}
            className="grid grid-cols-1 gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2 sm:grid-cols-12"
          >
            <input
              type="text"
              value={linkName}
              onChange={(e) => {
                setLinkName(e.target.value)
                if (linkError) setLinkError(null)
              }}
              placeholder="文件/文档标题"
              className="rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-2 py-1 text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none sm:col-span-5"
            />
            <input
              type="text"
              inputMode="url"
              value={linkUrl}
              onChange={(e) => {
                setLinkUrl(e.target.value)
                if (linkError) setLinkError(null)
              }}
              placeholder="https://... 或域名，如 drive.google.com/..."
              className="rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-2 py-1 text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none sm:col-span-5"
            />
            <button
              type="submit"
              disabled={!linkName.trim() || !linkUrl.trim()}
              className="rounded bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40 sm:col-span-2"
            >
              挂载
            </button>
          </form>
          {linkError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300"
            >
              {linkError}
            </div>
          )}
        </div>
      )}

      {showLibraryPicker && unlinkedItems.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-[var(--text-muted)]">
              点击资料库中的已有文件进行关联：
            </span>
            <button
              type="button"
              onClick={() => {
                setShowLibraryPicker(false)
                setLibraryQuery('')
              }}
              aria-label="关闭资料库选择器"
              className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>

          {unlinkedItems.length > 5 && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={libraryQuery}
                onChange={(e) => setLibraryQuery(e.target.value)}
                placeholder="筛选文件名或备注…"
                aria-label="搜索资料库已有文件"
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 py-1 pr-6 pl-7 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
              />
              {libraryQuery && (
                <button
                  type="button"
                  onClick={() => setLibraryQuery('')}
                  aria-label="清空搜索"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          <div className="max-h-36 space-y-0.5 overflow-y-auto">
            {filteredUnlinkedItems.length === 0 ? (
              <div className="px-2 py-2 text-center text-[11px] text-[var(--text-muted)]">
                未找到匹配的资料库文件
              </div>
            ) : (
              filteredUnlinkedItems.map((item) => {
                const PickerIcon = getCategoryIcon(item.category)
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onLinkExisting(item.id)
                      setShowLibraryPicker(false)
                      setLibraryQuery('')
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <PickerIcon className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      <span className="truncate">{item.name}</span>
                    </span>
                    <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                      {item.kind === 'link' ? '外链' : formatFileSize(item.size)}
                    </span>
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}

      {attachedItems.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap gap-1.5">
            {attachedItems.map((item) => {
              const Icon = getCategoryIcon(item.category)
              const isError = item.kind === 'file' && item.syncStatus === 'error'
              const isUploadingItem = item.kind === 'file' && item.syncStatus === 'uploading'
              const isRetrying = retryingIds.has(item.id)

              return (
                <div
                  key={item.id}
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border py-1 pr-1.5 pl-2 text-xs ${
                    isError
                      ? 'border-rose-500/35 bg-rose-500/[0.06]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onPreview(item)}
                    className="flex min-w-0 items-center gap-1.5 text-left hover:text-blue-600 dark:hover:text-blue-400"
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                    <span className="max-w-[180px] truncate font-medium">{item.name}</span>
                    {item.kind === 'file' && (
                      <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                        {formatFileSize(item.size)}
                      </span>
                    )}
                    {isUploadingItem && (
                      <Loader2
                        aria-label="上传中"
                        className="h-3 w-3 shrink-0 animate-spin text-blue-500"
                      />
                    )}
                    {item.kind === 'file' &&
                      item.syncStatus !== 'synced' &&
                      !isUploadingItem && (
                        <span
                          title={
                            isError
                              ? item.syncError || '上传失败'
                              : '仅存于当前浏览器，配置同步后自动上传至私有仓库'
                          }
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            isError ? 'bg-rose-500' : 'bg-amber-500'
                          }`}
                        />
                      )}
                  </button>

                  {isError && onRetryUpload && (
                    <button
                      type="button"
                      disabled={isRetrying}
                      onClick={() => void handleRetryItem(item.id)}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-rose-500/30 bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-300"
                    >
                      <RefreshCw className={`h-2.5 w-2.5 ${isRetrying ? 'animate-spin' : ''}`} />
                      {isRetrying ? '重试中' : '重试上传'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onUnlink(item.id)}
                    title="解除关联（文件保留在文件资料库中）"
                    aria-label={`解除附件 ${item.name} 关联`}
                    className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-rose-500"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )
            })}
          </div>

          {erroredAttachedItems.length > 0 && (
            <div className="space-y-1">
              {erroredAttachedItems.map((item) => {
                const isRetrying = retryingIds.has(item.id)
                const errorText = retryErrors[item.id] || item.syncError || '上传至私有仓库失败'
                return (
                  <div
                    key={`err-${item.id}`}
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300"
                  >
                    <span className="flex min-w-0 items-start gap-1.5">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">
                        「{item.name}」上传失败：{errorText}
                      </span>
                    </span>
                    {onRetryUpload && (
                      <button
                        type="button"
                        disabled={isRetrying}
                        onClick={() => void handleRetryItem(item.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-500/30 bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-300"
                      >
                        <RefreshCw className={`h-3 w-3 ${isRetrying ? 'animate-spin' : ''}`} />
                        {isRetrying ? '正在重试…' : '重试上传'}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

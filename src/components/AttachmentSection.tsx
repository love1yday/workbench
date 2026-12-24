import React, { useMemo, useRef, useState } from 'react'
import {
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderPlus,
  Image as ImageIcon,
  Link2,
  Loader2,
  Paperclip,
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
    default:
      return Link2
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
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadingRef = useRef(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [showLinkForm, setShowLinkForm] = useState(false)
  const [showLibraryPicker, setShowLibraryPicker] = useState(false)
  const [linkName, setLinkName] = useState('')
  const [linkUrl, setLinkUrl] = useState('')

  const attMap = useMemo(() => new Map(allAttachments.map((a) => [a.id, a])), [allAttachments])

  const attachedItems = useMemo(
    () =>
      attachedIds
        .map((id) => attMap.get(id))
        .filter((item): item is AttachmentItem => Boolean(item)),
    [attachedIds, attMap],
  )

  const unlinkedItems = useMemo(() => {
    const set = new Set(attachedIds)
    return allAttachments.filter((a) => !set.has(a.id))
  }, [allAttachments, attachedIds])

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0 || uploadingRef.current) return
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
    <div className="space-y-2">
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
                setShowLibraryPicker((v) => !v)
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
        <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2">
          <div className="text-[10px] text-[var(--text-muted)]">点击资料库中的已有文件进行关联：</div>
          {unlinkedItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onLinkExisting(item.id)
                setShowLibraryPicker(false)
              }}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="truncate">{item.name}</span>
              <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                {item.kind === 'link' ? '外链' : formatFileSize(item.size)}
              </span>
            </button>
          ))}
        </div>
      )}

      {attachedItems.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {attachedItems.map((item) => {
            const Icon = getCategoryIcon(item.category)
            return (
              <div
                key={item.id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-1 pr-1.5 pl-2 text-xs"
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
                  {item.kind === 'file' && item.syncStatus !== 'synced' && (
                    <span
                      title={
                        item.syncStatus === 'error'
                          ? item.syncError || '上传失败，可在文件资料库重试同步'
                          : '仅存于当前浏览器，配置同步后自动上传至私有仓库'
                      }
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        item.syncStatus === 'error' ? 'bg-rose-500' : 'bg-amber-500'
                      }`}
                    />
                  )}
                </button>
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
      )}
    </div>
  )
}

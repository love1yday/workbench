import React, { useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Cloud,
  Download,
  ExternalLink,
  Eye,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  HardDrive,
  Image as ImageIcon,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type { AttachmentCategory, AttachmentItem, SyncState, WorkbenchData } from '../types'
import { PROJECT_COLORS } from '../utils/colors'
import {
  CATEGORY_LABELS,
  formatFileSize,
  isSafeHttpUrl,
  normalizeSafeHttpUrl,
  triggerBlobDownload,
} from '../utils/fileHelpers'
import { getTodayStr } from '../utils/dates'

interface FilesViewProps {
  data: WorkbenchData
  today?: string
  isRepoConnected: boolean
  syncState?: SyncState
  syncError?: string | null
  onUploadFile: (
    file: File,
    opts?: { date?: string; projectId?: string; notes?: string },
  ) => Promise<AttachmentItem>
  onAddExternalLink: (input: {
    name: string
    url: string
    date?: string
    projectId?: string
    notes?: string
  }) => AttachmentItem | null
  onUpdateAttachment: (
    id: string,
    patch: Partial<Pick<AttachmentItem, 'name' | 'projectId' | 'notes' | 'externalUrl'>>,
  ) => void
  onDeleteAttachment: (id: string) => Promise<void>
  onPreviewAttachment: (attachment: AttachmentItem) => void
  onResolveBlob: (attachment: AttachmentItem) => Promise<Blob>
  onToggleCompressImages: (enabled: boolean) => void
  onSyncNow: () => Promise<void>
  onOpenSyncSettings: () => void
}

const CATEGORY_TABS: Array<{ id: 'all' | AttachmentCategory; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'image', label: '图片' },
  { id: 'pdf', label: 'PDF' },
  { id: 'office', label: '办公文档' },
  { id: 'text', label: '文本 / 代码' },
  { id: 'archive', label: '压缩包' },
  { id: 'link', label: '网盘外链' },
]

function getIcon(category: AttachmentCategory) {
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

export const FilesView: React.FC<FilesViewProps> = ({
  data,
  today: todayProp,
  isRepoConnected,
  syncState,
  syncError,
  onUploadFile,
  onAddExternalLink,
  onUpdateAttachment,
  onDeleteAttachment,
  onPreviewAttachment,
  onResolveBlob,
  onToggleCompressImages,
  onSyncNow,
  onOpenSyncSettings,
}) => {
  const today = todayProp || getTodayStr()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadingRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [uploadProjectId, setUploadProjectId] = useState('')

  const [showLinkForm, setShowLinkForm] = useState(false)
  const [linkName, setLinkName] = useState('')
  const [linkUrl, setLinkUrl] = useState('')
  const [linkNotes, setLinkNotes] = useState('')
  const [linkError, setLinkError] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<'all' | AttachmentCategory>('all')
  const [projectFilter, setProjectFilter] = useState('all')
  const [syncFilter, setSyncFilter] = useState<'all' | 'synced' | 'local_only'>('all')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(() => new Set())

  const projectMap = useMemo(
    () => new Map(data.projects.map((p) => [p.id, p])),
    [data.projects],
  )

  // Derive valid project selections so deleting projects never traps the filter or attaches dangling IDs
  const effectiveProjectFilter =
    projectFilter === 'all' || projectMap.has(projectFilter) ? projectFilter : 'all'
  const effectiveUploadProjectId =
    uploadProjectId && projectMap.has(uploadProjectId) ? uploadProjectId : ''

  // Compute reference counts across todos, goals, and notes
  const refCounts = useMemo(() => {
    const map = new Map<string, { todos: number; goals: number; notes: number }>()
    const bump = (id: string, field: 'todos' | 'goals' | 'notes') => {
      const cur = map.get(id) || { todos: 0, goals: 0, notes: 0 }
      cur[field]++
      map.set(id, cur)
    }
    for (const t of data.todos) {
      for (const aid of t.attachmentIds || []) bump(aid, 'todos')
    }
    for (const g of data.weeklyGoals) {
      for (const aid of g.attachmentIds || []) bump(aid, 'goals')
    }
    for (const note of Object.values(data.dailyNotes)) {
      for (const m of note.content.matchAll(/wb-file:\/\/([^)\s]+)/gi)) {
        bump(m[1], 'notes')
      }
    }
    for (const retro of Object.values(data.weeklyRetros)) {
      const joined = `${retro.highlights}\n${retro.blockers}\n${retro.nextWeekFocus}`
      for (const m of joined.matchAll(/wb-file:\/\/([^)\s]+)/gi)) {
        bump(m[1], 'notes')
      }
    }
    return map
  }, [data.todos, data.weeklyGoals, data.dailyNotes, data.weeklyRetros])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return data.attachments.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false
      if (effectiveProjectFilter !== 'all' && item.projectId !== effectiveProjectFilter) return false
      if (syncFilter === 'synced' && item.syncStatus !== 'synced') return false
      if (syncFilter === 'local_only' && item.syncStatus === 'synced') return false
      if (q) {
        const matchName = item.name.toLowerCase().includes(q)
        const matchNotes = item.notes.toLowerCase().includes(q)
        const matchDate = item.date.includes(q)
        if (!matchName && !matchNotes && !matchDate) return false
      }
      return true
    })
  }, [data.attachments, categoryFilter, effectiveProjectFilter, syncFilter, query])

  const totalBytes = useMemo(
    () => data.attachments.reduce((acc, a) => acc + (a.kind === 'file' ? a.size : 0), 0),
    [data.attachments],
  )
  const pendingCount = useMemo(
    () =>
      data.attachments.filter(
        (a) => a.kind === 'file' && (a.syncStatus === 'local_only' || a.syncStatus === 'error'),
      ).length,
    [data.attachments],
  )

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList)
    if (arr.length === 0) return
    if (uploadingRef.current) {
      setUploadError('当前正在处理上一批文件上传，请稍候完成后再试。')
      return
    }
    uploadingRef.current = true
    setUploadError(null)
    setUploading(true)
    const errors: string[] = []
    try {
      for (const file of arr) {
        try {
          await onUploadFile(file, {
            date: today,
            projectId: effectiveUploadProjectId || undefined,
          })
        } catch (err) {
          errors.push(err instanceof Error ? err.message : `${file.name} 上传失败`)
        }
      }
      if (errors.length > 0) {
        setUploadError(errors.join('；'))
      }
    } finally {
      uploadingRef.current = false
      setUploading(false)
    }
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    if (uploadingRef.current) {
      setUploadError('当前正在处理上一批文件上传，请稍候完成后再拖入。')
      return
    }
    if (e.dataTransfer.files?.length) {
      void handleUploadFiles(e.dataTransfer.files)
    }
  }

  const handleAddLink = (e: React.FormEvent) => {
    e.preventDefault()
    setLinkError(null)
    const cleanName = linkName.trim()
    const normalizedUrl = normalizeSafeHttpUrl(linkUrl)
    if (!cleanName) {
      setLinkError('请输入外链名称')
      return
    }
    if (!normalizedUrl) {
      setLinkError('请输入有效的 http:// 或 https:// 网址（不支持 javascript:、file: 等非网页协议）')
      return
    }
    const created = onAddExternalLink({
      name: cleanName,
      url: normalizedUrl,
      date: today,
      projectId: effectiveUploadProjectId || undefined,
      notes: linkNotes,
    })
    if (!created) {
      setLinkError('外链保存失败，请检查网址格式后重试')
      return
    }
    setLinkName('')
    setLinkUrl('')
    setLinkNotes('')
    setLinkError(null)
    setShowLinkForm(false)
  }

  const handleDownload = async (item: AttachmentItem) => {
    if (downloadingIds.has(item.id)) return
    setDownloadingIds((prev) => {
      const next = new Set(prev)
      next.add(item.id)
      return next
    })
    setDownloadError(null)
    try {
      const blob = await onResolveBlob(item)
      triggerBlobDownload(blob, item.name)
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : `下载「${item.name}」失败`)
    } finally {
      setDownloadingIds((prev) => {
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }

  const isSyncing = syncState === 'syncing'

  return (
    <div className="space-y-6">
      {/* Header */}
      <header className="flex flex-col gap-4 border-b border-[var(--border-hairline)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            文件资料库
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)] tabular-nums">
            <span>共 {data.attachments.length} 项资料</span>
            <span>·</span>
            <span>实体文件累计 {formatFileSize(totalBytes)}</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1">
              <Lock className="h-3 w-3" />
              {isRepoConnected ? '严格私密同步至私有仓库' : '本地 IndexedDB 暂存（配置同步后自动上传）'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-secondary)]">
            <input
              id="checkbox-compress-images"
              type="checkbox"
              checked={Boolean(data.compressImages)}
              onChange={(e) => onToggleCompressImages(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-blue-600"
            />
            上传大图轻量压缩
          </label>

          {pendingCount > 0 && (
            <button
              type="button"
              disabled={isRepoConnected && isSyncing}
              onClick={() => (isRepoConnected ? void onSyncNow() : onOpenSyncSettings())}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-500/15 disabled:opacity-60 dark:text-amber-300"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              {!isRepoConnected
                ? `${pendingCount} 个待同步 · 去配置`
                : isSyncing
                  ? '正在同步文件…'
                  : `同步 ${pendingCount} 个待传文件`}
            </button>
          )}
        </div>
      </header>

      {syncError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>同步异常：{syncError}</span>
          </span>
          <button
            type="button"
            onClick={onOpenSyncSettings}
            className="shrink-0 font-medium underline"
          >
            查看同步设置
          </button>
        </div>
      )}

      {/* Drag & Drop Upload Zone + External Link Option */}
      <section
        onDragOver={(e) => {
          e.preventDefault()
          if (!uploadingRef.current) setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragging(false)
          }
        }}
        onDrop={handleDrop}
        className={`surface-card rounded-xl p-5 transition-colors ${
          dragging ? 'border-blue-500 bg-blue-500/[0.05]' : ''
        }`}
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-blue-600 dark:text-blue-400">
              {uploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5" />}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                {uploading ? '正在处理并保存文件…' : '拖拽文件到此处，或点击上传工作资料'}
              </div>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                支持图片、PDF、Word/Excel/PPT、Markdown、代码与压缩包，单文件上限 20MB，按年月归档至私有仓库 <code>files/YYYY-MM/</code>。
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {data.projects.length > 0 && (
              <select
                aria-label="默认归属项目"
                value={effectiveUploadProjectId}
                onChange={(e) => setUploadProjectId(e.target.value)}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs text-[var(--text-secondary)]"
              >
                <option value="">归属项目：无</option>
                {data.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}

            <button
              id="btn-files-upload"
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              选择文件
            </button>

            <button
              id="btn-files-add-link"
              type="button"
              onClick={() => {
                setShowLinkForm((v) => !v)
                setLinkError(null)
              }}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Link2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              添加网盘外链
            </button>

            <input
              ref={fileInputRef}
              id="input-files-upload"
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleUploadFiles(e.target.files)
                e.target.value = ''
              }}
            />
          </div>
        </div>

        {uploadError && (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
          >
            <span>{uploadError}</span>
            <button
              type="button"
              onClick={() => {
                setUploadError(null)
                setShowLinkForm(true)
              }}
              className="shrink-0 font-medium underline"
            >
              添加外部网盘链接
            </button>
          </div>
        )}

        {showLinkForm && (
          <div className="mt-4 space-y-2 border-t border-[var(--border-hairline)] pt-4">
            <form
              onSubmit={handleAddLink}
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-12"
            >
              <input
                id="input-link-name"
                type="text"
                value={linkName}
                onChange={(e) => {
                  setLinkName(e.target.value)
                  if (linkError) setLinkError(null)
                }}
                placeholder="外链名称（例如：实验数据集压缩包 2.4GB）"
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none sm:col-span-4"
              />
              <input
                id="input-link-url"
                type="text"
                inputMode="url"
                value={linkUrl}
                onChange={(e) => {
                  setLinkUrl(e.target.value)
                  if (linkError) setLinkError(null)
                }}
                placeholder="https://... 或域名（如 drive.google.com/...）"
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none sm:col-span-4"
              />
              <input
                type="text"
                value={linkNotes}
                onChange={(e) => setLinkNotes(e.target.value)}
                placeholder="简短备注（可选）"
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none sm:col-span-2"
              />
              <button
                id="btn-submit-external-link"
                type="submit"
                disabled={!linkName.trim() || !linkUrl.trim()}
                className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40 sm:col-span-2"
              >
                保存外链
              </button>
            </form>
            {linkError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
              >
                {linkError}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Search & Filters */}
      <section className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategoryFilter(tab.id)}
              className={`rounded-lg px-2.5 py-1 text-xs transition-colors ${
                categoryFilter === tab.id
                  ? 'bg-[var(--text-primary)] font-medium text-[var(--bg-surface)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              id="input-search-files"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索文件名、备注或日期…"
              className="w-48 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-1.5 pr-3 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
            />
          </div>

          {data.projects.length > 0 && (
            <select
              aria-label="按项目筛选文件"
              value={effectiveProjectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)]"
            >
              <option value="all">全部项目</option>
              {data.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}

          <select
            aria-label="按同步状态筛选"
            value={syncFilter}
            onChange={(e) => setSyncFilter(e.target.value as 'all' | 'synced' | 'local_only')}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)]"
          >
            <option value="all">全部状态</option>
            <option value="synced">已同步 / 外链</option>
            <option value="local_only">待同步 / 异常</option>
          </select>
        </div>
      </section>

      {downloadError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300"
        >
          <span>{downloadError}</span>
          <button
            type="button"
            onClick={() => setDownloadError(null)}
            aria-label="关闭下载错误提示"
            className="rounded p-0.5 hover:bg-rose-500/15"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* File List */}
      <div className="surface-card overflow-hidden rounded-xl">
        <div className="border-b border-[var(--border-hairline)] px-4 py-3 text-xs font-semibold text-[var(--text-secondary)]">
          资料列表 ({filtered.length})
        </div>

        {filtered.length === 0 ? (
          <div className="px-4 py-12 text-center text-xs text-[var(--text-muted)]">
            {data.attachments.length === 0
              ? '资料库目前为空。你可以直接拖拽文件上传，或在每日待办/随手记中粘贴截图。'
              : '没有符合当前筛选条件的文件。'}
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {filtered.map((item) => {
              const Icon = getIcon(item.category)
              const proj = item.projectId ? projectMap.get(item.projectId) : undefined
              const refs = refCounts.get(item.id)
              const isItemUploading = item.kind === 'file' && item.syncStatus === 'uploading'
              const isItemDownloading = downloadingIds.has(item.id)
              const confirmingDelete = !isItemUploading && confirmDeleteId === item.id
              const safeExternalUrl =
                item.kind === 'link' && isSafeHttpUrl(item.externalUrl) ? item.externalUrl : null

              return (
                <li
                  key={item.id}
                  className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--bg-hover)]/50 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <button
                      type="button"
                      onClick={() => onPreviewAttachment(item)}
                      className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-blue-600 transition-colors hover:bg-blue-500/15 dark:text-blue-400"
                      aria-label={`预览 ${item.name}`}
                    >
                      <Icon className="h-4 w-4" />
                    </button>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onPreviewAttachment(item)}
                          className="truncate text-left text-sm font-medium text-[var(--text-primary)] hover:text-blue-600 dark:hover:text-blue-400"
                        >
                          {item.name}
                        </button>

                        {item.kind === 'file' ? (
                          item.syncStatus === 'synced' ? (
                            <span className="inline-flex items-center gap-1 rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                              <Cloud className="h-2.5 w-2.5" />
                              已同步
                            </span>
                          ) : item.syncStatus === 'uploading' ? (
                            <span className="inline-flex items-center gap-1 rounded border border-blue-500/25 bg-blue-500/10 px-1.5 py-0.5 text-[10px] text-blue-700 dark:text-blue-300">
                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              上传中
                            </span>
                          ) : item.syncStatus === 'error' ? (
                            <span
                              title={item.syncError || '上传失败'}
                              className="inline-flex items-center gap-1 rounded border border-rose-500/25 bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-700 dark:text-rose-300"
                            >
                              <AlertCircle className="h-2.5 w-2.5" />
                              上传失败
                            </span>
                          ) : (
                            <span
                              title={item.syncError || '保存在本机 IndexedDB，连接私有仓库后自动上传'}
                              className="inline-flex items-center gap-1 rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300"
                            >
                              <HardDrive className="h-2.5 w-2.5" />
                              待同步
                            </span>
                          )
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            <Link2 className="h-2.5 w-2.5" />
                            外部链接
                          </span>
                        )}
                      </div>

                      {item.kind === 'file' && item.syncStatus === 'error' && item.syncError && (
                        <div className="text-[11px] text-rose-600 dark:text-rose-400">
                          失败原因：{item.syncError}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--text-muted)] tabular-nums">
                        <span>{CATEGORY_LABELS[item.category]}</span>
                        {item.kind === 'file' && (
                          <>
                            <span>·</span>
                            <span>{formatFileSize(item.size)}</span>
                          </>
                        )}
                        <span>·</span>
                        <span>{item.date}</span>

                        {proj && (
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.2 text-[10px] ${PROJECT_COLORS[proj.color].badge}`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${PROJECT_COLORS[proj.color].dot}`}
                            />
                            {proj.name}
                          </span>
                        )}

                        {refs && (refs.todos > 0 || refs.goals > 0 || refs.notes > 0) && (
                          <span className="text-[var(--text-secondary)]">
                            · 引用：
                            {[
                              refs.todos > 0 ? `${refs.todos} 待办` : '',
                              refs.goals > 0 ? `${refs.goals} 目标` : '',
                              refs.notes > 0 ? `${refs.notes} 笔记` : '',
                            ]
                              .filter(Boolean)
                              .join(' / ')}
                          </span>
                        )}
                      </div>

                      {/* Inline Editable Notes & Project */}
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <input
                          type="text"
                          value={item.notes}
                          onChange={(e) => onUpdateAttachment(item.id, { notes: e.target.value })}
                          placeholder="添加简短备注方便日后检索…"
                          className="w-full max-w-sm rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs text-[var(--text-secondary)] placeholder:text-[var(--text-muted)]/70 hover:border-[var(--border-hairline)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
                        />
                        {data.projects.length > 0 && (
                          <select
                            aria-label="修改文件所属项目"
                            value={item.projectId && projectMap.has(item.projectId) ? item.projectId : ''}
                            onChange={(e) =>
                              onUpdateAttachment(item.id, { projectId: e.target.value || undefined })
                            }
                            className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                          >
                            <option value="">无项目</option>
                            {data.projects.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Row Actions */}
                  <div className="flex shrink-0 items-center gap-1.5 pl-12 sm:pl-0">
                    <button
                      type="button"
                      onClick={() => onPreviewAttachment(item)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      预览
                    </button>

                    {item.kind === 'file' ? (
                      <button
                        type="button"
                        disabled={isItemDownloading}
                        onClick={() => void handleDownload(item)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        {isItemDownloading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        下载
                      </button>
                    ) : safeExternalUrl ? (
                      <a
                        href={safeExternalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        打开
                      </a>
                    ) : (
                      <span
                        title="外部链接协议不合法，已禁止跳转"
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-700 dark:text-amber-300"
                      >
                        链接无效
                      </span>
                    )}

                    {!confirmingDelete ? (
                      <button
                        type="button"
                        disabled={isItemUploading}
                        onClick={() => setConfirmDeleteId(item.id)}
                        title={isItemUploading ? '文件正在上传，请完成后再删除' : '彻底删除文件'}
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-40 dark:hover:text-rose-400"
                        aria-label={`删除文件 ${item.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(null)
                            void onDeleteAttachment(item.id)
                          }}
                          className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-rose-700"
                        >
                          彻底删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-[var(--border-hairline)] px-2 py-1.5 text-[11px] text-[var(--text-secondary)]"
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}

import React, { useEffect, useRef, useState } from 'react'
import { Image as ImageIcon, Paperclip } from 'lucide-react'
import type { AttachmentItem } from '../types'
import { isSafeHttpUrl } from '../utils/fileHelpers'

interface MarkdownViewProps {
  content: string
  emptyText?: string
  className?: string
  attachments?: AttachmentItem[]
  resolveBlob?: (attachment: AttachmentItem) => Promise<Blob>
  onPreviewAttachment?: (attachment: AttachmentItem) => void
}

interface PrivateImageProps {
  attachment?: AttachmentItem
  alt: string
  resolveBlob?: (attachment: AttachmentItem) => Promise<Blob>
  onPreviewAttachment?: (attachment: AttachmentItem) => void
}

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

function isSvgAttachment(attachment?: AttachmentItem): boolean {
  if (!attachment) return false
  return (
    attachment.mimeType.toLowerCase().includes('svg') ||
    attachment.name.toLowerCase().endsWith('.svg')
  )
}

function unescapeMdLabel(raw: string): string {
  return raw.replace(/\\([[\]\\])/g, '$1')
}

const PrivateMarkdownImage: React.FC<PrivateImageProps> = ({
  attachment,
  alt,
  resolveBlob,
  onPreviewAttachment,
}) => {
  const [reloadNonce, setReloadNonce] = useState(0)
  const [result, setResult] = useState<{
    key: string
    src: string | null
    status: 'loaded' | 'svg' | 'unsupported' | 'failed'
  }>({
    key: '',
    src: null,
    status: 'loaded',
  })

  const attachmentRef = useRef(attachment)
  useEffect(() => {
    attachmentRef.current = attachment
  }, [attachment])

  const attId = attachment?.id ?? ''
  const attKind = attachment?.kind ?? ''
  const attMime = attachment?.mimeType ?? ''
  const attName = attachment?.name ?? ''
  const attGitSha = attachment?.gitSha ?? ''
  const attRepoPath = attachment?.repoPath ?? ''
  const svg = isSvgAttachment(attachment)
  const loadKey = attId ? `${attId}|${attGitSha}|${attRepoPath}|${reloadNonce}` : ''

  useEffect(() => {
    const current = attachmentRef.current
    if (!current || !attId || attKind !== 'file' || svg || !resolveBlob) return
    let cancelled = false
    let url: string | null = null

    void resolveBlob(current)
      .then((blob) => {
        if (cancelled) return
        // Double-check runtime blob MIME to prevent same-origin SVG or non-raster blob URL exposure
        if (blob.type.toLowerCase().includes('svg')) {
          setResult({ key: loadKey, src: null, status: 'svg' })
          return
        }
        const safeMime = resolveSafeRasterMime(blob.type, attMime, attName)
        if (!safeMime) {
          setResult({ key: loadKey, src: null, status: 'unsupported' })
          return
        }
        const safeBlob = blob.type === safeMime ? blob : new Blob([blob], { type: safeMime })
        url = URL.createObjectURL(safeBlob)
        setResult({ key: loadKey, src: url, status: 'loaded' })
      })
      .catch(() => {
        if (!cancelled) setResult({ key: loadKey, src: null, status: 'failed' })
      })

    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [attId, attKind, attMime, attName, attGitSha, attRepoPath, svg, loadKey, resolveBlob])

  const matched = Boolean(loadKey && result.key === loadKey)
  const src = matched ? result.src : null
  const runtimeSvg = matched && result.status === 'svg'
  const unsupported = matched && result.status === 'unsupported'
  const failed = matched && result.status === 'failed'

  if (!attachment) {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-2 py-0.5 text-xs text-[var(--text-muted)]">
        [图片已删除：{alt || '附件'}]
      </span>
    )
  }

  // Never expose same-origin image/svg+xml or non-raster blob URLs inside <img>
  if (svg || runtimeSvg || unsupported || !resolveBlob) {
    return (
      <button
        type="button"
        onClick={() => onPreviewAttachment?.(attachment)}
        className="my-1 inline-flex items-center gap-1.5 rounded-lg border border-blue-500/25 bg-blue-500/10 px-2.5 py-1 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-500/20 dark:text-blue-300"
      >
        <ImageIcon className="h-3.5 w-3.5 shrink-0" />
        <span>
          {svg || runtimeSvg
            ? `SVG 矢量图：${attachment.name}（点击安全预览）`
            : unsupported
              ? `不支持内嵌的图片格式：${attachment.name}（点击查看/下载）`
              : `图片附件：${attachment.name}`}
        </span>
      </button>
    )
  }

  if (failed) {
    return (
      <button
        type="button"
        onClick={() => setReloadNonce((n) => n + 1)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
      >
        <Paperclip className="h-3.5 w-3.5" />
        无法加载私密图片：{attachment.name}（点击重试）
      </button>
    )
  }

  if (!src) {
    return (
      <span className="inline-block rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-muted)]">
        加载图片 {attachment.name}…
      </span>
    )
  }

  return (
    <button
      type="button"
      onClick={() => onPreviewAttachment?.(attachment)}
      className="my-1.5 block overflow-hidden rounded-lg border border-[var(--border-hairline)] transition-opacity hover:opacity-95"
      title={`点击放大预览：${attachment.name}`}
    >
      <img src={src} alt={alt || attachment.name} className="max-h-64 max-w-full object-contain" />
    </button>
  )
}

interface InlineContext {
  attachmentMap: Map<string, AttachmentItem>
  resolveBlob?: (attachment: AttachmentItem) => Promise<Blob>
  onPreviewAttachment?: (attachment: AttachmentItem) => void
}

// Deterministic non-overlapping label subpattern supporting single-level nested [...] and escaped \]
const WB_IMG_RE = /^!\[((?:[^[\]\\]|\\.|\[[^[\]]*\])*)\]\(wb-file:\/\/([^)\s]+)\)$/i
const WB_LINK_RE = /^\[((?:[^[\]\\]|\\.|\[[^[\]]*\])+)\]\(wb-file:\/\/([^)\s]+)\)$/i
const EXT_LINK_RE = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/i

function renderInline(text: string, ctx: InlineContext): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const pattern =
    /(!\[(?:[^[\]\\]|\\.|\[[^[\]]*\])*\]\(wb-file:\/\/[^)\s]+\)|\[(?:[^[\]\\]|\\.|\[[^[\]]*\])+\]\(wb-file:\/\/[^)\s]+\)|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/gi
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    const imgMatch = token.startsWith('![') ? token.match(WB_IMG_RE) : null
    const wbLinkMatch = !imgMatch && token.startsWith('[') ? token.match(WB_LINK_RE) : null

    if (imgMatch) {
      const alt = unescapeMdLabel(imgMatch[1])
      const attId = imgMatch[2]
      nodes.push(
        <PrivateMarkdownImage
          key={key++}
          attachment={ctx.attachmentMap.get(attId)}
          alt={alt}
          resolveBlob={ctx.resolveBlob}
          onPreviewAttachment={ctx.onPreviewAttachment}
        />,
      )
    } else if (wbLinkMatch) {
      const label = unescapeMdLabel(wbLinkMatch[1])
      const attId = wbLinkMatch[2]
      const att = ctx.attachmentMap.get(attId)
      nodes.push(
        <button
          key={key++}
          type="button"
          disabled={!att}
          onClick={() => att && ctx.onPreviewAttachment?.(att)}
          className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-blue-500/25 bg-blue-500/10 px-1.5 py-0.5 align-baseline text-xs font-medium text-blue-700 transition-colors hover:bg-blue-500/20 disabled:opacity-50 dark:text-blue-300"
        >
          <Paperclip className="h-3 w-3 shrink-0" />
          <span>{att ? att.name : label}</span>
        </button>,
      )
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[var(--text-primary)]">
          {token.slice(2, -2)}
        </strong>,
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      )
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded bg-zinc-500/10 px-1.5 py-0.5 font-mono text-[0.85em] text-[var(--text-primary)]"
        >
          {token.slice(1, -1)}
        </code>,
      )
    } else if (token.startsWith('[')) {
      const extMatch = token.match(EXT_LINK_RE)
      if (extMatch && isSafeHttpUrl(extMatch[2])) {
        nodes.push(
          <a
            key={key++}
            href={extMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-600 underline decoration-blue-500/40 underline-offset-2 hover:decoration-blue-500 dark:text-blue-400"
          >
            {extMatch[1]}
          </a>,
        )
      } else {
        nodes.push(token)
      }
    }
    lastIndex = pattern.lastIndex
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

/**
 * Lightweight, XSS-safe Markdown renderer with support for private wb-file:// inline images & attachments.
 */
export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  emptyText = '暂无记录',
  className = '',
  attachments = [],
  resolveBlob,
  onPreviewAttachment,
}) => {
  const trimmed = content.trim()
  if (!trimmed) {
    return <p className={`text-sm text-[var(--text-muted)] ${className}`}>{emptyText}</p>
  }

  const ctx: InlineContext = {
    attachmentMap: new Map(attachments.map((a) => [a.id, a])),
    resolveBlob,
    onPreviewAttachment,
  }

  const lines = trimmed.split(/\r?\n/)
  const elements: React.ReactNode[] = []
  let i = 0
  let key = 0

  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) {
      i++
      continue
    }

    if (line.trim().startsWith('```')) {
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      i++
      elements.push(
        <pre
          key={key++}
          className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3 font-mono text-xs leading-relaxed text-[var(--text-primary)]"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      )
      continue
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      const text = headingMatch[2]
      if (level === 1) {
        elements.push(
          <h3 key={key++} className="pt-1 text-base font-semibold text-[var(--text-primary)]">
            {renderInline(text, ctx)}
          </h3>,
        )
      } else if (level === 2) {
        elements.push(
          <h4 key={key++} className="pt-1 text-sm font-semibold text-[var(--text-primary)]">
            {renderInline(text, ctx)}
          </h4>,
        )
      } else if (level === 3) {
        elements.push(
          <h5 key={key++} className="pt-0.5 text-[13px] font-semibold text-[var(--text-secondary)]">
            {renderInline(text, ctx)}
          </h5>,
        )
      } else {
        elements.push(
          <h6 key={key++} className="mt-2 mb-1 text-[12px] font-semibold text-[var(--text-primary)]">
            {renderInline(text, ctx)}
          </h6>,
        )
      }
      i++
      continue
    }

    if (line.trim().startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      elements.push(
        <blockquote
          key={key++}
          className="border-l-2 border-[var(--border-strong)] pl-3 text-[13px] leading-relaxed text-[var(--text-secondary)]"
        >
          {quoteLines.map((ql, idx) => (
            <p key={idx} className="break-words">{renderInline(ql, ctx)}</p>
          ))}
        </blockquote>,
      )
      continue
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: Array<{ text: string; checked?: boolean }> = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const raw = lines[i].replace(/^\s*[-*]\s+/, '')
        const cbMatch = raw.match(/^\[( |x|X)\]\s+(.*)$/)
        if (cbMatch) {
          items.push({ text: cbMatch[2], checked: cbMatch[1].toLowerCase() === 'x' })
        } else {
          items.push({ text: raw })
        }
        i++
      }
      elements.push(
        <ul key={key++} className="space-y-1 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
          {items.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2">
              {item.checked !== undefined ? (
                <span
                  className={`mt-1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[10px] ${
                    item.checked
                      ? 'border-emerald-500 bg-emerald-500 text-white'
                      : 'border-[var(--border-strong)]'
                  }`}
                >
                  {item.checked ? '✓' : ''}
                </span>
              ) : (
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400 dark:bg-zinc-500" />
              )}
              <span
                className={`min-w-0 break-words ${item.checked ? 'line-through opacity-65' : ''}`}
              >
                {renderInline(item.text, ctx)}
              </span>
            </li>
          ))}
        </ul>,
      )
      continue
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i++
      }
      elements.push(
        <ol
          key={key++}
          className="list-decimal space-y-1 pl-5 text-[13.5px] leading-relaxed text-[var(--text-secondary)]"
        >
          {items.map((item, idx) => (
            <li key={idx} className="break-words">
              {renderInline(item, ctx)}
            </li>
          ))}
        </ol>,
      )
      continue
    }

    const paraLines: string[] = [line]
    i++
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s+|```|\s*>\s?|\s*[-*]\s+|\s*\d+\.\s+)/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    elements.push(
      <div
        key={key++}
        className="text-[13.5px] leading-relaxed break-words text-[var(--text-secondary)]"
      >
        {renderInline(paraLines.join(' '), ctx)}
      </div>,
    )
  }

  return <div className={`space-y-2.5 ${className}`}>{elements}</div>
}

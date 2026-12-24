import type { AttachmentCategory } from '../types'

export const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024 // 20 MB

const OFFICE_EXTS = new Set([
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'csv',
  'pages',
  'numbers',
  'key',
])

const TEXT_EXTS = new Set([
  'md',
  'markdown',
  'txt',
  'json',
  'yml',
  'yaml',
  'xml',
  'html',
  'css',
  'js',
  'jsx',
  'ts',
  'tsx',
  'py',
  'go',
  'rs',
  'java',
  'c',
  'cpp',
  'h',
  'sh',
  'sql',
  'log',
  'toml',
  'ini',
  'env',
])

const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2'])

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'])

export function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.')
  if (idx === -1 || idx === filename.length - 1) return ''
  return filename.slice(idx + 1).toLowerCase()
}

export function classifyFile(name: string, mimeType: string): AttachmentCategory {
  const mime = (mimeType || '').toLowerCase()
  const ext = getExtension(name)

  if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image'
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (
    OFFICE_EXTS.has(ext) ||
    mime.includes('officedocument') ||
    mime.includes('msword') ||
    mime.includes('ms-excel') ||
    mime.includes('ms-powerpoint')
  ) {
    return 'office'
  }
  if (mime.startsWith('text/') || mime === 'application/json' || TEXT_EXTS.has(ext)) return 'text'
  if (ARCHIVE_EXTS.has(ext) || mime.includes('zip') || mime.includes('tar') || mime.includes('gzip')) {
    return 'archive'
  }
  return 'other'
}

export function inferMimeType(name: string, providedMime?: string): string {
  if (providedMime && providedMime !== 'application/octet-stream') return providedMime
  const ext = getExtension(name)
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    pdf: 'application/pdf',
    md: 'text/markdown',
    txt: 'text/plain',
    json: 'application/json',
    csv: 'text/csv',
    html: 'text/html',
    css: 'text/css',
    js: 'text/javascript',
    ts: 'text/plain',
    py: 'text/plain',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    zip: 'application/zip',
  }
  return map[ext] || providedMime || 'application/octet-stream'
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function stripControlChars(str: string): string {
  let out = ''
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code > 0x1f && code !== 0x7f) {
      out += str[i]
    }
  }
  return out
}

export function isSafeHttpUrl(url?: string): boolean {
  if (!url || typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed || hasControlChars(trimmed)) return false
  if (!/^https?:\/\//i.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
  } catch {
    return false
  }
}

export function normalizeSafeHttpUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || hasControlChars(trimmed)) return null

  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  let candidate: string
  if (hasScheme) {
    if (!/^https?:\/\//i.test(trimmed)) return null
    candidate = trimmed
  } else if (trimmed.startsWith('//')) {
    candidate = `https:${trimmed}`
  } else {
    candidate = `https://${trimmed}`
  }

  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    return parsed.toString()
  } catch {
    return null
  }
}

export async function isValidPdfBlob(blob: Blob): Promise<boolean> {
  if (!blob || blob.size < 5) return false
  try {
    const buf = await blob.slice(0, 5).arrayBuffer()
    const bytes = new Uint8Array(buf)
    return (
      bytes.length === 5 &&
      bytes[0] === 0x25 && // %
      bytes[1] === 0x50 && // P
      bytes[2] === 0x44 && // D
      bytes[3] === 0x46 && // F
      bytes[4] === 0x2d // -
    )
  } catch {
    return false
  }
}

export function isSafeRepoPath(path?: string): boolean {
  if (!path || typeof path !== 'string') return false
  if (path.includes('..') || path.includes('\\') || hasControlChars(path)) return false
  return /^files\/\d{4}-\d{2}\/[^/]+$/.test(path)
}

export function sanitizeFilename(rawName: string): string {
  const cleaned = stripControlChars(rawName)
    .trim()
    .replace(/[/\\:*?"<>|#%]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, '-')
    .replace(/^\.+/, '')
  return cleaned.slice(0, 120) || 'untitled'
}

export function buildRepoFilePath(dateStr: string, id: string, filename: string): string {
  const rawYm = typeof dateStr === 'string' ? dateStr.slice(0, 7) : ''
  const now = new Date()
  const fallbackYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const ym = /^\d{4}-\d{2}$/.test(rawYm) ? rawYm : fallbackYm
  const shortId =
    id
      .replace(/^att_/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(-8) || 'file'
  return `files/${ym}/${shortId}-${sanitizeFilename(filename)}`
}

export function blobToBase64(blob: Blob): Promise<string> {
  if (blob.size === 0) return Promise.resolve('')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : '')
    }
    reader.onerror = () => reject(new Error('读取文件内容失败'))
    reader.readAsDataURL(blob)
  })
}

export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export function base64ToUtf8(base64: string): string {
  const clean = base64.replace(/\s+/g, '')
  const binary = atob(clean)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder('utf-8').decode(bytes)
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const clean = base64.replace(/\s+/g, '')
  const binary = atob(clean)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' })
}

/**
 * Optionally compresses large raster images (PNG/JPEG/BMP) to max 1920px edge
 * when user enables the lightweight compression toggle. Defaults to original quality.
 * Skips SVG, GIF, WebP, and AVIF to preserve vector/animation/transparency fidelity.
 */
export async function maybeCompressImage(
  file: File,
  enabled: boolean,
): Promise<{ blob: Blob; mimeType: string; name: string; compressed: boolean }> {
  const mime = inferMimeType(file.name, file.type)
  if (
    !enabled ||
    !mime.startsWith('image/') ||
    mime === 'image/svg+xml' ||
    mime === 'image/gif' ||
    mime === 'image/webp' ||
    mime === 'image/avif' ||
    file.size < 250 * 1024
  ) {
    return { blob: file, mimeType: mime, name: file.name, compressed: false }
  }

  let objectUrl: string | null = null
  try {
    objectUrl = URL.createObjectURL(file)
    const srcUrl = objectUrl
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('decode failed'))
      el.src = srcUrl
    })

    const maxEdge = 1920
    let width = img.naturalWidth || img.width
    let height = img.naturalHeight || img.height
    if (!width || !height) {
      return { blob: file, mimeType: mime, name: file.name, compressed: false }
    }
    if (width > maxEdge || height > maxEdge) {
      const ratio = Math.min(maxEdge / width, maxEdge / height)
      width = Math.max(1, Math.round(width * ratio))
      height = Math.max(1, Math.round(height * ratio))
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return { blob: file, mimeType: mime, name: file.name, compressed: false }

    const targetMime = mime === 'image/png' ? 'image/webp' : 'image/jpeg'
    if (targetMime === 'image/jpeg') {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
    }
    ctx.drawImage(img, 0, 0, width, height)

    const compressedBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), targetMime, 0.82),
    )

    if (!compressedBlob || compressedBlob.size >= file.size * 0.92) {
      return { blob: file, mimeType: mime, name: file.name, compressed: false }
    }

    const actualMime = compressedBlob.type || targetMime
    const extByMime: Record<string, string> = {
      'image/webp': 'webp',
      'image/jpeg': 'jpg',
      'image/png': 'png',
    }
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image'
    const newExt = extByMime[actualMime] || getExtension(file.name) || 'bin'
    return {
      blob: compressedBlob,
      mimeType: actualMime,
      name: `${baseName}.${newExt}`,
      compressed: true,
    }
  } catch {
    return { blob: file, mimeType: mime, name: file.name, compressed: false }
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl)
    }
  }
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const CATEGORY_LABELS: Record<AttachmentCategory, string> = {
  image: '图片',
  pdf: 'PDF',
  office: '办公文档',
  text: '文本 / 代码',
  archive: '压缩包',
  other: '其他文件',
  link: '网盘外链',
}

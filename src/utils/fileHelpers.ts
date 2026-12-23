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

export function sanitizeFilename(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[/\\:*?"<>|#%]+/g, '_')
    .replace(/\s+/g, '-')
    .replace(/^\.+/, '')
  return cleaned.slice(0, 120) || 'untitled'
}

export function buildRepoFilePath(dateStr: string, id: string, filename: string): string {
  const ym = dateStr.slice(0, 7) // YYYY-MM
  const shortId = id.replace(/^att_/, '').slice(-8)
  return `files/${ym}/${shortId}-${sanitizeFilename(filename)}`
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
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
 * Optionally compresses large raster images (PNG/JPEG/WebP) to max 1920px edge
 * when user enables the lightweight compression toggle. Defaults to original quality.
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
    file.size < 250 * 1024
  ) {
    return { blob: file, mimeType: mime, name: file.name, compressed: false }
  }

  try {
    const objectUrl = URL.createObjectURL(file)
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('decode failed'))
      el.src = objectUrl
    })
    URL.revokeObjectURL(objectUrl)

    const maxEdge = 1920
    let { width, height } = img
    if (width > maxEdge || height > maxEdge) {
      const ratio = Math.min(maxEdge / width, maxEdge / height)
      width = Math.round(width * ratio)
      height = Math.round(height * ratio)
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return { blob: file, mimeType: mime, name: file.name, compressed: false }
    ctx.drawImage(img, 0, 0, width, height)

    const targetMime = mime === 'image/png' ? 'image/webp' : 'image/jpeg'
    const compressedBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), targetMime, 0.82),
    )

    if (!compressedBlob || compressedBlob.size >= file.size * 0.92) {
      return { blob: file, mimeType: mime, name: file.name, compressed: false }
    }

    const baseName = file.name.replace(/\.[^.]+$/, '')
    const newExt = targetMime === 'image/webp' ? 'webp' : 'jpg'
    return {
      blob: compressedBlob,
      mimeType: targetMime,
      name: `${baseName}.${newExt}`,
      compressed: true,
    }
  } catch {
    return { blob: file, mimeType: mime, name: file.name, compressed: false }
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

import type { DataCommitHistoryItem, WorkbenchData } from '../types'
import {
  base64ToBlob,
  base64ToUtf8,
  blobToBase64,
  isSafeRepoPath,
  utf8ToBase64,
} from './fileHelpers'
import { normalizeWorkbenchData } from './storage'

export const DATA_REPO_PATH = 'data/workbench-data.json'

const ACCEPT_JSON = 'application/vnd.github+json'
const ACCEPT_OBJECT = 'application/vnd.github.object+json'
const ACCEPT_RAW = 'application/vnd.github.raw'

export class RepoConflictError extends Error {
  constructor(message = '云端数据已被其他设备更新') {
    super(message)
    this.name = 'RepoConflictError'
  }
}

function buildHeaders(
  token: string,
  accept: string = ACCEPT_JSON,
  includeContentType = true,
): HeadersInit {
  const clean = token.trim()
  if (!clean || !/^[\x21-\x7E]+$/.test(clean)) {
    throw new Error('GitHub Token 格式无效或包含非法字符，请重新复制粘贴。')
  }
  const headers: Record<string, string> = {
    Accept: accept,
    Authorization: `Bearer ${clean}`,
    'X-GitHub-Api-Version': '2022-11-28',
  }
  if (includeContentType) {
    headers['Content-Type'] = 'application/json'
  }
  return headers
}

function encodeRepoPath(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

interface ErrorContext {
  owner?: string
  repo?: string
  resource?: 'repo' | 'file' | 'blob'
}

async function parseErrorMessage(res: Response, ctx?: ErrorContext): Promise<string> {
  let apiMessage = ''
  try {
    const contentType = res.headers.get('content-type') || ''
    if (contentType.includes('json')) {
      const body = (await res.json()) as { message?: string }
      if (typeof body?.message === 'string') {
        apiMessage = body.message.trim()
      }
    }
  } catch {
    // ignore non-JSON error body
  }

  const rateLimitRemaining = res.headers.get('x-ratelimit-remaining')

  if (res.status === 401) {
    return 'GitHub Token 无效或已过期，请检查后重新输入。'
  }
  if (res.status === 429) {
    return '请求过于频繁，已触发 GitHub API 速率限制，请稍后重试。'
  }
  if (res.status === 403) {
    if (rateLimitRemaining === '0' || /rate limit/i.test(apiMessage)) {
      return '已触发 GitHub API 速率限制，请稍后再试。'
    }
    if (/too large|1\s*mb/i.test(apiMessage)) {
      return `目标文件超出 GitHub 接口单次大小限制${apiMessage ? `（${apiMessage}）` : ''}。`
    }
    return `权限不足，请确认 Token 对目标私有仓库开启了 Contents: Read and write 权限${apiMessage ? `（${apiMessage}）` : ''}。`
  }
  if (res.status === 404) {
    if (ctx?.resource === 'file' || ctx?.resource === 'blob') {
      return '云端目标文件不存在或已被删除（HTTP 404）。'
    }
    return ctx?.owner && ctx?.repo
      ? `未找到仓库 ${ctx.owner}/${ctx.repo} 或 Token 无访问权限（请确认 Fine-grained Token 已选中该私有仓库）。`
      : '目标资源不存在或无权访问。'
  }
  if (res.status === 409) {
    return '云端文件版本已变化，请先拉取最新版本。'
  }
  if (res.status === 422) {
    return apiMessage
      ? `GitHub 接口校验失败：${apiMessage}`
      : 'GitHub 接口校验失败（常见原因：文件超过限制、路径非法或 SHA 过期）。'
  }
  if (apiMessage) {
    return `GitHub API 错误 (${res.status})：${apiMessage}`
  }
  return `请求失败（HTTP ${res.status}）`
}

export interface VerifiedRepoInfo {
  login: string
  owner: string
  repo: string
  fullName: string
  isPrivate: boolean
  defaultBranch: string
}

export async function verifyPrivateRepoAccess(
  token: string,
  owner: string,
  repo: string,
): Promise<VerifiedRepoInfo> {
  const cleanOwner = owner.trim()
  const cleanRepo = repo.trim()
  if (!cleanOwner || !cleanRepo) {
    throw new Error('请填写 GitHub 用户名与私有仓库名称。')
  }

  const [userRes, repoRes] = await Promise.all([
    fetch('https://api.github.com/user', {
      headers: buildHeaders(token, ACCEPT_JSON, false),
      cache: 'no-store',
    }),
    fetch(
      `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}`,
      { headers: buildHeaders(token, ACCEPT_JSON, false), cache: 'no-store' },
    ),
  ])

  if (!userRes.ok) {
    throw new Error(await parseErrorMessage(userRes))
  }
  if (!repoRes.ok) {
    throw new Error(
      await parseErrorMessage(repoRes, { owner: cleanOwner, repo: cleanRepo, resource: 'repo' }),
    )
  }

  const userJson = (await userRes.json()) as { login: string }
  const repoJson = (await repoRes.json()) as {
    full_name: string
    private: boolean
    default_branch?: string
    permissions?: { push?: boolean }
  }

  if (!repoJson.private) {
    throw new Error('出于隐私安全，仅允许连接私有（Private）仓库作为工作台数据存储。')
  }

  if (repoJson.permissions && repoJson.permissions.push === false) {
    throw new Error('当前 Token 对该仓库仅有只读权限，请将 Contents 权限修改为 Read and write。')
  }

  return {
    login: userJson.login,
    owner: cleanOwner,
    repo: cleanRepo,
    fullName: repoJson.full_name,
    isPrivate: true,
    defaultBranch: repoJson.default_branch || 'main',
  }
}

interface ContentsResponse {
  type?: string
  sha: string
  path?: string
  content?: string
  encoding?: string
  size?: number
}

interface BlobResponse {
  sha: string
  content: string
  encoding: string
  size: number
}

async function fetchBlobBase64(
  token: string,
  owner: string,
  repo: string,
  gitSha: string,
): Promise<string> {
  const res = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(gitSha)}`,
    { headers: buildHeaders(token, ACCEPT_JSON, false), cache: 'no-store' },
  )
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, { owner, repo, resource: 'blob' }))
  }
  const json = (await res.json()) as BlobResponse
  return json.content || ''
}

export async function fetchRepoWorkbenchData(
  token: string,
  owner: string,
  repo: string,
  branch: string,
): Promise<{ exists: false } | { exists: true; data: WorkbenchData; sha: string }> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(DATA_REPO_PATH)}?ref=${encodeURIComponent(branch)}`
  // Use object media type so files between 1MB and 100MB return 200 with SHA instead of 403 too_large
  const res = await fetch(url, {
    headers: buildHeaders(token, ACCEPT_OBJECT, false),
    cache: 'no-store',
  })

  if (res.status === 404) {
    return { exists: false }
  }
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, { owner, repo, resource: 'file' }))
  }

  const json = (await res.json()) as ContentsResponse
  let text = ''
  if (json.content && json.encoding === 'base64') {
    try {
      text = base64ToUtf8(json.content)
    } catch {
      throw new Error('私有仓库中的 workbench-data.json 编码受损，无法解码。')
    }
  } else if (json.sha) {
    // Large >1MB JSON: fetch raw blob directly to avoid base64 JSON expansion
    const rawRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(json.sha)}`,
      { headers: buildHeaders(token, ACCEPT_RAW, false), cache: 'no-store' },
    )
    if (rawRes.ok) {
      text = await rawRes.text()
    } else if (rawRes.status === 406 || rawRes.status === 415) {
      const base64 = await fetchBlobBase64(token, owner, repo, json.sha)
      text = base64ToUtf8(base64)
    } else {
      throw new Error(await parseErrorMessage(rawRes, { owner, repo, resource: 'blob' }))
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('私有仓库中的 workbench-data.json 格式受损，无法解析。')
  }

  const normalized = normalizeWorkbenchData(parsed)
  if (!normalized) {
    throw new Error('私有仓库中的数据文件不符合工作台数据结构。')
  }

  return { exists: true, data: normalized, sha: json.sha }
}

export async function pushRepoWorkbenchData(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  data: WorkbenchData,
  existingSha?: string,
): Promise<{ sha: string }> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(DATA_REPO_PATH)}`
  const body: Record<string, string> = {
    message: `sync: workbench data (${new Date().toISOString()})`,
    content: utf8ToBase64(JSON.stringify(data, null, 2)),
    branch,
  }
  if (existingSha) {
    body.sha = existingSha
  }

  const res = await fetch(url, {
    method: 'PUT',
    headers: buildHeaders(token, ACCEPT_JSON, true),
    body: JSON.stringify(body),
  })

  // Concurrent initial creation without sha returns HTTP 422 ("sha" wasn't supplied)
  if (res.status === 409 || (!existingSha && res.status === 422)) {
    throw new RepoConflictError()
  }
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, { owner, repo, resource: 'file' }))
  }

  const json = (await res.json()) as { content: { sha: string } }
  return { sha: json.content.sha }
}

export async function uploadRepoAttachmentFile(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  repoPath: string,
  blob: Blob,
  displayName: string,
): Promise<{ gitSha: string; repoPath: string }> {
  if (!isSafeRepoPath(repoPath)) {
    throw new Error('非法的附件仓库路径，已拒绝上传。')
  }

  const base64 = await blobToBase64(blob)
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(repoPath)}`

  const res = await fetch(url, {
    method: 'PUT',
    headers: buildHeaders(token, ACCEPT_JSON, true),
    body: JSON.stringify({
      message: `upload: ${displayName}`,
      content: base64,
      branch,
    }),
  })

  // If the exact unique path already exists in the repo (e.g., previous upload succeeded before JSON sync),
  // fetch its existing SHA with object media type (supports 1-100MB) and treat it as synced cleanly.
  if (res.status === 422) {
    const checkRes = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, {
      headers: buildHeaders(token, ACCEPT_OBJECT, false),
      cache: 'no-store',
    })
    if (checkRes.ok) {
      const existing = (await checkRes.json()) as ContentsResponse
      if (existing.sha) {
        return {
          gitSha: existing.sha,
          repoPath: existing.path || repoPath,
        }
      }
    }
  }

  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, { owner, repo, resource: 'file' }))
  }

  const json = (await res.json()) as { content: { sha: string; path: string } }
  return {
    gitSha: json.content.sha,
    repoPath: json.content.path,
  }
}

export async function downloadRepoAttachmentBlob(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  mimeType: string,
  gitSha?: string,
  repoPath?: string,
): Promise<Blob> {
  let sha = gitSha
  if (!sha && repoPath) {
    if (!isSafeRepoPath(repoPath)) {
      throw new Error('非法的附件仓库路径，无法拉取文件。')
    }
    const metaRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(repoPath)}?ref=${encodeURIComponent(branch)}`,
      { headers: buildHeaders(token, ACCEPT_OBJECT, false), cache: 'no-store' },
    )
    if (!metaRes.ok) {
      throw new Error(await parseErrorMessage(metaRes, { owner, repo, resource: 'file' }))
    }
    const metaJson = (await metaRes.json()) as ContentsResponse
    sha = metaJson.sha
  }

  if (!sha) {
    throw new Error('缺少文件 SHA，无法从私有仓库拉取文件。')
  }

  const safeMime = mimeType || 'application/octet-stream'
  const rawRes = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(sha)}`,
    { headers: buildHeaders(token, ACCEPT_RAW, false), cache: 'no-store' },
  )
  if (rawRes.ok) {
    const rawBlob = await rawRes.blob()
    return new Blob([rawBlob], { type: safeMime })
  }
  if (rawRes.status === 406 || rawRes.status === 415) {
    const base64 = await fetchBlobBase64(token, owner, repo, sha)
    return base64ToBlob(base64, safeMime)
  }
  throw new Error(await parseErrorMessage(rawRes, { owner, repo, resource: 'blob' }))
}

async function fetchFileSha(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  url: string,
): Promise<string | null> {
  const metaRes = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, {
    headers: buildHeaders(token, ACCEPT_OBJECT, false),
    cache: 'no-store',
  })
  if (metaRes.status === 404) return null
  if (!metaRes.ok) {
    throw new Error(await parseErrorMessage(metaRes, { owner, repo, resource: 'file' }))
  }
  const metaJson = (await metaRes.json()) as ContentsResponse
  return metaJson.sha || null
}

export async function deleteRepoAttachmentFile(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  repoPath: string,
  knownSha?: string,
): Promise<void> {
  if (!isSafeRepoPath(repoPath)) {
    throw new Error('非法的附件仓库路径，已拒绝删除。')
  }

  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(repoPath)}`
  let sha: string | null = knownSha || null

  if (!sha) {
    sha = await fetchFileSha(token, owner, repo, branch, url)
    if (!sha) return
  }

  let delRes = await fetch(url, {
    method: 'DELETE',
    headers: buildHeaders(token, ACCEPT_JSON, true),
    body: JSON.stringify({
      message: `delete: ${repoPath}`,
      sha,
      branch,
    }),
  })

  if (delRes.status === 404) return

  // Retry once with freshly fetched SHA on 409 conflict (e.g. stale knownSha or concurrent branch commit)
  if (delRes.status === 409) {
    const freshSha = await fetchFileSha(token, owner, repo, branch, url)
    if (!freshSha) return
    delRes = await fetch(url, {
      method: 'DELETE',
      headers: buildHeaders(token, ACCEPT_JSON, true),
      body: JSON.stringify({
        message: `delete: ${repoPath}`,
        sha: freshSha,
        branch,
      }),
    })
    if (delRes.status === 404) return
  }

  if (!delRes.ok) {
    throw new Error(await parseErrorMessage(delRes, { owner, repo, resource: 'file' }))
  }
}

interface CommitListItemResponse {
  sha?: string
  commit?: {
    message?: string
    author?: { name?: string; date?: string }
    committer?: { name?: string; date?: string }
  }
  author?: { login?: string } | null
}

export async function fetchRepoDataHistory(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  limit = 20,
): Promise<DataCommitHistoryItem[]> {
  const perPage = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.trunc(limit))) : 20
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?path=${encodeURIComponent(DATA_REPO_PATH)}&sha=${encodeURIComponent(branch)}&per_page=${perPage}`
  const res = await fetch(url, {
    headers: buildHeaders(token, ACCEPT_JSON, false),
    cache: 'no-store',
  })

  if (res.status === 404 || res.status === 409) {
    return []
  }
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, { owner, repo, resource: 'repo' }))
  }

  const json = (await res.json()) as unknown
  if (!Array.isArray(json)) return []

  const items: DataCommitHistoryItem[] = []
  for (const raw of json as CommitListItemResponse[]) {
    if (typeof raw?.sha !== 'string' || !raw.sha) continue
    const firstLine = (raw.commit?.message || '').split(/\r?\n/)[0]?.trim() || '数据同步'
    items.push({
      sha: raw.sha,
      shortSha: raw.sha.slice(0, 7),
      message: firstLine,
      date: raw.commit?.committer?.date || raw.commit?.author?.date || '',
      authorName: raw.commit?.author?.name || raw.author?.login || '',
    })
  }
  return items
}

export async function fetchRepoDataAtRef(
  token: string,
  owner: string,
  repo: string,
  refSha: string,
): Promise<{ data: WorkbenchData; sha: string }> {
  const res = await fetchRepoWorkbenchData(token, owner, repo, refSha)
  if (!res.exists) {
    throw new Error('该历史版本中未找到工作台数据文件。')
  }
  return { data: res.data, sha: res.sha }
}

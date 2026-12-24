import type { WorkbenchData } from '../types'
import { base64ToBlob, base64ToUtf8, blobToBase64, utf8ToBase64 } from './fileHelpers'
import { normalizeWorkbenchData } from './storage'

export const DATA_REPO_PATH = 'data/workbench-data.json'

export class RepoConflictError extends Error {
  constructor(message = '云端数据已被其他设备更新') {
    super(message)
    this.name = 'RepoConflictError'
  }
}

function buildHeaders(token: string): HeadersInit {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token.trim()}`,
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

function encodeRepoPath(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

async function parseErrorMessage(res: Response, owner?: string, repo?: string): Promise<string> {
  if (res.status === 401) {
    return 'GitHub Token 无效或已过期，请检查后重新输入。'
  }
  if (res.status === 403) {
    return '权限不足或触发速率限制，请确认 Token 对目标仓库开启了 Contents: Read and write 权限。'
  }
  if (res.status === 404) {
    return owner && repo
      ? `未找到仓库 ${owner}/${repo} 或 Token 无访问权限（请确认 Fine-grained Token 已选中该私有仓库）。`
      : '目标资源不存在或无权访问。'
  }
  if (res.status === 409) {
    return '云端文件版本已变化，请先拉取最新版本。'
  }
  if (res.status === 422) {
    return 'GitHub 接口校验失败（常见原因：文件超过限制或 SHA 过期）。'
  }
  try {
    const body = (await res.json()) as { message?: string }
    if (body?.message) return `GitHub API 错误 (${res.status})：${body.message}`
  } catch {
    // ignore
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
    fetch('https://api.github.com/user', { headers: buildHeaders(token), cache: 'no-store' }),
    fetch(
      `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}`,
      { headers: buildHeaders(token), cache: 'no-store' },
    ),
  ])

  if (!userRes.ok) {
    throw new Error(await parseErrorMessage(userRes))
  }
  if (!repoRes.ok) {
    throw new Error(await parseErrorMessage(repoRes, cleanOwner, cleanRepo))
  }

  const userJson = (await userRes.json()) as { login: string }
  const repoJson = (await repoRes.json()) as {
    full_name: string
    private: boolean
    default_branch?: string
    permissions?: { push?: boolean }
  }

  if (repoJson.permissions && repoJson.permissions.push === false) {
    throw new Error('当前 Token 对该仓库仅有只读权限，请将 Contents 权限修改为 Read and write。')
  }

  return {
    login: userJson.login,
    owner: cleanOwner,
    repo: cleanRepo,
    fullName: repoJson.full_name,
    isPrivate: Boolean(repoJson.private),
    defaultBranch: repoJson.default_branch || 'main',
  }
}

interface ContentsResponse {
  sha: string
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
    { headers: buildHeaders(token), cache: 'no-store' },
  )
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, owner, repo))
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
  const res = await fetch(url, { headers: buildHeaders(token), cache: 'no-store' })

  if (res.status === 404) {
    return { exists: false }
  }
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, owner, repo))
  }

  const json = (await res.json()) as ContentsResponse
  let base64 = json.content || ''
  if (!base64 && json.sha) {
    base64 = await fetchBlobBase64(token, owner, repo, json.sha)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(base64ToUtf8(base64))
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
    headers: buildHeaders(token),
    body: JSON.stringify(body),
  })

  if (res.status === 409) {
    throw new RepoConflictError()
  }
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, owner, repo))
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
  const base64 = await blobToBase64(blob)
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(repoPath)}`

  const res = await fetch(url, {
    method: 'PUT',
    headers: buildHeaders(token),
    body: JSON.stringify({
      message: `upload: ${displayName}`,
      content: base64,
      branch,
    }),
  })

  // If the exact unique path already exists in the repo (e.g., previous upload succeeded before JSON sync),
  // fetch its existing SHA and treat it as synced cleanly instead of failing with 422.
  if (res.status === 422) {
    const checkRes = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, {
      headers: buildHeaders(token),
      cache: 'no-store',
    })
    if (checkRes.ok) {
      const existing = (await checkRes.json()) as { sha?: string; path?: string }
      if (existing.sha) {
        return {
          gitSha: existing.sha,
          repoPath: existing.path || repoPath,
        }
      }
    }
  }

  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, owner, repo))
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
    const metaRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(repoPath)}?ref=${encodeURIComponent(branch)}`,
      { headers: buildHeaders(token), cache: 'no-store' },
    )
    if (!metaRes.ok) {
      throw new Error(await parseErrorMessage(metaRes, owner, repo))
    }
    const metaJson = (await metaRes.json()) as ContentsResponse
    sha = metaJson.sha
  }

  if (!sha) {
    throw new Error('缺少文件 SHA，无法从私有仓库拉取文件。')
  }

  const base64 = await fetchBlobBase64(token, owner, repo, sha)
  return base64ToBlob(base64, mimeType)
}

export async function deleteRepoAttachmentFile(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  repoPath: string,
  knownSha?: string,
): Promise<void> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(repoPath)}`
  let sha = knownSha

  if (!sha) {
    const metaRes = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, {
      headers: buildHeaders(token),
      cache: 'no-store',
    })
    if (metaRes.status === 404) return
    if (!metaRes.ok) {
      throw new Error(await parseErrorMessage(metaRes, owner, repo))
    }
    const metaJson = (await metaRes.json()) as ContentsResponse
    sha = metaJson.sha
  }

  const delRes = await fetch(url, {
    method: 'DELETE',
    headers: buildHeaders(token),
    body: JSON.stringify({
      message: `delete: ${repoPath}`,
      sha,
      branch,
    }),
  })

  if (delRes.status === 404) return
  if (!delRes.ok) {
    throw new Error(await parseErrorMessage(delRes, owner, repo))
  }
}

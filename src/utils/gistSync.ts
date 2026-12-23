import type { WorkbenchData } from '../types'
import { normalizeWorkbenchData } from './storage'

export const GIST_FILENAME = 'workbench-data.json'
const GIST_DESCRIPTION = 'Personal Workbench Data (Private Sync)'

function buildHeaders(token: string): HeadersInit {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token.trim()}`,
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

async function parseErrorMessage(res: Response): Promise<string> {
  if (res.status === 401) {
    return 'GitHub Token 无效或已过期，请检查后重新输入。'
  }
  if (res.status === 403) {
    return '权限不足或触发速率限制，请确认 Token 已勾选 Gists 读写权限。'
  }
  if (res.status === 404) {
    return '未找到指定的私有 Gist（可能已被删除或 Token 无访问权限）。'
  }
  try {
    const body = (await res.json()) as { message?: string }
    if (body?.message) return `GitHub API 错误 (${res.status})：${body.message}`
  } catch {
    // ignore
  }
  return `同步请求失败（HTTP ${res.status}）`
}

export async function validateGitHubToken(token: string): Promise<{ login: string }> {
  const res = await fetch('https://api.github.com/user', {
    headers: buildHeaders(token),
    cache: 'no-store',
  })
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res))
  }
  const json = (await res.json()) as { login: string }
  return { login: json.login }
}

interface GistListItem {
  id: string
  public: boolean
  updated_at: string
  description: string | null
  files: Record<string, { filename?: string }>
}

/** Auto-discover an existing private workbench Gist so multi-device setup requires only the token. */
export async function findExistingWorkbenchGist(
  token: string,
): Promise<{ id: string; updatedAt: string } | null> {
  const res = await fetch('https://api.github.com/gists?per_page=50', {
    headers: buildHeaders(token),
    cache: 'no-store',
  })
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res))
  }
  const list = (await res.json()) as GistListItem[]
  const matches = list
    .filter((g) => !g.public && g.files && Boolean(g.files[GIST_FILENAME]))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))

  if (matches.length === 0) return null
  return { id: matches[0].id, updatedAt: matches[0].updated_at }
}

export async function createPrivateWorkbenchGist(
  token: string,
  data: WorkbenchData,
): Promise<{ gistId: string; remoteUpdatedAt: string }> {
  const res = await fetch('https://api.github.com/gists', {
    method: 'POST',
    headers: buildHeaders(token),
    body: JSON.stringify({
      description: GIST_DESCRIPTION,
      public: false,
      files: {
        [GIST_FILENAME]: {
          content: JSON.stringify(data, null, 2),
        },
      },
    }),
  })
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res))
  }
  const json = (await res.json()) as { id: string; updated_at: string }
  return { gistId: json.id, remoteUpdatedAt: json.updated_at }
}

interface GistDetailResponse {
  id: string
  updated_at: string
  files?: Record<
    string,
    {
      content?: string
      truncated?: boolean
      raw_url?: string
    }
  >
}

export async function fetchGistWorkbenchData(
  token: string,
  gistId: string,
): Promise<{ data: WorkbenchData; remoteUpdatedAt: string }> {
  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId.trim())}`, {
    headers: buildHeaders(token),
    cache: 'no-store',
  })
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res))
  }
  const json = (await res.json()) as GistDetailResponse
  const file = json.files?.[GIST_FILENAME]
  if (!file) {
    throw new Error(`该 Gist 中未找到 ${GIST_FILENAME} 文件。`)
  }

  let content = file.content || ''
  if (file.truncated && file.raw_url) {
    const rawRes = await fetch(file.raw_url, { cache: 'no-store' })
    if (!rawRes.ok) {
      throw new Error('拉取大文件 Gist 内容失败，请重试。')
    }
    content = await rawRes.text()
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error('云端 Gist 数据格式受损，无法解析 JSON。')
  }

  const normalized = normalizeWorkbenchData(parsed)
  if (!normalized) {
    throw new Error('云端 Gist 内容不符合工作台数据结构。')
  }

  return { data: normalized, remoteUpdatedAt: json.updated_at }
}

export async function pushGistWorkbenchData(
  token: string,
  gistId: string,
  data: WorkbenchData,
): Promise<{ remoteUpdatedAt: string }> {
  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId.trim())}`, {
    method: 'PATCH',
    headers: buildHeaders(token),
    body: JSON.stringify({
      files: {
        [GIST_FILENAME]: {
          content: JSON.stringify(data, null, 2),
        },
      },
    }),
  })
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res))
  }
  const json = (await res.json()) as { updated_at: string }
  return { remoteUpdatedAt: json.updated_at }
}

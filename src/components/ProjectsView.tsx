import React, { useMemo, useRef, useState } from 'react'
import { FolderKanban, Plus, Trash2 } from 'lucide-react'
import type { ProjectColorKey, ProjectTag, WorkbenchData } from '../types'
import { PROJECT_COLOR_KEYS, PROJECT_COLORS } from '../utils/colors'

interface ProjectsViewProps {
  data: WorkbenchData
  onAddProject: (name: string, color: ProjectColorKey) => void
  onUpdateProject: (id: string, patch: Partial<{ name: string; color: ProjectColorKey }>) => void
  onDeleteProject: (id: string) => void
}

interface ProjectUsageCounts {
  todos: number
  goals: number
  rules: number
  files: number
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  data,
  onAddProject,
  onUpdateProject,
  onDeleteProject,
}) => {
  const [name, setName] = useState('')
  const [color, setColor] = useState<ProjectColorKey>('blue')
  const [addError, setAddError] = useState<string | null>(null)
  const [draftNames, setDraftNames] = useState<Record<string, string>>({})
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const cancelRenameRef = useRef<string | null>(null)

  const usageByProject = useMemo(() => {
    const map = new Map<string, ProjectUsageCounts>()
    const ensure = (id: string): ProjectUsageCounts => {
      let entry = map.get(id)
      if (!entry) {
        entry = { todos: 0, goals: 0, rules: 0, files: 0 }
        map.set(id, entry)
      }
      return entry
    }
    for (const t of data.todos) {
      if (t.projectId) ensure(t.projectId).todos++
    }
    for (const g of data.weeklyGoals) {
      if (g.projectId) ensure(g.projectId).goals++
    }
    for (const r of data.recurringRules) {
      if (r.projectId) ensure(r.projectId).rules++
    }
    for (const a of data.attachments) {
      if (a.projectId) ensure(a.projectId).files++
    }
    return map
  }, [data.todos, data.weeklyGoals, data.recurringRules, data.attachments])

  const clearDraft = (id: string) => {
    setDraftNames((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const clearRowError = (id: string) => {
    setRowErrors((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) return
    if (data.projects.some((p) => p.name.trim() === clean)) {
      setAddError(`项目标签「${clean}」已存在，请使用其他名称。`)
      return
    }
    setAddError(null)
    onAddProject(clean, color)
    setName('')
  }

  const commitRename = (proj: ProjectTag) => {
    if (cancelRenameRef.current === proj.id) {
      cancelRenameRef.current = null
      clearDraft(proj.id)
      clearRowError(proj.id)
      return
    }
    const raw = draftNames[proj.id]
    if (raw === undefined) return
    const clean = raw.trim()
    clearDraft(proj.id)

    if (!clean) {
      setRowErrors((prev) => ({ ...prev, [proj.id]: '项目名称不能为空，已恢复原名。' }))
      return
    }
    if (clean === proj.name) {
      clearRowError(proj.id)
      return
    }
    if (data.projects.some((p) => p.id !== proj.id && p.name.trim() === clean)) {
      setRowErrors((prev) => ({
        ...prev,
        [proj.id]: `项目标签「${clean}」已存在，已恢复原名。`,
      }))
      return
    }

    clearRowError(proj.id)
    onUpdateProject(proj.id, { name: clean })
  }

  return (
    <div className="space-y-6">
      <header className="border-b border-[var(--border-hairline)] pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
          项目与标签
        </h1>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          按工作线、课题或事务类别划分标签，用于今日待办筛选、周目标归类与统计分布；删除标签不会删除已有任务。
        </p>
      </header>

      <form onSubmit={handleSubmit} className="surface-card space-y-3 rounded-xl p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            id="input-project-name"
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              if (addError) setAddError(null)
            }}
            placeholder="新建项目或标签名称（如：核心研发、论文实验、团队协作）"
            className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
          />

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5">
              {PROJECT_COLOR_KEYS.map((c) => (
                <button
                  key={c}
                  type="button"
                  title={PROJECT_COLORS[c].label}
                  onClick={() => setColor(c)}
                  className={`h-4 w-4 rounded-full transition-transform ${PROJECT_COLORS[c].dot} ${
                    color === c
                      ? 'scale-115 ring-2 ring-[var(--text-primary)] ring-offset-2 ring-offset-[var(--bg-surface)]'
                      : 'opacity-65 hover:opacity-100'
                  }`}
                />
              ))}
            </div>

            <button
              id="btn-add-project"
              type="submit"
              disabled={!name.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              添加
            </button>
          </div>
        </div>

        {addError && (
          <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">
            {addError}
          </p>
        )}
      </form>

      <div className="surface-card overflow-hidden rounded-xl">
        <div className="border-b border-[var(--border-hairline)] px-4 py-3 text-xs font-semibold text-[var(--text-secondary)]">
          全部项目 / 标签 ({data.projects.length})
        </div>

        {data.projects.length === 0 ? (
          <div className="px-4 py-12 text-center text-xs text-[var(--text-muted)]">
            还没有自定义项目标签，在上方添加几个高频工作分类即可。
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {data.projects.map((proj) => {
              const counts = usageByProject.get(proj.id) || {
                todos: 0,
                goals: 0,
                rules: 0,
                files: 0,
              }
              const inputValue = draftNames[proj.id] ?? proj.name
              const rowError = rowErrors[proj.id]

              return (
                <li
                  key={proj.id}
                  className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex flex-1 flex-col gap-1">
                    <div className="flex items-center gap-3">
                      <FolderKanban className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                      <input
                        type="text"
                        aria-label={`编辑项目名称 ${proj.name}`}
                        placeholder="输入项目名称"
                        value={inputValue}
                        onChange={(e) => {
                          setDraftNames((prev) => ({ ...prev, [proj.id]: e.target.value }))
                          clearRowError(proj.id)
                        }}
                        onBlur={() => commitRename(proj)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return
                          if (e.key === 'Enter') {
                            e.currentTarget.blur()
                          } else if (e.key === 'Escape') {
                            cancelRenameRef.current = proj.id
                            e.currentTarget.blur()
                          }
                        }}
                        className="w-full max-w-xs rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] hover:border-[var(--border-hairline)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
                      />
                    </div>
                    {rowError && (
                      <p role="alert" className="pl-9 text-[11px] text-amber-700 dark:text-amber-300">
                        {rowError}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    <span className="text-xs text-[var(--text-muted)] tabular-nums">
                      {counts.todos} 条待办 · {counts.goals} 个周目标 · {counts.rules} 条重复 ·{' '}
                      {counts.files} 个附件
                    </span>

                    <div className="flex items-center gap-1.5">
                      {PROJECT_COLOR_KEYS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          title={PROJECT_COLORS[c].label}
                          onClick={() => onUpdateProject(proj.id, { color: c })}
                          className={`h-3.5 w-3.5 rounded-full ${PROJECT_COLORS[c].dot} ${
                            proj.color === c
                              ? 'ring-2 ring-[var(--text-primary)] ring-offset-1 ring-offset-[var(--bg-surface)]'
                              : 'opacity-45 hover:opacity-90'
                          }`}
                        />
                      ))}
                    </div>

                    {confirmDeleteId === proj.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteProject(proj.id)
                            setConfirmDeleteId(null)
                          }}
                          className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-rose-700"
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(proj.id)}
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                        aria-label={`删除项目 ${proj.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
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

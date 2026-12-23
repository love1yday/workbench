import React, { useState } from 'react'
import { FolderKanban, Plus, Trash2 } from 'lucide-react'
import type { ProjectColorKey, WorkbenchData } from '../types'
import { PROJECT_COLOR_KEYS, PROJECT_COLORS } from '../utils/colors'

interface ProjectsViewProps {
  data: WorkbenchData
  onAddProject: (name: string, color: ProjectColorKey) => void
  onUpdateProject: (id: string, patch: Partial<{ name: string; color: ProjectColorKey }>) => void
  onDeleteProject: (id: string) => void
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  data,
  onAddProject,
  onUpdateProject,
  onDeleteProject,
}) => {
  const [name, setName] = useState('')
  const [color, setColor] = useState<ProjectColorKey>('blue')

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    onAddProject(name, color)
    setName('')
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
            onChange={(e) => setName(e.target.value)}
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
              const todoCount = data.todos.filter((t) => t.projectId === proj.id).length
              const goalCount = data.weeklyGoals.filter((g) => g.projectId === proj.id).length
              return (
                <li
                  key={proj.id}
                  className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex flex-1 items-center gap-3">
                    <FolderKanban className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      value={proj.name}
                      onChange={(e) => onUpdateProject(proj.id, { name: e.target.value })}
                      className="w-full max-w-xs rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-medium text-[var(--text-primary)] hover:border-[var(--border-hairline)] focus:border-blue-500 focus:bg-[var(--bg-surface)] focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    <span className="text-xs text-[var(--text-muted)] tabular-nums">
                      {todoCount} 条待办 · {goalCount} 个周目标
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

                    <button
                      type="button"
                      onClick={() => onDeleteProject(proj.id)}
                      className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                      aria-label={`删除项目 ${proj.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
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

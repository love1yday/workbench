import type { Priority, ProjectColorKey } from '../types'

export const PROJECT_COLORS: Record<
  ProjectColorKey,
  { label: string; dot: string; badge: string; bar: string }
> = {
  blue: {
    label: '海蓝',
    dot: 'bg-blue-500',
    badge: 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20',
    bar: 'bg-blue-500',
  },
  emerald: {
    label: '翠绿',
    dot: 'bg-emerald-500',
    badge: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20',
    bar: 'bg-emerald-500',
  },
  amber: {
    label: '琥珀',
    dot: 'bg-amber-500',
    badge: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20',
    bar: 'bg-amber-500',
  },
  teal: {
    label: '青松',
    dot: 'bg-teal-500',
    badge: 'bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/20',
    bar: 'bg-teal-500',
  },
  rose: {
    label: '珊瑚',
    dot: 'bg-rose-500',
    badge: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20',
    bar: 'bg-rose-500',
  },
  slate: {
    label: '石墨',
    dot: 'bg-zinc-500',
    badge: 'bg-zinc-500/10 text-zinc-700 dark:text-zinc-300 border-zinc-500/20',
    bar: 'bg-zinc-500',
  },
}

export const PROJECT_COLOR_KEYS: ProjectColorKey[] = [
  'blue',
  'emerald',
  'amber',
  'teal',
  'rose',
  'slate',
]

export const PRIORITY_META: Record<
  Priority,
  { label: string; short: string; dot: string; badge: string }
> = {
  high: {
    label: '高优',
    short: 'P1',
    dot: 'bg-rose-500',
    badge: 'text-rose-700 dark:text-rose-300 bg-rose-500/10 border-rose-500/20',
  },
  medium: {
    label: '中优',
    short: 'P2',
    dot: 'bg-amber-500',
    badge: 'text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/20',
  },
  low: {
    label: '低优',
    short: 'P3',
    dot: 'bg-zinc-400 dark:bg-zinc-500',
    badge: 'text-zinc-600 dark:text-zinc-400 bg-zinc-500/10 border-zinc-500/20',
  },
}

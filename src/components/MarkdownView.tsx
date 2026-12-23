import React from 'react'

interface MarkdownViewProps {
  content: string
  emptyText?: string
  className?: string
}

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    if (token.startsWith('**') && token.endsWith('**')) {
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
      const labelEnd = token.indexOf(']')
      const label = token.slice(1, labelEnd)
      const href = match[2]
      nodes.push(
        <a
          key={key++}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline decoration-blue-500/40 underline-offset-2 hover:decoration-blue-500 dark:text-blue-400"
        >
          {label}
        </a>,
      )
    }
    lastIndex = pattern.lastIndex
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

/**
 * Lightweight, XSS-safe Markdown renderer producing pure React elements.
 */
export const MarkdownView: React.FC<MarkdownViewProps> = ({
  content,
  emptyText = '暂无记录',
  className = '',
}) => {
  const trimmed = content.trim()
  if (!trimmed) {
    return <p className={`text-sm text-[var(--text-muted)] ${className}`}>{emptyText}</p>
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

    // Fenced code block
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

    // Headings
    const headingMatch = line.match(/^(#{1,3})\s+(.*)$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      const text = headingMatch[2]
      if (level === 1) {
        elements.push(
          <h3 key={key++} className="pt-1 text-base font-semibold text-[var(--text-primary)]">
            {renderInline(text)}
          </h3>,
        )
      } else if (level === 2) {
        elements.push(
          <h4 key={key++} className="pt-1 text-sm font-semibold text-[var(--text-primary)]">
            {renderInline(text)}
          </h4>,
        )
      } else {
        elements.push(
          <h5 key={key++} className="pt-0.5 text-[13px] font-semibold text-[var(--text-secondary)]">
            {renderInline(text)}
          </h5>,
        )
      }
      i++
      continue
    }

    // Blockquote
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
            <p key={idx}>{renderInline(ql)}</p>
          ))}
        </blockquote>,
      )
      continue
    }

    // Unordered or checklist list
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
              <span className={item.checked ? 'line-through opacity-65' : ''}>
                {renderInline(item.text)}
              </span>
            </li>
          ))}
        </ul>,
      )
      continue
    }

    // Ordered list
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
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>,
      )
      continue
    }

    // Paragraph
    const paraLines: string[] = [line]
    i++
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3}\s+|```|\s*>\s?|\s*[-*]\s+|\s*\d+\.\s+)/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    elements.push(
      <p key={key++} className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
        {renderInline(paraLines.join(' '))}
      </p>,
    )
  }

  return <div className={`space-y-2.5 ${className}`}>{elements}</div>
}

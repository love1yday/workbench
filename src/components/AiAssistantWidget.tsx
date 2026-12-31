import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Download,
  HardDrive,
  Inbox,
  Loader2,
  Paperclip,
  Power,
  RefreshCw,
  Send,
  Server,
  Settings2,
  Sparkles,
  Square,
  Target,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import type {
  AssistantCitation,
  AssistantDeviceSettings,
  AssistantEngineMode,
  AssistantMessage,
  AttachmentItem,
  WebGpuMirrorPreset,
  WebGpuModelKey,
  WorkbenchData,
} from '../types'
import {
  retrieveWorkContext,
  type RetrievedWorkContext,
} from '../utils/assistantRetriever'
import { formatRelativeTime } from '../utils/dates'
import {
  checkWebGpuModelCached,
  clearWebGpuModelCache,
  detectWebGpuCapability,
  fetchOllamaModels,
  getWebGpuModelOption,
  getWebGpuState,
  isAbortError,
  isShortFalseRefusal,
  loadWebGpuModel,
  normalizeHttpsMirrorUrl,
  normalizeLocalLlmBaseUrl,
  streamOllamaReply,
  streamWebGpuReply,
  subscribeWebGpuState,
  unloadWebGpuModel,
  updateIdleUnloadMinutes,
  WEBGPU_MODEL_OPTIONS,
  type WebGpuCapability,
} from '../utils/localLlmEngine'
import {
  loadAssistantSettings,
  saveAssistantSettings,
  uid,
} from '../utils/storage'
import { MarkdownView } from './MarkdownView'

export interface AiAssistantWidgetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  data: WorkbenchData
  today: string
  onAppendMessages: (messages: AssistantMessage[]) => void
  onClearMessages: () => void
  onJumpToDate: (dateStr: string, todoId?: string) => void
  onJumpToInbox: (todoId?: string) => void
  onJumpToWeek: (weekStart: string) => void
  onPreviewAttachment: (att: AttachmentItem) => void
  onResolveBlob: (att: AttachmentItem) => Promise<Blob>
  onShowNotice?: (message: string) => void
}

interface StreamingTurnState {
  userMsg: AssistantMessage
  assistantText: string
  engine: AssistantEngineMode
  modelLabel: string
  citations: AssistantCitation[]
  intentSummary: string
}

const STARTER_PROMPTS: readonly string[] = [
  '昨天我做了什么？',
  '今天还剩哪些未完成？',
  '本周目标和完成度如何？',
  '有哪些历史逾期任务？',
  '帮我总结本周工作',
]

const ENGINE_MODE_OPTIONS: ReadonlyArray<{
  mode: AssistantEngineMode
  label: string
}> = [
  { mode: 'local_rules', label: '本地检索' },
  { mode: 'webgpu', label: '浏览器 WebGPU' },
  { mode: 'ollama', label: '本机 Ollama' },
]

const IDLE_UNLOAD_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 3, label: '3 分钟' },
  { value: 5, label: '5 分钟（推荐，省内存不卡开发）' },
  { value: 15, label: '15 分钟' },
  { value: 0, label: '不自动卸载' },
]

function getOllamaCorsOrigin(): string {
  return typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
    ? window.location.origin
    : 'https://love1yday.github.io'
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to textarea copy below
  }
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch {
    return false
  }
}

export const AiAssistantWidget: React.FC<AiAssistantWidgetProps> = ({
  open,
  onOpenChange,
  data,
  today,
  onAppendMessages,
  onClearMessages,
  onJumpToDate,
  onJumpToInbox,
  onJumpToWeek,
  onPreviewAttachment,
  onResolveBlob,
  onShowNotice,
}) => {
  const webgpuState = useSyncExternalStore(subscribeWebGpuState, getWebGpuState)

  const [settings, setSettings] = useState<AssistantDeviceSettings>(() =>
    loadAssistantSettings(),
  )
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [corsHelpOpen, setCorsHelpOpen] = useState(false)

  // WebGPU lazy capability & cache probes
  const [webgpuCap, setWebgpuCap] = useState<WebGpuCapability | null>(null)
  const [cacheCheckNonce, setCacheCheckNonce] = useState(0)
  const [cacheCheckResult, setCacheCheckResult] = useState<{
    key: string
    cached: boolean
  }>({ key: '', cached: false })
  const [isClearingCache, setIsClearingCache] = useState(false)

  // Ollama probe state
  const [ollamaDetecting, setOllamaDetecting] = useState(false)
  const [ollamaModels, setOllamaModels] = useState<string[]>([])
  const [ollamaProbeMsg, setOllamaProbeMsg] = useState<{
    tone: 'success' | 'warn' | 'error'
    text: string
  } | null>(null)

  // Chat composer & streaming state
  const [input, setInput] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [streamingState, setStreamingState] = useState<StreamingTurnState | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const isBusyRef = useRef(false)
  const isMountedRef = useRef(true)
  const abortControllerRef = useRef<AbortController | null>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const copyTimerRef = useRef<number | null>(null)

  const persistedMessages = useMemo(
    () => data.assistantMessages ?? [],
    [data.assistantMessages],
  )

  const attachmentMap = useMemo(
    () => new Map(data.attachments.map((att) => [att.id, att])),
    [data.attachments],
  )

  const todoMap = useMemo(
    () => new Map(data.todos.map((t) => [t.id, t])),
    [data.todos],
  )

  const selectedWebGpuOption = useMemo(
    () => getWebGpuModelOption(settings.webgpuModelKey),
    [settings.webgpuModelKey],
  )

  const updateSettings = useCallback(
    (updater: (prev: AssistantDeviceSettings) => AssistantDeviceSettings) => {
      setSettings((prev) => {
        const next = updater(prev)
        saveAssistantSettings(next)
        return next
      })
    },
    [],
  )

  // Abort in-flight generation and clean timers on unmount
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      abortControllerRef.current?.abort()
      abortControllerRef.current = null
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  // Handle Escape cleanly when dialog is open and no higher-priority modal is open
  useEffect(() => {
    if (!open) return
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key !== 'Escape') return
      const otherDialogOpen = Array.from(document.querySelectorAll('[role="dialog"]')).some(
        (el) => el.id !== 'ai-assistant-dialog',
      )
      if (otherDialogOpen) return
      e.preventDefault()
      onOpenChange(false)
    }
    document.addEventListener('keydown', handleGlobalKeyDown)
    return () => document.removeEventListener('keydown', handleGlobalKeyDown)
  }, [open, onOpenChange])

  // Lazy-detect WebGPU capability when user opens WebGPU settings
  useEffect(() => {
    if (!open || !settingsOpen || settings.mode !== 'webgpu') return
    if (webgpuCap !== null) return
    let cancelled = false
    void detectWebGpuCapability().then((cap) => {
      if (!cancelled) setWebgpuCap(cap)
    })
    return () => {
      cancelled = true
    }
  }, [open, settingsOpen, settings.mode, webgpuCap])

  const normalizedCustomMirror = normalizeHttpsMirrorUrl(settings.customHfMirrorUrl)
  const isCustomMirrorInvalid =
    settings.webgpuMirrorPreset === 'custom' && !normalizedCustomMirror

  const mirrorSignature =
    settings.webgpuMirrorPreset === 'custom'
      ? `custom|${normalizedCustomMirror ?? ''}`
      : settings.webgpuMirrorPreset

  const cacheCheckKey =
    open && settingsOpen && settings.mode === 'webgpu' && !isCustomMirrorInvalid
      ? `${settings.webgpuModelKey}|${mirrorSignature}|${cacheCheckNonce}|${webgpuState.status}`
      : ''

  // Check whether the selected WebGPU model is already cached locally (debounced for URL edits)
  useEffect(() => {
    if (!cacheCheckKey) return
    let cancelled = false
    const timerId = window.setTimeout(() => {
      void checkWebGpuModelCached(settings).then((cached) => {
        if (!cancelled) {
          setCacheCheckResult({ key: cacheCheckKey, cached })
        }
      })
    }, 180)
    return () => {
      cancelled = true
      window.clearTimeout(timerId)
    }
  }, [cacheCheckKey, settings])

  const isCheckingCache = Boolean(cacheCheckKey) && cacheCheckResult.key !== cacheCheckKey
  const isModelCached =
    Boolean(cacheCheckKey) && cacheCheckResult.key === cacheCheckKey
      ? cacheCheckResult.cached
      : false

  const isThisWebGpuModelLoaded =
    webgpuState.status === 'ready' && webgpuState.modelKey === settings.webgpuModelKey
  const isAnyWebGpuModelLoaded = webgpuState.status === 'ready'
  const isWebGpuLoading = webgpuState.status === 'loading'

  // Focus composer when opening panel (unless settings drawer is open)
  useEffect(() => {
    if (open && !settingsOpen) {
      textareaRef.current?.focus()
    }
  }, [open, settingsOpen])

  // Auto-scroll chat log to bottom on open, new persisted message, or streaming chunk
  useEffect(() => {
    if (!open) return
    const el = messagesContainerRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [open, persistedMessages.length, streamingState?.userMsg.id, streamingState?.assistantText])

  const markCopied = useCallback((key: string) => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    setCopiedKey(key)
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      setCopiedKey((prev) => (prev === key ? null : prev))
    }, 1800)
  }, [])

  const handleCopyText = useCallback(
    async (key: string, text: string, notice?: string) => {
      const ok = await copyTextToClipboard(text)
      if (ok) {
        markCopied(key)
        if (notice) onShowNotice?.(notice)
      }
    },
    [markCopied, onShowNotice],
  )

  const resetTextareaHeight = useCallback(() => {
    const el = textareaRef.current
    if (el) {
      el.style.height = 'auto'
    }
  }, [])

  const handleStop = useCallback(() => {
    abortControllerRef.current?.abort()
  }, [])

  const handleSend = useCallback(
    async (overrideText?: string) => {
      const query = (overrideText ?? input).trim()
      if (!query || isBusyRef.current) return

      isBusyRef.current = true
      setIsSubmitting(true)
      if (overrideText === undefined) {
        setInput('')
        resetTextareaHeight()
      }

      const userNowMs = Date.now()
      const userMsg: AssistantMessage = {
        id: uid('msg'),
        role: 'user',
        content: query,
        createdAt: new Date(userNowMs).toISOString(),
      }

      const recentHistory = (data.assistantMessages ?? []).slice(-6).map((m) => ({
        role: m.role,
        content: m.content,
      }))

      let retrieved: RetrievedWorkContext
      try {
        retrieved = await retrieveWorkContext(query, data, today)
      } catch {
        isBusyRef.current = false
        if (isMountedRef.current) setIsSubmitting(false)
        onShowNotice?.('检索工作台记录时出现异常，请重试')
        return
      }

      if (!isMountedRef.current) {
        isBusyRef.current = false
        return
      }

      const makeAssistantTimestamp = () =>
        new Date(Math.max(Date.now(), userNowMs + 1)).toISOString()

      const currentWebGpu = getWebGpuState()
      const useWebGpu =
        settings.mode === 'webgpu' &&
        currentWebGpu.status === 'ready' &&
        currentWebGpu.modelKey === settings.webgpuModelKey
      const useOllama =
        settings.mode === 'ollama' && settings.ollamaModel.trim().length > 0

      if (!useWebGpu && !useOllama) {
        const modelLabel =
          settings.mode === 'webgpu'
            ? '本地检索（WebGPU 未加载）'
            : settings.mode === 'ollama'
              ? '本地检索（Ollama 未配置）'
              : '本地检索'
        const assistantMsg: AssistantMessage = {
          id: uid('msg'),
          role: 'assistant',
          content: retrieved.instantReply,
          createdAt: makeAssistantTimestamp(),
          engine: 'local_rules',
          modelLabel,
          citations: retrieved.citations.length > 0 ? retrieved.citations : undefined,
        }
        onAppendMessages([userMsg, assistantMsg])
        isBusyRef.current = false
        setIsSubmitting(false)
        return
      }

      const engine: AssistantEngineMode = useWebGpu ? 'webgpu' : 'ollama'
      const modelLabel = useWebGpu
        ? getWebGpuModelOption(settings.webgpuModelKey).shortLabel
        : `Ollama · ${settings.ollamaModel.trim()}`

      const controller = new AbortController()
      abortControllerRef.current = controller

      let latestVisibleText = ''
      setStreamingState({
        userMsg,
        assistantText: '',
        engine,
        modelLabel,
        citations: retrieved.citations,
        intentSummary: retrieved.intentSummary,
      })

      try {
        const streamFn = useWebGpu ? streamWebGpuReply : streamOllamaReply
        const finalText = await streamFn({
          settings,
          question: query,
          today,
          promptContext: retrieved.promptContext,
          matchedCount: retrieved.matchedCount,
          history: recentHistory,
          signal: controller.signal,
          onToken: (fullVisibleText) => {
            latestVisibleText = fullVisibleText
            if (!isMountedRef.current) return
            setStreamingState((prev) =>
              prev ? { ...prev, assistantText: fullVisibleText } : prev,
            )
          },
        })

        if (!isMountedRef.current) return

        const cleanedFinal = finalText.trim()
        const isBogusRefusal = retrieved.matchedCount > 0 && isShortFalseRefusal(cleanedFinal)
        const useFallback = !cleanedFinal || isBogusRefusal
        const assistantMsg: AssistantMessage = {
          id: uid('msg'),
          role: 'assistant',
          content: useFallback ? retrieved.instantReply : cleanedFinal,
          createdAt: makeAssistantTimestamp(),
          engine: useFallback ? 'local_rules' : engine,
          modelLabel: useFallback
            ? isBogusRefusal
              ? '本地检索（已修正小模型误判）'
              : '本地检索（模型返回空结果）'
            : modelLabel,
          citations: retrieved.citations.length > 0 ? retrieved.citations : undefined,
        }
        onAppendMessages([userMsg, assistantMsg])
      } catch (err) {
        if (!isMountedRef.current) return
        if (controller.signal.aborted || isAbortError(err)) {
          const partial = latestVisibleText.trim()
          if (partial) {
            const stoppedMsg: AssistantMessage = {
              id: uid('msg'),
              role: 'assistant',
              content: `${partial}\n\n*（已停止生成）*`,
              createdAt: makeAssistantTimestamp(),
              engine,
              modelLabel,
              citations: retrieved.citations.length > 0 ? retrieved.citations : undefined,
            }
            onAppendMessages([userMsg, stoppedMsg])
          } else {
            const fallbackMsg: AssistantMessage = {
              id: uid('msg'),
              role: 'assistant',
              content: `> 已停止模型生成，以下为本地精准检索结果：\n\n${retrieved.instantReply}`,
              createdAt: makeAssistantTimestamp(),
              engine: 'local_rules',
              modelLabel: '本地检索（已停止生成）',
              citations: retrieved.citations.length > 0 ? retrieved.citations : undefined,
            }
            onAppendMessages([userMsg, fallbackMsg])
          }
        } else {
          const errMsg = err instanceof Error ? err.message : String(err || '未知异常')
          const fallbackMsg: AssistantMessage = {
            id: uid('msg'),
            role: 'assistant',
            content: `> 本地模型生成异常（${errMsg}），已自动切换精准检索结果：\n\n${retrieved.instantReply}`,
            createdAt: makeAssistantTimestamp(),
            engine: 'local_rules',
            modelLabel: '本地检索（自动降级）',
            citations: retrieved.citations.length > 0 ? retrieved.citations : undefined,
          }
          onAppendMessages([userMsg, fallbackMsg])
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null
        }
        isBusyRef.current = false
        if (isMountedRef.current) {
          setStreamingState(null)
          setIsSubmitting(false)
        }
      }
    },
    [data, input, onAppendMessages, onShowNotice, resetTextareaHeight, settings, today],
  )

  const handleLoadWebGpu = useCallback(async () => {
    abortControllerRef.current?.abort()
    const res = await loadWebGpuModel(settings)
    if (!isMountedRef.current) return
    if (res.ok) {
      setCacheCheckNonce((n) => n + 1)
      onShowNotice?.(`本地模型 ${getWebGpuModelOption(settings.webgpuModelKey).shortLabel} 已就绪`)
    } else if (res.error && getWebGpuState().status !== 'error') {
      onShowNotice?.(res.error)
    }
  }, [onShowNotice, settings])

  const handleUnloadWebGpu = useCallback(async () => {
    abortControllerRef.current?.abort()
    await unloadWebGpuModel()
    if (!isMountedRef.current) return
    onShowNotice?.('已卸载本地模型并释放内存')
  }, [onShowNotice])

  const handleCancelWebGpuLoad = useCallback(async () => {
    await unloadWebGpuModel('已取消模型加载')
  }, [])

  const handleClearWebGpuCache = useCallback(async () => {
    if (isClearingCache) return
    abortControllerRef.current?.abort()
    setIsClearingCache(true)
    try {
      await clearWebGpuModelCache(settings)
      if (!isMountedRef.current) return
      setCacheCheckNonce((n) => n + 1)
      onShowNotice?.('已清理该模型的本地磁盘缓存')
    } catch (err) {
      if (!isMountedRef.current) return
      const msg = err instanceof Error ? err.message : String(err || '未知错误')
      onShowNotice?.(`清理模型缓存失败：${msg}`)
    } finally {
      if (isMountedRef.current) setIsClearingCache(false)
    }
  }, [isClearingCache, onShowNotice, settings])

  const handleDetectOllama = useCallback(async () => {
    if (ollamaDetecting) return
    setOllamaDetecting(true)
    setOllamaProbeMsg(null)
    try {
      const res = await fetchOllamaModels(settings.ollamaBaseUrl)
      if (!isMountedRef.current) return
      if (res.ok) {
        setOllamaModels(res.models)
        if (res.models.length > 0) {
          if (!settings.ollamaModel.trim()) {
            const firstModel = res.models[0]
            updateSettings((prev) => ({ ...prev, ollamaModel: firstModel }))
          }
          setOllamaProbeMsg({
            tone: 'success',
            text: `已连接，检测到 ${res.models.length} 个本地模型`,
          })
        } else {
          setOllamaProbeMsg({
            tone: 'warn',
            text: '已连接服务，但未检测到已拉取的模型（请先在终端运行 ollama pull）。',
          })
        }
      } else {
        setCorsHelpOpen(true)
        setOllamaProbeMsg({
          tone: 'error',
          text: res.error || '无法连接本机模型服务。',
        })
      }
    } finally {
      if (isMountedRef.current) setOllamaDetecting(false)
    }
  }, [ollamaDetecting, settings.ollamaBaseUrl, settings.ollamaModel, updateSettings])

  const handleCitationClick = useCallback(
    (citation: AssistantCitation) => {
      const maybeCloseMobile = () => {
        if (typeof window !== 'undefined' && window.innerWidth < 768) {
          onOpenChange(false)
        }
      }

      switch (citation.kind) {
        case 'date': {
          if (!citation.date) return
          onJumpToDate(citation.date)
          maybeCloseMobile()
          break
        }
        case 'todo':
        case 'inbox': {
          if (citation.todoId) {
            const liveTodo = todoMap.get(citation.todoId)
            if (!liveTodo) return
            if (liveTodo.date === '') {
              onJumpToInbox(liveTodo.id)
            } else {
              onJumpToDate(liveTodo.date, liveTodo.id)
            }
            maybeCloseMobile()
            break
          }
          if (citation.kind === 'inbox') {
            onJumpToInbox()
            maybeCloseMobile()
          } else if (citation.date) {
            onJumpToDate(citation.date)
            maybeCloseMobile()
          }
          break
        }
        case 'goal':
        case 'week': {
          if (!citation.weekStart) return
          onJumpToWeek(citation.weekStart)
          maybeCloseMobile()
          break
        }
        case 'file': {
          if (!citation.attachmentId) return
          const att = attachmentMap.get(citation.attachmentId)
          if (!att) return
          onPreviewAttachment(att)
          maybeCloseMobile()
          break
        }
      }
    },
    [
      attachmentMap,
      onJumpToDate,
      onJumpToInbox,
      onJumpToWeek,
      onOpenChange,
      onPreviewAttachment,
      todoMap,
    ],
  )

  // Header status badge + launcher live dot
  const statusInfo = useMemo(() => {
    if (settings.mode === 'webgpu') {
      if (isWebGpuLoading) {
        const pct = Math.round(webgpuState.progress * 100)
        return {
          dot: 'bg-blue-500 animate-pulse',
          text: `加载中 ${pct}%`,
        }
      }
      if (isThisWebGpuModelLoaded && webgpuState.modelKey) {
        const opt = getWebGpuModelOption(webgpuState.modelKey)
        return {
          dot: 'bg-emerald-500',
          text: `WebGPU · ${opt.shortLabel} 已就绪`,
        }
      }
      return {
        dot: 'bg-zinc-400',
        text: '未加载（当前走本地检索）',
      }
    }

    if (settings.mode === 'ollama') {
      const modelName = settings.ollamaModel.trim()
      return {
        dot: modelName ? 'bg-blue-500' : 'bg-zinc-400',
        text: `Ollama · ${modelName || '未选模型'}`,
      }
    }

    return {
      dot: 'bg-zinc-400',
      text: '本地精准检索 · 0内存',
    }
  }, [
    isThisWebGpuModelLoaded,
    isWebGpuLoading,
    settings.mode,
    settings.ollamaModel,
    webgpuState.modelKey,
    webgpuState.progress,
  ])

  const launcherDotClass = useMemo(() => {
    if (isWebGpuLoading || Boolean(streamingState)) return 'bg-blue-500 animate-pulse'
    if (isAnyWebGpuModelLoaded) return 'bg-emerald-500'
    if (settings.mode === 'ollama' && settings.ollamaModel.trim()) return 'bg-blue-500'
    return 'bg-zinc-400'
  }, [
    isAnyWebGpuModelLoaded,
    isWebGpuLoading,
    settings.mode,
    settings.ollamaModel,
    streamingState,
  ])

  const renderCitations = (citations?: AssistantCitation[]) => {
    if (!citations || citations.length === 0) return null
    return (
      <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[var(--border-hairline)]/80 pt-2">
        {citations.map((c, idx) => {
          const fileAttachment =
            c.kind === 'file' && c.attachmentId
              ? attachmentMap.get(c.attachmentId)
              : undefined
          const isDeletedFile = c.kind === 'file' && !fileAttachment

          const liveTodo =
            (c.kind === 'todo' || c.kind === 'inbox') && c.todoId
              ? todoMap.get(c.todoId)
              : undefined
          const isDeletedTodo =
            (c.kind === 'todo' || c.kind === 'inbox') && Boolean(c.todoId) && !liveTodo

          const isDisabled =
            isDeletedFile ||
            isDeletedTodo ||
            (c.kind === 'todo' && !c.todoId && !c.date) ||
            (c.kind === 'date' && !c.date) ||
            ((c.kind === 'goal' || c.kind === 'week') && !c.weekStart)

          const Icon =
            c.kind === 'date'
              ? Calendar
              : c.kind === 'todo' || c.kind === 'inbox'
                ? liveTodo
                  ? liveTodo.date === ''
                    ? Inbox
                    : CheckCircle2
                  : c.kind === 'inbox'
                    ? Inbox
                    : CheckCircle2
                : c.kind === 'file'
                  ? Paperclip
                  : Target

          const tooltip = isDeletedFile
            ? '该附件已被删除'
            : isDeletedTodo
              ? '该任务已被删除'
              : `跳转到：${c.label}`

          return (
            <button
              key={`${c.kind}-${c.todoId ?? c.attachmentId ?? c.date ?? c.weekStart ?? idx}-${idx}`}
              type="button"
              disabled={isDisabled}
              onClick={() => handleCitationClick(c)}
              title={tooltip}
              className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                isDisabled
                  ? 'cursor-not-allowed border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-muted)] line-through opacity-55'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-blue-500/40 hover:bg-blue-500/8 hover:text-blue-700 dark:hover:text-blue-300'
              }`}
            >
              <Icon className="h-3 w-3 shrink-0 opacity-75" />
              <span className="truncate">{c.label}</span>
            </button>
          )
        })}
      </div>
    )
  }

  // Floating Launcher Button (collapsed state)
  if (!open) {
    return (
      <div className="fixed right-4 bottom-[4.5rem] z-40 md:right-6 md:bottom-6">
        <button
          id="btn-open-ai-assistant"
          type="button"
          onClick={() => onOpenChange(true)}
          aria-label="打开工作台 AI 助手"
          title="工作台本地 AI 小助手"
          className="group relative flex h-12 w-12 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)]/95 text-[var(--text-primary)] shadow-lg backdrop-blur transition-all hover:-translate-y-0.5 hover:border-blue-500/45 hover:shadow-xl md:h-11 md:w-auto md:gap-2 md:px-3.5"
        >
          <span className="relative flex h-7 w-7 items-center justify-center rounded-full bg-zinc-900 text-white transition-transform group-hover:scale-105 dark:bg-zinc-100 dark:text-zinc-900">
            <Sparkles className="h-3.5 w-3.5" />
            <span
              className={`absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg-surface)] ${launcherDotClass}`}
            />
          </span>
          <span className="hidden pr-0.5 text-xs font-semibold tracking-tight md:inline">
            AI 小助手
          </span>
        </button>
      </div>
    )
  }

  const isOllamaUrlInvalid =
    settings.ollamaBaseUrl.trim().length > 0 &&
    !normalizeLocalLlmBaseUrl(settings.ollamaBaseUrl)

  const ollamaCorsOrigin = getOllamaCorsOrigin()
  const ollamaCorsMacosCmd = `launchctl setenv OLLAMA_ORIGINS "${ollamaCorsOrigin}"`
  const ollamaCorsCliCmd = `OLLAMA_ORIGINS="${ollamaCorsOrigin}" ollama serve`

  const loadedOtherModelOption =
    isAnyWebGpuModelLoaded &&
    webgpuState.modelKey &&
    webgpuState.modelKey !== settings.webgpuModelKey
      ? getWebGpuModelOption(webgpuState.modelKey)
      : null

  return (
    <div
      id="ai-assistant-dialog"
      role="dialog"
      aria-label="本地 AI 工作小助手"
      className="fixed inset-x-3 top-16 bottom-[4.5rem] z-40 flex flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl md:inset-auto md:right-6 md:bottom-6 md:h-[560px] md:max-h-[calc(100vh-3rem)] md:w-[400px] md:max-w-[calc(100vw-3rem)]"
    >
      {/* Header Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
              AI 工作小助手
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusInfo.dot}`} />
              <span className="truncate tabular-nums">{statusInfo.text}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            id="btn-assistant-settings"
            type="button"
            onClick={() => setSettingsOpen((prev) => !prev)}
            aria-expanded={settingsOpen}
            aria-label="切换引擎与模型设置"
            title="引擎与模型设置"
            className={`rounded-lg p-1.5 transition-colors ${
              settingsOpen
                ? 'bg-[var(--bg-subtle)] text-blue-600 dark:text-blue-400'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Settings2 className="h-4 w-4" />
          </button>

          <button
            id="btn-assistant-clear"
            type="button"
            disabled={persistedMessages.length === 0 || isSubmitting || Boolean(streamingState)}
            onClick={onClearMessages}
            aria-label="清空对话记录"
            title="清空对话（支持 5 秒撤销）"
            className="rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-rose-600 disabled:opacity-35 dark:hover:text-rose-400"
          >
            <Trash2 className="h-4 w-4" />
          </button>

          <button
            id="btn-assistant-close"
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="收起 AI 小助手"
            title="收起 (Esc)"
            className="rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Collapsible Engine Settings Panel */}
      {settingsOpen && (
        <div className="max-h-[62%] shrink-0 space-y-3 overflow-y-auto border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)]/55 px-3.5 py-3 text-xs">
          {/* 3-Mode Segmented Control */}
          <div
            role="radiogroup"
            aria-label="推理引擎模式"
            className="grid grid-cols-3 gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5"
          >
            {ENGINE_MODE_OPTIONS.map((opt) => {
              const active = settings.mode === opt.mode
              return (
                <button
                  key={opt.mode}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => updateSettings((prev) => ({ ...prev, mode: opt.mode }))}
                  className={`rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors ${
                    active
                      ? 'bg-zinc-900 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-900'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>

          {/* Mode 1: Local Deterministic Rules */}
          {settings.mode === 'local_rules' && (
            <div className="space-y-2">
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                纯前端确定性中文检索，零下载、占 0 MB 内存、电脑与手机通用；支持查任意日期、周目标、完成率、逾期、收集箱、笔记与本地文本附件。
              </div>
              {isAnyWebGpuModelLoaded && webgpuState.modelKey && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
                  <span className="truncate">
                    后台仍驻留 {getWebGpuModelOption(webgpuState.modelKey).shortLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleUnloadWebGpu()}
                    className="shrink-0 rounded-md border border-amber-500/30 bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
                  >
                    卸载释放内存
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Mode 2: Browser WebGPU (WebLLM) */}
          {settings.mode === 'webgpu' && (
            <div className="space-y-2.5">
              {/* Capability Status */}
              {webgpuCap === null ? (
                <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>正在检测浏览器 WebGPU 硬件能力…</span>
                </div>
              ) : webgpuCap.supported ? (
                <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                  <Cpu className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    ✓ 已支持 WebGPU · {webgpuCap.hasF16 ? 'FP16 硬件加速' : 'FP32 兼容模式'}
                  </span>
                </div>
              ) : (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    {webgpuCap.reason || '当前浏览器暂不支持 WebGPU。'}
                    提问时将自动降级为本地精准检索。
                  </span>
                </div>
              )}

              {/* Model Selector */}
              <div className="space-y-1">
                <label
                  htmlFor="select-webgpu-model"
                  className="block text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  本地模型
                </label>
                <select
                  id="select-webgpu-model"
                  value={settings.webgpuModelKey}
                  disabled={isWebGpuLoading}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      webgpuModelKey: e.target.value as WebGpuModelKey,
                    }))
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none disabled:opacity-60"
                >
                  {WEBGPU_MODEL_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {selectedWebGpuOption.ramHint} · {selectedWebGpuOption.description}
                </div>
              </div>

              {/* Mirror Source */}
              <div className="space-y-1">
                <label
                  htmlFor="select-webgpu-mirror"
                  className="block text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  下载镜像源
                </label>
                <select
                  id="select-webgpu-mirror"
                  value={settings.webgpuMirrorPreset}
                  disabled={isWebGpuLoading}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      webgpuMirrorPreset: e.target.value as WebGpuMirrorPreset,
                    }))
                  }
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none disabled:opacity-60"
                >
                  <option value="hf_mirror">国内直连加速（魔搭社区 ModelScope · 推荐）</option>
                  <option value="official">Hugging Face 官方（海外直连/代理）</option>
                  <option value="custom">自定义 HTTPS 镜像（需支持浏览器 CORS）</option>
                </select>

                {settings.webgpuMirrorPreset === 'custom' && (
                  <div className="space-y-1 pt-1">
                    <input
                      id="input-webgpu-custom-mirror"
                      type="url"
                      value={settings.customHfMirrorUrl}
                      disabled={isWebGpuLoading}
                      onChange={(e) =>
                        updateSettings((prev) => ({
                          ...prev,
                          customHfMirrorUrl: e.target.value,
                        }))
                      }
                      placeholder="https://your-cors-mirror.example.com"
                      spellCheck={false}
                      className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none disabled:opacity-60"
                    />
                    {isCustomMirrorInvalid && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-300">
                        请填写有效的 https:// 镜像地址（需支持浏览器 CORS，不含查询参数或账号信息）
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Idle Auto-Unload */}
              <div className="space-y-1">
                <label
                  htmlFor="select-webgpu-idle"
                  className="block text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  闲置自动卸载（省内存）
                </label>
                <select
                  id="select-webgpu-idle"
                  value={settings.idleUnloadMinutes}
                  onChange={(e) => {
                    const nextMinutes = Number(e.target.value)
                    updateSettings((prev) => ({ ...prev, idleUnloadMinutes: nextMinutes }))
                    updateIdleUnloadMinutes(nextMinutes)
                  }}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none"
                >
                  {IDLE_UNLOAD_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Cache Status + Action Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                  <HardDrive className="h-3 w-3 text-[var(--text-muted)]" />
                  {isCheckingCache ? (
                    '检测本地缓存…'
                  ) : isModelCached || isThisWebGpuModelLoaded ? (
                    <span className="text-emerald-700 dark:text-emerald-300">已缓存到本地磁盘</span>
                  ) : (
                    <span>首次需下载（{selectedWebGpuOption.downloadHint}）</span>
                  )}
                </span>

                {loadedOtherModelOption && (
                  <span className="text-[11px] text-amber-700 dark:text-amber-300">
                    当前驻留：{loadedOtherModelOption.shortLabel}
                  </span>
                )}
              </div>

              {/* Progress Bar while loading */}
              {isWebGpuLoading && (
                <div className="space-y-1.5 rounded-lg border border-blue-500/25 bg-blue-500/8 px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-blue-700 dark:text-blue-300">
                    <span className="truncate font-medium">
                      {webgpuState.progressText || '正在加载模型…'}
                    </span>
                    <span className="shrink-0 font-mono tabular-nums">
                      {Math.round(webgpuState.progress * 100)}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-blue-500/20">
                    <div
                      className="h-full rounded-full bg-blue-600 transition-all duration-200 dark:bg-blue-400"
                      style={{
                        width: `${Math.max(4, Math.min(100, Math.round(webgpuState.progress * 100)))}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center gap-1.5">
                {!isThisWebGpuModelLoaded && (
                  <button
                    id="btn-webgpu-load"
                    type="button"
                    disabled={
                      isWebGpuLoading ||
                      isClearingCache ||
                      isCustomMirrorInvalid ||
                      (webgpuCap !== null && !webgpuCap.supported)
                    }
                    onClick={() => void handleLoadWebGpu()}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-45 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                  >
                    {isWebGpuLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {isWebGpuLoading
                        ? '正在加载…'
                        : isAnyWebGpuModelLoaded
                          ? '切换并加载模型'
                          : isModelCached
                            ? '从缓存加载模型'
                            : '下载并加载模型'}
                    </span>
                  </button>
                )}

                {isWebGpuLoading && (
                  <button
                    type="button"
                    onClick={() => void handleCancelWebGpuLoad()}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    取消
                  </button>
                )}

                {isAnyWebGpuModelLoaded && (
                  <button
                    id="btn-webgpu-unload"
                    type="button"
                    onClick={() => void handleUnloadWebGpu()}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <Power className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                    卸载释放内存
                  </button>
                )}

                {(isModelCached || isThisWebGpuModelLoaded) && !isWebGpuLoading && (
                  <button
                    id="btn-webgpu-clear-cache"
                    type="button"
                    disabled={isClearingCache}
                    onClick={() => void handleClearWebGpuCache()}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-rose-500/35 hover:text-rose-600 disabled:opacity-50 dark:hover:text-rose-400"
                  >
                    {isClearingCache ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Trash2 className="h-3 w-3" />
                    )}
                    清理磁盘缓存
                  </button>
                )}
              </div>

              {/* Notices / Errors */}
              {webgpuState.autoUnloadedNotice && (
                <div className="rounded-lg border border-blue-500/25 bg-blue-500/10 px-2.5 py-1.5 text-[11px] text-blue-700 dark:text-blue-300">
                  {webgpuState.autoUnloadedNotice}
                </div>
              )}

              {webgpuState.error && (
                <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-rose-700 dark:text-rose-300">
                  {webgpuState.error}
                </div>
              )}
            </div>
          )}

          {/* Mode 3: Local Ollama / LM Studio */}
          {settings.mode === 'ollama' && (
            <div className="space-y-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="input-ollama-base-url"
                    className="text-[11px] font-medium text-[var(--text-secondary)]"
                  >
                    本机 OpenAI 兼容地址
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        updateSettings((prev) => ({
                          ...prev,
                          ollamaBaseUrl: 'http://127.0.0.1:11434/v1',
                        }))
                      }
                      className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] transition-colors hover:border-blue-500/40 hover:text-[var(--text-primary)]"
                    >
                      Ollama :11434
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateSettings((prev) => ({
                          ...prev,
                          ollamaBaseUrl: 'http://127.0.0.1:1234/v1',
                        }))
                      }
                      className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] transition-colors hover:border-blue-500/40 hover:text-[var(--text-primary)]"
                    >
                      LM Studio :1234
                    </button>
                  </div>
                </div>
                <input
                  id="input-ollama-base-url"
                  type="url"
                  value={settings.ollamaBaseUrl}
                  onChange={(e) =>
                    updateSettings((prev) => ({ ...prev, ollamaBaseUrl: e.target.value }))
                  }
                  placeholder="http://127.0.0.1:11434/v1"
                  spellCheck={false}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                />
                {isOllamaUrlInvalid && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300">
                    请输入有效的 http:// 或 https:// 地址（通常以 /v1 结尾）
                  </div>
                )}
              </div>

              <button
                id="btn-ollama-detect"
                type="button"
                disabled={ollamaDetecting || isOllamaUrlInvalid}
                onClick={() => void handleDetectOllama()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                {ollamaDetecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>{ollamaDetecting ? '正在检测连接…' : '检测连接并获取模型'}</span>
              </button>

              {ollamaProbeMsg && (
                <div
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed ${
                    ollamaProbeMsg.tone === 'success'
                      ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : ollamaProbeMsg.tone === 'warn'
                        ? 'border-amber-500/25 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                        : 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {ollamaProbeMsg.text}
                </div>
              )}

              {/* Detected model dropdown + manual fallback */}
              <div className="space-y-1.5">
                <label
                  htmlFor={ollamaModels.length > 0 ? 'select-ollama-model' : 'input-ollama-model'}
                  className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  <Server className="h-3 w-3 text-[var(--text-muted)]" />
                  使用模型
                </label>

                {ollamaModels.length > 0 && (
                  <select
                    id="select-ollama-model"
                    value={ollamaModels.includes(settings.ollamaModel) ? settings.ollamaModel : ''}
                    onChange={(e) => {
                      if (e.target.value) {
                        updateSettings((prev) => ({ ...prev, ollamaModel: e.target.value }))
                      }
                    }}
                    className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-blue-500 focus:outline-none"
                  >
                    {!ollamaModels.includes(settings.ollamaModel) && (
                      <option value="">从检测到的模型中选择…</option>
                    )}
                    {ollamaModels.map((modelName) => (
                      <option key={modelName} value={modelName}>
                        {modelName}
                      </option>
                    ))}
                  </select>
                )}

                <input
                  id="input-ollama-model"
                  type="text"
                  value={settings.ollamaModel}
                  onChange={(e) =>
                    updateSettings((prev) => ({ ...prev, ollamaModel: e.target.value }))
                  }
                  placeholder="手动输入模型名，例如 qwen3:1.7b / qwen2.5:3b"
                  spellCheck={false}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-blue-500 focus:outline-none"
                />
              </div>

              {/* Disable Thinking Toggle */}
              <label
                htmlFor="checkbox-ollama-disable-thinking"
                className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--text-secondary)] select-none"
              >
                <input
                  id="checkbox-ollama-disable-thinking"
                  type="checkbox"
                  checked={settings.ollamaDisableThinking}
                  onChange={(e) =>
                    updateSettings((prev) => ({
                      ...prev,
                      ollamaDisableThinking: e.target.checked,
                    }))
                  }
                  className="h-3.5 w-3.5 rounded border-[var(--border-strong)] accent-blue-600"
                />
                <span>关闭深度思考模式（推荐，回复更快）</span>
              </label>

              {/* Compact CORS Setup Helper */}
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
                <button
                  type="button"
                  onClick={() => setCorsHelpOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Terminal className="h-3 w-3 text-[var(--text-muted)]" />
                    Ollama 跨域允许（CORS）启动命令
                  </span>
                  {corsHelpOpen ? (
                    <ChevronUp className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  )}
                </button>

                {corsHelpOpen && (
                  <div className="space-y-2 border-t border-[var(--border-hairline)] px-2.5 py-2 text-[10px]">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[var(--text-muted)]">
                        <span>macOS 桌面应用（执行后重启 Ollama）</span>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText(
                              'cors-macos',
                              ollamaCorsMacosCmd,
                              '已复制 macOS CORS 命令',
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          {copiedKey === 'cors-macos' ? (
                            <>
                              <Check className="h-2.5 w-2.5 text-emerald-500" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="h-2.5 w-2.5" />
                              复制命令
                            </>
                          )}
                        </button>
                      </div>
                      <code className="block overflow-x-auto rounded bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)]">
                        {ollamaCorsMacosCmd}
                      </code>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[var(--text-muted)]">
                        <span>终端单次启动</span>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText(
                              'cors-cli',
                              ollamaCorsCliCmd,
                              '已复制终端启动命令',
                            )
                          }
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          {copiedKey === 'cors-cli' ? (
                            <>
                              <Check className="h-2.5 w-2.5 text-emerald-500" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="h-2.5 w-2.5" />
                              复制命令
                            </>
                          )}
                        </button>
                      </div>
                      <code className="block overflow-x-auto rounded bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[10px] text-[var(--text-primary)]">
                        {ollamaCorsCliCmd}
                      </code>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Chat Message Stream */}
      <div
        ref={messagesContainerRef}
        className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3.5"
      >
        {persistedMessages.length === 0 && !streamingState ? (
          <div className="flex h-full flex-col justify-center space-y-4 py-4">
            <div className="space-y-1.5 text-center">
              <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-primary)]">
                <Sparkles className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              </div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                随时问我你的工作台记录
              </div>
              <p className="mx-auto max-w-[300px] text-xs leading-relaxed text-[var(--text-muted)]">
                全部检索与本地模型推理均在当前设备完成，不上传任何第三方 AI 服务器。
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">试试这样问：</div>
              <div className="flex flex-wrap gap-1.5">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => void handleSend(prompt)}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/70 px-2.5 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:border-blue-500/40 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <>
            {persistedMessages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl rounded-br-md bg-zinc-900 px-3.5 py-2 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-white dark:bg-blue-600 dark:text-white">
                      {msg.content}
                    </div>
                  </div>
                )
              }

              const badgeText =
                msg.modelLabel ||
                (msg.engine === 'webgpu'
                  ? 'WebGPU'
                  : msg.engine === 'ollama'
                    ? 'Ollama'
                    : '本地检索')

              return (
                <div key={msg.id} className="flex justify-start">
                  <div className="w-full max-w-[95%] min-w-0 overflow-hidden rounded-2xl rounded-bl-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)]/65 px-3.5 py-2.5 break-words">
                    <MarkdownView
                      content={msg.content}
                      attachments={data.attachments}
                      onPreviewAttachment={onPreviewAttachment}
                      resolveBlob={onResolveBlob}
                      className="space-y-2 text-[13px]"
                    />

                    {renderCitations(msg.citations)}

                    <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-medium text-[var(--text-secondary)]">
                          {badgeText}
                        </span>
                        <span className="shrink-0 tabular-nums">
                          {formatRelativeTime(msg.createdAt)}
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleCopyText(`msg-${msg.id}`, msg.content)}
                        className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        {copiedKey === `msg-${msg.id}` ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-500" />
                            <span>已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}

            {/* Active Streaming Turn */}
            {streamingState && (
              <>
                <div className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-md bg-zinc-900 px-3.5 py-2 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-white dark:bg-blue-600 dark:text-white">
                    {streamingState.userMsg.content}
                  </div>
                </div>

                <div className="flex justify-start">
                  <div className="w-full max-w-[95%] min-w-0 overflow-hidden rounded-2xl rounded-bl-md border border-blue-500/25 bg-[var(--bg-subtle)]/75 px-3.5 py-2.5 break-words">
                    {streamingState.assistantText ? (
                      <MarkdownView
                        content={streamingState.assistantText}
                        attachments={data.attachments}
                        onPreviewAttachment={onPreviewAttachment}
                        resolveBlob={onResolveBlob}
                        className="space-y-2 text-[13px]"
                      />
                    ) : (
                      <div className="flex items-center gap-2 py-1 text-xs text-[var(--text-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-500" />
                        <span>正在基于工作台记录生成回答…</span>
                      </div>
                    )}

                    {renderCitations(streamingState.citations)}

                    <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                      <span className="inline-flex items-center gap-1 rounded border border-blue-500/25 bg-blue-500/10 px-1.5 py-0.5 font-medium text-blue-700 dark:text-blue-300">
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        {streamingState.modelLabel} · 生成中…
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2.5">
        <div className="flex items-end gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)]/45 px-2.5 py-1.5 focus-within:border-blue-500/60 focus-within:bg-[var(--bg-surface)]">
          <textarea
            ref={textareaRef}
            id="input-ai-assistant"
            rows={1}
            value={input}
            disabled={isSubmitting && !streamingState}
            onChange={(e) => {
              setInput(e.target.value)
              const el = e.target
              el.style.height = 'auto'
              el.style.height = `${Math.min(el.scrollHeight, 96)}px`
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void handleSend()
              }
            }}
            placeholder="问昨天做了什么、本周目标、逾期任务或搜索附件…"
            className="max-h-24 min-h-[24px] flex-1 resize-none bg-transparent py-1 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none disabled:opacity-60"
          />

          {streamingState ? (
            <button
              id="btn-assistant-stop"
              type="button"
              onClick={handleStop}
              aria-label="停止生成"
              title="停止生成"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-600 text-white transition-colors hover:bg-rose-700"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              id="btn-assistant-send"
              type="button"
              disabled={!input.trim() || isSubmitting}
              onClick={() => void handleSend()}
              aria-label="发送问题"
              title="发送 (Enter)"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white transition-colors hover:bg-zinc-800 disabled:opacity-35 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              {isSubmitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
        <div className="mt-1.5 flex items-center justify-between px-0.5 text-[10px] text-[var(--text-muted)]">
          <span>Enter 发送 · Shift+Enter 换行</span>
          <span>数据仅保留在你的设备与私有仓库</span>
        </div>
      </div>
    </div>
  )
}

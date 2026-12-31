import type {
  AppConfig,
  ChatCompletionChunk,
  ChatCompletionMessageParam,
  ChatCompletionRequestStreaming,
  InitProgressReport,
  MLCEngineInterface,
} from '@mlc-ai/web-llm'
import type {
  AssistantDeviceSettings,
  WebGpuMirrorPreset,
  WebGpuModelKey,
} from '../types'

export interface WebGpuModelOption {
  key: WebGpuModelKey
  label: string
  shortLabel: string
  downloadHint: string
  ramHint: string
  description: string
  fp16ModelId: string
  fp32ModelId: string
  isQwen3Family: boolean
}

export const WEBGPU_MODEL_OPTIONS: readonly WebGpuModelOption[] = [
  {
    key: 'qwen35-0.8b',
    label: 'Qwen3.5-0.8B（超轻推荐 · 约 0.5 GB）',
    shortLabel: 'Qwen3.5-0.8B',
    downloadHint: '约 0.5 GB',
    ramHint: '约 1.6 GB 显存/内存',
    description: '下载最快、占用最低，适合日常问答与快速总结，16G 内存设备无压力',
    fp16ModelId: 'Qwen3.5-0.8B-q4f16_1-MLC',
    fp32ModelId: 'Qwen3.5-0.8B-q4f32_1-MLC',
    isQwen3Family: true,
  },
  {
    key: 'qwen35-2b',
    label: 'Qwen3.5-2B（均衡推理 · 约 1.1 GB）',
    shortLabel: 'Qwen3.5-2B',
    downloadHint: '约 1.1 GB',
    ramHint: '约 2.2 GB 显存/内存',
    description: '中文理解与归纳能力更强，适合周报整理与多条记录对比分析',
    fp16ModelId: 'Qwen3.5-2B-q4f16_1-MLC',
    fp32ModelId: 'Qwen3.5-2B-q4f32_1-MLC',
    isQwen3Family: true,
  },
  {
    key: 'qwen25-1.5b',
    label: 'Qwen2.5-1.5B（经典稳定 · 约 1.0 GB）',
    shortLabel: 'Qwen2.5-1.5B',
    downloadHint: '约 1.0 GB',
    ramHint: '约 1.6 GB 显存/内存',
    description: '成熟稳定的中文指令模型，响应直接、适合日常工作台检索归纳',
    fp16ModelId: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    fp32ModelId: 'Qwen2.5-1.5B-Instruct-q4f32_1-MLC',
    isQwen3Family: false,
  },
  {
    key: 'qwen25-3b',
    label: 'Qwen2.5-3B（较强质量 · 约 1.8 GB）',
    shortLabel: 'Qwen2.5-3B',
    downloadHint: '约 1.8 GB',
    ramHint: '约 2.5 GB 显存/内存',
    description: '表达更自然、细节归纳更稳，适合高配桌面设备使用',
    fp16ModelId: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    fp32ModelId: 'Qwen2.5-3B-Instruct-q4f32_1-MLC',
    isQwen3Family: false,
  },
] as const

export function getWebGpuModelOption(key: WebGpuModelKey): WebGpuModelOption {
  return WEBGPU_MODEL_OPTIONS.find((item) => item.key === key) ?? WEBGPU_MODEL_OPTIONS[0]
}

export function resolveWebGpuModelId(modelKey: WebGpuModelKey, hasF16: boolean): string {
  const option = getWebGpuModelOption(modelKey)
  return hasF16 ? option.fp16ModelId : option.fp32ModelId
}

export interface WebGpuCapability {
  supported: boolean
  hasF16: boolean
  reason?: string
}

interface GpuAdapterLike {
  features?: {
    has: (feature: string) => boolean
  }
}

interface GpuNavigatorLike {
  gpu?: {
    requestAdapter: (options?: { powerPreference?: string }) => Promise<GpuAdapterLike | null>
  }
}

let cachedWebGpuCapability: WebGpuCapability | null = null
let pendingCapabilityPromise: Promise<WebGpuCapability> | null = null

export async function detectWebGpuCapability(): Promise<WebGpuCapability> {
  if (cachedWebGpuCapability) {
    return cachedWebGpuCapability
  }
  if (pendingCapabilityPromise) {
    return pendingCapabilityPromise
  }

  pendingCapabilityPromise = (async (): Promise<WebGpuCapability> => {
    if (typeof navigator === 'undefined') {
      return {
        supported: false,
        hasF16: false,
        reason: '当前运行环境不支持浏览器 WebGPU。',
      }
    }

    const gpuNav = navigator as unknown as GpuNavigatorLike
    if (!gpuNav.gpu || typeof gpuNav.gpu.requestAdapter !== 'function') {
      const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '')
      if (isMobile) {
        return {
          supported: false,
          hasF16: false,
          reason: '当前移动设备或浏览器暂不支持 WebGPU，建议使用「本地规则问答」零内存模式。',
        }
      }
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        return {
          supported: false,
          hasF16: false,
          reason: 'WebGPU 仅在 HTTPS 或 localhost 安全上下文中可用。',
        }
      }
      return {
        supported: false,
        hasF16: false,
        reason: '当前浏览器暂不支持 WebGPU（推荐使用最新版 Chrome / Edge 或 Safari 26+）。',
      }
    }

    try {
      const adapter = await gpuNav.gpu.requestAdapter()
      if (!adapter) {
        return {
          supported: false,
          hasF16: false,
          reason: '未检测到可用的 WebGPU 图形适配器，请检查浏览器硬件加速设置。',
        }
      }
      const hasF16 = Boolean(adapter.features?.has('shader-f16'))
      return {
        supported: true,
        hasF16,
      }
    } catch {
      return {
        supported: false,
        hasF16: false,
        reason: '检测 WebGPU 能力失败，请检查浏览器硬件加速设置或切换为「本地规则问答」。',
      }
    }
  })()

  try {
    cachedWebGpuCapability = await pendingCapabilityPromise
    return cachedWebGpuCapability
  } finally {
    pendingCapabilityPromise = null
  }
}

const HF_OFFICIAL_PREFIX = 'https://huggingface.co/'
const LEGACY_HF_MIRROR_PREFIX = 'https://hf-mirror.com/'
const MODELSCOPE_MODELS_PREFIX = 'https://modelscope.cn/models/'
const GITHUB_RAW_MLC_PREFIX =
  'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/'
const JSDELIVR_MLC_PREFIX =
  'https://cdn.jsdelivr.net/gh/mlc-ai/binary-mlc-llm-libs@main/'

export function normalizeHttpsMirrorUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    if (parsed.search || parsed.hash) return null
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '')
  } catch {
    return null
  }
}

function rewriteModelLibToJsDelivr(modelLib: string): string {
  return modelLib.startsWith(GITHUB_RAW_MLC_PREFIX)
    ? JSDELIVR_MLC_PREFIX + modelLib.slice(GITHUB_RAW_MLC_PREFIX.length)
    : modelLib
}

function rewriteHfToModelScope(modelUrl: string): string {
  if (!modelUrl.startsWith(HF_OFFICIAL_PREFIX)) return modelUrl
  const repoPath = modelUrl.slice(HF_OFFICIAL_PREFIX.length).replace(/\/+$/, '')
  // WebLLM's cleanModelUrl preserves `/resolve/<rev>/` verbatim when already present.
  return `${MODELSCOPE_MODELS_PREFIX}${repoPath}/resolve/master/`
}

export function buildWebGpuAppConfig(
  prebuiltConfig: AppConfig,
  mirrorPreset: WebGpuMirrorPreset,
  customHfMirrorUrl: string,
): AppConfig {
  if (mirrorPreset === 'hf_mirror') {
    return {
      ...prebuiltConfig,
      model_list: prebuiltConfig.model_list.map((record) => ({
        ...record,
        model: rewriteHfToModelScope(record.model),
        model_lib: rewriteModelLibToJsDelivr(record.model_lib),
      })),
    }
  }

  if (mirrorPreset === 'custom') {
    const cleanMirror = normalizeHttpsMirrorUrl(customHfMirrorUrl)
    if (cleanMirror) {
      return {
        ...prebuiltConfig,
        model_list: prebuiltConfig.model_list.map((record) => ({
          ...record,
          model: record.model.startsWith(HF_OFFICIAL_PREFIX)
            ? `${cleanMirror}/` + record.model.slice(HF_OFFICIAL_PREFIX.length)
            : record.model,
          model_lib: rewriteModelLibToJsDelivr(record.model_lib),
        })),
      }
    }
  }

  return prebuiltConfig
}

function getMirrorSignature(
  mirrorPreset: WebGpuMirrorPreset,
  customHfMirrorUrl: string,
): string {
  if (mirrorPreset === 'custom') {
    return `custom|${normalizeHttpsMirrorUrl(customHfMirrorUrl) ?? ''}`
  }
  return mirrorPreset
}

export interface WebGpuEngineState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  modelKey: WebGpuModelKey | null
  modelId: string | null
  progress: number
  progressText: string
  error?: string
  autoUnloadedNotice?: string
}

const INITIAL_WEBGPU_STATE: WebGpuEngineState = {
  status: 'idle',
  modelKey: null,
  modelId: null,
  progress: 0,
  progressText: '',
}

let currentState: WebGpuEngineState = { ...INITIAL_WEBGPU_STATE }
const stateListeners = new Set<(state: WebGpuEngineState) => void>()

let engineInstance: MLCEngineInterface | null = null
let workerInstance: Worker | null = null
let removeActiveWorkerListeners: (() => void) | null = null
let loadedModelKey: WebGpuModelKey | null = null
let loadedModelId: string | null = null
let loadedMirrorKey: string | null = null
let activeLoadPromise: Promise<{ ok: boolean; error?: string }> | null = null
let activeLoadKey: string | null = null
let activeLoadEpoch = 0
let cancelActiveLoad: (() => void) | null = null
let cancelActiveGeneration: ((err: Error) => void) | null = null
let activeGenerationToken = 0
let idleTimerId: ReturnType<typeof setTimeout> | null = null
let configuredIdleMinutes = 5
let isGenerating = false

const WEBLLM_MODEL_CACHE_NAME = 'webllm/model'
const WEBLLM_CONFIG_CACHE_NAME = 'webllm/config'
const WEBLLM_WASM_CACHE_NAME = 'webllm/wasm'
const ENGINE_UNLOAD_TIMEOUT_MS = 1500

function createAbortError(): Error {
  const err = new Error('已停止生成')
  err.name = 'AbortError'
  return err
}

function setState(next: WebGpuEngineState): void {
  currentState = next
  for (const listener of stateListeners) {
    listener(currentState)
  }
}

export function getWebGpuState(): WebGpuEngineState {
  return currentState
}

export function subscribeWebGpuState(
  listener: (state: WebGpuEngineState) => void,
): () => void {
  stateListeners.add(listener)
  return () => {
    stateListeners.delete(listener)
  }
}

function clampIdleMinutes(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return 0
  return Math.min(180, Math.max(1, Math.floor(minutes)))
}

function clearIdleTimer(): void {
  if (idleTimerId !== null) {
    clearTimeout(idleTimerId)
    idleTimerId = null
  }
}

function scheduleIdleTimer(minutes: number): void {
  configuredIdleMinutes = clampIdleMinutes(minutes)
  clearIdleTimer()
  if (!engineInstance || isGenerating || configuredIdleMinutes <= 0) {
    return
  }
  idleTimerId = setTimeout(() => {
    idleTimerId = null
    if (!isGenerating && engineInstance) {
      void unloadWebGpuModel('闲置超时已自动卸载模型并释放内存')
    }
  }, configuredIdleMinutes * 60_000)
}

export function updateIdleUnloadMinutes(minutes: number): void {
  configuredIdleMinutes = clampIdleMinutes(minutes)
  if (!engineInstance || isGenerating) {
    if (configuredIdleMinutes <= 0) {
      clearIdleTimer()
    }
    return
  }
  scheduleIdleTimer(configuredIdleMinutes)
}

async function unloadEngineWithTimeout(
  engine: MLCEngineInterface,
  timeoutMs = ENGINE_UNLOAD_TIMEOUT_MS,
): Promise<void> {
  let timerId: ReturnType<typeof setTimeout> | null = null
  const unloadPromise = (async () => {
    try {
      await engine.unload()
    } catch {
      // ignore unload errors if worker already closed
    }
  })()
  const timeoutPromise = new Promise<void>((resolve) => {
    timerId = setTimeout(resolve, timeoutMs)
  })
  try {
    await Promise.race([unloadPromise, timeoutPromise])
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId)
    }
  }
}

async function disposeActiveResources(
  cancelGenError?: Error,
  skipGracefulUnload = false,
): Promise<void> {
  clearIdleTimer()

  const prevCancelGen = cancelActiveGeneration
  cancelActiveGeneration = null
  activeGenerationToken += 1
  isGenerating = false

  const prevRemoveListeners = removeActiveWorkerListeners
  removeActiveWorkerListeners = null

  const prevEngine = engineInstance
  const prevWorker = workerInstance
  engineInstance = null
  workerInstance = null
  loadedModelKey = null
  loadedModelId = null
  loadedMirrorKey = null

  if (prevRemoveListeners) {
    try {
      prevRemoveListeners()
    } catch {
      // ignore listener removal errors
    }
  }

  if (prevCancelGen) {
    prevCancelGen(cancelGenError ?? createAbortError())
  }

  if (prevEngine) {
    try {
      prevEngine.interruptGenerate()
    } catch {
      // ignore interrupt errors during cleanup
    }
    if (!skipGracefulUnload) {
      await unloadEngineWithTimeout(prevEngine, ENGINE_UNLOAD_TIMEOUT_MS)
    }
  }
  if (prevWorker) {
    try {
      prevWorker.terminate()
    } catch {
      // ignore worker termination errors
    }
  }
}

export async function unloadWebGpuModel(reason?: string): Promise<void> {
  activeLoadEpoch += 1
  const cancelLoad = cancelActiveLoad
  cancelActiveLoad = null
  activeLoadPromise = null
  activeLoadKey = null
  cancelLoad?.()

  setState({
    status: 'idle',
    modelKey: null,
    modelId: null,
    progress: 0,
    progressText: '',
    error: undefined,
    autoUnloadedNotice: reason,
  })
  await disposeActiveResources(createAbortError())
}

function formatProgressText(rawText: string): string {
  const trimmed = rawText.trim()
  if (!trimmed) return '正在加载本地模型…'

  const percentMatch = trimmed.match(/(\d+(?:\.\d+)?)%/)
  const shardMatch = trimmed.match(/\[(\d+\/\d+)\]/)
  const suffix = [shardMatch?.[0], percentMatch ? `${percentMatch[1]}%` : '']
    .filter(Boolean)
    .join(' ')

  if (/fetching param cache/i.test(trimmed)) {
    return suffix ? `正在下载模型权重 ${suffix}` : '正在下载模型权重…'
  }
  if (/loading model from cache/i.test(trimmed)) {
    return suffix ? `正在从本地缓存读取权重 ${suffix}` : '正在从本地缓存读取权重…'
  }
  if (/loading gpu shader/i.test(trimmed) || /compil/i.test(trimmed)) {
    return suffix ? `正在编译 WebGPU 着色器 ${suffix}` : '正在编译 WebGPU 着色器…'
  }
  if (/finish loading/i.test(trimmed)) {
    return '模型加载完成'
  }
  if (/start to fetch/i.test(trimmed)) {
    return '正在连接模型仓库…'
  }
  return trimmed
}

function formatWebGpuLoadError(err: unknown, settings: AssistantDeviceSettings): string {
  const rawMessage = err instanceof Error ? err.message : String(err || '')
  const lower = rawMessage.toLowerCase()

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('load failed') ||
    lower.includes("failed to execute 'add' on 'cache'") ||
    lower.includes('request failed') ||
    lower.includes('404') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('cors')
  ) {
    if (settings.webgpuMirrorPreset === 'official') {
      return '下载模型权重失败（Hugging Face 连接受限、超时或被拦截）。建议将下载源切换为「国内直连加速（魔搭社区 ModelScope）」后重试。'
    }
    if (settings.webgpuMirrorPreset === 'hf_mirror') {
      return `从魔搭社区下载模型权重失败（${rawMessage || '网络/跨域异常'}）。请检查网络或尝试切换为「Hugging Face 官方（需代理）」后重试。`
    }
    return `自定义镜像下载失败（镜像不可达或未返回浏览器 CORS 头：${rawMessage || '网络异常'}）。建议切回「国内直连加速（魔搭社区 ModelScope）」重试。`
  }

  if (
    lower.includes('out of memory') ||
    lower.includes('oom') ||
    lower.includes('device lost') ||
    lower.includes('allocation')
  ) {
    return '显存或内存不足导致模型加载失败，建议先关闭其他高占用标签页或改用「Qwen3.5-0.8B」。'
  }

  if (lower.includes('quota') || lower.includes('storage')) {
    return '浏览器本地缓存空间不足，无法保存模型权重。请先清理浏览器存储或已有模型缓存后重试。'
  }

  return rawMessage ? `本地模型加载失败：${rawMessage}` : '本地模型加载失败，请稍后重试。'
}

export async function loadWebGpuModel(
  settings: AssistantDeviceSettings,
): Promise<{ ok: boolean; error?: string }> {
  if (
    settings.webgpuMirrorPreset === 'custom' &&
    !normalizeHttpsMirrorUrl(settings.customHfMirrorUrl)
  ) {
    const error = '自定义镜像地址无效，请填写有效的 https:// 地址（需支持浏览器 CORS）。'
    if (!engineInstance) {
      setState({
        status: 'error',
        modelKey: settings.webgpuModelKey,
        modelId: null,
        progress: 0,
        progressText: '',
        error,
        autoUnloadedNotice: undefined,
      })
    }
    return { ok: false, error }
  }

  const mirrorKey = getMirrorSignature(
    settings.webgpuMirrorPreset,
    settings.customHfMirrorUrl,
  )
  const requestKey = `${settings.webgpuModelKey}|${mirrorKey}`

  if (activeLoadPromise) {
    if (activeLoadKey === requestKey) {
      return activeLoadPromise
    }
    return {
      ok: false,
      error: '模型正在加载中，请等待当前加载完成或先卸载后再切换。',
    }
  }

  if (
    engineInstance &&
    loadedModelKey === settings.webgpuModelKey &&
    loadedMirrorKey === mirrorKey &&
    loadedModelId
  ) {
    scheduleIdleTimer(settings.idleUnloadMinutes)
    if (currentState.status !== 'ready') {
      setState({
        status: 'ready',
        modelKey: loadedModelKey,
        modelId: loadedModelId,
        progress: 1,
        progressText: '模型已就绪',
        error: undefined,
        autoUnloadedNotice: undefined,
      })
    }
    return { ok: true }
  }

  const myEpoch = ++activeLoadEpoch
  const prevCancelLoad = cancelActiveLoad
  cancelActiveLoad = null
  prevCancelLoad?.()
  activeLoadKey = requestKey

  const loadTask = (async (): Promise<{ ok: boolean; error?: string }> => {
    let createdWorker: Worker | null = null
    let removeInitWorkerListeners: (() => void) | null = null
    let triggerCancelLoad: (() => void) | null = null

    const cancelPromise = new Promise<never>((_resolve, reject) => {
      triggerCancelLoad = () => reject(new Error('LOAD_CANCELLED'))
    })
    // Avoid unhandled rejection if cancellation fires between awaits.
    cancelPromise.catch(() => {})
    cancelActiveLoad = triggerCancelLoad

    try {
      await disposeActiveResources(createAbortError())
      if (myEpoch !== activeLoadEpoch) {
        return { ok: false, error: '模型加载已取消。' }
      }

      setState({
        status: 'loading',
        modelKey: settings.webgpuModelKey,
        modelId: null,
        progress: 0,
        progressText: '正在检测浏览器 WebGPU 环境…',
        error: undefined,
        autoUnloadedNotice: undefined,
      })

      const capabilityPromise = detectWebGpuCapability()
      capabilityPromise.catch(() => {})
      const capability = await Promise.race([capabilityPromise, cancelPromise])
      if (myEpoch !== activeLoadEpoch) {
        return { ok: false, error: '模型加载已取消。' }
      }
      if (!capability.supported) {
        const error = capability.reason || '当前浏览器不支持 WebGPU。'
        setState({
          status: 'error',
          modelKey: settings.webgpuModelKey,
          modelId: null,
          progress: 0,
          progressText: '',
          error,
          autoUnloadedNotice: undefined,
        })
        return { ok: false, error }
      }

      const modelId = resolveWebGpuModelId(settings.webgpuModelKey, capability.hasF16)
      setState({
        status: 'loading',
        modelKey: settings.webgpuModelKey,
        modelId,
        progress: 0,
        progressText: '正在初始化本地模型引擎…',
        error: undefined,
        autoUnloadedNotice: undefined,
      })

      const webllmPromise = import('@mlc-ai/web-llm')
      webllmPromise.catch(() => {})
      const webllm = await Promise.race([webllmPromise, cancelPromise])
      if (myEpoch !== activeLoadEpoch) {
        return { ok: false, error: '模型加载已取消。' }
      }

      let appConfig = buildWebGpuAppConfig(
        webllm.prebuiltAppConfig,
        settings.webgpuMirrorPreset,
        settings.customHfMirrorUrl,
      )

      const alreadyCached = await webllm.hasModelInCache(modelId, appConfig).catch(() => false)
      if (myEpoch !== activeLoadEpoch) {
        return { ok: false, error: '模型加载已取消。' }
      }

      if (!alreadyCached) {
        const targetRecord = appConfig.model_list.find((r) => r.model_id === modelId)
        if (targetRecord) {
          setState({
            status: 'loading',
            modelKey: settings.webgpuModelKey,
            modelId,
            progress: 0.02,
            progressText: '正在检测模型源连通性…',
            error: undefined,
            autoUnloadedNotice: undefined,
          })

          const baseModelUrl = targetRecord.model.endsWith('/')
            ? targetRecord.model
            : `${targetRecord.model}/`
          const configBase = /.+\/resolve\/.+\//.test(baseModelUrl)
            ? baseModelUrl
            : `${baseModelUrl}resolve/main/`
          const configUrl = new URL('mlc-chat-config.json', configBase).href

          const probeWithTimeout = async (url: string, method: 'GET' | 'HEAD'): Promise<Response> => {
            const ctrl = new AbortController()
            const timer = setTimeout(() => ctrl.abort(), 10_000)
            try {
              const fetchPromise = fetch(url, { method, cache: 'no-store', signal: ctrl.signal })
              fetchPromise.catch(() => {})
              return await Promise.race([fetchPromise, cancelPromise])
            } finally {
              clearTimeout(timer)
            }
          }

          let configHost = configUrl
          try {
            configHost = new URL(configUrl).host
          } catch {
            // keep full url
          }
          try {
            const cfgRes = await probeWithTimeout(configUrl, 'GET')
            void cfgRes.body?.cancel().catch(() => {})
            if (!cfgRes.ok) {
              throw new Error(`模型源（${configHost}）返回 HTTP ${cfgRes.status}`)
            }
          } catch (probeErr) {
            if (myEpoch !== activeLoadEpoch) {
              return { ok: false, error: '模型加载已取消。' }
            }
            const msg = probeErr instanceof Error ? probeErr.message : String(probeErr || '')
            throw new Error(
              msg.includes('HTTP ')
                ? msg
                : `无法连接模型源（${configHost}），可能受网络或浏览器 CORS 限制（${msg || 'Request failed'}）`,
            )
          }

          // Probe WASM library and auto-fallback between jsDelivr and GitHub raw if one is unreachable
          const altModelLib = targetRecord.model_lib.startsWith(JSDELIVR_MLC_PREFIX)
            ? GITHUB_RAW_MLC_PREFIX + targetRecord.model_lib.slice(JSDELIVR_MLC_PREFIX.length)
            : targetRecord.model_lib.startsWith(GITHUB_RAW_MLC_PREFIX)
              ? JSDELIVR_MLC_PREFIX + targetRecord.model_lib.slice(GITHUB_RAW_MLC_PREFIX.length)
              : null

          if (altModelLib) {
            let primaryOk = false
            try {
              const wasmRes = await probeWithTimeout(targetRecord.model_lib, 'HEAD')
              primaryOk = wasmRes.ok
            } catch {
              primaryOk = false
            }
            if (myEpoch !== activeLoadEpoch) {
              return { ok: false, error: '模型加载已取消。' }
            }
            if (!primaryOk) {
              try {
                const altRes = await probeWithTimeout(altModelLib, 'HEAD')
                if (altRes.ok) {
                  appConfig = {
                    ...appConfig,
                    model_list: appConfig.model_list.map((r) =>
                      r.model_id === modelId ? { ...r, model_lib: altModelLib } : r,
                    ),
                  }
                }
              } catch {
                // let WebLLM surface detailed error if both fail
              }
            }
          }
        }
      }

      const worker = new Worker(
        new URL('../workers/webllmWorker.ts', import.meta.url),
        { type: 'module' },
      )
      createdWorker = worker
      workerInstance = worker

      let rejectWorkerError: ((reason: Error) => void) | null = null
      const workerErrorPromise = new Promise<never>((_resolve, reject) => {
        rejectWorkerError = reject
      })
      // Avoid unhandled rejection if cancelPromise or enginePromise settles first.
      workerErrorPromise.catch(() => {})

      const handleInitWorkerError = (ev: ErrorEvent) => {
        rejectWorkerError?.(new Error(ev.message || 'WebLLM Worker 启动失败'))
      }
      const handleInitWorkerMessageError = () => {
        rejectWorkerError?.(new Error('WebLLM Worker 初始化通信异常'))
      }
      worker.addEventListener('error', handleInitWorkerError, { once: true })
      worker.addEventListener('messageerror', handleInitWorkerMessageError, { once: true })
      removeInitWorkerListeners = () => {
        worker.removeEventListener('error', handleInitWorkerError)
        worker.removeEventListener('messageerror', handleInitWorkerMessageError)
      }

      const enginePromise = webllm.CreateWebWorkerMLCEngine(worker, modelId, {
        appConfig,
        initProgressCallback: (report: InitProgressReport) => {
          if (myEpoch !== activeLoadEpoch) return
          const clampedProgress = Number.isFinite(report.progress)
            ? Math.max(0, Math.min(1, report.progress))
            : 0
          setState({
            status: 'loading',
            modelKey: settings.webgpuModelKey,
            modelId,
            progress: clampedProgress,
            progressText: formatProgressText(report.text),
            error: undefined,
            autoUnloadedNotice: undefined,
          })
        },
      })
      // Avoid unhandled rejections if workerErrorPromise or cancelPromise wins the race first.
      enginePromise.catch(() => {})

      const engine = await Promise.race([enginePromise, workerErrorPromise, cancelPromise])
      removeInitWorkerListeners()
      removeInitWorkerListeners = null

      if (myEpoch !== activeLoadEpoch) {
        await unloadEngineWithTimeout(engine, ENGINE_UNLOAD_TIMEOUT_MS)
        try {
          worker.terminate()
        } catch {
          // ignore
        }
        return { ok: false, error: '模型加载已取消。' }
      }

      engineInstance = engine
      workerInstance = worker
      loadedModelKey = settings.webgpuModelKey
      loadedModelId = modelId
      loadedMirrorKey = mirrorKey

      // Keep post-init worker crash listeners alive so runtime GPU/worker failures
      // immediately reject any active generation, clean up resources, and reset state.
      const handleRuntimeWorkerCrash = (reasonText: string) => {
        if (workerInstance !== worker) return
        const crashError = new Error(reasonText)
        setState({
          status: 'error',
          modelKey: settings.webgpuModelKey,
          modelId,
          progress: 0,
          progressText: '',
          error: `本地模型运行进程异常中断（${reasonText}），请重新加载模型或改用更轻量的模型。`,
          autoUnloadedNotice: undefined,
        })
        void disposeActiveResources(crashError, true)
      }
      const onRuntimeWorkerError = (ev: ErrorEvent) => {
        handleRuntimeWorkerCrash(ev.message || 'WebLLM Worker 运行异常')
      }
      const onRuntimeWorkerMessageError = () => {
        handleRuntimeWorkerCrash('WebLLM Worker 消息通信异常')
      }
      worker.addEventListener('error', onRuntimeWorkerError)
      worker.addEventListener('messageerror', onRuntimeWorkerMessageError)
      removeActiveWorkerListeners = () => {
        worker.removeEventListener('error', onRuntimeWorkerError)
        worker.removeEventListener('messageerror', onRuntimeWorkerMessageError)
      }

      setState({
        status: 'ready',
        modelKey: settings.webgpuModelKey,
        modelId,
        progress: 1,
        progressText: '模型已就绪',
        error: undefined,
        autoUnloadedNotice: undefined,
      })

      scheduleIdleTimer(settings.idleUnloadMinutes)
      return { ok: true }
    } catch (err) {
      if (removeInitWorkerListeners) {
        removeInitWorkerListeners()
        removeInitWorkerListeners = null
      }
      if (createdWorker) {
        try {
          createdWorker.terminate()
        } catch {
          // ignore
        }
        if (workerInstance === createdWorker) {
          workerInstance = null
        }
      }
      if (myEpoch !== activeLoadEpoch) {
        return { ok: false, error: '模型加载已取消。' }
      }
      const error = formatWebGpuLoadError(err, settings)
      setState({
        status: 'error',
        modelKey: settings.webgpuModelKey,
        modelId: currentState.modelId,
        progress: 0,
        progressText: '',
        error,
        autoUnloadedNotice: undefined,
      })
      return { ok: false, error }
    } finally {
      if (cancelActiveLoad === triggerCancelLoad) {
        cancelActiveLoad = null
      }
      if (myEpoch === activeLoadEpoch) {
        activeLoadPromise = null
        activeLoadKey = null
      }
    }
  })()

  if (myEpoch === activeLoadEpoch) {
    activeLoadPromise = loadTask
  }
  return loadTask
}

async function hasCacheBucket(cacheName: string): Promise<boolean> {
  if (typeof caches === 'undefined' || typeof caches.has !== 'function') {
    return false
  }
  try {
    return await caches.has(cacheName)
  } catch {
    return false
  }
}

export async function checkWebGpuModelCached(
  settings: AssistantDeviceSettings,
): Promise<boolean> {
  if (
    settings.webgpuMirrorPreset === 'custom' &&
    !normalizeHttpsMirrorUrl(settings.customHfMirrorUrl)
  ) {
    return false
  }

  try {
    // Fast-path before dynamically importing @mlc-ai/web-llm (~6.1 MB chunk)
    const capability = await detectWebGpuCapability()
    if (!capability.supported) {
      return false
    }
    if (!(await hasCacheBucket(WEBLLM_MODEL_CACHE_NAME))) {
      return false
    }

    const webllm = await import('@mlc-ai/web-llm')
    const appConfig = buildWebGpuAppConfig(
      webllm.prebuiltAppConfig,
      settings.webgpuMirrorPreset,
      settings.customHfMirrorUrl,
    )
    const modelId = resolveWebGpuModelId(settings.webgpuModelKey, capability.hasF16)
    return await webllm.hasModelInCache(modelId, appConfig)
  } catch {
    return false
  }
}

export async function clearWebGpuModelCache(
  settings: AssistantDeviceSettings,
): Promise<void> {
  if (engineInstance || activeLoadPromise) {
    await unloadWebGpuModel()
  }

  // Fast-path skip if Cache Storage has no WebLLM buckets yet
  const [hasModelCache, hasConfigCache, hasWasmCache] = await Promise.all([
    hasCacheBucket(WEBLLM_MODEL_CACHE_NAME),
    hasCacheBucket(WEBLLM_CONFIG_CACHE_NAME),
    hasCacheBucket(WEBLLM_WASM_CACHE_NAME),
  ])
  if (!hasModelCache && !hasConfigCache && !hasWasmCache) {
    return
  }

  const webllm = await import('@mlc-ai/web-llm')
  const appConfigs: AppConfig[] = [
    buildWebGpuAppConfig(webllm.prebuiltAppConfig, 'official', ''),
    buildWebGpuAppConfig(webllm.prebuiltAppConfig, 'hf_mirror', ''),
    buildWebGpuAppConfig(webllm.prebuiltAppConfig, 'custom', LEGACY_HF_MIRROR_PREFIX.slice(0, -1)),
  ]
  const cleanCustomMirror = normalizeHttpsMirrorUrl(settings.customHfMirrorUrl)
  if (
    cleanCustomMirror &&
    `${cleanCustomMirror}/` !== HF_OFFICIAL_PREFIX &&
    `${cleanCustomMirror}/` !== LEGACY_HF_MIRROR_PREFIX
  ) {
    appConfigs.push(
      buildWebGpuAppConfig(webllm.prebuiltAppConfig, 'custom', cleanCustomMirror),
    )
  }

  const option = getWebGpuModelOption(settings.webgpuModelKey)

  for (const appConfig of appConfigs) {
    for (const modelId of [option.fp16ModelId, option.fp32ModelId]) {
      try {
        await webllm.deleteModelAllInfoInCache(modelId, appConfig)
      } catch {
        // ignore if a variant is not cached
      }
    }
  }
}

export function interruptWebGpuGeneration(): void {
  if (cancelActiveGeneration) {
    cancelActiveGeneration(createAbortError())
    return
  }
  try {
    engineInstance?.interruptGenerate()
  } catch {
    // ignore if engine is already unloaded
  }
}

export interface LlmChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

const SYSTEM_PROMPT_WITH_RECORDS = [
  '你是用户的「个人工作台」中文助手，擅长根据工作台记录总结进展、梳理待办和给出具体推进建议。',
  '系统已经为你检索到准确的工作记录，请直接依据这些记录用中文回答用户问题：',
  '- 准确列出记录中的具体任务名称、完成状态、目标进度、笔记或附件要点；',
  '- 如果用户询问“怎么完成”“下一步怎么做”等，请紧扣这些具体任务给出清晰可执行的建议；',
  '- 概括核心结论与事项名称即可，不要逐字抄录 JSON/接口参数等技术细节，确保每次回答完整收尾。',
  '- 语言简洁自然，可用简短 Markdown 要点列表，不要凭空编造记录之外的任务或日期。',
].join('\n')

const SYSTEM_PROMPT_NO_RECORDS = [
  '你是用户的「个人工作台」中文助手。',
  '本次未在工作台中检索到直接匹配的记录。请用友好简洁的中文如实说明未找到对应记录，并简要给出通用建议或提示用户换个日期/关键词查询，不要编造任务。',
].join('\n')

const WEBGPU_CONTEXT_WINDOW_TOKENS = 4096
const WEBGPU_MIN_MAX_TOKENS = 512
const WEBGPU_TARGET_MAX_TOKENS = 1536
const WEBGPU_TEMPLATE_TOKEN_BUFFER = 160
const OLLAMA_MAX_TOKENS = 1536
const CONTINUATION_ASSISTANT_MAX_CHARS = 500

export const LENGTH_LIMIT_NOTICE =
  '\n\n*（回答较长已达单次输出上限，可发送「继续」或缩小提问范围）*'

const TRAILING_STATUS_NOTICE_RE =
  /\n\n\*(?:（(?:回答较长已达单次输出上限，可发送「继续」或缩小提问范围|已停止生成)）)\*\s*$/

const CONTINUATION_QUESTION_RE =
  /^(?:请|麻烦|帮我)?(?:(?:继续|接着)(?:上面|刚才|上一段|上一条|上次)?的?(?:说完|写完|讲完|回答|补充|输出|往下|往后|说|写|讲)?(?:内容|回答|结论|部分|完整|一下|吧)?|未完待续|往下说|下面呢|后面呢|补充完整|continue)[。！!？?~～\s]*$/i

const FALSE_REFUSAL_PATTERN =
  /^(?:很抱歉[，,]?\s*)?(?:当前)?(?:个人)?工作台中?(?:暂时)?(?:暂无|没有|未找到|未检索到|查不到|不存在).{0,16}(?:记录|数据|信息|内容|目标|待办|事项)[。！!.\s]*$/

export function isShortFalseRefusal(text: string): boolean {
  const clean = text.trim()
  if (!clean || clean.length > 60) return false
  return FALSE_REFUSAL_PATTERN.test(clean)
}

export function isContinuationQuestion(question: string): boolean {
  const trimmed = question.trim()
  if (!trimmed || trimmed.length > 24) return false
  return CONTINUATION_QUESTION_RE.test(trimmed)
}

export function computeSafeWebGpuMaxTokens(
  messages: ReadonlyArray<Pick<LlmChatMessage, 'content'>>,
): number {
  let totalPromptChars = 0
  for (const msg of messages) {
    totalPromptChars += msg.content.length
  }
  const estimatedInputTokens =
    Math.ceil(totalPromptChars * 0.95) + WEBGPU_TEMPLATE_TOKEN_BUFFER
  return Math.max(
    WEBGPU_MIN_MAX_TOKENS,
    Math.min(WEBGPU_TARGET_MAX_TOKENS, WEBGPU_CONTEXT_WINDOW_TOKENS - estimatedInputTokens),
  )
}

function appendLengthLimitNotice(visibleText: string, finishReason: string | null): string {
  if (finishReason === 'length' && visibleText.length > 0) {
    return `${visibleText}${LENGTH_LIMIT_NOTICE}`
  }
  return visibleText
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, Math.max(0, maxChars - 1))}…`
}

function truncateTailText(text: string, maxChars: number): string {
  const clean = text.trim()
  if (clean.length <= maxChars) return clean
  return `…${clean.slice(-Math.max(1, maxChars - 1))}`
}

export function stripThinkTags(text: string): string {
  if (!text) return ''

  // 1. Remove all complete <think>...</think> blocks (case-insensitive).
  let cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '')

  // 2. If a template pre-opened <think> and only a closing </think> appeared,
  //    drop everything up to and including the last stray </think>.
  const strayCloseMatch = /<\/think>/gi
  let lastCloseEnd = -1
  let match = strayCloseMatch.exec(cleaned)
  while (match !== null) {
    lastCloseEnd = match.index + match[0].length
    match = strayCloseMatch.exec(cleaned)
  }
  if (lastCloseEnd >= 0) {
    cleaned = cleaned.slice(lastCloseEnd)
  }

  // 3. Hide any in-progress unclosed <think>... block while streaming.
  cleaned = cleaned.replace(/<think>[\s\S]*$/i, '')

  // 4. Hide a partial opening tag prefix (<th / <thi / <thin / <think) at stream tail.
  cleaned = cleaned.replace(/<th(?:i(?:n(?:k)?)?)?$/i, '')

  return cleaned.trimStart()
}

export function buildGroundedChatMessages(params: {
  question: string
  today: string
  promptContext: string
  matchedCount?: number
  history: Array<{ role: 'user' | 'assistant'; content: string }>
  maxHistoryTurns?: number
  maxHistoryTurnChars?: number
  maxContextChars?: number
  maxQuestionChars?: number
}): LlmChatMessage[] {
  const maxHistoryTurns = params.maxHistoryTurns ?? 2
  const maxHistoryTurnChars = params.maxHistoryTurnChars ?? 220
  const maxContextChars = params.maxContextChars ?? 2600
  const maxQuestionChars = params.maxQuestionChars ?? 500
  const hasRecords = (params.matchedCount ?? 1) > 0 && params.promptContext.trim().length > 0

  // Filter out short refusal replies from history so small 0.8B models never enter a refusal loop
  const cleanHistory: Array<{ role: 'user' | 'assistant'; content: string }> = []
  for (const item of params.history) {
    let sanitized = stripThinkTags(item.content).trim()
    if (item.role === 'assistant') {
      sanitized = sanitized.replace(TRAILING_STATUS_NOTICE_RE, '').trim()
    }
    if (!sanitized) continue
    if (item.role === 'assistant' && isShortFalseRefusal(sanitized)) {
      if (cleanHistory.length > 0 && cleanHistory[cleanHistory.length - 1].role === 'user') {
        cleanHistory.pop()
      }
      continue
    }
    cleanHistory.push({ role: item.role, content: sanitized })
  }

  const recentHistory = cleanHistory.slice(-maxHistoryTurns)
  const isContinuation = isContinuationQuestion(params.question)
  let lastAssistantIdx = -1
  for (let i = recentHistory.length - 1; i >= 0; i--) {
    if (recentHistory[i].role === 'assistant') {
      lastAssistantIdx = i
      break
    }
  }
  const isContinuingPreviousReply = isContinuation && lastAssistantIdx >= 0

  const messages: LlmChatMessage[] = [
    {
      role: 'system',
      content:
        hasRecords || isContinuingPreviousReply
          ? SYSTEM_PROMPT_WITH_RECORDS
          : SYSTEM_PROMPT_NO_RECORDS,
    },
  ]

  const continuationAssistantMaxChars = Math.max(
    maxHistoryTurnChars,
    CONTINUATION_ASSISTANT_MAX_CHARS,
  )
  for (let i = 0; i < recentHistory.length; i++) {
    const turn = recentHistory[i]
    const content =
      isContinuingPreviousReply && i === lastAssistantIdx
        ? truncateTailText(turn.content, continuationAssistantMaxChars)
        : truncateText(turn.content, maxHistoryTurnChars)
    messages.push({
      role: turn.role,
      content,
    })
  }

  const safeContext = truncateText(params.promptContext, maxContextChars)
  const safeQuestion = truncateText(params.question, maxQuestionChars)

  const userPrompt = isContinuingPreviousReply
    ? [
        `当前日期：${params.today}`,
        '',
        `我的问题：${safeQuestion}`,
        '请直接接着你上一条回答未说完的部分继续补充完整，不要重复已经说过的内容，并确保完整收尾。',
      ].join('\n')
    : hasRecords
      ? [
          `当前日期：${params.today}`,
          '',
          '以下是已从工作台检索到的真实工作记录：',
          '---',
          safeContext,
          '---',
          '',
          `我的问题：${safeQuestion}`,
          '请直接结合上面的工作记录用中文回答，不要忽略里面的具体事项。',
        ].join('\n')
      : [
          `当前日期：${params.today}`,
          '',
          '检索说明：工作台中暂无与该问题直接匹配的工作记录。',
          `我的问题：${safeQuestion}`,
        ].join('\n')

  messages.push({
    role: 'user',
    content: userPrompt,
  })

  return messages
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  if ('name' in err && err.name === 'AbortError') return true
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) {
    return err.name === 'AbortError'
  }
  return false
}

export interface StreamLlmReplyParams {
  settings: AssistantDeviceSettings
  question: string
  today: string
  promptContext: string
  matchedCount?: number
  history: Array<{ role: 'user' | 'assistant'; content: string }>
  signal?: AbortSignal
  onToken: (fullVisibleText: string) => void
}

export async function streamWebGpuReply(params: StreamLlmReplyParams): Promise<string> {
  if (params.signal?.aborted) {
    throw createAbortError()
  }

  if (!engineInstance || loadedModelKey !== params.settings.webgpuModelKey) {
    if (currentState.status === 'loading') {
      throw new Error('本地模型正在加载中，请等待加载完成后再提问。')
    }
    if (engineInstance && loadedModelKey !== params.settings.webgpuModelKey) {
      throw new Error('当前选中的本地模型尚未加载，请先点击「加载模型」切换后再提问。')
    }
    throw new Error('本地 WebGPU 模型尚未加载，请先点击「加载模型」后再提问。')
  }

  if (isGenerating) {
    throw new Error('上一条本地模型回复仍在生成中，请先等待完成或点击停止。')
  }

  const engine = engineInstance
  const modelOption = getWebGpuModelOption(params.settings.webgpuModelKey)
  const isTinyModel = params.settings.webgpuModelKey === 'qwen35-0.8b'
  const groundedMessages = buildGroundedChatMessages({
    question: params.question,
    today: params.today,
    promptContext: params.promptContext,
    matchedCount: params.matchedCount,
    history: params.history,
    maxHistoryTurns: isTinyModel ? 2 : 4,
    maxHistoryTurnChars: isTinyModel ? 180 : 240,
    maxContextChars: 2600,
    maxQuestionChars: 500,
  })
  const safeMaxTokens = computeSafeWebGpuMaxTokens(groundedMessages)
  const messages: ChatCompletionMessageParam[] = groundedMessages

  const request: ChatCompletionRequestStreaming = {
    messages,
    stream: true,
    temperature: modelOption.isQwen3Family ? 0.55 : 0.35,
    top_p: 0.9,
    repetition_penalty: 1.05,
    max_tokens: safeMaxTokens,
    ...(modelOption.isQwen3Family ? { extra_body: { enable_thinking: false } } : {}),
  }

  const myGenToken = ++activeGenerationToken
  isGenerating = true
  clearIdleTimer()

  let rejectGenCancel: ((err: Error) => void) | null = null
  const genCancelPromise = new Promise<never>((_resolve, reject) => {
    rejectGenCancel = reject
  })
  // Prevent unhandled rejection if cancellation fires outside an active race.
  genCancelPromise.catch(() => {})

  let genCancelled = false
  let genCancelError: Error | null = null
  const triggerGenCancel = (err: Error) => {
    if (genCancelled) return
    genCancelled = true
    genCancelError = err
    try {
      engine.interruptGenerate()
    } catch {
      // ignore interrupt errors
    }
    rejectGenCancel?.(err)
  }

  cancelActiveGeneration = triggerGenCancel

  const handleAbort = () => {
    triggerGenCancel(createAbortError())
  }
  params.signal?.addEventListener('abort', handleAbort, { once: true })

  let rawText = ''
  let lastEmitted = ''
  let lastFinishReason: string | null = null
  let activeIter: AsyncIterator<ChatCompletionChunk> | null = null

  const closeActiveIteratorNonBlocking = () => {
    if (!activeIter) return
    const iterToClose = activeIter
    activeIter = null
    if (typeof iterToClose.return === 'function') {
      void iterToClose.return().catch(() => {})
    }
  }

  try {
    const createPromise = engine.chat.completions.create(request)
    // Clean up late stream if cancelled before create resolves, and suppress unhandled rejections.
    createPromise
      .then((lateStream) => {
        if (genCancelled) {
          const lateIter = lateStream[Symbol.asyncIterator]()
          if (typeof lateIter.return === 'function') {
            void lateIter.return().catch(() => {})
          }
        }
      })
      .catch(() => {})

    const stream = await Promise.race([createPromise, genCancelPromise])
    const iter = stream[Symbol.asyncIterator]()
    activeIter = iter

    while (true) {
      if (params.signal?.aborted) {
        throw createAbortError()
      }
      if (genCancelError) {
        throw genCancelError
      }
      const nextPromise = iter.next()
      // Suppress unhandled rejection if genCancelPromise settles the race first.
      nextPromise.catch(() => {})

      const step = await Promise.race([nextPromise, genCancelPromise])
      if (step.done) {
        activeIter = null
        break
      }
      const firstChoice = step.value.choices?.[0]
      if (firstChoice?.finish_reason) {
        lastFinishReason = firstChoice.finish_reason
      }
      const delta = firstChoice?.delta?.content
      if (delta) {
        rawText += delta
        const visible = stripThinkTags(rawText)
        if (visible !== lastEmitted) {
          lastEmitted = visible
          params.onToken(visible)
        }
      }
    }

    if (params.signal?.aborted) {
      throw createAbortError()
    }
    if (genCancelError) {
      throw genCancelError
    }

    const finalText = appendLengthLimitNotice(stripThinkTags(rawText).trim(), lastFinishReason)
    if (finalText !== lastEmitted) {
      params.onToken(finalText)
    }
    return finalText
  } catch (err) {
    closeActiveIteratorNonBlocking()
    try {
      engine.interruptGenerate()
    } catch {
      // ignore interrupt errors
    }

    if (params.signal?.aborted || isAbortError(err)) {
      throw createAbortError()
    }
    const rawMessage = err instanceof Error ? err.message : String(err || '')
    const errName = err instanceof Error ? err.name : ''
    if (
      errName === 'ContextWindowSizeExceededError' ||
      /ContextWindowSizeExceededError|context window size|exceed.*context|context length/i.test(
        rawMessage,
      )
    ) {
      throw new Error('上下文长度超出本地模型 4K 窗口，请精简提问或清空旧对话后重试。')
    }
    if (/device lost|out of memory|oom/i.test(rawMessage)) {
      throw new Error('本地模型推理时显存不足或设备重置，请卸载后改用更轻量的模型重试。')
    }
    throw new Error(rawMessage ? `本地模型生成失败：${rawMessage}` : '本地模型生成失败，请重试。')
  } finally {
    closeActiveIteratorNonBlocking()
    params.signal?.removeEventListener('abort', handleAbort)
    if (activeGenerationToken === myGenToken) {
      isGenerating = false
      if (cancelActiveGeneration === triggerGenCancel) {
        cancelActiveGeneration = null
      }
    }
    if (engineInstance === engine && activeGenerationToken === myGenToken) {
      scheduleIdleTimer(params.settings.idleUnloadMinutes)
    }
  }
}

export function normalizeLocalLlmBaseUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    if (parsed.search || parsed.hash) return null
    let pathname = parsed.pathname.replace(/\/+$/, '')
    pathname = pathname.replace(/\/(?:chat\/completions|models)$/i, '').replace(/\/+$/, '')
    if (pathname === '' || pathname === '/') {
      pathname = '/v1'
    }
    return `${parsed.origin}${pathname}`
  } catch {
    return null
  }
}

function getLocalCorsHint(): string {
  const origin =
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
      ? window.location.origin
      : 'https://love1yday.github.io'
  return `无法连接本地模型服务（服务未启动或被浏览器 CORS 拦截）。如使用 Ollama，请使用 OLLAMA_ORIGINS="${origin}" ollama serve 启动；如使用 LM Studio，请在开发者设置中开启 CORS。`
}

function isLikelyOllamaEndpoint(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl)
    return parsed.port === '11434' || parsed.hostname.toLowerCase().includes('ollama')
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractModelsFromPayload(payload: unknown): string[] {
  if (!isRecord(payload)) return []
  const list = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.models)
      ? payload.models
      : []

  const seen = new Set<string>()
  const result: string[] = []
  for (const item of list) {
    if (!isRecord(item)) continue
    const candidate =
      typeof item.id === 'string'
        ? item.id.trim()
        : typeof item.name === 'string'
          ? item.name.trim()
          : ''
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate)
      result.push(candidate)
    }
  }
  return result
}

async function readHttpErrorDetail(res: Response): Promise<string> {
  try {
    const text = (await res.text()).trim()
    if (!text) return ''
    try {
      const parsed: unknown = JSON.parse(text)
      if (isRecord(parsed)) {
        if (isRecord(parsed.error) && typeof parsed.error.message === 'string') {
          return parsed.error.message.trim()
        }
        if (typeof parsed.error === 'string') {
          return parsed.error.trim()
        }
        if (typeof parsed.message === 'string') {
          return parsed.message.trim()
        }
      }
    } catch {
      // plain text error body
    }
    return truncateText(text, 180)
  } catch {
    return ''
  }
}

export async function fetchOllamaModels(
  rawBaseUrl: string,
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const baseUrl = normalizeLocalLlmBaseUrl(rawBaseUrl)
  if (!baseUrl) {
    return {
      ok: false,
      models: [],
      error: '服务地址格式无效，请输入有效的 http:// 或 https:// 地址（例如 http://127.0.0.1:11434/v1）。',
    }
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 6000)

  try {
    const res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal: controller.signal,
    })

    if (!res.ok) {
      const detail = await readHttpErrorDetail(res)
      return {
        ok: false,
        models: [],
        error: detail
          ? `本地服务返回 HTTP ${res.status}：${detail}`
          : `本地服务返回 HTTP ${res.status}，请确认地址包含 /v1 且服务已启动。`,
      }
    }

    const payload: unknown = await res.json()
    const models = extractModelsFromPayload(payload)
    return { ok: true, models }
  } catch (err) {
    if (isAbortError(err)) {
      return {
        ok: false,
        models: [],
        error: '连接本地服务超时（6 秒），请确认 Ollama 或 LM Studio 正在运行且端口正确。',
      }
    }
    if (err instanceof TypeError) {
      return {
        ok: false,
        models: [],
        error: getLocalCorsHint(),
      }
    }
    const message = err instanceof Error ? err.message : String(err || '')
    return {
      ok: false,
      models: [],
      error: message ? `获取本地模型列表失败：${message}` : '获取本地模型列表失败。',
    }
  } finally {
    clearTimeout(timeoutId)
  }
}

function extractDeltaContentFromChunk(payload: unknown): string {
  if (!isRecord(payload)) return ''
  if (Array.isArray(payload.choices) && payload.choices.length > 0) {
    const first = payload.choices[0]
    if (isRecord(first)) {
      if (isRecord(first.delta) && typeof first.delta.content === 'string') {
        return first.delta.content
      }
      if (isRecord(first.message) && typeof first.message.content === 'string') {
        return first.message.content
      }
    }
  }
  if (isRecord(payload.message) && typeof payload.message.content === 'string') {
    return payload.message.content
  }
  return ''
}

function extractFinishReasonFromChunk(payload: unknown): string | null {
  if (!isRecord(payload)) return null
  if (Array.isArray(payload.choices) && payload.choices.length > 0) {
    const first = payload.choices[0]
    if (isRecord(first) && typeof first.finish_reason === 'string' && first.finish_reason) {
      return first.finish_reason
    }
  }
  if (typeof payload.done_reason === 'string' && payload.done_reason) {
    return payload.done_reason
  }
  return null
}

export async function streamOllamaReply(params: StreamLlmReplyParams): Promise<string> {
  if (params.signal?.aborted) {
    throw createAbortError()
  }

  const baseUrl = normalizeLocalLlmBaseUrl(params.settings.ollamaBaseUrl)
  if (!baseUrl) {
    throw new Error(
      '本地模型服务地址无效，请检查服务地址配置（例如 http://127.0.0.1:11434/v1）。',
    )
  }

  const model = params.settings.ollamaModel.trim()
  if (!model) {
    throw new Error('请先在设置中选择或填写本地模型名称（例如 qwen3:1.7b 或 qwen2.5:3b）。')
  }

  const messages = buildGroundedChatMessages({
    question: params.question,
    today: params.today,
    promptContext: params.promptContext,
    matchedCount: params.matchedCount,
    history: params.history,
    maxHistoryTurns: 4,
    maxHistoryTurnChars: 400,
    maxContextChars: 3200,
    maxQuestionChars: 600,
  })

  const standardBody: Record<string, unknown> = {
    model,
    messages,
    stream: true,
    temperature: 0.4,
    max_tokens: OLLAMA_MAX_TOKENS,
  }

  const isOllama = isLikelyOllamaEndpoint(baseUrl)
  const disableThinking = params.settings.ollamaDisableThinking
  const extensionFields: Record<string, unknown> = {}
  if (isOllama) {
    extensionFields.keep_alive = '3m'
    if (disableThinking) {
      extensionFields.think = false
    }
  }
  if (disableThinking) {
    extensionFields.reasoning_effort = 'none'
  }
  const hasExtensionFields = Object.keys(extensionFields).length > 0
  const initialBody: Record<string, unknown> = hasExtensionFields
    ? { ...standardBody, ...extensionFields }
    : standardBody

  const endpoint = `${baseUrl}/chat/completions`

  const postRequest = async (body: Record<string, unknown>): Promise<Response> => {
    return fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify(body),
      signal: params.signal,
    })
  }

  let res: Response
  try {
    res = await postRequest(initialBody)
    // Retry once with standard OpenAI fields if server rejects extension fields (400/422).
    if (
      hasExtensionFields &&
      (res.status === 400 || res.status === 422) &&
      !params.signal?.aborted
    ) {
      void res.body?.cancel().catch(() => {})
      res = await postRequest(standardBody)
    }
  } catch (err) {
    if (params.signal?.aborted || isAbortError(err)) {
      throw createAbortError()
    }
    if (err instanceof TypeError) {
      throw new Error(getLocalCorsHint())
    }
    const message = err instanceof Error ? err.message : String(err || '')
    throw new Error(message ? `请求本地模型服务失败：${message}` : '请求本地模型服务失败。')
  }

  if (!res.ok) {
    const detail = await readHttpErrorDetail(res)
    if (res.status === 404) {
      throw new Error(
        detail
          ? `未找到模型或接口（HTTP 404）：${detail}`
          : `未找到模型「${model}」或接口路径无效，请确认已拉取该模型且服务地址以 /v1 结尾。`,
      )
    }
    throw new Error(
      detail ? `本地模型服务报错（HTTP ${res.status}）：${detail}` : `本地模型服务返回 HTTP ${res.status}。`,
    )
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase()
  if (contentType.includes('application/json')) {
    const payload: unknown = await res.json()
    const raw = extractDeltaContentFromChunk(payload)
    const finishReason = extractFinishReasonFromChunk(payload)
    const finalText = appendLengthLimitNotice(stripThinkTags(raw).trim(), finishReason)
    params.onToken(finalText)
    return finalText
  }

  if (!res.body) {
    throw new Error('本地模型服务未返回流式响应体，请检查服务版本或配置。')
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let rawText = ''
  let lastEmitted = ''
  let lastFinishReason: string | null = null
  let streamDone = false

  const handleAbort = () => {
    void reader.cancel().catch(() => {})
  }
  params.signal?.addEventListener('abort', handleAbort, { once: true })

  const processLine = (rawLine: string) => {
    const line = rawLine.trim()
    if (!line || line.startsWith(':')) return
    if (!line.startsWith('data:')) return

    const dataStr = line.slice(5).trim()
    if (!dataStr) return
    if (dataStr === '[DONE]') {
      streamDone = true
      return
    }

    try {
      const parsed: unknown = JSON.parse(dataStr)
      const finishReason = extractFinishReasonFromChunk(parsed)
      if (finishReason) {
        lastFinishReason = finishReason
      }
      const delta = extractDeltaContentFromChunk(parsed)
      if (delta) {
        rawText += delta
        const visible = stripThinkTags(rawText)
        if (visible !== lastEmitted) {
          lastEmitted = visible
          params.onToken(visible)
        }
      }
    } catch {
      // ignore malformed keep-alive or partial non-JSON SSE lines
    }
  }

  try {
    while (!streamDone) {
      if (params.signal?.aborted) {
        throw createAbortError()
      }
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let newlineIdx = buffer.indexOf('\n')
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx)
        buffer = buffer.slice(newlineIdx + 1)
        processLine(line)
        if (streamDone) break
        newlineIdx = buffer.indexOf('\n')
      }
    }

    if (!streamDone) {
      buffer += decoder.decode().replace(/\r\n/g, '\n')
      for (const tailLine of buffer.split('\n')) {
        processLine(tailLine)
      }
    }

    if (params.signal?.aborted) {
      throw createAbortError()
    }

    const finalText = appendLengthLimitNotice(stripThinkTags(rawText).trim(), lastFinishReason)
    if (finalText !== lastEmitted) {
      params.onToken(finalText)
    }
    return finalText
  } catch (err) {
    if (params.signal?.aborted || isAbortError(err)) {
      throw createAbortError()
    }
    const message = err instanceof Error ? err.message : String(err || '')
    throw new Error(message ? `读取本地模型响应中断：${message}` : '读取本地模型响应中断。')
  } finally {
    params.signal?.removeEventListener('abort', handleAbort)
    try {
      await reader.cancel()
    } catch {
      // ignore cancel errors on already-closed stream
    }
    try {
      reader.releaseLock()
    } catch {
      // ignore release errors
    }
  }
}

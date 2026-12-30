import type { PiModelsProviderConfig } from '@shared/ipc-contract'
import type { UpstreamCatalogSnapshot } from '@shared/models-dev-catalog'
import type { TFunction } from 'i18next'
import {
  KNOWN_SDK_BUILTIN_PROVIDER_IDS,
  SDK_AREA_PRESET_PROVIDER_IDS,
  isBuiltInSdkProviderId,
  isSdkManagedProviderId,
} from '@shared/sdk-provider-ids'
export { KNOWN_SDK_BUILTIN_PROVIDER_IDS, SDK_AREA_PRESET_PROVIDER_IDS, isBuiltInSdkProviderId, isSdkManagedProviderId }

export type ProviderPresetId =
  | 'custom-openai'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'deepseek'
  | 'moonshot'
  | 'zhipu'
  | 'qwen'
  | 'minimax'
  | 'siliconflow'
  | 'groq'
  | 'atlascloud'
  | 'ollama'

export type ProviderPresetCategory = 'custom' | 'subscription' | 'apikey'

export type ProviderPreset = {
  id: ProviderPresetId
  category: ProviderPresetCategory
  label: string
  labelKey?: string
  tagline: string
  taglineKey?: string
  aliases?: string[]
  /** Default provider key for this preset (built-in SDK ID when the vendor exists natively). */
  defaultKey: string
  /** Built-in SDK provider key if this vendor also exists natively in Pi SDK. */
  sdkBuiltInKey?: string
  apiKeyPlaceholder?: string
  baseUrlPlaceholder?: string
  accentClass: string
  config: PiModelsProviderConfig
}

export function normalizeProviderKey(raw: string): string {
  return raw.trim().toLowerCase()
}

export function validateProviderKey(
  raw: string,
  existing: Record<string, unknown>,
  currentId?: string,
): { ok: true; key: string } | { ok: false; reason: 'empty' | 'invalid-chars' | 'duplicate' } {
  const key = normalizeProviderKey(raw)
  if (!key) return { ok: false, reason: 'empty' }
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(key)) {
    return { ok: false, reason: 'invalid-chars' }
  }
  const current = currentId ? normalizeProviderKey(currentId) : ''
  if (key !== current && Object.keys(existing).some((id) => normalizeProviderKey(id) === key)) {
    return { ok: false, reason: 'duplicate' }
  }
  return { ok: true, key }
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'custom-openai',
    category: 'custom',
    label: 'Custom Channel',
    labelKey: 'settings:models.presetCustomRelay',
    tagline: 'Custom baseUrl & API protocol',
    taglineKey: 'settings:models.presetTaglines.customBaseUrl',
    aliases: ['自定义', '渠道', 'proxy', 'cpa'],
    defaultKey: 'custom',
    baseUrlPlaceholder: 'https://api.example.com/v1',
    apiKeyPlaceholder: 'sk-... or $MY_API_KEY',
    accentClass: 'bg-slate-600',
    config: {
      api: 'openai-responses',
    },
  },
  {
    id: 'openai',
    category: 'subscription',
    label: 'OpenAI',
    tagline: 'Official or OpenAI-compatible',
    taglineKey: 'settings:models.presetTaglines.openai',
    aliases: ['gpt', 'chatgpt', 'o3', 'codex'],
    defaultKey: 'openai',
    sdkBuiltInKey: 'openai',
    apiKeyPlaceholder: '$OPENAI_API_KEY',
    accentClass: 'bg-emerald-600',
    config: {
      baseUrl: 'https://api.openai.com/v1',
      api: 'openai-responses',
    },
  },
  {
    id: 'anthropic',
    category: 'subscription',
    label: 'Anthropic',
    tagline: 'Claude Messages API',
    taglineKey: 'settings:models.presetTaglines.anthropic',
    aliases: ['claude', 'sonnet', 'opus'],
    defaultKey: 'anthropic',
    sdkBuiltInKey: 'anthropic',
    apiKeyPlaceholder: '$ANTHROPIC_API_KEY',
    accentClass: 'bg-orange-600',
    config: {
      baseUrl: 'https://api.anthropic.com',
      api: 'anthropic-messages',
    },
  },
  {
    id: 'gemini',
    category: 'subscription',
    label: 'Google Gemini',
    tagline: 'Gemini API',
    taglineKey: 'settings:models.presetTaglines.gemini',
    aliases: ['google', 'gemini'],
    defaultKey: 'google',
    sdkBuiltInKey: 'google',
    apiKeyPlaceholder: '$GEMINI_API_KEY',
    accentClass: 'bg-blue-600',
    config: {
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      api: 'google-generative-ai',
    },
  },
  {
    id: 'deepseek',
    category: 'subscription',
    label: 'DeepSeek',
    tagline: 'OpenAI-compatible',
    taglineKey: 'settings:models.presetTaglines.openaiCompatible',
    aliases: ['深度求索', 'ds', 'r1', 'v3'],
    defaultKey: 'deepseek',
    sdkBuiltInKey: 'deepseek',
    apiKeyPlaceholder: '$DEEPSEEK_API_KEY',
    accentClass: 'bg-cyan-600',
    config: {
      baseUrl: 'https://api.deepseek.com/v1',
      api: 'openai-completions',
    },
  },
  {
    id: 'moonshot',
    category: 'subscription',
    label: 'Moonshot / Kimi',
    tagline: 'OpenAI-compatible',
    taglineKey: 'settings:models.presetTaglines.openaiCompatible',
    aliases: ['kimi', '月之暗面'],
    defaultKey: 'moonshotai-cn',
    sdkBuiltInKey: 'moonshotai-cn',
    apiKeyPlaceholder: '$MOONSHOT_API_KEY',
    accentClass: 'bg-amber-600',
    config: {
      baseUrl: 'https://api.moonshot.cn/v1',
      api: 'openai-completions',
    },
  },
  {
    id: 'zhipu',
    category: 'subscription',
    label: 'Zhipu GLM',
    labelKey: 'settings:models.presetZhipu',
    tagline: 'OpenAI-compatible',
    taglineKey: 'settings:models.presetTaglines.openaiCompatible',
    aliases: ['智谱', 'glm', 'bigmodel'],
    defaultKey: 'zhipu-custom',

    apiKeyPlaceholder: '$ZHIPU_API_KEY',
    accentClass: 'bg-indigo-600',
    config: {
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      api: 'openai-completions',
    },
  },
  {
    id: 'qwen',
    category: 'subscription',
    label: 'Qwen / DashScope',
    tagline: 'OpenAI-compatible',
    taglineKey: 'settings:models.presetTaglines.openaiCompatible',
    aliases: ['通义千问', '阿里云', '百炼', 'dashscope', 'alibaba'],
    defaultKey: 'qwen-custom',

    apiKeyPlaceholder: '$DASHSCOPE_API_KEY',
    accentClass: 'bg-sky-600',
    config: {
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      api: 'openai-completions',
    },
  },
  {
    id: 'minimax',
    category: 'subscription',
    label: 'MiniMax',
    tagline: 'OpenAI-compatible',
    taglineKey: 'settings:models.presetTaglines.openaiCompatible',
    aliases: ['海螺', 'minimaxi'],
    defaultKey: 'minimax',
    sdkBuiltInKey: 'minimax',
    apiKeyPlaceholder: '$MINIMAX_API_KEY',
    accentClass: 'bg-rose-600',
    config: {
      baseUrl: 'https://api.minimax.chat/v1',
      api: 'openai-completions',
    },
  },
  {
    id: 'ollama',
    category: 'apikey',
    label: 'Ollama',
    tagline: 'Local OpenAI-compatible',
    taglineKey: 'settings:models.presetTaglines.localOpenai',
    aliases: ['本地', 'local', 'llama', 'lmstudio'],
    defaultKey: 'ollama',
    apiKeyPlaceholder: 'ollama',
    accentClass: 'bg-slate-500',
    config: {
      baseUrl: 'http://localhost:11434/v1',
      api: 'openai-completions',
      apiKey: 'ollama',
      compat: {
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
      },
    },
  },
]

export function guessPresetForProvider(
  providerId: string,
  config: PiModelsProviderConfig,
): ProviderPreset | undefined {
  const byKey = PROVIDER_PRESETS.find((p) => p.defaultKey === providerId || p.sdkBuiltInKey === providerId)
  if (byKey && byKey.id !== 'custom-openai') return byKey
  const url = (config.baseUrl || '').toLowerCase()
  const api = config.api || ''
  if (url.includes('openai.com')) return PROVIDER_PRESETS.find((p) => p.id === 'openai')
  if (url.includes('anthropic')) return PROVIDER_PRESETS.find((p) => p.id === 'anthropic')
  if (url.includes('generativelanguage') || url.includes('google')) return PROVIDER_PRESETS.find((p) => p.id === 'gemini')
  if (url.includes('deepseek')) return PROVIDER_PRESETS.find((p) => p.id === 'deepseek')
  if (url.includes('11434') || url.includes('ollama')) return PROVIDER_PRESETS.find((p) => p.id === 'ollama')
  if (url.includes('siliconflow')) return PROVIDER_PRESETS.find((p) => p.id === 'siliconflow')
  if (url.includes('atlascloud')) return PROVIDER_PRESETS.find((p) => p.id === 'atlascloud')
  if (url.includes('moonshot')) return PROVIDER_PRESETS.find((p) => p.id === 'moonshot')
  if (url.includes('zhipu') || url.includes('bigmodel')) return PROVIDER_PRESETS.find((p) => p.id === 'zhipu')
  if (url.includes('dashscope') || url.includes('aliyuncs')) return PROVIDER_PRESETS.find((p) => p.id === 'qwen')
  if (url.includes('minimax')) return PROVIDER_PRESETS.find((p) => p.id === 'minimax')
  if (api === 'anthropic-messages') return PROVIDER_PRESETS.find((p) => p.id === 'anthropic')
  if (api === 'google-generative-ai') return PROVIDER_PRESETS.find((p) => p.id === 'gemini')
  return undefined
}

export function allocateProviderKey(existing: Record<string, unknown>, base: string): string {
  if (!(base in existing)) return base
  let n = 2
  while (`${base}-${n}` in existing) n++
  return `${base}-${n}`
}

/**
 * Clone a clean provider skeleton from preset:
 * - Never auto-injects starterModels (prevents unrequested default models polluting the picker)
 * - Never forces a display name unless explicitly set by the user
 */
export function clonePresetConfig(
  preset: ProviderPreset,
  _t?: TFunction,
  _catalog?: UpstreamCatalogSnapshot | null,
): PiModelsProviderConfig {
  const c = JSON.parse(JSON.stringify(preset.config)) as PiModelsProviderConfig
  delete c.name
  c.models = []
  return c
}

export function presetLabel(preset: ProviderPreset | undefined, t: TFunction): string {
  if (!preset) return ''
  return preset.labelKey ? t(preset.labelKey) : preset.label
}

export function presetTagline(preset: ProviderPreset | undefined, t: TFunction): string {
  if (!preset) return ''
  return preset.taglineKey ? t(preset.taglineKey) : preset.tagline
}

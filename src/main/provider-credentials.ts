import { existsSync, readFileSync } from 'node:fs'

/**
 * Provider credential detection used before exposing configured models to the picker.
 * This only answers "does this provider have a usable credential configured?" and never
 * resolves, executes, or returns secret values.
 */

type ProviderConfigLike = {
  apiKey?: unknown
  apiKeyEnv?: unknown
  [key: string]: unknown
}

type ModelsConfigLike = {
  providers?: Record<string, ProviderConfigLike | undefined>
}

type CredentialModelLike = {
  provider?: string
  auth?: { configured?: boolean }
}

type CredentialChecker = (providerId: string, model?: CredentialModelLike) => boolean

/** Built-in SDK provider API-key environment variables (mirrors the active Pi SDK). */
const PROVIDER_API_KEY_ENV_VARS: Record<string, readonly string[]> = {
  'ant-ling': ['ANT_LING_API_KEY'],
  anthropic: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  azure: ['AZURE_OPENAI_API_KEY'],
  nvidia: ['NVIDIA_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  google: ['GEMINI_API_KEY'],
  'google-vertex': ['GOOGLE_CLOUD_API_KEY'],
  groq: ['GROQ_API_KEY'],
  cerebras: ['CEREBRAS_API_KEY'],
  xai: ['XAI_API_KEY'],
  typesafe: ['TYPESAFE_API_KEY'],
  radius: ['RADIUS_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  'vercel-ai-gateway': ['AI_GATEWAY_API_KEY'],
  zai: ['ZAI_API_KEY'],
  'zai-coding-cn': ['ZAI_CODING_CN_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
  minimax: ['MINIMAX_API_KEY'],
  'minimax-cn': ['MINIMAX_CN_API_KEY'],
  moonshotai: ['MOONSHOT_API_KEY'],
  'moonshotai-cn': ['MOONSHOT_API_KEY'],
  huggingface: ['HF_TOKEN'],
  fireworks: ['FIREWORKS_API_KEY'],
  together: ['TOGETHER_API_KEY'],
  baseten: ['BASETEN_API_KEY'],
  opencode: ['OPENCODE_API_KEY'],
  'opencode-go': ['OPENCODE_API_KEY'],
  'kimi-coding': ['KIMI_API_KEY'],
  meta: ['META_API_KEY'],
  'cloudflare-workers-ai': ['CLOUDFLARE_API_KEY'],
  'cloudflare-ai-gateway': ['CLOUDFLARE_API_KEY'],
  xiaomi: ['XIAOMI_API_KEY'],
  'xiaomi-token-plan-cn': ['XIAOMI_TOKEN_PLAN_CN_API_KEY'],
  'xiaomi-token-plan-ams': ['XIAOMI_TOKEN_PLAN_AMS_API_KEY'],
  'xiaomi-token-plan-sgp': ['XIAOMI_TOKEN_PLAN_SGP_API_KEY'],
  'qwen-token-plan': ['QWEN_TOKEN_PLAN_TEAM_API_KEY', 'QWEN_TOKEN_PLAN_API_KEY'],
  'qwen-token-plan-cn': ['QWEN_TOKEN_PLAN_TEAM_CN_API_KEY', 'QWEN_TOKEN_PLAN_CN_API_KEY'],
  'qwen-token-plan-individual': ['QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY', 'QWEN_TOKEN_PLAN_API_KEY'],
  'qwen-token-plan-individual-cn': ['QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY', 'QWEN_TOKEN_PLAN_CN_API_KEY'],
  'github-copilot': ['COPILOT_GITHUB_TOKEN'],
}

function envValue(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * Mirrors Pi's models.json config-value syntax without executing commands or returning values:
 * `!command` is considered configured, `$NAME` / `${NAME}` require every referenced env var,
 * literal text is configured, and `$$` / `$!` are literal escapes.
 */
export function isConfigValueConfigured(value: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!value.trim()) return false
  if (value.startsWith('!')) return true
  let index = 0
  while (index < value.length) {
    const dollar = value.indexOf('$', index)
    if (dollar < 0) break
    const next = value[dollar + 1]
    if (next === '$' || next === '!') {
      index = dollar + 2
      continue
    }
    if (next === '{') {
      const end = value.indexOf('}', dollar + 2)
      if (end < 0) {
        index = dollar + 1
        continue
      }
      const name = value.slice(dollar + 2, end)
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        if (!envValue(env[name])) return false
      }
      index = end + 1
      continue
    }
    const match = value.slice(dollar + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/)
    if (match) {
      if (!envValue(env[match[0]])) return false
      index = dollar + 1 + match[0].length
      continue
    }
    index = dollar + 1
  }
  return true
}

function providerApiKeyFromModelsJson(config: ProviderConfigLike | undefined, env: NodeJS.ProcessEnv): boolean {
  if (!config) return false
  if (typeof config.apiKey === 'string' && isConfigValueConfigured(config.apiKey, env)) return true
  const apiKeyEnv = config.apiKeyEnv
  if (typeof apiKeyEnv === 'string' && envValue(env[apiKeyEnv])) return true
  if (Array.isArray(apiKeyEnv) && apiKeyEnv.some((name) => typeof name === 'string' && envValue(env[name]))) return true
  return false
}

function providerEnvConfigured(providerId: string, env: NodeJS.ProcessEnv): boolean {
  const names = PROVIDER_API_KEY_ENV_VARS[providerId]
  if (names?.some((name) => envValue(env[name]))) return true
  if (providerId === 'amazon-bedrock') {
    if (envValue(env.AWS_PROFILE) || envValue(env.AWS_BEARER_TOKEN_BEDROCK) ||
      envValue(env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI) || envValue(env.AWS_CONTAINER_CREDENTIALS_FULL_URI) ||
      envValue(env.AWS_WEB_IDENTITY_TOKEN_FILE)) return true
    return envValue(env.AWS_ACCESS_KEY_ID) && envValue(env.AWS_SECRET_ACCESS_KEY)
  }
  return false
}

function authEntryConfigured(entry: unknown, env: NodeJS.ProcessEnv): boolean {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
  const record = entry as Record<string, unknown>
  if (typeof record.key === 'string' && isConfigValueConfigured(record.key, env)) return true
  if (typeof record.access === 'string' && record.access.trim().length > 0) return true
  if (typeof record.refresh === 'string' && record.refresh.trim().length > 0) return true
  return false
}

export function readProviderAuthEntries(authPath: string): Record<string, unknown> {
  try {
    if (!existsSync(authPath)) return {}
    const parsed: unknown = JSON.parse(readFileSync(authPath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

export function createProviderCredentialChecker(input: {
  config: ModelsConfigLike | null
  authPath?: string
  env?: NodeJS.ProcessEnv
}): CredentialChecker {
  const env = input.env ?? process.env
  const providers = input.config?.providers
  let authEntries: Record<string, unknown> | null = null
  const readAuth = (): Record<string, unknown> => {
    if (!authEntries) authEntries = input.authPath ? readProviderAuthEntries(input.authPath) : {}
    return authEntries
  }
  return (providerId, model) => {
    if (!providerId) return false
    if (model?.auth?.configured === true) return true
    const local = providers?.[providerId]
    if (providerApiKeyFromModelsJson(local, env)) return true
    if (authEntryConfigured(readAuth()[providerId], env)) return true
    return providerEnvConfigured(providerId, env)
  }
}

export function filterModelsByProviderCredentials<T extends CredentialModelLike>(
  models: readonly T[],
  isConfigured: CredentialChecker,
): T[] {
  return models.filter((model) => isConfigured(model.provider || '', model))
}

import { app } from 'electron'
import { registerDeepSeekOAuthProvider } from './deepseek-oauth'
import { getActiveSdkModule } from './ipc/sdk-session'
import { resolveActiveAgentDir } from './agent-dir'
import {
  PROVIDER_USAGE_IDS,
  isProviderUsageId,
  type ProviderUsageId,
  type ProviderUsageResult,
  type UsageBucket,
  type UsageMetric,
  type UsageReport,
} from '@shared/provider-usage'

const ENDPOINTS: Record<Exclude<ProviderUsageId, 'google-ai-ultra'>, string> = {
  'openai-codex': 'https://chatgpt.com/backend-api/wham/usage',
  deepseek: 'https://api.deepseek.com/user/balance',
  'deepseek-oauth': 'https://api.deepseek.com/user/balance',
  moonshotai: 'https://api.moonshot.ai/v1/users/me/balance',
  'moonshotai-cn': 'https://api.moonshot.cn/v1/users/me/balance',
  minimax: 'https://api.minimax.io',
  'minimax-cn': 'https://api.minimaxi.com',
  'vercel-ai-gateway': 'https://ai-gateway.vercel.sh/v1/credits',
  'opencode-go': 'https://opencode.ai/zen/go/v1/usage',
  'kimi-coding': 'https://api.kimi.com/coding/v1/usages',
}

const PROVIDER_NAMES: Record<ProviderUsageId, string> = {
  'openai-codex': 'OpenAI Codex',
  deepseek: 'DeepSeek',
  'deepseek-oauth': 'DeepSeek OAuth',
  moonshotai: 'Moonshot AI',
  'moonshotai-cn': 'Moonshot AI CN',
  minimax: 'MiniMax',
  'minimax-cn': 'MiniMax CN',
  'vercel-ai-gateway': 'Vercel AI Gateway',
  'opencode-go': 'OpenCode Go',
  'kimi-coding': 'Kimi For Coding',
  'google-ai-ultra': 'Google AI Ultra',
}

const CURRENCY: Record<'moonshotai' | 'moonshotai-cn' | 'minimax' | 'minimax-cn', string> = {
  moonshotai: 'USD',
  'moonshotai-cn': 'CNY',
  minimax: 'USD',
  'minimax-cn': 'CNY',
}

type UsageRuntime = {
  getProvider(id: string): { baseUrl?: string; getModels?: () => Array<{ baseUrl?: string }> } | undefined
  getAuth(id: string): Promise<{ auth?: { apiKey?: string; headers?: Record<string, string | null>; baseUrl?: string }; source?: string } | undefined>
  getProviderAuthStatus?(id: string): { configured?: boolean; source?: string }
}

async function createRuntime(): Promise<UsageRuntime> {
  const sdk = await getActiveSdkModule(app.getPath('userData'))
  const create = (sdk as { ModelRuntime?: { create?: (opts: Record<string, unknown>) => Promise<UsageRuntime> } }).ModelRuntime?.create
  if (!create) throw new Error('SDK_UNSUPPORTED')
  const agentDir = resolveActiveAgentDir()
  const { join } = await import('node:path')
  return create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
    allowModelNetwork: false,
    refreshOnCreate: false,
  })
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const number = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const stringValue = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const clamp = (n: number) => Math.max(0, Math.min(100, n))

function isOfficialOrigin(providerId: ProviderUsageId, baseUrl: string | undefined): boolean {
  if (providerId === 'google-ai-ultra') return true
  if (!baseUrl) return false
  try {
    return new URL(baseUrl).origin === new URL(ENDPOINTS[providerId]).origin
  } catch {
    return false
  }
}

async function fetchJson(providerId: Exclude<ProviderUsageId, 'google-ai-ultra'>, auth: { apiKey?: string; headers?: Record<string, string | null> }): Promise<Record<string, unknown>> {
  const headers = new Headers()
  for (const [name, value] of Object.entries(auth.headers ?? {})) {
    if (typeof value === 'string') headers.set(name, value)
  }
  const usesDeepSeekAccountToken = providerId === 'deepseek-oauth' && headers.has('x-dsh-auth-token')
  if (!headers.has('authorization') && !usesDeepSeekAccountToken && auth.apiKey) {
    headers.set('Authorization', `Bearer ${auth.apiKey}`)
  }
  let endpoint = ENDPOINTS[providerId]
  if (providerId === 'minimax' || providerId === 'minimax-cn') {
    const authHeader = headers.get('authorization')
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : auth.apiKey
    endpoint += token?.startsWith('sk-api-') ? '/account/query_balance' : '/v1/token_plan/remains'
  }
  const response = await fetch(endpoint, { headers, redirect: 'error', signal: AbortSignal.timeout(15_000) })
  const body = await response.text()
  if (body.length > 65_536) throw new Error('Usage response was too large.')
  if (!response.ok) throw new Error(`Usage endpoint returned ${response.status}.`)
  const parsed: unknown = JSON.parse(body)
  if (!isRecord(parsed)) throw new Error('Usage response was not an object.')
  return parsed
}

function windowLabel(seconds: number | undefined): string {
  if (!seconds) return 'Window'
  if (seconds >= 86400) return `${Math.round(seconds / 86400)}d`
  if (seconds >= 3600) return `${Math.round(seconds / 3600)}h`
  return `${Math.round(seconds / 60)}m`
}

function normalizeCodex(payload: Record<string, unknown>, capturedAt: number): UsageReport {
  const buckets: UsageBucket[] = []
  const addGroup = (group: Record<string, unknown>, groupLabel: string, groupId: string) => {
    for (const [position, raw] of [['primary', group.primary_window], ['secondary', group.secondary_window]] as const) {
      const window = isRecord(raw) ? raw : undefined
      const used = number(window?.used_percent)
      if (used === undefined) continue
      const seconds = number(window?.limit_window_seconds)
      buckets.push({
        id: `${groupId}:${position}`,
        label: windowLabel(seconds),
        ...(groupId === 'codex' ? {} : { groupLabel }),
        used: clamp(used), remaining: 100 - clamp(used), limit: 100, unit: 'percent',
        ...(seconds && seconds > 0 ? { windowMinutes: Math.ceil(seconds / 60) } : {}),
        ...(number(window?.reset_at) !== undefined ? { resetsAt: number(window?.reset_at) } : {}),
      })
    }
  }
  const rateLimit = isRecord(payload.rate_limit) ? payload.rate_limit : undefined
  if (rateLimit) addGroup(rateLimit, 'Codex', 'codex')
  const additional = Array.isArray(payload.additional_rate_limits) ? payload.additional_rate_limits : []
  additional.forEach((item, index) => {
    const value = isRecord(item) ? item : undefined
    const rate = isRecord(value?.rate_limit) ? value.rate_limit : undefined
    if (rate) addGroup(rate, stringValue(value?.limit_name) ?? `Limit ${index + 1}`, stringValue(value?.metered_feature) ?? `additional-${index}`)
  })
  const metrics: UsageMetric[] = []
  const credits = isRecord(payload.credits) ? payload.credits : undefined
  if (credits?.unlimited === true) metrics.push({ id: 'credits', label: 'Credits', value: 'Unlimited' })
  else if (number(credits?.balance) !== undefined) metrics.push({ id: 'credits', label: 'Credits', value: number(credits?.balance)!, unit: 'count' })
  if (!buckets.length && !metrics.length) throw new Error('Codex returned no usage data.')
  return { providerId: 'openai-codex', providerName: PROVIDER_NAMES['openai-codex'], capturedAt, buckets, metrics }
}

function normalizeDeepSeek(
  payload: Record<string, unknown>,
  capturedAt: number,
  providerId: 'deepseek' | 'deepseek-oauth' = 'deepseek',
): UsageReport {
  const metrics: UsageMetric[] = [{ id: 'availability', label: 'API calls', value: payload.is_available === true ? 'Available' : 'Unavailable' }]
  const rows = Array.isArray(payload.balance_infos) ? payload.balance_infos : []
  for (const row of rows) {
    const value = isRecord(row) ? row : undefined
    const currency = value?.currency === 'CNY' || value?.currency === 'USD' ? value.currency : undefined
    if (!currency) continue
    for (const [id, label, field] of [['total', 'Total balance', 'total_balance'], ['granted', 'Granted balance', 'granted_balance'], ['topped-up', 'Topped-up balance', 'topped_up_balance']] as const) {
      const fieldValue = value?.[field]
      const amount = typeof fieldValue === 'string' || typeof fieldValue === 'number' ? Number(fieldValue) : NaN
      if (Number.isFinite(amount)) metrics.push({ id: `${currency.toLowerCase()}-${id}`, label, value: amount, unit: 'currency', currency })
    }
  }
  if (rows.length === 0) throw new Error('DeepSeek returned no balance data.')
  return { providerId, providerName: PROVIDER_NAMES[providerId], capturedAt, buckets: [], metrics }
}

function normalizeMoonshot(providerId: 'moonshotai' | 'moonshotai-cn', payload: Record<string, unknown>, capturedAt: number): UsageReport {
  const data = isRecord(payload.data) ? payload.data : undefined
  if (payload.code !== 0 || payload.status !== true || !data) throw new Error('Moonshot returned an unsuccessful response.')
  const metrics = [
    ['available', 'Available balance', data.available_balance],
    ['voucher', 'Voucher balance', data.voucher_balance],
    ['cash', 'Cash balance', data.cash_balance],
  ].flatMap(([id, label, value]) => {
    const amount = number(value)
    return amount === undefined ? [] : [{ id: String(id), label: String(label), value: String(amount), unit: 'currency' as const, currency: CURRENCY[providerId] }]
  })
  if (!metrics.length) throw new Error('Moonshot returned no balance data.')
  return { providerId, providerName: PROVIDER_NAMES[providerId], capturedAt, buckets: [], metrics }
}

function normalizeVercel(payload: Record<string, unknown>, capturedAt: number): UsageReport {
  const balance = number(payload.balance)
  const used = number(payload.total_used)
  if (balance === undefined && used === undefined) throw new Error('Vercel returned no credit data.')
  return {
    providerId: 'vercel-ai-gateway',
    providerName: PROVIDER_NAMES['vercel-ai-gateway'],
    capturedAt,
    buckets: [],
    metrics: [
      ...(balance !== undefined ? [{ id: 'balance', label: 'Credit balance', value: balance, unit: 'currency' as const, currency: 'USD' }] : []),
      ...(used !== undefined ? [{ id: 'spent', label: 'Lifetime spend', value: used, unit: 'currency' as const, currency: 'USD' }] : []),
    ],
  }
}

function normalizeOpenCodeGo(payload: Record<string, unknown>, capturedAt: number): UsageReport {
  const usage = isRecord(payload.usage) ? payload.usage : payload
  const labels: Record<string, string> = { rolling: 'Rolling', weekly: 'Weekly', monthly: 'Monthly' }
  const buckets: UsageBucket[] = []
  for (const [id, raw] of Object.entries(usage)) {
    const window = isRecord(raw) ? raw : undefined
    if (!window) continue
    const percent = number(window.percent ?? window.usagePercent ?? window.usage_percent)
    if (percent === undefined) continue
    const resetsRaw = window.resetsAt ?? window.resetAt ?? window.resets_at ?? window.reset_at
    const resetsAt = typeof resetsRaw === 'number' && resetsRaw > 10_000_000_000 ? Math.floor(resetsRaw / 1000) : number(resetsRaw)
    buckets.push({
      id, label: labels[id] ?? id, used: clamp(percent), remaining: 100 - clamp(percent), limit: 100, unit: 'percent',
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    })
  }
  if (!buckets.length) throw new Error('OpenCode Go returned no usage data.')
  return { providerId: 'opencode-go', providerName: PROVIDER_NAMES['opencode-go'], capturedAt, buckets, metrics: [] }
}

function normalizeKimiCoding(payload: Record<string, unknown>, capturedAt: number): UsageReport {
  const buckets: UsageBucket[] = []
  const toInt = (v: unknown): number | undefined => {
    if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v)
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Math.round(Number(v))
    return undefined
  }
  const windowLabel = (seconds: number | undefined): string => {
    if (!seconds || seconds <= 0) return 'Limit'
    const minutes = Math.ceil(seconds / 60)
    if (minutes >= 10_080) return 'Weekly'
    if (minutes >= 60) return `${Math.round(minutes / 60)}h`
    return `${minutes}m`
  }
  const UNIT_SECONDS: Record<string, number> = { TIME_UNIT_MINUTE: 60, TIME_UNIT_HOUR: 3600, TIME_UNIT_DAY: 86400 }
  const add = (id: string, label: string, detail: Record<string, unknown> | undefined, seconds?: number) => {
    const limit = toInt(detail?.limit)
    const used = toInt(detail?.used)
    const remaining = toInt(detail?.remaining) ?? (limit !== undefined && used !== undefined ? Math.max(0, limit - used) : undefined)
    if (limit === undefined || remaining === undefined) return
    buckets.push({
      id,
      label,
      used: used ?? Math.max(0, limit - remaining),
      remaining,
      limit,
      unit: 'count',
      ...(seconds ? { windowMinutes: Math.ceil(seconds / 60) } : {}),
    })
  }
  add('usage', 'Overall', isRecord(payload.usage) ? payload.usage : undefined)
  const limits = Array.isArray(payload.limits) ? payload.limits : []
  limits.forEach((item, index) => {
    const value = isRecord(item) ? item : undefined
    const window = isRecord(value?.window) ? value.window : undefined
    const duration = toInt(window?.duration)
    const unitSeconds = UNIT_SECONDS[String(window?.timeUnit ?? '')]
    const seconds = duration !== undefined && unitSeconds ? duration * unitSeconds : undefined
    add(`limit-${index}`, windowLabel(seconds), isRecord(value?.detail) ? value.detail : undefined, seconds)
  })
  const metrics: UsageMetric[] = []
  const parallel = toInt(isRecord(payload.parallel) ? payload.parallel.limit : undefined)
  if (parallel !== undefined) metrics.push({ id: 'parallel', label: 'Parallel requests', value: parallel, unit: 'count' })
  const level = isRecord(payload.user) && isRecord(payload.user.membership) ? stringValue(payload.user.membership.level) : undefined
  if (level) metrics.push({ id: 'membership', label: 'Membership', value: level.replace(/^LEVEL_/u, '') })
  if (!buckets.length && !metrics.length) {
    return {
      providerId: 'kimi-coding',
      providerName: PROVIDER_NAMES['kimi-coding'],
      capturedAt,
      buckets: [],
      metrics: [],
      notes: ['Kimi 返回的用量数据为空：当前账号可能没有可查询的订阅额度或该账号无用量记录。'],
    }
  }
  return { providerId: 'kimi-coding', providerName: PROVIDER_NAMES['kimi-coding'], capturedAt, buckets, metrics }
}

function normalizeMiniMax(providerId: 'minimax' | 'minimax-cn', payload: Record<string, unknown>, capturedAt: number): UsageReport {
  const base = isRecord(payload.base_resp) ? payload.base_resp : undefined
  if (base && base.status_code !== 0) throw new Error('MiniMax returned an unsuccessful response.')
  const metrics: UsageMetric[] = []
  const modelRemains = Array.isArray(payload.model_remains) ? payload.model_remains : null
  const buckets: UsageBucket[] = []
  if (modelRemains) {
    for (const [index, rowValue] of modelRemains.entries()) {
      const row = isRecord(rowValue) ? rowValue : undefined
      if (!row) continue
      const groupLabel = stringValue(row.model_name) ?? `Quota ${index + 1}`
      for (const suffix of ['interval', 'weekly'] as const) {
        const percent = number(row[`current_${suffix}_remaining_percent`])
        if (percent === undefined) continue
        buckets.push({ id: `${groupLabel}:${suffix}`, label: suffix === 'weekly' ? 'Weekly' : 'Rolling', groupLabel, remaining: clamp(percent), used: 100 - clamp(percent), limit: 100, unit: 'percent' })
      }
    }
    if (!buckets.length) throw new Error('MiniMax returned no quota data.')
    return { providerId, providerName: PROVIDER_NAMES[providerId], capturedAt, buckets, metrics: [] }
  }
  for (const [id, label, field] of [['available', 'Available balance', 'available_amount'], ['cash', 'Cash balance', 'cash_balance'], ['voucher', 'Voucher balance', 'voucher_balance'], ['credit', 'Credit balance', 'credit_balance']] as const) {
    const amount = number(payload[field])
    if (amount !== undefined) metrics.push({ id, label, value: amount, unit: 'currency', currency: CURRENCY[providerId] })
  }
  if (!metrics.length) throw new Error('MiniMax returned no balance data.')
  return { providerId, providerName: PROVIDER_NAMES[providerId], capturedAt, buckets, metrics }
}

function normalize(providerId: ProviderUsageId, payload: Record<string, unknown>, capturedAt: number): UsageReport | Promise<UsageReport> {
  switch (providerId) {
    case 'openai-codex': return normalizeCodex(payload, capturedAt)
    case 'deepseek': return normalizeDeepSeek(payload, capturedAt, 'deepseek')
    case 'deepseek-oauth': return normalizeDeepSeek(payload, capturedAt, 'deepseek-oauth')
    case 'moonshotai':
    case 'moonshotai-cn': return normalizeMoonshot(providerId, payload, capturedAt)
    case 'minimax':
    case 'minimax-cn': return normalizeMiniMax(providerId, payload, capturedAt)
    case 'vercel-ai-gateway': return normalizeVercel(payload, capturedAt)
    case 'opencode-go': return normalizeOpenCodeGo(payload, capturedAt)
    case 'kimi-coding': return normalizeKimiCoding(payload, capturedAt)
    case 'google-ai-ultra': throw new Error('unexpected')
  }
}

async function queryGoogleSubscription(runtime: UsageRuntime, providerId: 'google-ai-ultra'): Promise<ProviderUsageResult> {
  const auth = await runtime.getAuth(providerId).catch(() => undefined)
  if (!auth?.auth) return { providerId, status: 'auth-unavailable', message: 'Connect this provider before querying usage.' }
  const status = runtime.getProviderAuthStatus?.(providerId)
  const metrics: UsageMetric[] = [{ id: 'subscription', label: 'Subscription', value: 'Connected' }]
  if (auth.source) metrics.push({ id: 'source', label: 'Sign-in', value: auth.source })
  if (status?.source) metrics.push({ id: 'status', label: 'Status', value: status.source })
  return {
    providerId,
    status: 'ready',
    report: {
      providerId,
      providerName: PROVIDER_NAMES[providerId],
      capturedAt: Date.now(),
      buckets: [],
      metrics,
      notes: ['Google AI Ultra does not expose a public quota API; showing subscription status only.'],
    },
  }
}

export async function queryProviderUsage(providerIdInput: string): Promise<ProviderUsageResult> {
  if (!isProviderUsageId(providerIdInput)) {
    return { providerId: 'deepseek', status: 'query-failed', message: 'Provider usage is not supported.' }
  }
  const providerId = providerIdInput
  let runtime: UsageRuntime
  try {
    runtime = await createRuntime()
  } catch {
    return { providerId, status: 'query-failed', message: 'Pi runtime is unavailable.' }
  }
  if (providerId === 'google-ai-ultra') return queryGoogleSubscription(runtime, providerId)
  if (providerId === 'deepseek-oauth') {
    try {
      await registerDeepSeekOAuthProvider(runtime)
    } catch {
      return { providerId, status: 'query-failed', message: 'Pi runtime is unavailable.' }
    }
  }
  const provider = runtime.getProvider(providerId)
  const baseUrl = provider?.baseUrl ?? provider?.getModels?.()[0]?.baseUrl
  if (!provider || !isOfficialOrigin(providerId, baseUrl)) {
    return { providerId, status: 'query-failed', message: 'The provider usage query failed.' }
  }
  let resolved
  try {
    resolved = await runtime.getAuth(providerId)
  } catch {
    return { providerId, status: 'auth-unavailable', message: 'Provider authentication is unavailable.' }
  }
  if (!resolved?.auth) return { providerId, status: 'auth-unavailable', message: 'Connect this provider before querying usage.' }
  if (resolved.auth.baseUrl && !isOfficialOrigin(providerId, resolved.auth.baseUrl)) {
    return { providerId, status: 'query-failed', message: 'The provider usage query failed.' }
  }
  try {
    const payload = await fetchJson(providerId, resolved.auth)
    const capturedAt = Date.now()
    return { providerId, status: 'ready', report: await normalize(providerId, payload, capturedAt) }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { providerId, status: 'query-failed', message: `The provider usage query failed.${detail ? ` (${detail})` : ''}` }
  }
}

export function providerUsageIds(): readonly ProviderUsageId[] {
  return PROVIDER_USAGE_IDS
}

/**
 * DeepSeek OAuth subscription sign-in (platform.deepseek.com) and the custom
 * `deepseek-oauth` provider used for inference at api.deepseek.com.
 *
 * Protocol reference: DeepSeek Harness `deepseek-account` (PKCE S256 loopback
 * flow, `auth_init` / `auth_exchange`, and the `x-dsh-auth-token` model header).
 * DeepSeek account tokens do not expire and have no refresh token; the stored
 * credential therefore uses a far-future expiry and a deliberately failing
 * refresh hook, and signing out only removes the local credential.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { release as osRelease } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getMainUiLanguage } from '@shared/main-language'
import packageJson from '../../package.json'
import type {
  LoginOptions,
  ModelAuth,
  OAuthAuth,
  OAuthCredential,
  Provider,
  ProviderAuthInteraction,
  ProviderHeaders,
  ProviderStreams,
} from '@earendil-works/pi-ai'

export const DEEPSEEK_OAUTH_PROVIDER_ID = 'deepseek-oauth'
export const DEEPSEEK_OAUTH_PROVIDER_NAME = 'DeepSeek OAuth'
export const DEEPSEEK_OAUTH_LOGIN_LABEL = 'Sign in with DeepSeek'
export const DEEPSEEK_OAUTH_AUTH_TOKEN_HEADER = 'x-dsh-auth-token'
export const DEEPSEEK_OAUTH_PLATFORM_ORIGIN = 'https://platform.deepseek.com'
export const DEEPSEEK_OAUTH_INFERENCE_ORIGIN = 'https://api.deepseek.com'

const AUTH_INIT_PATH = '/auth-api/v0/dsh/auth_init'
const AUTH_EXCHANGE_PATH = '/auth-api/v0/dsh/auth_exchange'
const AUTHORIZE_PATH = '/dsh/authorize'
const AUTHORIZED_PATH = '/dsh/authorized'
const CALLBACK_PATH = '/oauth/callback'
const LOCALE_ZH = 'zh_CN' as const
const LOCALE_EN = 'en_US' as const
const REQUEST_TIMEOUT_MS = 30_000
const ATTEMPT_TIMEOUT_MS = 10 * 60 * 1000
/** DeepSeek account tokens do not expire; pi-ai only compares this value against Date.now(). */
export const DEEPSEEK_OAUTH_EXPIRES_AT = Number.MAX_SAFE_INTEGER
const TOKEN_RE = /^[\x21-\x7e]+$/
const APP_VERSION = typeof packageJson.version === 'string' && packageJson.version ? packageJson.version : '0.0.0'
const EXTENSION_NAME = 'pi-desktop-deepseek-oauth'

export type DeepSeekOAuthProviderOptions = {
  /** Entry path of the active pi-coding-agent package, used to locate its pi-ai peer. */
  sdkEntryPath?: string | null
  fetchImpl?: typeof fetch
  appVersion?: string
  platform?: NodeJS.Platform
  locale?: string
  timezoneOffsetSeconds?: number
  requestTimeoutMs?: number
  attemptTimeoutMs?: number
  now?: () => number
}

export type PlatformClientIdentity = {
  locale: 'zh_CN' | 'en_US'
  platform?: NodeJS.Platform
  version?: string
  timezoneOffsetSeconds?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function desktopPlatformHeader(platform: NodeJS.Platform = process.platform): string {
  switch (platform) {
    case 'darwin':
      return 'desktop-mac'
    case 'win32':
      return 'desktop-win'
    default:
      return 'desktop-linux'
  }
}

export function platformWireLocale(locale: string): 'zh_CN' | 'en_US' {
  return locale.toLowerCase().split(/[-_]/)[0] === 'zh' ? LOCALE_ZH : LOCALE_EN
}

/** Headers sent on every DeepSeek OAuth platform request (including `auth_init` / `auth_exchange`). */
export function buildPlatformClientHeaders(identity: PlatformClientIdentity): Record<string, string> {
  return {
    'x-client-bundle-id': '',
    'x-client-platform': desktopPlatformHeader(identity.platform ?? process.platform),
    'x-client-version': identity.version ?? APP_VERSION,
    'x-client-locale': identity.locale,
    'x-client-timezone-offset': String(
      identity.timezoneOffsetSeconds ?? -new Date().getTimezoneOffset() * 60,
    ),
  }
}

/** Validate the platform-owned browser authorization page before showing it to the user. */
export function validateAuthorizeUrl(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('DeepSeek OAuth: login service returned an invalid authorization URL.')
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('DeepSeek OAuth: login service returned an invalid authorization URL.')
  }
  if (
    url.origin !== DEEPSEEK_OAUTH_PLATFORM_ORIGIN ||
    url.pathname !== AUTHORIZE_PATH ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error('DeepSeek OAuth: login service returned an invalid authorization URL.')
  }
  return url.href
}

function validateAuthorizedUrl(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('DeepSeek OAuth: login service returned an invalid completion URL.')
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('DeepSeek OAuth: login service returned an invalid completion URL.')
  }
  if (
    url.origin !== DEEPSEEK_OAUTH_PLATFORM_ORIGIN ||
    url.pathname !== AUTHORIZED_PATH ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error('DeepSeek OAuth: login service returned an invalid completion URL.')
  }
  return url.href
}

function unwrapBusinessPayload(value: unknown): unknown {
  if (!isRecord(value) || typeof value.biz_code !== 'number' || !Number.isInteger(value.biz_code)) {
    throw new Error('DeepSeek OAuth: login service returned an invalid response.')
  }
  if (value.biz_code !== 0) {
    throw new Error(`DeepSeek OAuth: login service rejected the request (biz_code ${String(value.biz_code)}).`)
  }
  return value.biz_data
}

/** Accept the official `{code,data:{biz_code,biz_data}}` envelope and direct compatibility mocks. */
function unwrapDeepSeekPayload(payload: unknown): unknown {
  if (!isRecord(payload)) {
    throw new Error('DeepSeek OAuth: login service returned an invalid response.')
  }
  if (typeof payload.code === 'number') {
    if (!Number.isInteger(payload.code) || payload.code !== 0) {
      throw new Error(`DeepSeek OAuth: login service rejected the request (code ${String(payload.code)}).`)
    }
    return unwrapBusinessPayload(payload.data)
  }
  if ('biz_code' in payload) return unwrapBusinessPayload(payload)
  if (isRecord(payload.data) && 'biz_code' in payload.data) return unwrapBusinessPayload(payload.data)
  return payload
}

async function requestPlatform(
  method: 'auth_init' | 'auth_exchange',
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  requestTimeoutMs: number,
): Promise<unknown> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)])
  let response: Response
  try {
    response = await fetchImpl(`${DEEPSEEK_OAUTH_PLATFORM_ORIGIN}${method === 'auth_init' ? AUTH_INIT_PATH : AUTH_EXCHANGE_PATH}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: requestSignal,
    })
  } catch {
    if (signal.aborted) throw new Error('DeepSeek OAuth: sign-in was cancelled.')
    if (requestSignal.aborted) throw new Error('DeepSeek OAuth: login service request timed out.')
    throw new Error('DeepSeek OAuth: unable to reach the login service.')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`DeepSeek OAuth: login service returned HTTP ${response.status}.`)
  }
  let text: string
  try {
    text = await response.text()
  } catch {
    if (signal.aborted) throw new Error('DeepSeek OAuth: sign-in was cancelled.')
    if (requestSignal.aborted) throw new Error('DeepSeek OAuth: login service request timed out.')
    throw new Error('DeepSeek OAuth: login service response could not be read.')
  }
  if (text.length > 65_536) {
    throw new Error('DeepSeek OAuth: login service response was too large.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('DeepSeek OAuth: login service returned invalid JSON.')
  }
  return unwrapDeepSeekPayload(parsed)
}

function parseInitPayload(payload: unknown): { authorizeUrl: string; expiresInSeconds?: number } {
  if (!isRecord(payload)) {
    throw new Error('DeepSeek OAuth: login service returned an invalid initialization response.')
  }
  const authorizeUrl = validateAuthorizeUrl(payload.authorize_url)
  const expiresIn = payload.expires_in
  const expiresInSeconds =
    typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : undefined
  return { authorizeUrl, expiresInSeconds }
}

function parseExchangePayload(payload: unknown): { token: string; authorizedUrl: string } {
  if (!isRecord(payload)) {
    throw new Error('DeepSeek OAuth: login service returned an invalid token response.')
  }
  const token = payload.token
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
    throw new Error('DeepSeek OAuth: login service returned an invalid token.')
  }
  const authorizedUrl = validateAuthorizedUrl(payload.authorized_url)
  return { token, authorizedUrl }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function callbackPage(locale: 'zh_CN' | 'en_US', title: string, body: string): string {
  const lang = locale === LOCALE_ZH ? 'zh-CN' : 'en'
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:system-ui,sans-serif;padding:2.5rem;max-width:560px;margin:0 auto;color:#111"><h2 style="margin:0 0 .5rem">${escapeHtml(title)}</h2><p style="color:#555;line-height:1.6">${escapeHtml(body)}</p></body></html>`
}

function listenLocal(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (): void => {
      server.off('listening', onListening)
      reject(new Error('DeepSeek OAuth: local callback server failed.'))
    }
    const onListening = (): void => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })
}

function resolveDeviceId(provided: string | undefined): string {
  const trimmed = typeof provided === 'string' ? provided.trim() : ''
  return trimmed ? trimmed : randomUUID()
}

async function runDeepSeekOAuthLogin(
  interaction: ProviderAuthInteraction,
  loginOptions: LoginOptions | undefined,
  options: DeepSeekOAuthProviderOptions,
): Promise<OAuthCredential> {
  const outerSignal = interaction.signal
  if (outerSignal?.aborted) throw new Error('Login cancelled')

  const platform = options.platform ?? process.platform
  const version = options.appVersion ?? APP_VERSION
  const locale = platformWireLocale(options.locale ?? getMainUiLanguage())
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS
  const attemptTimeoutMs = options.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS
  const now = options.now ?? Date.now

  const verifier = randomBytes(32).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const clientHeaders = buildPlatformClientHeaders({
    locale,
    platform,
    version,
    timezoneOffsetSeconds: options.timezoneOffsetSeconds,
  })

  const deadline = new AbortController()
  const signal = outerSignal ? AbortSignal.any([outerSignal, deadline.signal]) : deadline.signal
  let timer: ReturnType<typeof setTimeout> | undefined
  let server: Server | undefined
  let port = 0
  let callbackRes: ServerResponse | undefined
  let claimed = false
  let settled = false
  let waitingForCallback = false

  let resolveCode!: (code: string) => void
  let rejectCode!: (error: Error) => void
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve
    rejectCode = reject
  })
  // A cancelled/timed-out wait may never be observed by the flow.
  void codePromise.catch(() => undefined)

  const onCancel = (): void => {
    rejectCode(new Error('Login cancelled'))
  }
  const onDeadline = (): void => {
    rejectCode(new Error('DeepSeek OAuth sign-in timed out. Please try again.'))
  }
  outerSignal?.addEventListener('abort', onCancel, { once: true })
  deadline.signal.addEventListener('abort', onDeadline, { once: true })
  if (outerSignal?.aborted) onCancel()

  const respondPlain = (
    res: ServerResponse,
    status: number,
    extra: Record<string, string> = {},
  ): void => {
    if (res.writableEnded || res.destroyed) return
    try {
      res.writeHead(status, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'close',
        ...extra,
      })
      res.end()
    } catch {
      /* Browser may have disconnected. */
    }
  }

  const finishCallback = (status: number, title: string, body: string): void => {
    const res = callbackRes
    callbackRes = undefined
    if (!res || res.writableEnded || res.destroyed) return
    try {
      res.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'close',
        'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
        'referrer-policy': 'no-referrer',
      })
      res.end(callbackPage(locale, title, body))
    } catch {
      /* Browser may have disconnected. */
    }
  }

  try {
    const httpServer = createServer((req, res) => {
      let hostUrl: URL
      try {
        hostUrl = new URL(`http://${req.headers.host ?? ''}`)
      } catch {
        respondPlain(res, 400)
        return
      }
      if (hostUrl.host !== `127.0.0.1:${port}`) {
        respondPlain(res, 404)
        return
      }
      let url: URL
      try {
        url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
      } catch {
        respondPlain(res, 400)
        return
      }
      const origin = `http://127.0.0.1:${port}`
      if (url.origin !== origin || url.pathname !== CALLBACK_PATH) {
        respondPlain(res, 404)
        return
      }
      if (req.method !== 'GET') {
        respondPlain(res, 405, { allow: 'GET' })
        return
      }
      const states = url.searchParams.getAll('state')
      const codes = url.searchParams.getAll('code')
      const receivedState = states[0] ?? ''
      const stateMatches =
        states.length === 1 &&
        Buffer.byteLength(receivedState) === Buffer.byteLength(state) &&
        timingSafeEqual(Buffer.from(receivedState), Buffer.from(state))
      if (!stateMatches || codes.length !== 1 || !codes[0]) {
        respondPlain(res, 400)
        return
      }
      if (settled || claimed || !waitingForCallback) {
        respondPlain(res, 410)
        return
      }
      claimed = true
      callbackRes = res
      resolveCode(codes[0])
    })
    server = httpServer
    httpServer.on('error', () => {
      rejectCode(new Error('DeepSeek OAuth: local callback server failed.'))
    })
    await listenLocal(httpServer)
    const address = httpServer.address()
    if (!address || typeof address === 'string') {
      throw new Error('DeepSeek OAuth: local callback server did not bind.')
    }
    port = address.port
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`
    let expiresAt = now() + attemptTimeoutMs
    timer = setTimeout(() => deadline.abort(), Math.max(1, expiresAt - now()))

    const initPayload = await requestPlatform(
      'auth_init',
      {
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        redirect_uri: redirectUri,
        locale,
        login_source: 'desktop',
      },
      clientHeaders,
      signal,
      fetchImpl,
      requestTimeoutMs,
    )
    const init = parseInitPayload(initPayload)
    if (init.expiresInSeconds !== undefined) {
      const advertisedExpiry = now() + init.expiresInSeconds * 1000
      if (advertisedExpiry < expiresAt) {
        expiresAt = advertisedExpiry
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => deadline.abort(), Math.max(1, expiresAt - now()))
      }
    }
    if (deadline.signal.aborted) {
      throw new Error('DeepSeek OAuth sign-in timed out. Please try again.')
    }
    if (outerSignal?.aborted) throw new Error('Login cancelled')

    waitingForCallback = true
    interaction.notify({ type: 'auth_url', url: init.authorizeUrl })

    const code = await codePromise
    const deviceId = resolveDeviceId(loginOptions?.getDeviceId?.())
    const exchangePayload = await requestPlatform(
      'auth_exchange',
      {
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        device_id: deviceId,
        device_model: `${platform}-${process.arch}`,
        os_version: osRelease(),
      },
      clientHeaders,
      signal,
      fetchImpl,
      requestTimeoutMs,
    )
    const exchanged = parseExchangePayload(exchangePayload)
    settled = true
    finishCallback(
      200,
      locale === LOCALE_ZH ? '登录成功' : 'Signed in',
      locale === LOCALE_ZH
        ? 'DeepSeek 登录成功，您可以关闭此页面并返回 Pi。'
        : 'Signed in to DeepSeek. You can close this page and return to Pi.',
    )
    return {
      type: 'oauth',
      access: exchanged.token,
      refresh: '',
      expires: DEEPSEEK_OAUTH_EXPIRES_AT,
    }
  } catch (error) {
    settled = true
    const message = error instanceof Error ? error.message : ''
    if (callbackRes) {
      finishCallback(
        502,
        locale === LOCALE_ZH ? '登录失败' : 'Sign-in failed',
        locale === LOCALE_ZH
          ? 'DeepSeek 登录失败，请关闭此页面并返回 Pi 重试。'
          : 'DeepSeek sign-in failed. Close this page and try again in Pi.',
      )
    }
    if (outerSignal?.aborted) throw new Error('Login cancelled')
    if (deadline.signal.aborted) throw new Error('DeepSeek OAuth sign-in timed out. Please try again.')
    if (message.startsWith('DeepSeek OAuth:')) throw error
    throw new Error('DeepSeek OAuth sign-in failed.')
  } finally {
    settled = true
    if (timer) clearTimeout(timer)
    outerSignal?.removeEventListener('abort', onCancel)
    deadline.signal.removeEventListener('abort', onDeadline)
    if (callbackRes) {
      const res = callbackRes
      callbackRes = undefined
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.writeHead(204, { 'cache-control': 'no-store', connection: 'close' })
          res.end()
        } catch {
          /* Browser may have disconnected. */
        }
      }
    }
    if (server) {
      try {
        server.close()
      } catch {
        /* Server may not have started. */
      }
      server.closeIdleConnections?.()
    }
  }
}

export function createDeepSeekOAuthAuth(options: DeepSeekOAuthProviderOptions = {}): OAuthAuth {
  const version = options.appVersion ?? APP_VERSION
  const platform = options.platform ?? process.platform
  return {
    name: DEEPSEEK_OAUTH_PROVIDER_NAME,
    isSubscription: true,
    loginLabel: DEEPSEEK_OAUTH_LOGIN_LABEL,
    signedInLabel: 'DeepSeek OAuth connected',
    login: (interaction, loginOptions) => runDeepSeekOAuthLogin(interaction, loginOptions, options),
    refresh: async () => {
      throw new Error('DeepSeek OAuth tokens do not expire and cannot be refreshed. Sign in again.')
    },
    toAuth: async (credential: OAuthCredential): Promise<ModelAuth> => {
      const token = typeof credential.access === 'string' ? credential.access : ''
      if (!TOKEN_RE.test(token)) {
        throw new Error('DeepSeek OAuth credential is invalid. Sign in again.')
      }
      const headers: ProviderHeaders = {
        Authorization: null,
        [DEEPSEEK_OAUTH_AUTH_TOKEN_HEADER]: token,
        'x-client-platform': desktopPlatformHeader(platform),
        'x-client-version': version,
      }
      return { apiKey: token, headers }
    },
  }
}

type DynamicPiAi = {
  createProvider: (input: unknown) => Provider
  openAICompletionsApi: () => ProviderStreams
  DEEPSEEK_MODELS: Record<string, unknown>
}

const PI_AI_SPECIFIERS = {
  root: '@earendil-works/pi-ai',
  completions: '@earendil-works/pi-ai/api/openai-completions.lazy',
  models: '@earendil-works/pi-ai/providers/deepseek.models',
} as const
const PI_AI_FALLBACK_FILES = {
  root: 'dist/index.js',
  completions: 'dist/api/openai-completions.lazy.js',
  models: 'dist/providers/deepseek.models.js',
} as const
const piAiModuleCache = new Map<string, Promise<DynamicPiAi>>()

function resolvePiAiUrl(
  specifier: string,
  fallbackFile: string,
  sdkEntryPath?: string | null,
): string {
  const meta = import.meta as ImportMeta & {
    resolve?: (specifier: string, parent?: string) => string
  }
  if (typeof meta.resolve === 'function') {
    const parents: string[] = []
    if (sdkEntryPath) {
      try {
        parents.push(sdkEntryPath.includes('://') ? sdkEntryPath : pathToFileURL(sdkEntryPath).href)
      } catch {
        /* Fall through to the current module URL. */
      }
    }
    parents.push(import.meta.url)
    for (const parent of parents) {
      try {
        const resolved = meta.resolve(specifier, parent)
        if (resolved) return resolved
      } catch {
        /* Try the next resolution base. */
      }
    }
    try {
      const resolved = meta.resolve(specifier)
      if (resolved) return resolved
    } catch {
      /* Fall through to the filesystem layout fallback. */
    }
  }
  if (sdkEntryPath && !sdkEntryPath.includes('://') && isAbsolute(sdkEntryPath)) {
    try {
      const pkgRoot = dirname(dirname(sdkEntryPath))
      const roots = [
        join(dirname(pkgRoot), 'pi-ai'),
        join(pkgRoot, 'node_modules', '@earendil-works', 'pi-ai'),
      ]
      for (const root of roots) {
        const file = join(root, fallbackFile)
        if (existsSync(file)) return pathToFileURL(file).href
      }
    } catch {
      /* Report the shared failure below. */
    }
  }
  throw new Error('DeepSeek OAuth: unable to load the bundled pi-ai runtime.')
}

async function loadPiAiModules(sdkEntryPath?: string | null): Promise<DynamicPiAi> {
  const key = sdkEntryPath ?? ''
  let cached = piAiModuleCache.get(key)
  if (!cached) {
    cached = (async () => {
      const [root, api, models] = await Promise.all([
        import(/* @vite-ignore */ resolvePiAiUrl(PI_AI_SPECIFIERS.root, PI_AI_FALLBACK_FILES.root, sdkEntryPath)),
        import(
          /* @vite-ignore */ resolvePiAiUrl(
            PI_AI_SPECIFIERS.completions,
            PI_AI_FALLBACK_FILES.completions,
            sdkEntryPath,
          )
        ),
        import(
          /* @vite-ignore */ resolvePiAiUrl(
            PI_AI_SPECIFIERS.models,
            PI_AI_FALLBACK_FILES.models,
            sdkEntryPath,
          )
        ),
      ])
      const createProvider = (root as { createProvider?: unknown }).createProvider
      const openAICompletionsApi = (api as { openAICompletionsApi?: unknown }).openAICompletionsApi
      const deepseekModels = (models as { DEEPSEEK_MODELS?: unknown }).DEEPSEEK_MODELS
      if (typeof createProvider !== 'function' || typeof openAICompletionsApi !== 'function' || !isRecord(deepseekModels)) {
        throw new Error('DeepSeek OAuth: bundled pi-ai runtime is incompatible.')
      }
      return {
        createProvider: createProvider as (input: unknown) => Provider,
        openAICompletionsApi: openAICompletionsApi as () => ProviderStreams,
        DEEPSEEK_MODELS: deepseekModels,
      }
    })()
    piAiModuleCache.set(key, cached)
    void cached.catch(() => {
      if (piAiModuleCache.get(key) === cached) piAiModuleCache.delete(key)
    })
  }
  return cached
}

export async function createDeepSeekOAuthProvider(
  options: DeepSeekOAuthProviderOptions = {},
): Promise<Provider> {
  const piAi = await loadPiAiModules(options.sdkEntryPath)
  const models = Object.values(piAi.DEEPSEEK_MODELS).map((model) => ({
    ...(model as Record<string, unknown>),
    provider: DEEPSEEK_OAUTH_PROVIDER_ID,
  }))
  return piAi.createProvider({
    id: DEEPSEEK_OAUTH_PROVIDER_ID,
    name: DEEPSEEK_OAUTH_PROVIDER_NAME,
    baseUrl: DEEPSEEK_OAUTH_INFERENCE_ORIGIN,
    auth: { oauth: createDeepSeekOAuthAuth(options) },
    models,
    api: piAi.openAICompletionsApi(),
  })
}

export type DeepSeekNativeProviderRegistrar = {
  registerNativeProvider?: (provider: Provider) => void
}

/** Register the custom provider on a ModelRuntime (main auth runtime and previews). */
export async function registerDeepSeekOAuthProvider(
  runtime: unknown,
  options: DeepSeekOAuthProviderOptions = {},
): Promise<boolean> {
  const register = (runtime as DeepSeekNativeProviderRegistrar | null | undefined)?.registerNativeProvider
  if (typeof register !== 'function') return false
  const provider = await createDeepSeekOAuthProvider(options)
  register.call(runtime, provider)
  return true
}

/**
 * Inline extension for the live worker runtime. The factory runs before session
 * creation, so the provider is present for auth checks, catalogs and requests.
 */
export function createDeepSeekOAuthExtension(
  getSdkEntryPath?: () => string | null | undefined,
): {
  name: string
  hidden: boolean
  factory: (pi: unknown) => Promise<void>
} {
  return {
    name: EXTENSION_NAME,
    hidden: true,
    factory: async (pi: unknown) => {
      const api = pi as { registerProvider?: (provider: Provider) => void }
      if (typeof api.registerProvider !== 'function') return
      try {
        const provider = await createDeepSeekOAuthProvider({
          sdkEntryPath: getSdkEntryPath?.() ?? undefined,
        })
        api.registerProvider(provider)
      } catch (error) {
        console.warn(
          '[deepseek-oauth] provider registration skipped:',
          error instanceof Error ? error.message : String(error),
        )
      }
    },
  }
}

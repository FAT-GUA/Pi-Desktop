import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequestRaw } from 'node:http'
import { release as osRelease, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoginOptions, OAuthCredential, ProviderAuthInteraction } from '@earendil-works/pi-ai'
import * as realSdk from '@earendil-works/pi-coding-agent'
import {
  DEEPSEEK_OAUTH_AUTH_TOKEN_HEADER,
  DEEPSEEK_OAUTH_INFERENCE_ORIGIN,
  DEEPSEEK_OAUTH_LOGIN_LABEL,
  DEEPSEEK_OAUTH_PLATFORM_ORIGIN,
  DEEPSEEK_OAUTH_PROVIDER_ID,
  DEEPSEEK_OAUTH_PROVIDER_NAME,
  buildPlatformClientHeaders,
  createDeepSeekOAuthProvider,
  desktopPlatformHeader,
  platformWireLocale,
  registerDeepSeekOAuthProvider,
  validateAuthorizeUrl,
} from './deepseek-oauth'
import { createAuthRuntime, listProviderAuth } from './provider-auth-flow'

vi.mock('./config-store', () => ({ configStore: new Map() }))
vi.mock('./pi-network-proxy', () => ({ applyPiNetworkProxy: vi.fn() }))

type CapturedRequest = {
  url: string
  headers: Headers
  body: Record<string, unknown>
}

type HttpResult = { status: number; body: string }

function envelope(bizData: unknown, bizCode = 0): Response {
  return new Response(
    JSON.stringify({ code: 0, data: { biz_code: bizCode, biz_data: bizData } }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function httpRequest(options: {
  port: number
  path: string
  method?: string
  headers?: Record<string, string>
  timeoutMs?: number
}): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = httpRequestRaw(
      {
        host: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: options.method ?? 'GET',
        headers: options.headers,
        timeout: options.timeoutMs ?? 3000,
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      },
    )
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('request timeout')))
    req.end()
  })
}

function makeInteraction(
  controller: AbortController,
  onAuthUrl: (url: string) => void,
): ProviderAuthInteraction {
  return {
    signal: controller.signal,
    prompt: vi.fn(async () => {
      throw new Error('prompt not expected')
    }),
    notify: (event) => {
      if (event.type === 'auth_url') onAuthUrl(event.url)
    },
  }
}

function createInitAwareFetch(options: {
  requests: CapturedRequest[]
  onInit?: (
    body: Record<string, unknown>,
    authState: { redirectUri: string; authorizeUrl: string },
  ) => Response
  onExchange?: (body: Record<string, unknown>) => Response
  authorizedUrl?: string
  token?: string
}): typeof fetch {
  return async (input, init) => {
    const url = String(input)
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    options.requests.push({ url, headers: new Headers(init?.headers), body })
    if (url === `${DEEPSEEK_OAUTH_PLATFORM_ORIGIN}/auth-api/v0/dsh/auth_init`) {
      const redirectUri = String(body.redirect_uri)
      const authorizeUrl =
        `https://platform.deepseek.com/dsh/authorize?state=${encodeURIComponent(String(body.state))}` +
        `&code_challenge=${encodeURIComponent(String(body.code_challenge))}`
      if (options.onInit) return options.onInit(body, { redirectUri, authorizeUrl })
      return envelope({ authorize_url: authorizeUrl, authorize_id: 'auth-id-1', expires_in: 120 })
    }
    if (url === `${DEEPSEEK_OAUTH_PLATFORM_ORIGIN}/auth-api/v0/dsh/auth_exchange`) {
      if (options.onExchange) return options.onExchange(body)
      return envelope({
        token: options.token ?? 'dsh_test_token_123',
        authorized_url: options.authorizedUrl ?? 'https://platform.deepseek.com/dsh/authorized?login_source=desktop',
        user: { id: 'user-1' },
      })
    }
    throw new Error(`unexpected URL: ${url}`)
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('DeepSeek OAuth platform client metadata', () => {
  it('builds the official platform locale, desktop platform, version and timezone headers', () => {
    expect(platformWireLocale('zh-CN')).toBe('zh_CN')
    expect(platformWireLocale('zh_TW')).toBe('zh_CN')
    expect(platformWireLocale('en-US')).toBe('en_US')
    expect(platformWireLocale('ru-RU')).toBe('en_US')
    expect(desktopPlatformHeader('linux')).toBe('desktop-linux')
    expect(desktopPlatformHeader('win32')).toBe('desktop-win')
    expect(desktopPlatformHeader('darwin')).toBe('desktop-mac')
    expect(
      buildPlatformClientHeaders({
        locale: 'zh_CN',
        platform: 'linux',
        version: '1.2.3',
        timezoneOffsetSeconds: 28800,
      }),
    ).toEqual({
      'x-client-bundle-id': '',
      'x-client-platform': 'desktop-linux',
      'x-client-version': '1.2.3',
      'x-client-locale': 'zh_CN',
      'x-client-timezone-offset': '28800',
    })
  })

  it('accepts only the platform authorize page without credentials or fragment', () => {
    expect(validateAuthorizeUrl('https://platform.deepseek.com/dsh/authorize?state=abc')).toBe(
      'https://platform.deepseek.com/dsh/authorize?state=abc',
    )
    for (const bad of [
      'https://evil.example/dsh/authorize',
      'https://platform.deepseek.com/dsh/authorized',
      'https://platform.deepseek.com/dsh/authorize/extra',
      'https://user:pass@platform.deepseek.com/dsh/authorize',
      'https://platform.deepseek.com/dsh/authorize#fragment',
      'not a url',
    ]) {
      expect(() => validateAuthorizeUrl(bad)).toThrow('invalid authorization URL')
    }
  })
})

describe('DeepSeek OAuth PKCE loopback login', () => {
  it('runs auth_init, browser callback and auth_exchange with strict validation and cleanup', async () => {
    const requests: CapturedRequest[] = []
    let callbackPromise: Promise<HttpResult> | undefined
    let authUrlSeen!: () => void
    const seen = new Promise<void>((resolve) => { authUrlSeen = resolve })
    let authUrl = ''
    const controller = new AbortController()
    let redirectUri = ''

    const fetchImpl = createInitAwareFetch({
      requests,
      onInit: (body, auth) => {
        redirectUri = auth.redirectUri
        return envelope({
          authorize_url: auth.authorizeUrl,
          authorize_id: 'auth-id-1',
          expires_in: 120,
        })
      },
    })
    const provider = await createDeepSeekOAuthProvider({
      fetchImpl,
      appVersion: '9.9.9',
      platform: 'linux',
      locale: 'en-US',
      timezoneOffsetSeconds: 28800,
      attemptTimeoutMs: 5000,
    })
    const interaction = makeInteraction(controller, (url) => {
      authUrl = url
      const state = new URL(url).searchParams.get('state') ?? ''
      const redirect = new URL(redirectUri)
      callbackPromise = httpRequest({
        port: Number(redirect.port),
        path: `${redirect.pathname}?code=auth-code-1&state=${encodeURIComponent(state)}`,
      })
      authUrlSeen()
    })
    const deviceId = '11111111-2222-4333-8444-555555555555'
    const loginOptions: LoginOptions = { getDeviceId: () => deviceId }

    const credential = await provider.auth.oauth!.login(interaction, loginOptions)
    await seen
    const callbackResult = await callbackPromise!
    await expect(httpRequest({ port: Number(new URL(redirectUri).port), path: '/oauth/callback' })).rejects.toThrow()

    expect(requests).toHaveLength(2)
    const [initRequest, exchangeRequest] = requests
    expect(initRequest.url).toBe(`${DEEPSEEK_OAUTH_PLATFORM_ORIGIN}/auth-api/v0/dsh/auth_init`)
    expect(exchangeRequest.url).toBe(`${DEEPSEEK_OAUTH_PLATFORM_ORIGIN}/auth-api/v0/dsh/auth_exchange`)

    for (const request of requests) {
      expect(request.headers.get('content-type')).toBe('application/json')
      expect(request.headers.get('x-client-bundle-id')).toBe('')
      expect(request.headers.get('x-client-platform')).toBe('desktop-linux')
      expect(request.headers.get('x-client-version')).toBe('9.9.9')
      expect(request.headers.get('x-client-locale')).toBe('en_US')
      expect(request.headers.get('x-client-timezone-offset')).toBe('28800')
      expect(request.headers.has('authorization')).toBe(false)
      expect(request.headers.has(DEEPSEEK_OAUTH_AUTH_TOKEN_HEADER)).toBe(false)
    }

    const redirect = new URL(redirectUri)
    expect(redirect.hostname).toBe('127.0.0.1')
    expect(redirect.pathname).toBe('/oauth/callback')
    expect(initRequest.body.code_challenge_method).toBe('S256')
    expect(initRequest.body.login_source).toBe('desktop')
    expect(initRequest.body.locale).toBe('en_US')
    expect(initRequest.body.redirect_uri).toBe(redirectUri)
    expect(initRequest.body.state).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(initRequest.body.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(new URL(authUrl).origin).toBe(DEEPSEEK_OAUTH_PLATFORM_ORIGIN)
    expect(new URL(authUrl).pathname).toBe('/dsh/authorize')

    const verifier = String(exchangeRequest.body.code_verifier)
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(initRequest.body.code_challenge)
    expect(exchangeRequest.body.code).toBe('auth-code-1')
    expect(exchangeRequest.body.redirect_uri).toBe(redirectUri)
    expect(exchangeRequest.body.device_id).toBe(deviceId)
    expect(exchangeRequest.body.device_model).toBe(`${process.platform}-${process.arch}`)
    expect(exchangeRequest.body.os_version).toBe(osRelease())

    expect(callbackResult.status).toBe(200)
    expect(callbackResult.body).toContain('Signed in to DeepSeek')
    expect(credential).toEqual({
      type: 'oauth',
      access: 'dsh_test_token_123',
      refresh: '',
      expires: Number.MAX_SAFE_INTEGER,
    })

    const auth = await provider.auth.oauth!.toAuth(credential as OAuthCredential)
    expect(auth).toEqual({
      apiKey: 'dsh_test_token_123',
      headers: {
        Authorization: null,
        [DEEPSEEK_OAUTH_AUTH_TOKEN_HEADER]: 'dsh_test_token_123',
        'x-client-platform': 'desktop-linux',
        'x-client-version': '9.9.9',
      },
    })
    await expect(provider.auth.oauth!.refresh(credential as OAuthCredential, controller.signal)).rejects.toThrow(
      'cannot be refreshed',
    )
  })

  it.each([
    { name: 'state mismatch', query: (state: string) => `?code=a&state=wrong-${state}`, expectedStatus: 400 },
    { name: 'duplicate code', query: (state: string) => `?code=a&code=b&state=${state}`, expectedStatus: 400 },
    { name: 'duplicate state', query: (state: string) => `?code=a&state=${state}&state=${state}`, expectedStatus: 400 },
    { name: 'missing code', query: (state: string) => `?state=${state}`, expectedStatus: 400 },
    { name: 'wrong path', query: (state: string) => `/wrong?code=a&state=${state}`, expectedStatus: 404 },
  ])('rejects invalid callback requests: $name', async ({ query, expectedStatus }) => {
    const requests: CapturedRequest[] = []
    const fetchImpl = createInitAwareFetch({ requests })
    const provider = await createDeepSeekOAuthProvider({ fetchImpl, locale: 'en-US', attemptTimeoutMs: 5000 })
    const controller = new AbortController()
    let authUrlSeen!: () => void
    const seen = new Promise<void>((resolve) => { authUrlSeen = resolve })
    let callbackPromise: Promise<HttpResult> | undefined
    const interaction = makeInteraction(controller, (url) => {
      const state = new URL(url).searchParams.get('state') ?? ''
      const redirectUri = String(requests[0]?.body.redirect_uri ?? '')
      const redirect = new URL(redirectUri)
      const target = query(state)
      callbackPromise = httpRequest({
        port: Number(redirect.port),
        path: target.startsWith('/') ? target : `${redirect.pathname}${target}`,
      })
      authUrlSeen()
    })
    const loginPromise = provider.auth.oauth!.login(interaction, {})
    void loginPromise.catch(() => undefined)
    await seen
    const result = await callbackPromise!
    expect(result.status).toBe(expectedStatus)
    expect(requests.some((r) => r.url.endsWith('/auth_exchange'))).toBe(false)
    controller.abort()
    await expect(loginPromise).rejects.toThrow('Login cancelled')
  })

  it('rejects a non-GET callback and a mismatched Host header', async () => {
    for (const mutation of ['method', 'host'] as const) {
      const requests: CapturedRequest[] = []
      const fetchImpl = createInitAwareFetch({ requests })
      const provider = await createDeepSeekOAuthProvider({ fetchImpl, locale: 'en-US', attemptTimeoutMs: 5000 })
      const controller = new AbortController()
      let authUrlSeen!: () => void
      const seen = new Promise<void>((resolve) => { authUrlSeen = resolve })
      let callbackPromise: Promise<HttpResult> | undefined
      const interaction = makeInteraction(controller, (url) => {
        const state = new URL(url).searchParams.get('state') ?? ''
        const redirect = new URL(String(requests[0]?.body.redirect_uri ?? ''))
        callbackPromise = httpRequest({
          port: Number(redirect.port),
          path: `${redirect.pathname}?code=a&state=${encodeURIComponent(state)}`,
          method: mutation === 'method' ? 'POST' : 'GET',
          headers: mutation === 'host' ? { Host: 'evil.example' } : undefined,
        })
        authUrlSeen()
      })
      const loginPromise = provider.auth.oauth!.login(interaction, {})
      void loginPromise.catch(() => undefined)
      await seen
      const result = await callbackPromise!
      expect(result.status).toBe(mutation === 'method' ? 405 : 404)
      expect(requests.some((r) => r.url.endsWith('/auth_exchange'))).toBe(false)
      controller.abort()
      await expect(loginPromise).rejects.toThrow('Login cancelled')
    }
  })

  it('reports timeout, cancellation, non-2xx, business-code and invalid URL errors without leaking secrets', async () => {
    const requests: CapturedRequest[] = []
    const timeoutProvider = await createDeepSeekOAuthProvider({
      fetchImpl: createInitAwareFetch({ requests }),
      locale: 'en-US',
      attemptTimeoutMs: 80,
    })
    const timeoutInteraction = makeInteraction(new AbortController(), () => {})
    await expect(timeoutProvider.auth.oauth!.login(timeoutInteraction, {})).rejects.toThrow(/timed out/)

    const cancelController = new AbortController()
    const cancelProvider = await createDeepSeekOAuthProvider({
      fetchImpl: createInitAwareFetch({ requests: [] }),
      locale: 'en-US',
      attemptTimeoutMs: 5000,
    })
    const cancelInteraction = makeInteraction(cancelController, () => {
      cancelController.abort()
    })
    await expect(cancelProvider.auth.oauth!.login(cancelInteraction, {})).rejects.toThrow('Login cancelled')

    const non2xxProvider = await createDeepSeekOAuthProvider({
      fetchImpl: async () => new Response('secret response body', { status: 500 }),
    })
    const non2xxNotify = vi.fn()
    await expect(
      non2xxProvider.auth.oauth!.login({ signal: new AbortController().signal, prompt: vi.fn(), notify: non2xxNotify }, {}),
    ).rejects.toThrow(/HTTP 500/)
    expect(non2xxNotify).not.toHaveBeenCalled()

    const bizCodeProvider = await createDeepSeekOAuthProvider({
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: 0, data: { biz_code: 40003, biz_data: { authorize_url: 'x' } } }), {
          status: 200,
        }),
    })
    await expect(
      bizCodeProvider.auth.oauth!.login(
        { signal: new AbortController().signal, prompt: vi.fn(), notify: vi.fn() },
        {},
      ),
    ).rejects.toThrow(/biz_code 40003/)

    const outerCodeProvider = await createDeepSeekOAuthProvider({
      fetchImpl: async () => new Response(JSON.stringify({ code: 40003, data: {} }), { status: 200 }),
    })
    await expect(
      outerCodeProvider.auth.oauth!.login(
        { signal: new AbortController().signal, prompt: vi.fn(), notify: vi.fn() },
        {},
      ),
    ).rejects.toThrow(/code 40003/)

    for (const badAuthorizeUrl of [
      'https://evil.example/dsh/authorize',
      'https://platform.deepseek.com/other',
      'https://user:pass@platform.deepseek.com/dsh/authorize',
      'https://platform.deepseek.com/dsh/authorize#x',
    ]) {
      const provider = await createDeepSeekOAuthProvider({
        fetchImpl: async () =>
          envelope({ authorize_url: badAuthorizeUrl, authorize_id: 'x', expires_in: 60 }),
      })
      const notify = vi.fn()
      await expect(
        provider.auth.oauth!.login({ signal: new AbortController().signal, prompt: vi.fn(), notify }, {}),
      ).rejects.toThrow(/invalid authorization URL/)
      expect(notify).not.toHaveBeenCalled()
    }
  })

  it('validates exchange responses and leaves the callback page safe on failure', async () => {
    const requests: CapturedRequest[] = []
    const fetchImpl = createInitAwareFetch({
      requests,
      onExchange: () => envelope({ token: 'bad token', authorized_url: 'https://platform.deepseek.com/dsh/authorized' }),
    })
    const provider = await createDeepSeekOAuthProvider({ fetchImpl, locale: 'en-US', attemptTimeoutMs: 5000 })
    const controller = new AbortController()
    let authUrlSeen!: () => void
    const seen = new Promise<void>((resolve) => { authUrlSeen = resolve })
    let callbackPromise: Promise<HttpResult> | undefined
    const interaction = makeInteraction(controller, (url) => {
      const state = new URL(url).searchParams.get('state') ?? ''
      const redirect = new URL(String(requests[0]?.body.redirect_uri ?? ''))
      callbackPromise = httpRequest({
        port: Number(redirect.port),
        path: `${redirect.pathname}?code=auth-code-1&state=${encodeURIComponent(state)}`,
      })
      authUrlSeen()
    })
    const loginPromise = provider.auth.oauth!.login(interaction, {})
    void loginPromise.catch(() => undefined)
    await seen
    await expect(loginPromise).rejects.toThrow(/invalid token/)
    const callbackResult = await callbackPromise!
    expect(callbackResult.status).toBe(502)
    expect(callbackResult.body).not.toContain('bad token')
  })
})

describe('DeepSeek OAuth provider registration and auth status', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'pi-deepseek-oauth-'))
    tempDirs.push(dir)
    return dir
  }

  it('registers the provider in the main auth runtime and reports stored OAuth login state', async () => {
    const agentDir = tempDir()
    const expires = 4102444800000
    writeFileSync(
      join(agentDir, 'auth.json'),
      JSON.stringify({
        [DEEPSEEK_OAUTH_PROVIDER_ID]: {
          type: 'oauth',
          access: 'dsh_stored_token',
          refresh: '',
          expires,
        },
      }),
    )

    const runtime = await createAuthRuntime(realSdk, agentDir)
    const providers = runtime.getProviders()
    const provider = providers.find((p) => p.id === DEEPSEEK_OAUTH_PROVIDER_ID)
    expect(provider?.name).toBe(DEEPSEEK_OAUTH_PROVIDER_NAME)
    expect(provider?.auth?.oauth?.loginLabel).toBe(DEEPSEEK_OAUTH_LOGIN_LABEL)
    expect(runtime.getProviderAuthStatus(DEEPSEEK_OAUTH_PROVIDER_ID)).toEqual({
      configured: true,
      source: 'stored',
    })
    const rows = listProviderAuth(runtime)
    expect(rows.find((row) => row.id === DEEPSEEK_OAUTH_PROVIDER_ID)).toEqual({
      id: DEEPSEEK_OAUTH_PROVIDER_ID,
      name: DEEPSEEK_OAUTH_PROVIDER_NAME,
      apiKey: null,
      oauth: DEEPSEEK_OAUTH_LOGIN_LABEL,
      configured: true,
      source: 'stored',
    })

    const auth = await (
      runtime as unknown as {
        getAuth: (providerId: string) => Promise<{
          auth?: { apiKey?: string; headers?: Record<string, string | null> }
        } | undefined>
      }
    ).getAuth(DEEPSEEK_OAUTH_PROVIDER_ID)
    expect(auth?.auth?.apiKey).toBe('dsh_stored_token')
    expect(auth?.auth?.headers).toMatchObject({
      Authorization: null,
      [DEEPSEEK_OAUTH_AUTH_TOKEN_HEADER]: 'dsh_stored_token',
      'x-client-platform': desktopPlatformHeader(process.platform),
    })
    expect(auth?.auth?.headers?.['x-client-version']).toMatch(/\d+\.\d+\.\d+/)
  })

  it('clears the stored DeepSeek OAuth credential locally on logout', async () => {
    const agentDir = tempDir()
    const authPath = join(agentDir, 'auth.json')
    writeFileSync(
      authPath,
      JSON.stringify({
        [DEEPSEEK_OAUTH_PROVIDER_ID]: {
          type: 'oauth',
          access: 'dsh_logout_token',
          refresh: '',
          expires: 4102444800000,
        },
      }),
    )
    const runtime = await createAuthRuntime(realSdk, agentDir)
    expect(runtime.getProviderAuthStatus(DEEPSEEK_OAUTH_PROVIDER_ID).configured).toBe(true)
    await runtime.logout(DEEPSEEK_OAUTH_PROVIDER_ID)
    expect(JSON.parse(readFileSync(authPath, 'utf8'))[DEEPSEEK_OAUTH_PROVIDER_ID]).toBeUndefined()
    expect(runtime.getProviderAuthStatus(DEEPSEEK_OAUTH_PROVIDER_ID).configured).toBe(false)
    expect(listProviderAuth(runtime).find((row) => row.id === DEEPSEEK_OAUTH_PROVIDER_ID)?.configured).toBe(false)
  })

  it('streams DeepSeek OAuth requests with x-dsh-auth-token and without any Bearer Authorization header', async () => {
    const agentDir = tempDir()
    writeFileSync(
      join(agentDir, 'auth.json'),
      JSON.stringify({
        [DEEPSEEK_OAUTH_PROVIDER_ID]: {
          type: 'oauth',
          access: 'dsh_model_token',
          refresh: '',
          expires: 4102444800000,
        },
      }),
    )
    const runtime = await realSdk.ModelRuntime.create({
      authPath: join(agentDir, 'auth.json'),
      modelsPath: join(agentDir, 'models.json'),
      allowModelNetwork: false,
      refreshOnCreate: false,
    })
    await registerDeepSeekOAuthProvider(runtime, {
      appVersion: '9.9.9',
      platform: 'linux',
    })
    expect(runtime.getRegisteredNativeProvider(DEEPSEEK_OAUTH_PROVIDER_ID)?.name).toBe(DEEPSEEK_OAUTH_PROVIDER_NAME)
    expect(runtime.getModels(DEEPSEEK_OAUTH_PROVIDER_ID).map((model) => model.id).sort()).toEqual([
      'deepseek-flash',
      'deepseek-v4-pro',
    ])
    const available = await runtime.getAvailable(DEEPSEEK_OAUTH_PROVIDER_ID)
    expect(available.map((model) => model.id).sort()).toEqual(['deepseek-flash', 'deepseek-v4-pro'])

    let captured: { url: string; headers: Headers } | undefined
    const fetchImpl: typeof fetch = async (input, init) => {
      captured = { url: String(input), headers: new Headers(init?.headers) }
      const encoder = new TextEncoder()
      const sse = [
        'data: {"id":"x","object":"chat.completion.chunk","created":1,"model":"deepseek-flash","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}',
        'data: {"id":"x","object":"chat.completion.chunk","created":1,"model":"deepseek-flash","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        'data: [DONE]',
        '',
      ].join('\n\n')
      return new Response(encoder.encode(sse), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    const model = runtime.getModel(DEEPSEEK_OAUTH_PROVIDER_ID, 'deepseek-flash')
    expect(model).toBeTruthy()
    const result = await runtime.completeSimple(
      model!,
      { messages: [{ role: 'user', content: 'hello', timestamp: Date.now() }] },
      { fetch: fetchImpl } as never,
    )
    expect(result.stopReason).toBe('stop')
    expect(result.errorMessage).toBeUndefined()
    expect(captured?.url).toBe(`${DEEPSEEK_OAUTH_INFERENCE_ORIGIN}/chat/completions`)
    expect(captured?.headers.has('authorization')).toBe(false)
    expect(captured?.headers.get('authorization')).toBeNull()
    expect(captured?.headers.get(DEEPSEEK_OAUTH_AUTH_TOKEN_HEADER)).toBe('dsh_model_token')
    expect(captured?.headers.get('x-client-platform')).toBe('desktop-linux')
    expect(captured?.headers.get('x-client-version')).toBe('9.9.9')
  })
})

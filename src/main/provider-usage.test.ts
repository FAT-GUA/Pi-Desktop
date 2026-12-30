import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createRuntime: vi.fn(),
  registerDeepSeekOAuthProvider: vi.fn(async () => true),
}))

vi.mock('electron', () => ({ app: { getPath: () => '/user-data' } }))
vi.mock('./ipc/sdk-session', () => ({
  getActiveSdkModule: vi.fn(async () => ({ ModelRuntime: { create: mocks.createRuntime } })),
}))
vi.mock('./agent-dir', () => ({ resolveActiveAgentDir: () => '/agent' }))
vi.mock('./deepseek-oauth', () => ({
  registerDeepSeekOAuthProvider: mocks.registerDeepSeekOAuthProvider,
}))

import { queryProviderUsage } from './provider-usage'

const balancePayload = {
  is_available: true,
  balance_infos: [
    { currency: 'CNY', total_balance: '12.50', granted_balance: '2.00', topped_up_balance: '10.50' },
  ],
}

describe('queryProviderUsage DeepSeek OAuth', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    mocks.createRuntime.mockReset()
    mocks.registerDeepSeekOAuthProvider.mockReset().mockResolvedValue(true)
    fetchMock.mockReset().mockResolvedValue(
      new Response(JSON.stringify(balancePayload), { status: 200, headers: { 'content-type': 'application/json' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('queries DeepSeek OAuth balance with the account token header and no Bearer override', async () => {
    const runtime = {
      getProvider: vi.fn((id: string) => (id === 'deepseek-oauth' ? { baseUrl: 'https://api.deepseek.com' } : undefined)),
      getAuth: vi.fn(async () => ({
        auth: { apiKey: 'oauth-token', headers: { 'x-dsh-auth-token': 'oauth-token' } },
      })),
    }
    mocks.createRuntime.mockResolvedValue(runtime)

    const result = await queryProviderUsage('deepseek-oauth')
    expect(mocks.registerDeepSeekOAuthProvider).toHaveBeenCalledWith(runtime)
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.deepseek.com/user/balance')
    const headers = new Headers(init.headers)
    expect(headers.get('x-dsh-auth-token')).toBe('oauth-token')
    expect(headers.get('authorization')).toBeNull()
    expect(result).toMatchObject({
      providerId: 'deepseek-oauth',
      status: 'ready',
      report: {
        providerId: 'deepseek-oauth',
        providerName: 'DeepSeek OAuth',
        metrics: expect.arrayContaining([
          expect.objectContaining({ id: 'cny-total', value: 12.5, currency: 'CNY' }),
        ]),
      },
    })
  })

  it('keeps the API-key DeepSeek balance query on the Bearer flow', async () => {
    const runtime = {
      getProvider: vi.fn((id: string) => (id === 'deepseek' ? { baseUrl: 'https://api.deepseek.com' } : undefined)),
      getAuth: vi.fn(async () => ({ auth: { apiKey: 'sk-test-deepseek', headers: {} } })),
    }
    mocks.createRuntime.mockResolvedValue(runtime)

    const result = await queryProviderUsage('deepseek')
    expect(mocks.registerDeepSeekOAuthProvider).not.toHaveBeenCalled()
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer sk-test-deepseek')
    expect(result).toMatchObject({ providerId: 'deepseek', status: 'ready' })
  })
})

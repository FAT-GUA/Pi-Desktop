import { describe, expect, it, vi } from 'vitest'
import { listProviderAuth, nextLoginStep, respondLogin, startLogin } from './provider-auth-flow'

const config = vi.hoisted(() => new Map<string, string>())
vi.mock('./config-store', () => ({ configStore: config }))
vi.mock('./pi-network-proxy', () => ({ applyPiNetworkProxy: vi.fn() }))

describe('provider login flow', () => {
  it('lists only providers that can sign in, configured ones first', () => {
    const rows = listProviderAuth({
      getProviders: () => [
        { id: 'ambient', name: 'Ambient', auth: { apiKey: { name: 'env only' } } },
        { id: 'b', name: 'B', auth: { apiKey: { name: 'B key', login: () => undefined } } },
        { id: 'a', name: 'A', auth: { oauth: { name: 'A account', loginLabel: 'Sign in with A' } } },
      ],
      getProviderAuthStatus: (id: string) => ({ configured: id === 'b', source: id === 'b' ? 'stored' : undefined }),
      login: vi.fn(),
      logout: vi.fn(),
    })
    expect(rows.map((r) => r.id)).toEqual(['b', 'a'])
    expect(rows[1]).toMatchObject({ oauth: 'Sign in with A', apiKey: null, configured: false })
  })

  it('persists one device UUID across OAuth logins', async () => {
    config.clear()
    const deviceIds: string[] = []
    const runtime: Parameters<typeof startLogin>[0] = {
      getProviders: () => [],
      getProviderAuthStatus: () => ({ configured: false }),
      logout: vi.fn(),
      login: async (_id, _type, _interaction, options) => {
        if (!options?.getDeviceId) throw new Error('missing getDeviceId')
        deviceIds.push(options.getDeviceId())
      },
    }
    for (const provider of ['a', 'b']) {
      const id = startLogin(runtime, provider, 'oauth', vi.fn())
      expect(await nextLoginStep(id, 1000)).toEqual({ kind: 'done', ok: true })
    }
    expect(deviceIds[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    expect(config.get('oauthDeviceId')).toBe(deviceIds[0])
    expect(deviceIds[1]).toBe(deviceIds[0])
  })

  it('relays events and prompts, then reports success', async () => {
    const onSuccess = vi.fn()
    const runtime = {
      getProviders: () => [],
      getProviderAuthStatus: () => ({ configured: false }),
      logout: vi.fn(),
      login: async (_id: string, _type: string, interaction: unknown) => {
        const i = interaction as { notify: (e: unknown) => void; prompt: (p: unknown) => Promise<string> }
        i.notify({ type: 'auth_url', url: 'https://example.com/auth' })
        const code = await i.prompt({ type: 'manual_code', message: 'Paste the code' })
        if (code !== 'abc') throw new Error('bad code')
        return {}
      },
    }
    const id = startLogin(runtime, 'p', 'oauth', onSuccess)
    expect(await nextLoginStep(id, 1000)).toEqual({ kind: 'event', event: { type: 'auth_url', url: 'https://example.com/auth' } })
    const prompt = await nextLoginStep(id, 1000)
    expect(prompt).toMatchObject({ kind: 'prompt', prompt: { type: 'manual_code', message: 'Paste the code' } })
    expect(respondLogin(id, (prompt as { promptId: string }).promptId, 'abc')).toBe(true)
    expect(await nextLoginStep(id, 1000)).toEqual({ kind: 'done', ok: true })
    expect(onSuccess).toHaveBeenCalledOnce()
  })

  it('reports a cancelled prompt as a failed login', async () => {
    const runtime = {
      getProviders: () => [],
      getProviderAuthStatus: () => ({ configured: false }),
      logout: vi.fn(),
      login: async (_id: string, _type: string, interaction: unknown) =>
        (interaction as { prompt: (p: unknown) => Promise<string> }).prompt({ type: 'secret', message: 'Key' }),
    }
    const id = startLogin(runtime, 'p', 'api_key', vi.fn())
    const prompt = (await nextLoginStep(id, 1000)) as { promptId: string }
    respondLogin(id, prompt.promptId, null)
    expect(await nextLoginStep(id, 1000)).toMatchObject({ kind: 'done', ok: false })
  })
})

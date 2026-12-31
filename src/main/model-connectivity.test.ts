import { describe, expect, it, vi } from 'vitest'
import { buildModelConnectivityProbe, testModelConnectivity } from './model-connectivity'
import type { PiModelsConfig } from './pi-models-json'

const config: PiModelsConfig = {
  providers: {
    relay: {
      baseUrl: 'https://relay.invalid/v1',
      api: 'openai-completions',
      apiKey: 'sk-secret',
      models: [{ id: 'm1', name: 'Model 1' }],
    },
  },
}

describe('buildModelConnectivityProbe', () => {
  it('finds the provider and model from the saved config', () => {
    const found = buildModelConnectivityProbe(config, 'relay', 'm1')
    expect(found).toMatchObject({ provider: { baseUrl: 'https://relay.invalid/v1' }, model: { id: 'm1' } })
  })

  it('reports missing provider or model explicitly', () => {
    expect(buildModelConnectivityProbe(config, 'nope', 'm1')).toEqual({ error: 'Provider not found: nope' })
    expect(buildModelConnectivityProbe(config, 'relay', 'nope')).toEqual({ error: 'Model not found: relay/nope' })
  })
})

describe('testModelConnectivity', () => {
  it('runs a tiny completion through the SDK runtime and returns latency', async () => {
    const completeSimple = vi.fn(async () => ({
      stopReason: 'stop',
      content: [{ type: 'text', text: 'OK' }],
    }))
    const create = vi.fn(async () => ({
      getError: () => undefined,
      getModel: () => ({ id: 'm1' }),
      getProviderAuthStatus: () => ({ configured: true }),
      completeSimple,
    }))
    const result = await testModelConnectivity({ ModelRuntime: { create } }, {
      providerKey: 'relay',
      provider: config.providers.relay,
      model: { id: 'm1' },
      agentDir: '/nonexistent-agent-dir',
    })
    expect(result).toMatchObject({ ok: true, responseText: 'OK' })
    expect(result.latencyMs).toBeGreaterThanOrEqual(0)
    expect(completeSimple).toHaveBeenCalledWith(
      { id: 'm1' },
      expect.objectContaining({ messages: [expect.objectContaining({ role: 'user' })] }),
      expect.objectContaining({ maxTokens: 16, maxRetries: 0 }),
    )
  })

  it('redacts the provider api key from provider errors', async () => {
    const completeSimple = vi.fn(async () => ({
      stopReason: 'error',
      errorMessage: '401 invalid key sk-secret',
      content: [],
    }))
    const create = vi.fn(async () => ({
      getError: () => undefined,
      getModel: () => ({ id: 'm1' }),
      getProviderAuthStatus: () => ({ configured: true }),
      completeSimple,
    }))
    const result = await testModelConnectivity({ ModelRuntime: { create } }, {
      providerKey: 'relay',
      provider: config.providers.relay,
      model: { id: 'm1' },
      agentDir: '/nonexistent-agent-dir',
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('[REDACTED]')
    expect(result.error).not.toContain('sk-secret')
  })

  it('fails early when the model is not configured for auth', async () => {
    const create = vi.fn(async () => ({
      getError: () => undefined,
      getModel: () => ({ id: 'm1' }),
      getProviderAuthStatus: () => ({ configured: false }),
      completeSimple: vi.fn(),
    }))
    const result = await testModelConnectivity({ ModelRuntime: { create } }, {
      providerKey: 'relay',
      provider: { ...config.providers.relay, apiKey: undefined },
      model: { id: 'm1' },
      agentDir: '/nonexistent-agent-dir',
    })
    expect(result).toEqual({ ok: false, error: 'No API key found for "relay"' })
  })
})

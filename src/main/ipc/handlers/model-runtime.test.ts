import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (req?: Record<string, unknown>) => Promise<unknown>>(),
  previewListModels: vi.fn(),
  readModelsConfigRaw: vi.fn(),
  currentProject: '/workspace',
  agentDir: '/agent',
  workerManager: {
    isRunning: false,
    cwd: '/workspace',
    awaitReady: vi.fn(),
    getModelSettingsSnapshot: vi.fn(),
    getModels: vi.fn(),
    setModel: vi.fn(),
    start: vi.fn(),
  },
}))

vi.mock('electron', () => ({ app: { getPath: () => '/user-data' } }))
vi.mock('../registry', () => ({
  registerHandler: (name: string, handler: (req?: Record<string, unknown>) => Promise<unknown>) =>
    mocks.handlers.set(name, handler),
  registerHandlerWithSchema: (
    name: string,
    _schema: unknown,
    handler: (req?: Record<string, unknown>) => Promise<unknown>,
  ) => mocks.handlers.set(name, handler),
}))
vi.mock('../../worker-manager', () => ({ workerManager: mocks.workerManager }))
vi.mock('../../config-store', () => ({
  configStore: { get: (key: string) => (key === 'currentProject' ? mocks.currentProject : undefined) },
}))
vi.mock('../../sandbox-workspaces', () => ({ isSandboxWorkspacePath: () => false }))
vi.mock('../../pi-models-json', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../pi-models-json')>()
  return { ...actual, readModelsConfigRaw: mocks.readModelsConfigRaw }
})
vi.mock('../sdk-session', () => ({ getActiveSdkModule: vi.fn(async () => ({})) }))
vi.mock('../../session-context-preview', () => ({ getSessionContextPreviewFromDisk: vi.fn() }))
vi.mock('../../session-leaf-override', () => ({ getSessionLeafOverride: vi.fn() }))
vi.mock('../../trusted-workspace', () => ({ authorizeTrustedSessionFile: vi.fn() }))
vi.mock('../../wsl/runtime-config', () => ({
  isWslRuntimeActive: () => false,
  getAgentRuntimeConfig: () => ({ mode: 'host', distro: null }),
}))
vi.mock('../../agent-dir', () => ({ resolveActiveAgentDir: () => mocks.agentDir }))
vi.mock('../../session-preview-process', () => ({ sessionPreviewProcess: { listModels: mocks.previewListModels } }))
vi.mock('../../google-ai-plan/service', () => ({
  augmentModelsWithGoogleAiPlan: <T,>(models: readonly T[]) => [...models],
}))

import { registerModelRuntimeHandlers } from './model-runtime'

const sdkModels = [
  {
    id: 'gpt-4o',
    name: 'GPT-4o',
    provider: 'openai',
    api: 'openai-responses',
    contextWindow: 128000,
    maxOutput: 8192,
    available: true,
  },
  {
    id: 'gpt-4o-mini',
    name: 'GPT-4o mini',
    provider: 'openai',
    contextWindow: 64000,
    maxOutput: 4096,
    available: true,
  },
  {
    id: 'claude-3',
    name: 'Claude 3',
    provider: 'anthropic',
    contextWindow: 200000,
    maxOutput: 8192,
    available: true,
  },
  {
    id: 'openai/gpt-5',
    name: 'OpenRouter GPT-5',
    provider: 'openrouter',
    api: 'openai-completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    contextWindow: 400000,
    maxOutput: 128000,
    available: true,
  },
]

type ListedModel = {
  id: string
  provider: string
  name?: string
  api?: string
  baseUrl?: string
  contextWindow?: number
  maxOutput?: number
  available?: boolean
}

const list = (scope: 'available' | 'settings' | 'catalog') =>
  mocks.handlers.get('ipc:model.list')!({ scope }) as Promise<{
    models: ListedModel[]
    catalogModels?: ListedModel[]
  }>

beforeEach(() => {
  mocks.handlers.clear()
  mocks.agentDir = mkdtempSync(join(tmpdir(), 'pi-model-runtime-'))
  for (const name of [
    'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_OAUTH_TOKEN', 'DEEPSEEK_API_KEY', 'COPILOT_GITHUB_TOKEN',
  ]) vi.stubEnv(name, '')
  mocks.previewListModels.mockReset().mockResolvedValue(sdkModels)
  mocks.readModelsConfigRaw.mockReset().mockReturnValue({
    path: 'models.json',
    config: { providers: { openai: { models: [] } } },
  })
  mocks.workerManager.isRunning = false
  mocks.workerManager.cwd = '/workspace'
  mocks.workerManager.awaitReady.mockReset().mockResolvedValue(undefined)
  mocks.workerManager.getModelSettingsSnapshot.mockReset()
  mocks.workerManager.getModels.mockReset()
  mocks.workerManager.setModel.mockReset().mockResolvedValue('openai/gpt-5')
  mocks.workerManager.start.mockReset()
  mocks.currentProject = '/workspace'
  registerModelRuntimeHandlers()
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(mocks.agentDir, { recursive: true, force: true })
})

describe('model.list explicit models.json provider filtering', () => {
  it('drops every SDK catalog model when only an empty models.json provider is configured', async () => {
    for (const scope of ['settings', 'available'] as const) {
      const result = await list(scope)
      expect(result.models).toEqual([])
    }
    const settings = await list('settings')
    expect(settings.catalogModels?.map((model) => `${model.provider}/${model.id}`)).toEqual([
      'openai/gpt-4o',
      'openai/gpt-4o-mini',
      'anthropic/claude-3',
      'openrouter/openai/gpt-5',
    ])
    expect(mocks.previewListModels).toHaveBeenCalledWith('catalog', mocks.agentDir)
  })

  it('excludes unconfigured SDK built-in providers such as OpenRouter from settings and available', async () => {
    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: { providers: {} },
    })
    for (const scope of ['settings', 'available'] as const) {
      const result = await list(scope)
      expect(result.models).toEqual([])
    }
  })

  it('keeps the complete SDK catalog for the catalog scope', async () => {
    const result = await list('catalog')
    expect(result.models.map((model) => `${model.provider}/${model.id}`)).toEqual([
      'openai/gpt-4o',
      'openai/gpt-4o-mini',
      'anthropic/claude-3',
      'openrouter/openai/gpt-5',
    ])
    expect(result.catalogModels).toBeUndefined()
  })

  it('keeps only explicitly added SDK built-in provider models while merging SDK specs', async () => {
    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: { providers: { openai: { apiKey: 'test-openai-key', models: [{ id: 'gpt-4o' }] } } },
    })
    for (const scope of ['settings', 'available'] as const) {
      const result = await list(scope)
      expect(result.models.map((model) => `${model.provider}/${model.id}`)).toEqual([
        'openai/gpt-4o',
      ])
      expect(result.models[0]).toMatchObject({
        id: 'gpt-4o',
        name: 'GPT-4o',
        provider: 'openai',
        api: 'openai-responses',
        contextWindow: 128000,
        maxOutput: 8192,
      })
    }
  })

  it('returns only the models added under openrouter-custom while keeping SDK specs and full catalog', async () => {
    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: {
        providers: {
          'openrouter-custom': {
            apiKey: 'test-openrouter-key',
            baseUrl: 'https://openrouter.ai/api/v1',
            api: 'openai-completions',
            models: [{ id: 'openai/gpt-5', name: 'My OpenRouter GPT', contextWindow: 400000, maxTokens: 128000 }],
          },
        },
      },
    })
    for (const scope of ['settings', 'available'] as const) {
      const result = await list(scope)
      expect(result.models.map((model) => `${model.provider}/${model.id}`)).toEqual([
        'openrouter-custom/openai/gpt-5',
      ])
      expect(result.models[0]).toMatchObject({
        id: 'openai/gpt-5',
        name: 'My OpenRouter GPT',
        provider: 'openrouter-custom',
        api: 'openai-completions',
        baseUrl: 'https://openrouter.ai/api/v1',
        contextWindow: 400000,
        maxOutput: 128000,
      })
    }
    const catalog = await list('catalog')
    expect(catalog.models.map((model) => `${model.provider}/${model.id}`)).toContain('openrouter/openai/gpt-5')
  })

  it('merges local model specs over SDK specs when models.json supplies them', async () => {
    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: {
        providers: {
          openai: {
            apiKey: 'test-openai-key',
            models: [{ id: 'gpt-4o', name: 'Pinned GPT', api: 'openai-completions', maxTokens: 16384, contextWindow: 256000 }],
          },
        },
      },
    })
    const result = await list('settings')
    expect(result.models.map((model) => `${model.provider}/${model.id}`)).toEqual([
      'openai/gpt-4o',
    ])
    expect(result.models[0]).toMatchObject({
      id: 'gpt-4o',
      name: 'Pinned GPT',
      api: 'openai-completions',
      contextWindow: 256000,
      maxOutput: 16384,
    })
  })

  it('filters the live Worker settings snapshot with the same explicit provider allowlist', async () => {
    mocks.workerManager.isRunning = true
    mocks.workerManager.getModelSettingsSnapshot.mockResolvedValue([
      { id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', contextWindow: 128000, maxOutput: 8192, available: false },
      { id: 'claude-3', name: 'Claude 3', provider: 'anthropic', contextWindow: 200000, maxOutput: 8192, available: false },
      { id: 'openai/gpt-5', name: 'OpenRouter GPT-5', provider: 'openrouter', contextWindow: 400000, maxOutput: 128000, available: false },
    ])
    const empty = await list('settings')
    expect(empty.models).toEqual([])
    expect(empty.catalogModels?.map((model) => `${model.provider}/${model.id}`)).toEqual([
      'openai/gpt-4o',
      'anthropic/claude-3',
      'openrouter/openai/gpt-5',
    ])
    expect(mocks.previewListModels).not.toHaveBeenCalled()

    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: { providers: { openai: { apiKey: 'test-openai-key', models: [{ id: 'gpt-4o' }] } } },
    })
    const added = await list('settings')
    expect(added.models.map((model) => `${model.provider}/${model.id}`)).toEqual([
      'openai/gpt-4o',
    ])
    expect(mocks.workerManager.getModelSettingsSnapshot).toHaveBeenCalledTimes(2)
  })

  it('filters the live Worker available list before returning it to the composer picker', async () => {
    mocks.workerManager.isRunning = true
    mocks.workerManager.getModels.mockResolvedValue([
      { id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', contextWindow: 128000, maxOutput: 8192, available: true },
      { id: 'claude-3', name: 'Claude 3', provider: 'anthropic', contextWindow: 200000, maxOutput: 8192, available: true },
      { id: 'openai/gpt-5', name: 'OpenRouter GPT-5', provider: 'openrouter', contextWindow: 400000, maxOutput: 128000, available: true },
    ])
    const result = await list('available')
    expect(result.models).toEqual([])
    expect(mocks.workerManager.getModels).toHaveBeenCalledOnce()

    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: { providers: { openai: { apiKey: 'test-openai-key', models: [{ id: 'gpt-4o' }] } } },
    })
    const filtered = await list('available')
    expect(filtered.models.map((model) => `${model.provider}/${model.id}`)).toEqual(['openai/gpt-4o'])
  })

  const openrouterModelIds = [
    'deepseek/deepseek-flash-latest',
    'openai/gpt-5',
    'anthropic/claude-3',
    'meta/llama-4',
    'qwen/qwen-3',
    'mistral/mistral-large',
  ]
  const openrouterConfig = (apiKey?: string) => ({
    path: 'models.json',
    config: {
      providers: {
        openrouter: {
          ...(apiKey ? { apiKey } : {}),
          models: openrouterModelIds.map((id) => ({ id })),
        },
      },
    },
  })
  const listed = (models: ListedModel[]) => models.map((model) => `${model.provider}/${model.id}`)

  it('hides configured openrouter models without credentials and shows them after a models.json key is added', async () => {
    mocks.readModelsConfigRaw.mockReturnValue(openrouterConfig())
    for (const scope of ['settings', 'available'] as const) {
      const withoutKey = await list(scope)
      expect(withoutKey.models).toEqual([])
    }
    const settings = await list('settings')
    expect(listed(settings.catalogModels ?? [])).toEqual([
      'openai/gpt-4o',
      'openai/gpt-4o-mini',
      'anthropic/claude-3',
      'openrouter/openai/gpt-5',
    ])
    const catalog = await list('catalog')
    expect(listed(catalog.models)).toEqual([
      'openai/gpt-4o',
      'openai/gpt-4o-mini',
      'anthropic/claude-3',
      'openrouter/openai/gpt-5',
    ])

    mocks.readModelsConfigRaw.mockReturnValue(openrouterConfig('test-synthetic-openrouter-key'))
    for (const scope of ['settings', 'available'] as const) {
      const withKey = await list(scope)
      expect(listed(withKey.models).sort()).toEqual(openrouterModelIds.map((id) => `openrouter/${id}`).sort())
    }
  })

  it('accepts a synthetic auth.json credential or OPENROUTER_API_KEY env without a models.json key', async () => {
    mocks.readModelsConfigRaw.mockReturnValue(openrouterConfig())
    writeFileSync(join(mocks.agentDir, 'auth.json'), JSON.stringify({
      openrouter: { type: 'api_key', key: 'test-synthetic-auth-key' },
    }))
    expect(listed((await list('settings')).models).sort()).toEqual(openrouterModelIds.map((id) => `openrouter/${id}`).sort())

    rmSync(join(mocks.agentDir, 'auth.json'), { force: true })
    vi.stubEnv('OPENROUTER_API_KEY', 'test-synthetic-env-key')
    expect(listed((await list('available')).models).sort()).toEqual(openrouterModelIds.map((id) => `openrouter/${id}`).sort())
  })

  it('does not filter a configured OAuth provider or local provider with an explicit key', async () => {
    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: {
        providers: {
          anthropic: { apiKey: 'test-local-anthropic-key', models: [{ id: 'claude-3' }] },
          'deepseek-oauth': { models: [{ id: 'deepseek-flash' }] },
        },
      },
    })
    writeFileSync(join(mocks.agentDir, 'auth.json'), JSON.stringify({
      'deepseek-oauth': { type: 'oauth', access: 'test-synthetic-oauth-access', refresh: '' },
    }))
    for (const scope of ['settings', 'available'] as const) {
      expect(listed((await list(scope)).models).sort()).toEqual([
        'anthropic/claude-3',
        'deepseek-oauth/deepseek-flash',
      ])
    }
  })

  it('shows only the explicitly added OpenRouter model after saving an auth.json API key', async () => {
    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: {
        providers: {
          openrouter: {
            baseUrl: 'https://proxy.example/openrouter',
            models: [{ id: 'deepseek/deepseek-flash-latest', name: 'Local Flash' }],
          },
        },
      },
    })
    expect((await list('settings')).models).toEqual([])
    expect((await list('available')).models).toEqual([])

    writeFileSync(join(mocks.agentDir, 'auth.json'), JSON.stringify({
      openrouter: { type: 'api_key', key: 'test-synthetic-auth-key' },
    }))
    for (const scope of ['settings', 'available'] as const) {
      const result = await list(scope)
      expect(listed(result.models)).toEqual([
        'openrouter/deepseek/deepseek-flash-latest',
      ])
      expect(result.models[0]).toMatchObject({
        id: 'deepseek/deepseek-flash-latest',
        provider: 'openrouter',
        name: 'Local Flash',
        baseUrl: 'https://proxy.example/openrouter',
      })
    }
  })

  it('does not expose SDK OpenRouter models without a credential', async () => {
    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: { providers: { openrouter: { models: [{ id: 'deepseek/deepseek-flash-latest' }] } } },
    })
    for (const scope of ['settings', 'available'] as const) {
      expect((await list(scope)).models).toEqual([])
    }
  })

  it('sets a merged SDK OpenRouter model on the live worker after auth.json has the key', async () => {
    mocks.workerManager.isRunning = true
    mocks.workerManager.getModels.mockResolvedValue(sdkModels)
    mocks.readModelsConfigRaw.mockReturnValue({
      path: 'models.json',
      config: { providers: { openrouter: { models: [{ id: 'deepseek/deepseek-flash-latest' }] } } },
    })
    writeFileSync(join(mocks.agentDir, 'auth.json'), JSON.stringify({
      openrouter: { type: 'api_key', key: 'test-synthetic-auth-key' },
    }))
    const available = await list('available')
    expect(available.models.map((model) => `${model.provider}/${model.id}`)).toEqual([
      'openrouter/deepseek/deepseek-flash-latest',
    ])
    mocks.workerManager.setModel.mockResolvedValueOnce('deepseek/deepseek-flash-latest')
    const result = await mocks.handlers.get('ipc:model.set')!({ provider: 'openrouter', modelId: 'deepseek/deepseek-flash-latest' })
    expect(mocks.workerManager.setModel).toHaveBeenCalledWith('openrouter', 'deepseek/deepseek-flash-latest', undefined)
    expect(result).toEqual({ modelId: 'deepseek/deepseek-flash-latest' })
  })

  it('filters openrouter models in the live worker settings snapshot and available list until a key exists', async () => {
    mocks.workerManager.isRunning = true
    const snapshot = openrouterModelIds.map((id) => ({
      id,
      provider: 'openrouter',
      available: false,
      auth: { supported: true, configured: false },
    }))
    mocks.workerManager.getModelSettingsSnapshot.mockResolvedValue(snapshot)
    mocks.workerManager.getModels.mockResolvedValue(
      openrouterModelIds.map((id) => ({ id, provider: 'openrouter', available: true })),
    )
    mocks.readModelsConfigRaw.mockReturnValue(openrouterConfig())
    expect((await list('settings')).models).toEqual([])
    expect((await list('available')).models).toEqual([])
    expect(listed((await list('settings')).catalogModels ?? []).sort()).toEqual(
      openrouterModelIds.map((id) => `openrouter/${id}`).sort(),
    )

    mocks.readModelsConfigRaw.mockReturnValue(openrouterConfig('test-synthetic-worker-key'))
    expect(listed((await list('settings')).models).sort()).toEqual(
      openrouterModelIds.map((id) => `openrouter/${id}`).sort(),
    )
    expect(listed((await list('available')).models).sort()).toEqual(
      openrouterModelIds.map((id) => `openrouter/${id}`).sort(),
    )
  })
})

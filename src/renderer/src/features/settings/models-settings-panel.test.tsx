import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelInfo, PiModelsConfigPayload } from '@shared/ipc-contract'
import { ipcClient } from '@renderer/lib/ipc-client'
import { compactModelsDevResponse } from '@shared/models-dev-catalog'
import { clearAvailableModelsCacheForTests } from '@renderer/lib/available-models-cache'
import { useModelVisibility } from '@renderer/lib/model-visibility'
import { useCliDialogStore } from '@renderer/features/cli/cli-dialog-store'
import { notifyProviderAuthChanged } from '@renderer/features/cli/cli-actions'
import { SettingsDraftProvider } from './settings-draft-context'
import { SettingsPage } from './settings-page'
import { SettingsSaveBar } from './settings-save-bar'
import { useUpstreamModelCatalogStore } from './upstream-model-catalog'
import {
  commitAllSettingsSlices,
  discardAllSettingsSlices,
  getDirtySettingsSlices,
} from './settings-dirty-registry'
import { invalidateModelsPanelCache, ModelsSettingsPanel, prewarmModelsPanelData } from './models-settings-panel'

const appEventListeners = new Set<(event: { type: string }) => void>()

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn() },
  onAppEvent: (listener: (event: { type: string }) => void) => {
    appEventListeners.add(listener)
    return () => appEventListeners.delete(listener)
  },
}))

vi.mock('./settings-general-appearance', () => ({ GeneralSettings: () => null }))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}))

// Defaults & thinking bindings have their own slice and test (model-defaults-section.test).
vi.mock('./model-defaults-section', () => ({ ModelDefaultsSection: () => null }))

const custom = {
  name: 'Original provider',
  baseUrl: 'https://example.invalid/v1',
  models: [{ id: 'model-a' }],
}
const initialConfig = { providers: { custom } }
const editedConfig = { providers: { custom: { ...custom, name: 'Changed provider' } } }
const subscription: ModelInfo = {
  provider: 'anthropic', id: 'store-only', name: 'Store only', contextWindow: 128000,
  maxOutput: 4096, available: true, managedBy: 'active-sdk',
  auth: { supported: true, configured: true, source: 'stored', type: 'oauth' },
}
const apiKeyModel: ModelInfo = {
  ...subscription, provider: 'openai', id: 'key-model',
  auth: { supported: true, configured: true, source: 'environment', type: 'api_key' },
}
const settingsRequest = ['model.list', { scope: 'settings' }]
const availableRequest = ['model.list', { scope: 'available' }]
const getConfig = vi.fn<() => Promise<PiModelsConfigPayload>>()
const setConfig = vi.fn<() => Promise<{ ok: boolean; error?: string }>>()
const listSettings = vi.fn<() => Promise<ModelInfo[]>>()
const readAuth = vi.fn<() => Promise<unknown>>()
const writeAuth = vi.fn<(raw: string) => Promise<{ ok: boolean }>>()
const readVisibility = vi.fn<() => Promise<unknown>>()
const writeVisibility = vi.fn<(snapshot: unknown) => Promise<unknown>>()
let authRaw: string

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const credentials = (key: string) => ({
  openai: { type: 'api_key', key, metadata: 'preserve' },
  other: { type: 'oauth', access: 'fixture-other' },
})

async function openApiKey() {
  fireEvent.click(await screen.findByText('openai'))
  return screen.findByTestId('api-key-input-openai')
}

function renderWithSaveBar() {
  render(<SettingsDraftProvider><ModelsSettingsPanel /><SettingsSaveBar /></SettingsDraftProvider>)
}

async function expectButtons(enabled: boolean) {
  await waitFor(() => {
    for (const name of ['Save', 'Discard']) {
      const button = screen.getByRole('button', { name })
      if (enabled) expect(button).toBeEnabled()
      else expect(button).toBeDisabled()
    }
  })
}

function getRequest(method: string) {
  return vi.mocked(ipcClient.invoke).mock.calls.filter(([name]) => name === method)
}

beforeEach(() => {
  invalidateModelsPanelCache()
  clearAvailableModelsCacheForTests()
  useModelVisibility.setState(useModelVisibility.getInitialState())
  useUpstreamModelCatalogStore.setState(useUpstreamModelCatalogStore.getInitialState())
  useCliDialogStore.getState().close()
  getConfig.mockReset().mockResolvedValue(initialConfig)
  setConfig.mockReset().mockResolvedValue({ ok: true })
  listSettings.mockReset().mockResolvedValue([])
  authRaw = ''
  readAuth.mockReset().mockImplementation(async () => ({ ok: true, exists: !!authRaw, raw: authRaw }))
  writeAuth.mockReset().mockImplementation(async (raw) => { authRaw = raw; return { ok: true } })
  readVisibility.mockReset().mockResolvedValue({ disabledProviders: [], disabledModels: [] })
  writeVisibility.mockReset().mockImplementation(async (snapshot) => snapshot)
  vi.mocked(ipcClient.invoke).mockReset().mockImplementation(async (method, req) => {
    switch (method) {
      case 'pi.models.get': return { path: 'models.json', config: await getConfig() }
      case 'pi.models.set': return { path: 'models.json', ...await setConfig() }
      case 'model.list': return { models: req.scope === 'settings' ? await listSettings() : [subscription] }
      case 'adapters.json.catalog': return {}
      case 'settings.get': return { settings: {} }
      case 'rightPanels.catalog': return { catalog: [] }
      case 'auth.snapshot': return readAuth()
      case 'auth.restoreSnapshot': return writeAuth(req.raw)
      case 'auth.logout': {
        const parsed = JSON.parse(authRaw || '{}') as Record<string, unknown>
        if (req.providerId) delete parsed[String(req.providerId)]
        authRaw = JSON.stringify(parsed)
        return { ok: true }
      }
      case 'auth.providers': return { providers: [
        { id: 'oauth-vendor', name: 'Subscription vendor', oauth: 'OAuth' },
        { id: 'key-vendor', name: 'Key vendor', apiKey: 'Key' },
        { id: 'already-added', oauth: 'OAuth', apiKey: 'Key', configured: true },
        { id: 'custom', oauth: 'OAuth', apiKey: 'Key' },
      ] }
      case 'pi.models.catalog': return { models: [], modelCount: 0 }
      case 'model.visibility.get': return readVisibility()
      case 'model.visibility.set': return writeVisibility(req)
      default: throw new Error(`Unexpected IPC method: ${method}`)
    }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  expect(appEventListeners.size).toBe(0)
})

const dirtyIds = () => getDirtySettingsSlices().map((slice) => slice.id)

async function editProvider() {
  fireEvent.click(await screen.findByTestId('provider-header-custom'))
  const input = screen.getByTestId('provider-name-input-custom')
  fireEvent.change(input, { target: { value: 'Changed provider' } })
  expect(dirtyIds()).toEqual(['pi-models'])
  return input
}

async function openSubscription() {
  const summary = await screen.findByText('anthropic')
  fireEvent.click(summary)
  await screen.findByTestId('oauth-provider-auth-btn-anthropic')
  return summary.closest('[data-sdk-provider]') as HTMLElement
}

async function changeRuntime() {
  await act(async () => {
    for (const listener of appEventListeners) listener({ type: 'sdk-runtime-changed' })
  })
}

describe('ModelsSettingsPanel', () => {
  it('loads the config and settings snapshot in parallel and shows local cards before the SDK responds', async () => {
    let resolveModels!: (value: ModelInfo[]) => void
    const pending = new Promise<ModelInfo[]>((resolve) => { resolveModels = resolve })
    listSettings.mockReturnValue(pending)
    render(<ModelsSettingsPanel />)
    expect(screen.getByText('Loading models.json…')).toBeInTheDocument()
    expect(getRequest('pi.models.get')).toEqual([['pi.models.get', {}]])
    expect(getRequest('model.list')).toEqual([settingsRequest])
    expect(await screen.findByText('Original provider')).toBeInTheDocument()
    expect(screen.queryByText('Loading models.json…')).toBeNull()
    expect(dirtyIds()).toEqual([])
    await act(async () => { resolveModels([subscription]) })
    expect(screen.getByText('anthropic')).toBeInTheDocument()
  })

  it('keeps local providers editable when the SDK snapshot fails', async () => {
    listSettings.mockRejectedValue(new Error('worker unavailable'))
    render(<ModelsSettingsPanel />)
    expect(await editProvider()).toHaveValue('Changed provider')
    expect(screen.queryByTestId('added-sdk-provider-list')).toBeNull()
  })

  it('uses the warm cache immediately and preserves edits when revalidation finishes', async () => {
    await prewarmModelsPanelData()
    await prewarmModelsPanelData()
    expect(getConfig).toHaveBeenCalledTimes(1)
    let resolveConfig!: (value: PiModelsConfigPayload) => void
    getConfig.mockReturnValueOnce(new Promise((resolve) => { resolveConfig = resolve }))
    render(<ModelsSettingsPanel />)
    expect(screen.getByText('Original provider')).toBeInTheDocument()
    const input = await editProvider()
    await act(async () => { resolveConfig({ providers: {} }) })
    expect(input).toHaveValue('Changed provider')
    expect(dirtyIds()).toEqual(['pi-models'])
    expect(getConfig).toHaveBeenCalledTimes(2)
  })

  it('shows configured SDK and custom cards in Added providers, omitting missing and unsupported auth', async () => {
    listSettings.mockResolvedValue([
      subscription, apiKeyModel,
      { ...subscription, provider: 'unconfigured', auth: { supported: true, configured: false } },
      { ...subscription, provider: 'legacy', auth: { supported: false } },
    ])
    render(<ModelsSettingsPanel />)
    const section = within(await screen.findByTestId('user-provider-section'))
    expect(section.getByRole('heading', { name: 'Added providers' })).toBeInTheDocument()
    expect(section.getByRole('button', { name: 'Add Provider' })).toBeInTheDocument()
    expect(section.getByText('Original provider')).toBeInTheDocument()
    const sdk = within(await section.findByTestId('added-sdk-provider-list'))
    expect(sdk.getByText(/OAuth.*stored/)).toBeInTheDocument()
    expect(sdk.getByText(/API key.*environment/)).toBeInTheDocument()
    expect(sdk.queryByText('unconfigured')).toBeNull()
    expect(sdk.queryByText('legacy')).toBeNull()
    expect(sdk.queryByRole('button', { name: 'Add Provider' })).toBeNull()
    expect(getRequest('model.list')).toEqual([settingsRequest])
    expect(getRequest('pi.models.set')).toEqual([])
  })

  it('does not duplicate a locally declared provider or copy SDK-only models into its saved draft', async () => {
    listSettings.mockResolvedValue([{ ...subscription, provider: 'custom' }, { ...subscription, provider: 'custom', id: 'model-a' }])
    const customLocal = { ...custom, apiKey: 'sk-custom' }
    const initialLocal = { providers: { custom: customLocal } }
    const editedLocal = { providers: { custom: { ...customLocal, name: 'Changed provider' } } }
    getConfig.mockResolvedValueOnce(initialLocal).mockResolvedValue(editedLocal)
    render(<ModelsSettingsPanel />)
    await editProvider()
    expect(screen.getAllByText('model-a')).toHaveLength(1)
    expect(screen.queryByText('store-only')).toBeNull()
    expect(screen.queryByTestId('added-sdk-provider-list')).toBeNull()
    await act(commitAllSettingsSlices)
    expect(getRequest('pi.models.set')).toEqual([['pi.models.set', { config: editedLocal }]])
  })

  it('applies overrides to an added SDK model and saves only the config draft', async () => {
    const anthropic = {
      models: [{ id: 'store-only', name: 'Store only', contextWindow: 128000, maxTokens: 4096 }],
      modelOverrides: { 'store-only': { name: 'Overridden name' } },
    }
    getConfig.mockResolvedValue({ providers: { custom, anthropic } })
    listSettings.mockResolvedValue([subscription, subscription])
    render(<ModelsSettingsPanel />)
    const card = await openSubscription()
    expect(within(card).getAllByText('store-only')).toHaveLength(1)
    expect(within(card).getByText('Overridden name')).toBeInTheDocument()
    expect(screen.queryByTestId('provider-header-anthropic')).toBeNull()
    await editProvider()
    await act(commitAllSettingsSlices)
    expect(getRequest('pi.models.set')).toEqual([
      ['pi.models.set', { config: { providers: { ...editedConfig.providers, anthropic } } }],
    ])
    expect(getRequest('model.list')).toEqual([settingsRequest, settingsRequest])
    expect(getRequest('model.list')).not.toContainEqual(availableRequest)
  })

  it('does not promote overrides alone to an added provider when no credentials or models exist', async () => {
    getConfig.mockResolvedValue({ providers: { anthropic: { modelOverrides: { missing: { contextWindow: 64000 } } } } })
    render(<ModelsSettingsPanel />)
    await screen.findByTestId('user-provider-section')
    expect(screen.queryByTestId('provider-header-anthropic')).toBeNull()
    expect(screen.queryByTestId('added-sdk-provider-list')).toBeNull()
    expect(dirtyIds()).toEqual([])
  })

  it('merges a legacy models.json openrouter provider into the SDK section and saves the API key to auth.json', async () => {
    const openrouter = {
      models: [
        { id: 'deepseek/deepseek-flash-latest', name: 'DeepSeek Flash' },
        { id: 'openai/gpt-5', name: 'OpenRouter GPT-5' },
      ],
    }
    getConfig.mockResolvedValue({ providers: { openrouter } })
    listSettings.mockResolvedValue([
      {
        ...subscription,
        provider: 'openrouter',
        id: 'deepseek/deepseek-flash-latest',
        name: 'DeepSeek Flash',
        auth: { supported: true, configured: false, type: 'api_key' },
      },
      {
        ...subscription,
        provider: 'openrouter',
        id: 'openai/gpt-5',
        name: 'OpenRouter GPT-5',
        auth: { supported: true, configured: false, type: 'api_key' },
      },
    ])
    render(<ModelsSettingsPanel />)
    const section = await screen.findByTestId('user-provider-section')
    await waitFor(() => expect(section.querySelectorAll('[data-sdk-provider="openrouter"]')).toHaveLength(1))
    expect(screen.queryByTestId('provider-header-openrouter')).toBeNull()
    const card = section.querySelector('[data-sdk-provider="openrouter"]') as HTMLElement
    fireEvent.click(within(card).getByText('openrouter'))
    const keyInput = await within(card).findByTestId('api-key-input-openrouter')
    expect(keyInput).toHaveValue('')
    fireEvent.change(keyInput, { target: { value: 'test-synthetic-openrouter-key' } })
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(commitAllSettingsSlices)
    expect(getRequest('pi.models.set')).toEqual([])
    expect(JSON.parse(authRaw).openrouter).toEqual({
      type: 'api_key',
      key: 'test-synthetic-openrouter-key',
    })
    await waitFor(() => expect(within(card).getByText('Local (2)')).toBeInTheDocument())
    expect(screen.queryByTestId('provider-header-openrouter')).toBeNull()
    expect(screen.getAllByTestId('provider-enabled-openrouter')).toHaveLength(1)

    fireEvent.click(within(card).getByTestId('provider-delete-btn-openrouter'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(JSON.parse(authRaw).openrouter).toBeUndefined())
    await waitFor(() => expect(
      screen.getByTestId('user-provider-section').querySelectorAll('[data-sdk-provider="openrouter"]'),
    ).toHaveLength(0))
    expect(screen.queryByTestId('provider-header-openrouter')).toBeNull()
    // Deleting an SDK provider persists the models.json removal immediately (no half-deleted draft state).
    const saved = getRequest('pi.models.set').at(-1)?.[1].config
    expect(saved.providers.openrouter).toBeUndefined()
    expect(dirtyIds()).toEqual([])
  })

  it('deletes a custom provider after confirmation and persists the removal on save', async () => {
    render(<ModelsSettingsPanel />)
    await screen.findByTestId('provider-header-custom')
    fireEvent.click(screen.getByTestId('provider-header-custom'))
    fireEvent.click(screen.getByTestId('provider-delete-btn-custom'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }))
    expect(screen.queryByTestId('provider-header-custom')).toBeNull()
    expect(dirtyIds()).toContain('pi-models')
    await act(commitAllSettingsSlices)
    expect(getRequest('pi.models.set').at(-1)?.[1].config.providers.custom).toBeUndefined()
  })

  it('keeps a configured SDK provider after deleting its last model and reloading an empty catalog', async () => {
    authRaw = JSON.stringify({ anthropic: { type: 'oauth', access: 'fixture' } })
    listSettings.mockResolvedValueOnce([subscription])
    const localModel = { id: 'store-only', name: 'Store only', contextWindow: 128000, maxTokens: 4096 }
    getConfig
      .mockResolvedValueOnce({ providers: { custom, anthropic: { models: [localModel] } } })
      .mockResolvedValue({ providers: { custom } })
    render(<ModelsSettingsPanel />)
    const card = await openSubscription()
    expect(within(card).getByText('store-only')).toBeInTheDocument()
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }))
    expect(within(card).queryByText('store-only')).toBeNull()
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(commitAllSettingsSlices)
    expect(getRequest('model.visibility.set')).toEqual([])
    expect(getRequest('pi.models.set')).toEqual([['pi.models.set', { config: { providers: { custom } } }]])
    await changeRuntime()
    expect(listSettings).toHaveBeenCalledTimes(3)
    expect(screen.getByText('anthropic')).toBeInTheDocument()
    expect(screen.getByText('Local (0)')).toBeInTheDocument()
    expect(screen.queryByText('fixture')).toBeNull()
    expect(dirtyIds()).toEqual([])
  })

  it('keeps an empty custom card after deleting its last model and restores the model on discard', async () => {
    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByTestId('provider-header-custom'))
    fireEvent.click(screen.getByLabelText('Delete'))
    expect(screen.getByText('Original provider')).toBeInTheDocument()
    expect(screen.queryByText('model-a')).toBeNull()
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(discardAllSettingsSlices)
    expect(screen.getByText('model-a')).toBeInTheDocument()
    expect(dirtyIds()).toEqual([])
    expect(getRequest('pi.models.set')).toEqual([])
  })

  it('clears dirty state on manual revert and discard without writing', async () => {
    render(<ModelsSettingsPanel />)
    const input = await editProvider()
    fireEvent.change(input, { target: { value: custom.name } })
    expect(dirtyIds()).toEqual([])
    fireEvent.change(input, { target: { value: 'Another name' } })
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(discardAllSettingsSlices)
    expect(input).toHaveValue(custom.name)
    expect(dirtyIds()).toEqual([])
    expect(getRequest('pi.models.set')).toEqual([])
  })

  it('writes the edited provider and reloads normalized config without prefetching available models', async () => {
    getConfig.mockResolvedValueOnce(initialConfig).mockResolvedValue({ providers: { custom: { ...custom, name: 'Normalized' } } })
    render(<ModelsSettingsPanel />)
    const input = await editProvider()
    await act(commitAllSettingsSlices)
    expect(input).toHaveValue('Normalized')
    expect(getRequest('pi.models.set')).toEqual([['pi.models.set', { config: editedConfig }]])
    expect(getRequest('pi.models.get')).toHaveLength(2)
    expect(getRequest('model.list')).toEqual([settingsRequest, settingsRequest])
    expect(getRequest('pi.models.catalog')).toEqual([])
    expect(getRequest('model.visibility.set')).toEqual([])
    expect(dirtyIds()).toEqual([])
  })

  it.each(['write', 'reload'])('keeps the edit dirty and displays a %s failure until discard', async (stage) => {
    const message = `${stage} failed`
    if (stage === 'write') setConfig.mockResolvedValue({ ok: false, error: message })
    else getConfig.mockResolvedValueOnce(initialConfig).mockRejectedValue(new Error(message))
    render(<ModelsSettingsPanel />)
    const input = await editProvider()
    await act(async () => { await expect(commitAllSettingsSlices()).rejects.toThrow(message) })
    expect(getRequest('pi.models.get')).toHaveLength(stage === 'write' ? 1 : 2)
    expect(getRequest('pi.models.set')).toEqual([['pi.models.set', { config: editedConfig }]])
    expect(input).toHaveValue('Changed provider')
    expect(dirtyIds()).toEqual(['pi-models'])
    expect(screen.getByText(message)).toBeInTheDocument()
    await act(discardAllSettingsSlices)
    expect(screen.queryByText(message)).toBeNull()
    expect(input).toHaveValue(stage === 'write' ? custom.name : editedConfig.providers.custom.name)
    expect(dirtyIds()).toEqual([])
  })

  it('immediately reloads clean config and auth-only SDK changes on a runtime switch', async () => {
    getConfig.mockResolvedValueOnce(initialConfig).mockResolvedValue(editedConfig)
    listSettings.mockResolvedValueOnce([subscription]).mockResolvedValue([{ ...subscription, auth: apiKeyModel.auth }])
    render(<ModelsSettingsPanel />)
    await screen.findByText(/OAuth.*stored/)
    await changeRuntime()
    expect(screen.getByText('Changed provider')).toBeInTheDocument()
    expect(screen.getByText(/API key.*environment/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(getRequest('model.list')).toEqual([settingsRequest, settingsRequest])
  })

  it('does not let a late SDK snapshot overwrite a newer runtime', async () => {
    let resolveModels!: (value: ModelInfo[]) => void
    listSettings.mockReturnValueOnce(new Promise((resolve) => { resolveModels = resolve })).mockResolvedValue([apiKeyModel])
    render(<ModelsSettingsPanel />)
    await screen.findByText('Original provider')
    await changeRuntime()
    await act(async () => { resolveModels([subscription]) })
    expect(screen.getByText('openai')).toBeInTheDocument()
    expect(screen.queryByText('anthropic')).toBeNull()
  })

  it('asks before a runtime change discards unsaved edits', async () => {
    getConfig.mockResolvedValueOnce(initialConfig).mockResolvedValue({ providers: { custom: { ...custom, name: 'Disk provider' } } })
    render(<ModelsSettingsPanel />)
    const input = await editProvider()
    await changeRuntime()
    const dialog = screen.getByRole('dialog', { name: 'Model config changed elsewhere' })
    expect(input).toHaveValue('Changed provider')
    expect(getRequest('pi.models.get')).toHaveLength(1)
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }))
    await screen.findByText('Disk provider')
    expect(getRequest('pi.models.get')).toHaveLength(2)
    expect(dirtyIds()).toEqual([])
  })

  it('shows a stored DeepSeek OAuth credential from the auth snapshot after reopening settings', async () => {
    authRaw = JSON.stringify({
      'deepseek-oauth': {
        type: 'oauth',
        access: 'fixture-dsh-token',
        refresh: '',
        expires: 4102444800000,
      },
    })
    listSettings.mockResolvedValue([
      {
        ...subscription,
        provider: 'deepseek-oauth',
        id: 'deepseek-flash',
        name: 'DeepSeek V4.1 Flash',
        auth: { supported: true, configured: false },
      },
    ])
    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByText('deepseek-oauth'))
    expect(await screen.findByTestId('oauth-provider-auth-btn-deepseek-oauth')).toBeInTheDocument()
    expect(screen.getByText('OAuth · stored')).toBeInTheDocument()
  })

  it('opens general sign-in and provider-specific OAuth without toggling the expanded card (#162)', async () => {
    listSettings.mockResolvedValue([subscription])
    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByTestId('models-provider-auth-btn'))
    expect(useCliDialogStore.getState().dialog).toEqual({ kind: 'auth', mode: 'login', providerId: undefined })
    useCliDialogStore.getState().close()
    const card = await openSubscription()
    fireEvent.click(within(card).getByRole('button', { name: 'Sign in again' }))
    expect(card).toHaveAttribute('data-open', 'true')
    expect(useCliDialogStore.getState().dialog).toEqual({
      kind: 'auth', mode: 'login', providerId: 'anthropic', authType: 'oauth',
    })
  })

  it.each([
    ['Subscription', 'oauth-vendor', 'key-vendor', 'Sign in', 'oauth'],
    ['API Key', 'key-vendor', 'oauth-vendor', 'Add', 'api_key'],
  ])('offers only unconfigured %s providers alongside the custom form', async (category, id, other, action, authType) => {
    render(<ModelsSettingsPanel />)
    const openAddProvider = await screen.findByTestId('open-add-provider-btn')
    expect(openAddProvider).toHaveClass('settings-btn-primary')
    fireEvent.click(openAddProvider)
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('button', { name: 'Custom' })).toBeInTheDocument()
    expect(dialog.getByTestId('new-provider-key-input')).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: category }))
    await dialog.findByText(id)
    expect(dialog.queryByText(other)).toBeNull()
    expect(dialog.queryByText('already-added')).toBeNull()
    expect(dialog.queryByText('custom')).toBeNull()
    if (category === 'API Key') {
      // Ollama comes from its API-key preset exactly once; clicking a provider shows only a key input.
      expect(dialog.getAllByText('Ollama')).toHaveLength(1)
      fireEvent.click(within(dialog.getByTestId(`api-key-provider-${id}`)).getByRole('button', { name: action }))
      expect(dialog.getByTestId('provider-api-key-input')).toBeInTheDocument()
      expect(dialog.queryByTestId('new-provider-baseurl-input')).toBeNull()
      expect(useCliDialogStore.getState().dialog).toBeNull()
      expect(screen.getByRole('dialog')).toBe(dialog.getByTestId('provider-add-form').closest('[role="dialog"]'))
    } else {
      fireEvent.click(dialog.getByRole('button', { name: action }))
      expect(useCliDialogStore.getState().dialog).toEqual({ kind: 'auth', mode: 'login', providerId: id, authType })
      expect(screen.queryByRole('dialog')).toBeNull()
    }
    expect(getRequest('pi.models.fetchForProvider')).toEqual([])
    expect(getRequest('pi.models.fetch')).toEqual([])
    expect(getRequest('pi.models.set')).toEqual([])
  })

  it('refreshes auth and settings after sign-in and cancels pending retries on unmount (#162)', async () => {
    listSettings.mockResolvedValueOnce([{ ...apiKeyModel, auth: { supported: true, configured: false } }]).mockResolvedValue([apiKeyModel])
    const panel = render(<ModelsSettingsPanel />)
    await screen.findByText('Original provider')
    expect(screen.queryByText('openai')).toBeNull()
    vi.useFakeTimers()
    await act(async () => { notifyProviderAuthChanged() })
    expect(screen.getByText(/API key.*environment/)).toBeInTheDocument()
    expect(getRequest('model.list')).toEqual([settingsRequest, availableRequest, settingsRequest])
    expect(getRequest('auth.snapshot')).toHaveLength(2)
    expect(getRequest('pi.models.fetchForProvider')).toEqual([])
    expect(getRequest('pi.models.set')).toEqual([])
    panel.unmount()
    await vi.advanceTimersByTimeAsync(1500)
    expect(getRequest('model.list')).toHaveLength(3)
    expect(getRequest('pi.models.get')).toHaveLength(1)
  })
})

describe('ModelsSettingsPanel model ID edits', () => {
  const baseUrl = 'https://example.invalid/v1'
  const overrides = { middle: { name: 'Edited' }, reserved: { name: 'Independent' } }
  const catalog = ['first', 'middle', 'third'].map((id) => ({ ...subscription, id, baseUrl }))

  const localModels = [
    { id: 'first', name: subscription.name, baseUrl, contextWindow: 128000, maxTokens: 4096 },
    { id: 'middle', name: 'Edited', baseUrl, contextWindow: 128000, maxTokens: 4096 },
    { id: 'third', name: subscription.name, baseUrl, contextWindow: 128000, maxTokens: 4096 },
  ]

  async function openIdEditor(config: PiModelsConfigPayload) {
    const anthropic = { models: localModels, ...(config.providers?.anthropic || {}) }
    getConfig.mockResolvedValue({ providers: { ...config.providers, anthropic } })
    listSettings.mockResolvedValue(catalog)
    render(<StrictMode><SettingsDraftProvider><ModelsSettingsPanel /><SettingsSaveBar /></SettingsDraftProvider></StrictMode>)
    const card = await openSubscription()
    fireEvent.click(within(card).getByTitle('middle'))
    const input = within(card).getAllByLabelText('Model ID')[1]
    input.focus()
    return { card, input }
  }

  it.each([true, false])('keeps the same focused SDK row and reverts exactly (overrides: %s)', async (withOverrides) => {
    const { card, input } = await openIdEditor({ providers: withOverrides ? { anthropic: { modelOverrides: overrides } } : {} })
    for (const id of ['middlex', 'middlexy', 'middlex', 'middle']) {
      fireEvent.change(input, { target: { value: id } })
      expect(input).toHaveFocus()
      expect(input).toHaveValue(id)
      expect(within(card).getAllByLabelText('Model ID')[1]).toBe(input)
      expect(input.closest('.settings-model-entry')).toHaveAttribute('data-open', 'true')
      expect(card).toHaveAttribute('data-open', 'true')
      expect(screen.queryByTestId('provider-header-anthropic')).toBeNull()
      expect(within(card).getAllByTitle(/^(first|middle.*|third)$/).map((el) => el.title)).toEqual(['first', id, 'third'])
      await expectButtons(id !== 'middle')
    }
    expect(dirtyIds()).toEqual([])
    expect(getRequest('pi.models.set')).toEqual([])
  })

  it('rejects SDK, draft and independent override collisions and saves only current renames after discard', async () => {
    const { card, input } = await openIdEditor({ providers: { anthropic: { modelOverrides: overrides } } })
    fireEvent.change(input, { target: { value: 'discarded' } })
    await act(discardAllSettingsSlices)
    expect(input).toHaveValue('middle')
    await expectButtons(false)
    fireEvent.click(within(card).getByTitle('first'))
    const first = within(card).getByDisplayValue('first')
    fireEvent.change(first, { target: { value: 'discarded' } })
    fireEvent.change(input, { target: { value: 'changed' } })
    for (const value of ['third', 'discarded', 'reserved']) {
      fireEvent.change(input, { target: { value } })
      expect(input).toHaveValue('changed')
    }
    const saved = { providers: { anthropic: {
      models: [
        { id: 'discarded', name: subscription.name, baseUrl, contextWindow: 128000, maxTokens: 4096 },
        { id: 'changed', name: 'Edited', baseUrl, contextWindow: 128000, maxTokens: 4096 },
        { id: 'third', name: subscription.name, baseUrl, contextWindow: 128000, maxTokens: 4096 },
      ],
      modelOverrides: { changed: overrides.middle, reserved: overrides.reserved },
    } } }
    getConfig.mockResolvedValue(saved)
    await act(commitAllSettingsSlices)
    expect(getRequest('pi.models.set')).toEqual([['pi.models.set', { config: saved }]])
    expect(screen.getByTestId('added-sdk-provider-list')).toBeInTheDocument()
    expect(screen.queryByTestId('provider-header-anthropic')).toBeNull()
    await expectButtons(false)
  })

  it('edits the selected duplicate by index on an explicit custom provider also in the SDK snapshot', async () => {
    const models = [{ id: 'same', name: 'A' }, { id: 'same', name: 'B' }]
    const customCatalog = catalog.map((model) => ({ ...model, provider: 'my-provider' }))
    getConfig.mockResolvedValue({ providers: { 'my-provider': { baseUrl, apiKey: 'sk-custom', models } } })
    listSettings.mockResolvedValue(customCatalog)
    render(<StrictMode><ModelsSettingsPanel /></StrictMode>)
    fireEvent.click(await screen.findByTestId('provider-header-my-provider'))
    fireEvent.click(screen.getAllByTitle('same')[1])
    fireEvent.change(screen.getAllByLabelText('Model ID')[1], { target: { value: 'second' } })
    await act(commitAllSettingsSlices)
    expect(getRequest('pi.models.set')).toEqual([['pi.models.set', { config: { providers: { 'my-provider': {
      baseUrl, apiKey: 'sk-custom', models: [models[0], { id: 'second', name: 'B' }],
    } } } }]])
  })
})

describe('ModelsSettingsPanel save boundaries', () => {
  it.each(['write', 'reload'])('keeps newer edits during %s and coalesces simultaneous saves', async (stage) => {
    const write = deferred<{ ok: boolean }>()
    const reload = deferred<PiModelsConfigPayload>()
    if (stage === 'write') setConfig.mockReturnValueOnce(write.promise)
    getConfig.mockResolvedValueOnce(initialConfig).mockReturnValueOnce(reload.promise)
    renderWithSaveBar()
    const input = await editProvider()
    let saving!: Promise<void[]>
    await act(async () => { saving = Promise.all([commitAllSettingsSlices(), commitAllSettingsSlices()]) })
    expect(setConfig).toHaveBeenCalledTimes(1)
    expect(getConfig).toHaveBeenCalledTimes(stage === 'write' ? 1 : 2)
    fireEvent.change(input, { target: { value: 'Newer edit' } })
    await act(async () => {
      write.resolve({ ok: true })
      reload.resolve(editedConfig)
      await saving
    })
    expect(getRequest('pi.models.set')).toEqual([['pi.models.set', { config: editedConfig }]])
    expect(input).toHaveValue('Newer edit')
    await expectButtons(true)
    await act(discardAllSettingsSlices)
    expect(input).toHaveValue('Changed provider')
    await expectButtons(false)
  })

  it('keeps edits made after accepting a reload but before its response', async () => {
    const reload = deferred<PiModelsConfigPayload>()
    getConfig.mockResolvedValueOnce(initialConfig).mockReturnValueOnce(reload.promise)
    render(<ModelsSettingsPanel />)
    const input = await editProvider()
    await changeRuntime()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'OK' }))
    fireEvent.change(input, { target: { value: 'Newer edit' } })
    await act(async () => { reload.resolve(initialConfig) })
    expect(input).toHaveValue('Newer edit')
    expect(dirtyIds()).toEqual(['pi-models'])
  })

  it('captures all three drafts before the first write, including a key reverted during the save', async () => {
    authRaw = JSON.stringify(credentials('fixture-a'))
    const write = deferred<{ ok: boolean }>()
    setConfig.mockReturnValueOnce(write.promise)
    getConfig.mockResolvedValueOnce(initialConfig).mockResolvedValue(editedConfig)
    render(<ModelsSettingsPanel />)
    await editProvider()
    const input = await openApiKey()
    const toggle = screen.getByTestId('provider-enabled-custom')
    fireEvent.change(input, { target: { value: 'fixture-b' } })
    fireEvent.click(toggle)
    const saving = commitAllSettingsSlices()
    fireEvent.change(input, { target: { value: 'fixture-a' } })
    fireEvent.click(toggle)
    await act(async () => { write.resolve({ ok: true }); await saving })
    expect(JSON.parse(authRaw)).toEqual(credentials('fixture-b'))
    expect(input).toHaveValue('fixture-a')
    expect(writeVisibility).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ disabledProviders: ['custom'] }))
    expect(toggle).toBeChecked()
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(discardAllSettingsSlices)
    expect(input).toHaveValue('fixture-b')
    expect(toggle).not.toBeChecked()
    expect(writeVisibility).toHaveBeenCalledTimes(1)
    expect(writeAuth).toHaveBeenCalledTimes(1)
    expect(dirtyIds()).toEqual([])
  })
})

describe('ModelsSettingsPanel credentials', () => {
  beforeEach(() => { authRaw = JSON.stringify(credentials('fixture-a')) })

  it.each(['read', 'read reject', 'malformed', 'null', 'array', 'empty', 'write', 'write reject'])(
    'fails closed on %s, hides sensitive errors and permits retry', async (failure) => {
      render(<ModelsSettingsPanel />)
      const input = await openApiKey()
      fireEvent.change(input, { target: { value: 'fixture-b' } })
      const error = new Error('fixture-sensitive')
      if (failure === 'read') readAuth.mockResolvedValueOnce({ ok: false, raw: '', error: error.message })
      else if (failure === 'read reject') readAuth.mockRejectedValueOnce(error)
      else if (failure === 'write') writeAuth.mockResolvedValueOnce({ ok: false })
      else if (failure === 'write reject') writeAuth.mockRejectedValueOnce(error)
      else {
        const raw = { malformed: 'fixture-sensitive {', null: 'null', array: '[]', empty: '' }[failure]
        readAuth.mockResolvedValueOnce({ ok: true, exists: true, raw })
      }
      await act(async () => { await expect(commitAllSettingsSlices()).rejects.toThrow(/^Save failed$/) })
      expect(writeAuth).toHaveBeenCalledTimes(failure.startsWith('write') ? 1 : 0)
      expect(screen.queryByText(/fixture-sensitive/)).toBeNull()
      expect(JSON.parse(authRaw)).toEqual(credentials('fixture-a'))
      expect(input).toHaveValue('fixture-b')
      expect(dirtyIds()).toEqual(['pi-models'])
      const latest = { ...credentials('fixture-a'), newProvider: { type: 'api_key', key: 'fixture-c' } }
      authRaw = JSON.stringify(latest)
      await act(commitAllSettingsSlices)
      expect(JSON.parse(authRaw)).toEqual({ ...latest, openai: credentials('fixture-b').openai })
      expect(input).toHaveValue('fixture-b')
      expect(dirtyIds()).toEqual([])
    },
  )

  it('retains unsubmitted keys while awaiting a confirmed write and uses them on the next save', async () => {
    const write = deferred<{ ok: boolean }>()
    writeAuth.mockReturnValueOnce(write.promise)
    render(<ModelsSettingsPanel />)
    const input = await openApiKey()
    fireEvent.change(input, { target: { value: 'fixture-b' } })
    let saving!: Promise<void>
    await act(async () => { saving = commitAllSettingsSlices() })
    expect(JSON.parse(writeAuth.mock.calls[0][0])).toEqual(credentials('fixture-b'))
    fireEvent.change(input, { target: { value: 'fixture-c' } })
    await act(async () => { write.resolve({ ok: true }); await saving })
    expect(input).toHaveValue('fixture-c')
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(commitAllSettingsSlices)
    expect(JSON.parse(authRaw)).toEqual(credentials('fixture-c'))
    expect(dirtyIds()).toEqual([])
  })

  it('removes reverted drafts before sign-in; accepts login without rewriting and can discard a later logout', async () => {
    listSettings.mockResolvedValue([apiKeyModel])
    render(<ModelsSettingsPanel />)
    const input = await openApiKey()
    fireEvent.change(input, { target: { value: 'fixture-b' } })
    fireEvent.change(input, { target: { value: 'fixture-a' } })
    expect(dirtyIds()).toEqual([])
    authRaw = JSON.stringify(credentials('fixture-login'))
    await act(async () => { notifyProviderAuthChanged() })
    expect(input).toHaveValue('fixture-login')
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(commitAllSettingsSlices)
    expect(writeAuth).not.toHaveBeenCalled()
    expect(dirtyIds()).toEqual([])
    authRaw = JSON.stringify({ other: credentials('fixture-login').other })
    await act(async () => { notifyProviderAuthChanged() })
    expect(input).toHaveValue('')
    expect(dirtyIds()).toEqual(['pi-models'])
    writeAuth.mockResolvedValueOnce({ ok: false })
    await act(discardAllSettingsSlices)
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(discardAllSettingsSlices)
    expect(JSON.parse(authRaw)).toEqual(credentials('fixture-login'))
    expect(input).toHaveValue('fixture-login')
    expect(dirtyIds()).toEqual([])
  })

  it('never uses a failed initial read as an empty discard snapshot or lets a late read replace a confirmed edit', async () => {
    readAuth.mockResolvedValueOnce({ ok: false, raw: '' })
    listSettings.mockResolvedValue([apiKeyModel])
    render(<ModelsSettingsPanel />)
    const input = await openApiKey()
    await act(async () => { notifyProviderAuthChanged() })
    await act(discardAllSettingsSlices)
    expect(writeAuth).not.toHaveBeenCalled()
    expect(input).toHaveValue('fixture-a')
    const late = deferred<unknown>()
    readAuth.mockReturnValueOnce(late.promise)
    await act(async () => { notifyProviderAuthChanged() })
    fireEvent.change(input, { target: { value: '' } })
    await act(commitAllSettingsSlices)
    await act(async () => { late.resolve({ ok: true, raw: JSON.stringify(credentials('fixture-a')) }) })
    expect(input).toHaveValue('')
    expect(JSON.parse(authRaw)).toEqual({ other: credentials('fixture-a').other })
    expect(dirtyIds()).toEqual([])
  })
})

describe('ModelsSettingsPanel visibility', () => {
  it('keeps both buttons disabled while loading and after reordering the same disabled set', async () => {
    const visibility = deferred<unknown>()
    readVisibility.mockReturnValueOnce(visibility.promise)
    renderWithSaveBar()
    const toggle = await screen.findByTestId('provider-enabled-custom')
    await expectButtons(false)
    await act(async () => { visibility.resolve({ disabledProviders: ['custom', 'other'], disabledModels: [] }) })
    expect(toggle).not.toBeChecked()
    await expectButtons(false)
    fireEvent.click(toggle)
    await expectButtons(true)
    fireEvent.click(toggle)
    await expectButtons(false)
    expect(writeVisibility).not.toHaveBeenCalled()
  })

  it.each(['reject', 'failure'])('preserves the draft on write %s, writes once on retry and never on discard', async (failure) => {
    render(<ModelsSettingsPanel />)
    const toggle = await screen.findByTestId('provider-enabled-custom')
    fireEvent.click(toggle)
    expect(writeVisibility).not.toHaveBeenCalled()
    if (failure === 'reject') writeVisibility.mockRejectedValueOnce(new Error('failed'))
    else writeVisibility.mockResolvedValueOnce({ ok: false })
    await act(async () => { await expect(commitAllSettingsSlices()).rejects.toThrow('Save failed') })
    expect(writeVisibility).toHaveBeenCalledTimes(1)
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(commitAllSettingsSlices)
    expect(writeVisibility).toHaveBeenCalledTimes(2)
    expect(dirtyIds()).toEqual([])
    fireEvent.click(toggle)
    await act(discardAllSettingsSlices)
    expect(toggle).not.toBeChecked()
    expect(writeVisibility).toHaveBeenCalledTimes(2)
    expect(dirtyIds()).toEqual([])
  })
})

describe('ModelsSettingsPanel number drafts', () => {
  it.each(['contextWindow', 'maxTokens'])('updates %s before blur, preserving focus, invalid text and revert', async (label) => {
    getConfig.mockResolvedValue({ providers: { custom: { ...custom, models: [{ id: 'model-a', [label]: 42, reasoning: true }] } } })
    renderWithSaveBar()
    fireEvent.click(await screen.findByTestId('provider-header-custom'))
    fireEvent.click(screen.getByTitle('model-a'))
    const input = screen.getByLabelText(label)
    input.focus()
    for (const value of ['-', '', '4', '42', '42.5', '420']) {
      fireEvent.change(input, { target: { value } })
      expect(screen.getByLabelText(label)).toBe(input)
      expect(input).toHaveFocus()
      expect(input).toHaveValue(value)
      await expectButtons(['', '4', '420'].includes(value))
    }
    fireEvent.change(input, { target: { value: 'bad' } })
    expect(input).toHaveValue('bad')
    await expectButtons(false)
    act(() => input.blur())
    expect(input).toHaveValue('42')
    await expectButtons(false)

    act(() => input.focus())
    fireEvent.change(input, { target: { value: '420' } })
    act(() => input.blur())
    expect(input).toHaveValue('420')
    await expectButtons(true)
    act(() => input.focus())
    fireEvent.change(input, { target: { value: 'bad' } })
    act(() => input.blur())
    expect(input).toHaveValue('420')
    await expectButtons(true)
    await act(discardAllSettingsSlices)
    expect(input).toHaveValue('42')
    await expectButtons(false)
  })

  it.each(['custom', 'SDK'])('uses the saved %s limit after an equal readback without blur', async (source) => {
    const isSdk = source === 'SDK'
    const local = (maxTokens: number) => ({ custom: { ...custom, models: [{ id: 'model-a', maxTokens }] } })
    const sdkModel = { id: 'store-only', name: 'Store only', contextWindow: 128000, maxTokens: 4096 }
    const sdkLocal = (overrideMax?: number) => ({
      anthropic: {
        models: [sdkModel],
        ...(overrideMax !== undefined ? { modelOverrides: { 'store-only': { maxTokens: overrideMax } } } : {}),
      },
    })
    const saved = { providers: isSdk ? sdkLocal(420) : local(420) }
    getConfig.mockResolvedValueOnce({ providers: isSdk ? sdkLocal() : local(42) }).mockResolvedValue(saved)
    if (isSdk) listSettings.mockResolvedValue([subscription])
    renderWithSaveBar()
    if (isSdk) {
      const card = await openSubscription()
      fireEvent.click(within(card).getByTitle('store-only'))
    } else {
      fireEvent.click(await screen.findByTestId('provider-header-custom'))
      fireEvent.click(screen.getByTitle('model-a'))
    }
    const input = screen.getByLabelText('maxTokens')
    expect(input).toHaveValue(isSdk ? '4096' : '42')
    act(() => input.focus())
    fireEvent.change(input, { target: { value: '420' } })
    await expectButtons(true)
    await act(commitAllSettingsSlices)
    expect(getRequest('pi.models.set')).toEqual([['pi.models.set', { config: saved }]])
    expect(getConfig).toHaveBeenCalledTimes(2)
    expect(input).toHaveFocus()
    expect(input).toHaveValue('420')
    await expectButtons(false)
    fireEvent.change(input, { target: { value: 'bad' } })
    expect(input).toHaveValue('bad')
    act(() => input.blur())
    expect(input).toHaveValue('420')
    await expectButtons(false)
  })

  it('allows clearing an inherited SDK limit and reverting to it without adding an override', async () => {
    listSettings.mockResolvedValue([subscription])
    getConfig.mockResolvedValue({
      providers: { anthropic: { models: [{ id: 'store-only', name: 'Store only', contextWindow: 128000, maxTokens: 4096 }] } },
    })
    renderWithSaveBar()
    const card = await openSubscription()
    fireEvent.click(within(card).getByTitle('store-only'))
    const input = within(card).getByLabelText('maxTokens')
    input.focus()
    for (const value of ['', '4', '4096']) {
      fireEvent.change(input, { target: { value } })
      expect(input).toHaveFocus()
      expect(input).toHaveValue(value)
      await expectButtons(value === '4')
    }
  })

  it('preserves partial decimal text while committing prices and blank token limits immediately', async () => {
    getConfig.mockResolvedValue({ providers: { custom: { ...custom, models: [{ id: 'model-a', maxTokens: 42 }] } } })
    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByTestId('provider-header-custom'))
    fireEvent.click(screen.getByTitle('model-a'))
    fireEvent.change(screen.getByLabelText('maxTokens'), { target: { value: '' } })
    expect(dirtyIds()).toEqual(['pi-models'])
    fireEvent.click(screen.getByTestId('model-advanced-toggle-model-a'))
    const input = screen.getByLabelText('cost.input')
    input.focus()
    for (const value of ['.', '0.', '0.50']) {
      fireEvent.change(input, { target: { value } })
      expect(input).toHaveFocus()
      expect(input).toHaveValue(value)
    }
    await act(commitAllSettingsSlices)
    const model = getRequest('pi.models.set')[0][1].config.providers.custom.models[0]
    expect(model.maxTokens).toBeUndefined()
    expect(model.cost.input).toBe(0.5)
  })
})

describe('ModelsSettingsPanel readback', () => {
  it.each([custom.name, 'Third name'])('writes a new edit %s after a confirmed write with failed reload', async (name) => {
    getConfig.mockResolvedValueOnce(initialConfig).mockRejectedValueOnce(new Error('reload failed'))
    renderWithSaveBar()
    const input = await editProvider()
    await act(async () => { await expect(commitAllSettingsSlices()).rejects.toThrow('reload failed') })
    fireEvent.change(input, { target: { value: name } })
    expect(dirtyIds()).toEqual(['pi-models'])
    const latest = { providers: { custom: { ...custom, name } } }
    getConfig.mockResolvedValue(latest)
    await act(commitAllSettingsSlices)
    expect(getRequest('pi.models.set')).toEqual([
      ['pi.models.set', { config: editedConfig }], ['pi.models.set', { config: latest }],
    ])
    expect(input).toHaveValue(name)
    await expectButtons(false)
  })

  it.each([null, custom.name, 'Third name'])('retries only the read and protects concurrent edits (%s)', async (name) => {
    const reload = deferred<PiModelsConfigPayload>()
    getConfig.mockResolvedValueOnce(initialConfig).mockRejectedValueOnce(new Error('reload failed')).mockReturnValueOnce(reload.promise)
    renderWithSaveBar()
    const input = await editProvider()
    await act(async () => { await expect(commitAllSettingsSlices()).rejects.toThrow('reload failed') })
    await expectButtons(true)
    let saving!: Promise<void>
    await act(async () => { saving = commitAllSettingsSlices() })
    if (name) fireEvent.change(input, { target: { value: name } })
    await act(async () => { reload.resolve(editedConfig); await saving })
    expect(setConfig).toHaveBeenCalledTimes(1)
    expect(getConfig).toHaveBeenCalledTimes(3)
    expect(input).toHaveValue(name ?? 'Changed provider')
    expect(screen.queryByText('reload failed')).toBeNull()
    await expectButtons(!!name)
    await act(discardAllSettingsSlices)
    expect(input).toHaveValue('Changed provider')
  })

  it('still advances to B if the user reverts to A before the first reload fails', async () => {
    const write = deferred<{ ok: boolean }>()
    setConfig.mockReturnValueOnce(write.promise)
    getConfig.mockResolvedValueOnce(initialConfig).mockRejectedValueOnce(new Error('reload failed'))
    renderWithSaveBar()
    const input = await editProvider()
    let saving!: Promise<void>
    await act(async () => { saving = commitAllSettingsSlices() })
    fireEvent.change(input, { target: { value: custom.name } })
    await act(async () => {
      write.resolve({ ok: true })
      await expect(saving).rejects.toThrow('reload failed')
    })
    expect(input).toHaveValue(custom.name)
    await expectButtons(true)
    await act(discardAllSettingsSlices)
    expect(input).toHaveValue('Changed provider')
    await expectButtons(false)
  })

  it('keeps cached SDK rows across prewarm and active refresh failures but accepts an empty list', async () => {
    listSettings.mockResolvedValueOnce([subscription]).mockRejectedValue(new Error('offline'))
    await prewarmModelsPanelData()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000)
    try { await prewarmModelsPanelData() } finally { clock.mockRestore() }
    expect(listSettings).toHaveBeenCalledTimes(2)
    const first = render(<ModelsSettingsPanel />)
    expect(screen.getByText('anthropic')).toBeInTheDocument()
    await act(async () => { await Promise.resolve() })
    expect(listSettings).toHaveBeenCalledTimes(3)
    expect(screen.getByText('anthropic')).toBeInTheDocument()
    first.unmount()
    listSettings.mockResolvedValue([])
    render(<ModelsSettingsPanel />)
    expect(screen.getByText('anthropic')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('anthropic')).toBeNull())
  })
})

describe('SettingsPage model draft lifetime', () => {
  it('finishes a save readback across navigation and unregisters drafts when settings closes', async () => {
    const reload = deferred<PiModelsConfigPayload>()
    getConfig.mockResolvedValueOnce(initialConfig).mockReturnValueOnce(reload.promise)
    getConfig.mockResolvedValue(editedConfig)
    const view = render(<SettingsPage />)
    const nav = within(await screen.findByRole('navigation'))
    fireEvent.click(nav.getByText('Models'))
    await editProvider()
    await expectButtons(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(getConfig).toHaveBeenCalledTimes(2))
    fireEvent.click(nav.getByText('General'))
    await act(async () => { reload.resolve(editedConfig) })
    await expectButtons(false)
    expect(dirtyIds()).toEqual([])
    expect(setConfig).toHaveBeenCalledTimes(1)
    fireEvent.click(nav.getByText('Models'))
    const input = await screen.findByTestId('provider-name-input-custom')
    fireEvent.change(input, { target: { value: 'Transient edit' } })
    fireEvent.click(nav.getByText('General'))
    expect(dirtyIds()).toEqual(['pi-models'])
    view.unmount()
    expect(dirtyIds()).toEqual([])
    expect(setConfig).toHaveBeenCalledTimes(1)
  })

  it.each(['Save', 'Discard'])('can %s config, visibility and credentials after search and navigation', async (action) => {
    authRaw = JSON.stringify(credentials('fixture-a'))
    render(<SettingsPage />)
    await screen.findByRole('navigation')
    const navigate = (name: string) => fireEvent.click(within(screen.getByRole('navigation')).getByText(name))
    expect(getConfig).not.toHaveBeenCalled()
    navigate('Models')
    await editProvider()
    fireEvent.click(screen.getByTestId('provider-enabled-custom'))
    fireEvent.change(await openApiKey(), { target: { value: 'fixture-b' } })
    fireEvent.click(screen.getByTestId('open-add-provider-btn'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'zz-no-such-setting' } })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('user-provider-section')).toBeNull()
    expect(dirtyIds()).toEqual(['pi-models'])
    await expectButtons(true)
    fireEvent.change(search, { target: { value: '' } })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await screen.findByTestId('provider-name-input-custom')).toHaveValue('Changed provider')
    expect(screen.getByTestId('provider-enabled-custom')).not.toBeChecked()
    expect(await openApiKey()).toHaveValue('fixture-b')
    navigate('General')
    expect(screen.queryByTestId('user-provider-section')).toBeNull()
    await expectButtons(true)
    const requests = [getConfig, listSettings, readAuth].map((fn) => fn.mock.calls.length)
    await changeRuntime()
    await act(async () => { notifyProviderAuthChanged() })
    expect([getConfig, listSettings, readAuth].map((fn) => fn.mock.calls.length)).toEqual(requests)
    expect(screen.queryByRole('dialog')).toBeNull()
    if (action === 'Save') getConfig.mockResolvedValue(editedConfig)
    fireEvent.click(screen.getByRole('button', { name: action }))
    await waitFor(() => expect(dirtyIds()).toEqual([]))
    await expectButtons(false)
    const saved = action === 'Save'
    expect(getRequest('pi.models.set')).toEqual(saved ? [['pi.models.set', { config: editedConfig }]] : [])
    expect(writeVisibility).toHaveBeenCalledTimes(saved ? 1 : 0)
    if (saved) expect(writeVisibility).toHaveBeenCalledWith(expect.objectContaining({ disabledProviders: ['custom'] }))
    expect(listSettings).toHaveBeenCalledTimes(requests[1])
    expect(writeAuth).toHaveBeenCalledTimes(saved ? 1 : 0)
    expect(JSON.parse(authRaw)).toEqual(credentials(saved ? 'fixture-b' : 'fixture-a'))
  })
})

describe('ModelsSettingsPanel SDK local model addition', () => {
  const snapshot = compactModelsDevResponse({
    anthropic: {
      id: 'anthropic',
      name: 'Anthropic',
      api: 'https://api.anthropic.com',
      models: {
        'claude-sonnet-4-5': {
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          release_date: '2025-09-29',
          reasoning: true,
          reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
          modalities: { input: ['text', 'image'], output: ['text'] },
          limit: { context: 200000, output: 64000 },
          cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
        },
      },
    },
  })

  function mockRemoteFetch(ids: string[]) {
    const base = vi.mocked(ipcClient.invoke).getMockImplementation()!
    vi.mocked(ipcClient.invoke).mockImplementation(async (method, req) => {
      if (method === 'pi.models.fetchForProvider') {
        return { ok: true, ids, baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages' }
      }
      return base(method, req)
    })
  }

  beforeEach(() => {
    useUpstreamModelCatalogStore.setState({ snapshot, loading: false, error: null, attempted: true })
  })

  it('starts a configured SDK provider with zero models until the user fetches and adds them', async () => {
    listSettings.mockResolvedValue([subscription])
    getConfig.mockResolvedValue({ providers: {} })
    render(<ModelsSettingsPanel />)
    const card = await openSubscription()
    expect(within(card).getByText('Local (0)')).toBeInTheDocument()
    expect(within(card).queryByText('store-only')).toBeNull()
    expect(getRequest('pi.models.fetchForProvider')).toEqual([])
    expect(getRequest('pi.models.set')).toEqual([])
    expect(dirtyIds()).toEqual([])
  })

  it('fetches candidates without adding, then adds a clicked model with upstream specs', async () => {
    listSettings.mockResolvedValue([subscription])
    getConfig.mockResolvedValue({ providers: {} })
    mockRemoteFetch(['claude-sonnet-4-5'])
    render(<ModelsSettingsPanel />)
    const card = await openSubscription()
    fireEvent.click(within(card).getByRole('button', { name: 'Fetch models' }))
    const addButton = await within(card).findByRole('button', { name: 'Add claude-sonnet-4-5' })
    expect(getRequest('pi.models.fetchForProvider')).toEqual([
      ['pi.models.fetchForProvider', { providerId: 'anthropic' }],
    ])
    expect(within(card).getByText('Local (0)')).toBeInTheDocument()
    expect(dirtyIds()).toEqual([])
    expect(getRequest('pi.models.set')).toEqual([])

    fireEvent.click(addButton)
    expect(within(card).getByText('Local (1)')).toBeInTheDocument()
    expect(dirtyIds()).toEqual(['pi-models'])
    await act(commitAllSettingsSlices)
    const saved = getRequest('pi.models.set')[0][1].config.providers.anthropic
    expect(saved).toMatchObject({ baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages' })
    expect(saved.models).toEqual([expect.objectContaining({
      id: 'claude-sonnet-4-5',
      name: 'Claude Sonnet 4.5',
      contextWindow: 200000,
      maxTokens: 64000,
      reasoning: true,
      input: ['text', 'image'],
      cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    })])
  })

  it('merges a local models.json definition with the SDK catalog model without duplicating rows', async () => {
    listSettings.mockResolvedValue([subscription])
    getConfig.mockResolvedValue({
      providers: { anthropic: { models: [{ id: 'store-only', name: 'Local name', maxTokens: 1234 }] } },
    })
    render(<ModelsSettingsPanel />)
    const card = await openSubscription()
    expect(within(card).getByText('Local (1)')).toBeInTheDocument()
    expect(within(card).getAllByTitle('store-only')).toHaveLength(1)
    expect(within(card).getByText('Local name')).toBeInTheDocument()
    expect(dirtyIds()).toEqual([])
  })

  it('adds an SDK catalog model with both SDK connection fields and upstream specs', async () => {
    listSettings.mockResolvedValue([{
      ...subscription,
      id: 'claude-sonnet-4-5',
      name: 'claude-sonnet-4-5',
      contextWindow: 0,
      maxOutput: 0,
      api: 'anthropic-messages',
      baseUrl: 'https://sdk.example',
      auth: { supported: true, configured: false, type: 'oauth' },
    }])
    getConfig.mockResolvedValue({
      providers: { anthropic: { api: 'anthropic-messages', baseUrl: 'https://sdk.example' } },
    })
    render(<ModelsSettingsPanel />)
    const card = await openSubscription()
    const input = within(card).getByTestId('model-autocomplete-input-anthropic')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'claude-sonnet-4-5' } })
    const list = within(card).getByTestId('model-autocomplete-list-anthropic')
    fireEvent.click(within(list).getByText('claude-sonnet-4-5'))
    expect(within(card).getByText('Local (1)')).toBeInTheDocument()
    expect(getRequest('pi.models.fetchForProvider')).toEqual([])
    await act(commitAllSettingsSlices)
    const saved = getRequest('pi.models.set')[0][1].config.providers.anthropic
    expect(saved).toMatchObject({ baseUrl: 'https://sdk.example', api: 'anthropic-messages' })
    expect(saved.models).toEqual([expect.objectContaining({
      id: 'claude-sonnet-4-5',
      name: 'Claude Sonnet 4.5',
      api: 'anthropic-messages',
      baseUrl: 'https://sdk.example',
      contextWindow: 200000,
      maxTokens: 64000,
      reasoning: true,
      input: ['text', 'image'],
      cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    })])
  })

  it('fills an incomplete existing local model, restores removed state and enables visibility', async () => {
    listSettings.mockResolvedValue([{
      ...subscription,
      id: 'claude-sonnet-4-5',
      name: 'SDK Claude',
      api: 'anthropic-messages',
      baseUrl: 'https://sdk.example',
    }])
    getConfig.mockResolvedValue({
      providers: { anthropic: { models: [{ id: 'claude-sonnet-4-5', name: 'Pinned name', maxTokens: 1234 }] } },
    })
    readVisibility.mockResolvedValue({
      disabledProviders: [],
      disabledModels: ['anthropic\u0000claude-sonnet-4-5'],
      removedProviderModels: { anthropic: ['claude-sonnet-4-5'] },
    })
    render(<ModelsSettingsPanel />)
    const card = await openSubscription()
    await waitFor(() => expect(within(card).getByText('Local (0)')).toBeInTheDocument())
    const input = within(card).getByTestId('model-autocomplete-input-anthropic')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'claude-sonnet-4-5' } })
    fireEvent.click(within(within(card).getByTestId('model-autocomplete-list-anthropic')).getByText('claude-sonnet-4-5'))
    expect(within(card).getByText('Local (1)')).toBeInTheDocument()
    const visibility = useModelVisibility.getState()
    expect(visibility.removedProviderModels.anthropic).not.toContain('claude-sonnet-4-5')
    expect(visibility.disabledModels).not.toContain('anthropic\u0000claude-sonnet-4-5')
    await act(commitAllSettingsSlices)
    const saved = getRequest('pi.models.set')[0][1].config.providers.anthropic
    expect(saved.models).toEqual([expect.objectContaining({
      id: 'claude-sonnet-4-5',
      name: 'Pinned name',
      maxTokens: 1234,
      api: 'anthropic-messages',
      baseUrl: 'https://sdk.example',
      contextWindow: 200000,
      reasoning: true,
      input: ['text', 'image'],
      cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    })])
  })

  it('creates a custom provider with empty models and no automatic fetch', async () => {
    getConfig.mockResolvedValue({ providers: {} })
    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByTestId('open-add-provider-btn'))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByTestId('new-provider-key-input'), { target: { value: 'relay-new' } })
    fireEvent.change(dialog.getByTestId('new-provider-baseurl-input'), { target: { value: 'https://relay.example/v1' } })
    fireEvent.click(dialog.getByTestId('confirm-add-provider-btn'))
    expect(await screen.findByTestId('provider-header-relay-new')).toBeInTheDocument()
    expect(getRequest('pi.models.fetchForProvider')).toEqual([])
    expect(getRequest('pi.models.fetch')).toEqual([])
    expect(getRequest('pi.models.catalog')).toEqual([])
    expect(screen.queryByText('store-only')).toBeNull()
    await act(commitAllSettingsSlices)
    const saved = getRequest('pi.models.set')[0][1].config.providers['relay-new']
    expect(saved).toMatchObject({ baseUrl: 'https://relay.example/v1', models: [] })
    expect(getRequest('model.list')).toEqual([settingsRequest, settingsRequest])
  })

  it('adds OpenRouter and Ollama once each through the key-only API Key form and shows them immediately', async () => {
    listSettings.mockResolvedValue([
      {
        ...subscription,
        provider: 'openrouter',
        id: 'openai/gpt-5',
        name: 'OpenRouter GPT-5',
        auth: { supported: true, configured: false, type: 'api_key' },
      },
    ])
    render(<ModelsSettingsPanel />)
    await screen.findByText('Original provider')
    const base = vi.mocked(ipcClient.invoke).getMockImplementation()!
    vi.mocked(ipcClient.invoke).mockImplementation(async (method, req) => {
      if (method === 'auth.providers') {
        return {
          providers: [
            { id: 'openai', name: 'OpenAI', apiKey: 'API key', oauth: null, configured: false },
            { id: 'anthropic', name: 'Anthropic', apiKey: 'API key', oauth: 'OAuth', configured: false },
            { id: 'google', name: 'Google Gemini', apiKey: 'API key', oauth: null, configured: false },
            { id: 'deepseek', name: 'DeepSeek', apiKey: 'API key', oauth: null, configured: false },
            {
              id: 'openrouter',
              name: 'OpenRouter',
              apiKey: 'API key',
              oauth: 'OAuth',
              configured: !!authRaw && !!JSON.parse(authRaw).openrouter,
            },
            { id: 'ollama', name: 'Ollama', apiKey: 'API key', oauth: null, configured: false },
          ],
        }
      }
      return base(method, req)
    })
    fireEvent.click(screen.getByTestId('open-add-provider-btn'))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'API Key' }))
    expect(await dialog.findByText('OpenAI')).toBeInTheDocument()
    expect(dialog.getByText('Anthropic')).toBeInTheDocument()
    expect(dialog.getByText('Google Gemini')).toBeInTheDocument()
    expect(dialog.getByText('DeepSeek')).toBeInTheDocument()
    expect(dialog.getAllByText('OpenRouter')).toHaveLength(1)
    expect(dialog.getAllByText('Ollama')).toHaveLength(1)
    expect(dialog.getByRole('button', { name: 'Custom' })).toBeInTheDocument()

    fireEvent.click(dialog.getByTestId('api-key-provider-openrouter'))
    expect(dialog.getByTestId('provider-api-key-input')).toBeInTheDocument()
    expect(dialog.queryByTestId('new-provider-baseurl-input')).toBeNull()
    expect(dialog.queryByTestId('new-provider-key-input')).toBeNull()
    fireEvent.change(dialog.getByTestId('provider-api-key-input'), { target: { value: 'test-synthetic-openrouter-key' } })
    fireEvent.click(dialog.getByTestId('confirm-api-key-btn'))

    expect(await screen.findByTestId('provider-enabled-openrouter')).toBeInTheDocument()
    expect(writeAuth).toHaveBeenCalledWith(expect.stringContaining('"openrouter"'))
    expect(JSON.parse(authRaw).openrouter).toEqual({
      type: 'api_key',
      key: 'test-synthetic-openrouter-key',
    })
    expect(screen.queryByTestId('provider-header-openrouter')).toBeNull()
    expect(screen.getAllByTestId('provider-enabled-openrouter')).toHaveLength(1)
    const openrouterCard = screen.getByTestId('user-provider-section').querySelector('[data-sdk-provider="openrouter"]') as HTMLElement
    fireEvent.click(within(openrouterCard).getByText('openrouter'))
    expect(await within(openrouterCard).findByText('Local (0)')).toBeInTheDocument()
    expect(within(openrouterCard).queryByText('openai/gpt-5')).toBeNull()
    expect(getRequest('pi.models.fetchForProvider')).toEqual([])
    expect(getRequest('pi.models.fetch')).toEqual([])
    expect(getRequest('pi.models.catalog')).toEqual([])

    // Reopening the picker no longer offers the now-added provider.
    fireEvent.click(screen.getByTestId('open-add-provider-btn'))
    const reopened = within(screen.getByRole('dialog'))
    fireEvent.click(reopened.getByRole('button', { name: 'API Key' }))
    expect(await reopened.findByText('Ollama')).toBeInTheDocument()
    expect(reopened.queryByTestId('api-key-provider-openrouter')).toBeNull()
  })

  it('keeps a key-only Ollama preset in the SDK provider area without a custom card', async () => {
    getConfig.mockResolvedValue({ providers: {} })
    render(<ModelsSettingsPanel />)
    await screen.findByTestId('open-add-provider-btn')
    fireEvent.click(screen.getByTestId('open-add-provider-btn'))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: 'API Key' }))
    expect(await dialog.findByText('Ollama')).toBeInTheDocument()
    fireEvent.click(dialog.getByTestId('api-key-provider-ollama'))
    expect(dialog.queryByTestId('new-provider-baseurl-input')).toBeNull()
    fireEvent.change(dialog.getByTestId('provider-api-key-input'), { target: { value: 'ollama-key' } })
    fireEvent.click(dialog.getByTestId('confirm-api-key-btn'))

    const section = await screen.findByTestId('user-provider-section')
    await waitFor(() => expect(section.querySelectorAll('[data-sdk-provider="ollama"]')).toHaveLength(1))
    expect(screen.queryByTestId('provider-header-ollama')).toBeNull()
    expect(screen.getAllByTestId('provider-enabled-ollama')).toHaveLength(1)
    const card = section.querySelector('[data-sdk-provider="ollama"]') as HTMLElement
    fireEvent.click(within(card).getByText('ollama'))
    expect(await within(card).findByTestId('api-key-input-ollama')).toHaveValue('ollama-key')
    await act(commitAllSettingsSlices)
    const saved = getRequest('pi.models.set')[0][1].config.providers.ollama
    expect(saved).toMatchObject({
      baseUrl: 'http://localhost:11434/v1',
      api: 'openai-completions',
      apiKey: 'ollama-key',
      models: [],
    })
  })

  it('shows an API-key-authenticated provider immediately while the model list refresh is still pending', async () => {
    listSettings.mockResolvedValue([])
    render(<ModelsSettingsPanel />)
    await screen.findByText('Original provider')
    const pendingModels = deferred<ModelInfo[]>()
    listSettings.mockReturnValueOnce(pendingModels.promise)
    authRaw = JSON.stringify({ openai: { type: 'api_key', key: 'fixture-login' } })
    await act(async () => { notifyProviderAuthChanged() })
    expect(await screen.findByTestId('provider-enabled-openai')).toBeInTheDocument()
    expect(screen.getByText(/API key · stored/)).toBeInTheDocument()
    await act(async () => { pendingModels.resolve([]) })
  })

  it('persists the API key when adding a custom provider with models: [] and no automatic fetch', async () => {
    getConfig.mockResolvedValue({ providers: {} })
    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByTestId('open-add-provider-btn'))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByTestId('new-provider-key-input'), { target: { value: 'relay-key' } })
    fireEvent.change(dialog.getByTestId('new-provider-baseurl-input'), { target: { value: 'https://relay.example/v1' } })
    fireEvent.change(dialog.getByPlaceholderText('sk-... or $MY_API_KEY'), { target: { value: 'fixture-key' } })
    fireEvent.click(dialog.getByTestId('confirm-add-provider-btn'))
    expect(await screen.findByTestId('provider-header-relay-key')).toBeInTheDocument()
    expect(getRequest('pi.models.fetchForProvider')).toEqual([])
    expect(getRequest('pi.models.fetch')).toEqual([])
    expect(getRequest('pi.models.catalog')).toEqual([])
    await act(commitAllSettingsSlices)
    const saved = getRequest('pi.models.set')[0][1].config.providers['relay-key']
    expect(saved).toMatchObject({
      baseUrl: 'https://relay.example/v1',
      apiKey: 'fixture-key',
      models: [],
    })
  })

  it('expands existing provider cards and adds providers without loading the upstream catalog', async () => {
    getConfig.mockResolvedValue({ providers: { custom } })
    render(<ModelsSettingsPanel />)
    fireEvent.click(await screen.findByTestId('provider-header-custom'))
    expect(screen.getByTestId('provider-name-input-custom')).toBeInTheDocument()
    expect(getRequest('pi.models.catalog')).toEqual([])
    fireEvent.click(screen.getByTestId('open-add-provider-btn'))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByTestId('new-provider-key-input'), { target: { value: 'relay-two' } })
    fireEvent.change(dialog.getByTestId('new-provider-baseurl-input'), { target: { value: 'https://relay2.example/v1' } })
    fireEvent.click(dialog.getByTestId('confirm-add-provider-btn'))
    expect(await screen.findByTestId('provider-name-input-relay-two')).toBeInTheDocument()
    expect(getRequest('pi.models.catalog')).toEqual([])
    fireEvent.click(screen.getByTestId('sync-models-dev-btn'))
    await waitFor(() => expect(getRequest('pi.models.catalog')).toEqual([
      ['pi.models.catalog', { force: true }],
    ]))
  })

  it('adds all fetched candidates only after the explicit Add All click', async () => {
    listSettings.mockResolvedValue([subscription])
    getConfig.mockResolvedValue({ providers: {} })
    mockRemoteFetch(['claude-sonnet-4-5', 'store-only'])
    render(<ModelsSettingsPanel />)
    const card = await openSubscription()
    fireEvent.click(within(card).getByRole('button', { name: 'Fetch models' }))
    const addAll = await within(card).findByRole('button', { name: 'Add All' })
    expect(within(card).getByText('Local (0)')).toBeInTheDocument()
    expect(dirtyIds()).toEqual([])
    fireEvent.click(addAll)
    expect(within(card).getByText('Local (2)')).toBeInTheDocument()
    await act(commitAllSettingsSlices)
    const saved = getRequest('pi.models.set')[0][1].config.providers.anthropic
    expect(saved.models).toEqual([
      expect.objectContaining({ id: 'claude-sonnet-4-5', contextWindow: 200000, reasoning: true }),
      expect.objectContaining({ id: 'store-only', name: 'Store only', contextWindow: 128000, maxTokens: 4096 }),
    ])
  })

  it('manual batch add writes every model with merged specs', async () => {
    listSettings.mockResolvedValue([subscription])
    getConfig.mockResolvedValue({ providers: {} })
    render(<ModelsSettingsPanel />)
    const card = await openSubscription()
    fireEvent.click(within(card).getByRole('button', { name: 'Manual batch add' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: 'claude-sonnet-4-5\nstore-only' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add 2' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(card).getByText('Local (2)')).toBeInTheDocument()
    await act(commitAllSettingsSlices)
    const saved = getRequest('pi.models.set')[0][1].config.providers.anthropic
    expect(saved.models).toEqual([
      expect.objectContaining({ id: 'claude-sonnet-4-5', contextWindow: 200000, reasoning: true }),
      expect.objectContaining({ id: 'store-only', name: 'Store only', contextWindow: 128000, maxTokens: 4096 }),
    ])
  })
})

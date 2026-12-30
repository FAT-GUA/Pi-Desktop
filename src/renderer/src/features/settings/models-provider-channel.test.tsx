// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from '@renderer/lib/ipc-client'
import { PROVIDER_AUTH_CHANGED_EVENT } from '@renderer/features/cli/cli-actions'
import { useCliDialogStore } from '@renderer/features/cli/cli-dialog-store'
import {
  PROVIDER_PRESETS,
  clonePresetConfig,
  isBuiltInSdkProviderId,
  isSdkManagedProviderId,
  validateProviderKey,
} from './model-provider-presets'
import { ModelsProviderCard } from './models-provider-card'
import { ProviderAddDialog } from './provider-add-dialog'

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn(async () => ({})) },
}))

afterEach(() => {
  cleanup()
  useCliDialogStore.getState().close()
})

describe('Zero-pollution model channel presets, creation & rename', () => {
  it('never injects starterModels or fake URLs/keys when cloning presets', () => {
    for (const preset of PROVIDER_PRESETS) {
      const cloned = clonePresetConfig(preset)
      expect(cloned.models).toEqual([])
      expect(cloned.name).toBeUndefined()
      expect(cloned.baseUrl).not.toBe('https://your-proxy.example.com/v1')
      expect(cloned.apiKey).not.toBe('$MY_API_KEY')
    }
  })

  it('validates custom provider IDs and detects built-in Pi SDK provider collisions', () => {
    expect(validateProviderKey('cpa', { other: {} })).toEqual({ ok: true, key: 'cpa' })
    expect(validateProviderKey('cpa', { cpa: {} })).toEqual({ ok: false, reason: 'duplicate' })
    expect(validateProviderKey('bad key!', {})).toEqual({ ok: false, reason: 'invalid-chars' })

    expect(isBuiltInSdkProviderId('openai')).toBe(true)
    expect(isBuiltInSdkProviderId('openrouter')).toBe(true)
    expect(isBuiltInSdkProviderId('cpa')).toBe(false)
    expect(isBuiltInSdkProviderId('openai-custom')).toBe(false)
    expect(isSdkManagedProviderId('openrouter')).toBe(true)
    expect(isSdkManagedProviderId('ollama')).toBe(true)
    expect(isSdkManagedProviderId('my-provider')).toBe(false)
  })

  it('lists every API Key provider once (OpenRouter, Ollama and built-in vendors) and opens a key-only form', async () => {
    vi.mocked(ipcClient.invoke).mockImplementation(async (method) => {
      if (method === 'auth.providers') {
        return {
          ok: true,
          providers: [
            { id: 'openai', name: 'OpenAI', apiKey: 'API key', oauth: null, configured: false },
            { id: 'anthropic', name: 'Anthropic', apiKey: 'API key', oauth: 'OAuth', configured: false },
            { id: 'google', name: 'Google Gemini', apiKey: 'API key', oauth: null, configured: false },
            { id: 'deepseek', name: 'DeepSeek', apiKey: 'API key', oauth: null, configured: false },
            { id: 'openrouter', name: 'OpenRouter', apiKey: 'API key', oauth: null, configured: false },
            // Duplicate + case variant must collapse into the same provider.
            { id: 'OpenRouter', name: 'OpenRouter Duplicate', apiKey: 'API key', oauth: null, configured: false },
            { id: 'ollama', name: 'Ollama', apiKey: 'API key', oauth: null, configured: false },
            { id: 'configured-vendor', name: 'Configured Vendor', apiKey: 'API key', oauth: null, configured: true },
          ],
        }
      }
      if (method === 'auth.snapshot') return { ok: true, exists: false, raw: '' }
      if (method === 'auth.restoreSnapshot') return { ok: true }
      return {}
    })
    const onClose = vi.fn()
    const events: string[] = []
    const onAuthChanged = () => events.push('changed')
    window.addEventListener(PROVIDER_AUTH_CHANGED_EVENT, onAuthChanged)
    try {
      render(<ProviderAddDialog open existingProviders={{}} onConfirm={vi.fn()} onClose={onClose} />)
      fireEvent.click(screen.getByRole('button', { name: 'API Key' }))

      expect(await screen.findByText('OpenAI')).toBeInTheDocument()
      expect(screen.getByText('Anthropic')).toBeInTheDocument()
      expect(screen.getByText('Google Gemini')).toBeInTheDocument()
      expect(screen.getByText('DeepSeek')).toBeInTheDocument()
      expect(screen.getAllByText('OpenRouter')).toHaveLength(1)
      expect(screen.getAllByText('Ollama')).toHaveLength(1)
      expect(screen.queryByText('OpenRouter Duplicate')).toBeNull()
      expect(screen.queryByText('Configured Vendor')).toBeNull()
      expect(screen.getByTestId('api-key-provider-openrouter')).toBeInTheDocument()
      expect(screen.getByTestId('api-key-provider-ollama')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('api-key-provider-openrouter'))
      const keyInput = await screen.findByTestId('provider-api-key-input')
      expect(keyInput).toHaveAttribute('type', 'password')
      expect(screen.queryByTestId('new-provider-baseurl-input')).toBeNull()
      expect(screen.queryByTestId('new-provider-key-input')).toBeNull()
      expect(screen.getByTestId('confirm-api-key-btn')).toBeDisabled()
      fireEvent.change(keyInput, { target: { value: 'sk-or-test' } })
      expect(screen.getByTestId('confirm-api-key-btn')).toBeEnabled()
      fireEvent.click(screen.getByTestId('confirm-api-key-btn'))

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(events.length).toBeGreaterThan(0))
      const restoreCall = vi.mocked(ipcClient.invoke).mock.calls.find(([name]) => name === 'auth.restoreSnapshot')
      expect(restoreCall?.[1]).toEqual({
        raw: expect.stringContaining('"openrouter"'),
      })
      expect(JSON.parse((restoreCall?.[1] as { raw: string }).raw).openrouter).toEqual({
        type: 'api_key',
        key: 'sk-or-test',
      })
      expect(ipcClient.invoke).toHaveBeenCalledWith('model.refreshCatalog', { provider: 'openrouter' })
      expect(ipcClient.invoke).not.toHaveBeenCalledWith('pi.models.fetch', expect.anything())
      expect(ipcClient.invoke).not.toHaveBeenCalledWith('pi.models.fetchForProvider', expect.anything())
    } finally {
      window.removeEventListener(PROVIDER_AUTH_CHANGED_EVENT, onAuthChanged)
    }
  })

  it('offers Ollama once through its preset when SDK auth rows omit it and saves key + local baseUrl config', async () => {
    const onConfirm = vi.fn()
    vi.mocked(ipcClient.invoke).mockResolvedValue({
      ok: true,
      providers: [
        { id: 'openrouter', name: 'OpenRouter', apiKey: 'API key', oauth: null, configured: false },
      ],
    })
    render(<ProviderAddDialog open existingProviders={{}} onConfirm={onConfirm} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'API Key' }))

    expect(await screen.findByText('OpenRouter')).toBeInTheDocument()
    expect(screen.getAllByText('Ollama')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('api-key-provider-ollama'))

    const keyInput = await screen.findByTestId('provider-api-key-input')
    expect(screen.queryByTestId('new-provider-baseurl-input')).toBeNull()
    fireEvent.change(keyInput, { target: { value: 'ollama-key' } })
    fireEvent.click(screen.getByTestId('confirm-api-key-btn'))
    expect(onConfirm).toHaveBeenCalledWith('ollama', {
      baseUrl: 'http://localhost:11434/v1',
      api: 'openai-completions',
      apiKey: 'ollama-key',
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
      models: [],
    })
  })

  it('dedupes native providers already present in models.json and reports auth write failures without closing', async () => {
    vi.mocked(ipcClient.invoke).mockImplementation(async (method) => {
      if (method === 'auth.providers') {
        return {
          ok: true,
          providers: [
            { id: 'openrouter', name: 'OpenRouter', apiKey: 'API key', oauth: null, configured: false },
          ],
        }
      }
      if (method === 'auth.snapshot') return { ok: true, exists: false, raw: '' }
      if (method === 'auth.restoreSnapshot') return { ok: false, error: 'EACCES' }
      return {}
    })
    const onClose = vi.fn()
    render(
      <ProviderAddDialog
        open
        existingProviders={{ openrouter: { baseUrl: 'https://openrouter.ai/api/v1', models: [] } }}
        onConfirm={vi.fn()}
        onClose={onClose}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'API Key' }))

    expect(await screen.findByText('Ollama')).toBeInTheDocument()
    expect(screen.queryByTestId('api-key-provider-openrouter')).toBeNull()

    // Use the OpenRouter row only when it is not shadowed by an existing models.json entry.
    cleanup()
    vi.mocked(ipcClient.invoke).mockImplementation(async (method) => {
      if (method === 'auth.providers') {
        return {
          ok: true,
          providers: [
            { id: 'openrouter', name: 'OpenRouter', apiKey: 'API key', oauth: null, configured: false },
          ],
        }
      }
      if (method === 'auth.snapshot') return { ok: true, exists: false, raw: '' }
      if (method === 'auth.restoreSnapshot') return { ok: false, error: 'EACCES' }
      return {}
    })
    render(<ProviderAddDialog open existingProviders={{}} onConfirm={vi.fn()} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'API Key' }))
    fireEvent.click(await screen.findByTestId('api-key-provider-openrouter'))
    fireEvent.change(screen.getByTestId('provider-api-key-input'), { target: { value: 'sk-fail' } })
    fireEvent.click(screen.getByTestId('confirm-api-key-btn'))

    expect(await screen.findByTestId('provider-api-key-error')).toHaveTextContent('Save failed')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('provider-api-key-input')).toHaveValue('sk-fail')
  })

  it('creates a clean custom channel with user-chosen ID and merges built-in SDK IDs directly', async () => {
    const onConfirm = vi.fn()
    render(
      <ProviderAddDialog
        open
        existingProviders={{ cpa: { baseUrl: 'https://cpa.example/v1' } }}
        runtimeSdkProviderIds={['openai', 'anthropic']}
        onConfirm={onConfirm}
        onClose={vi.fn()}
      />,
    )

    const keyInput = screen.getByTestId('new-provider-key-input')
    const urlInput = screen.getByTestId('new-provider-baseurl-input')

    // Typing 'openai' keeps the built-in ID and shows the merge notice instead of an isolate button.
    fireEvent.change(keyInput, { target: { value: 'openai' } })
    expect(screen.getByTestId('provider-builtin-merge-notice')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /openai-custom/i })).toBeNull()
    // Blank baseUrl + no key cannot persist an empty provider stub; the confirm button stays disabled.
    expect(screen.getByTestId('confirm-add-provider-btn')).toBeDisabled()
    expect(screen.getByTestId('builtin-credential-hint')).toBeInTheDocument()
    // A filled baseUrl becomes an override on the built-in provider (no key needed for this check).
    fireEvent.change(urlInput, { target: { value: 'https://my-relay.example/v1' } })
    expect(screen.getByTestId('confirm-add-provider-btn')).toBeEnabled()
    fireEvent.click(screen.getByTestId('confirm-add-provider-btn'))
    expect(onConfirm).toHaveBeenLastCalledWith('openai', {
      api: 'openai-responses',
      baseUrl: 'https://my-relay.example/v1',
      models: [],
    })

    // An API key for a built-in provider goes to auth.json, not models.json.
    vi.mocked(ipcClient.invoke).mockImplementation(async (method, req) => {
      if (method === 'auth.snapshot') return { ok: true, exists: false, raw: '' }
      if (method === 'auth.restoreSnapshot') return { ok: true }
      return {}
    })
    fireEvent.change(urlInput, { target: { value: '' } })
    fireEvent.change(screen.getByPlaceholderText('sk-... or $MY_API_KEY'), { target: { value: 'sk-builtin-test' } })
    expect(screen.getByTestId('confirm-add-provider-btn')).toBeEnabled()
    fireEvent.click(screen.getByTestId('confirm-add-provider-btn'))
    await waitFor(() => expect(onConfirm).toHaveBeenLastCalledWith('openai', { models: [] }))
    expect(vi.mocked(ipcClient.invoke)).toHaveBeenCalledWith('auth.restoreSnapshot', {
      raw: expect.stringContaining('"openai"'),
    })
    const restored = vi.mocked(ipcClient.invoke).mock.calls.filter(([method]) => method === 'auth.restoreSnapshot').at(-1)?.[1] as { raw: string }
    expect(JSON.parse(restored.raw)).toEqual({
      openai: { type: 'api_key', key: 'sk-builtin-test' },
    })

    // User can also type their own exact ID like 'newapi'
    vi.mocked(ipcClient.invoke).mockImplementation(async () => ({}))
    fireEvent.change(screen.getByPlaceholderText('sk-... or $MY_API_KEY'), { target: { value: '' } })
    fireEvent.change(keyInput, { target: { value: 'newapi' } })
    fireEvent.change(urlInput, { target: { value: 'https://my-relay.example/v1' } })
    expect(screen.queryByTestId('provider-builtin-merge-notice')).toBeNull()
    fireEvent.click(screen.getByTestId('confirm-add-provider-btn'))
    expect(onConfirm).toHaveBeenLastCalledWith('newapi', {
      api: 'openai-responses',
      baseUrl: 'https://my-relay.example/v1',
      models: [],
    })
  })

  it.each(['Subscription', 'API Key'])('scrolls the %s provider list independently of the dialog body', async (category) => {
    const providers = Array.from({ length: 10 }, (_, i) => ({
      id: `vendor-${i}`, name: `Vendor ${i}`, oauth: 'OAuth', apiKey: 'Key',
    }))
    vi.mocked(ipcClient.invoke).mockResolvedValueOnce({ providers })
    render(<ProviderAddDialog open existingProviders={{}} onConfirm={vi.fn()} onClose={vi.fn()} />)

    const body = screen.getByTestId('new-provider-key-input').closest('.overlay-scroll-pane')!
    expect(body).toHaveClass('min-h-0', 'overflow-y-auto')
    expect(body.parentElement).toHaveClass('flex', 'flex-col', 'min-h-0')
    expect(body.querySelector('.overlay-scroll-host')).toBeNull()
    const option = screen.getByRole('button', { name: category, pressed: false })
    expect(option.parentElement).toHaveClass('settings-seg')
    fireEvent.click(option)
    expect(option).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'false')
    const list = (await screen.findByText('Vendor 9')).closest('.overlay-scroll-pane')!
    expect(body).toContainElement(list.parentElement)
    expect(list).toHaveClass('min-h-[260px]', 'max-h-[260px]', 'overflow-y-auto')

    // jsdom has no layout; provide the pane measurements used by the real overlay rail.
    Object.defineProperties(list, { clientHeight: { value: 260 }, scrollHeight: { value: 520 } })
    Object.defineProperties(body, { clientHeight: { value: 240 }, scrollHeight: { value: 320 } })
    fireEvent.scroll(list, { target: { scrollTop: 260 } })
    const bodyThumb = body.nextElementSibling?.querySelector('[data-thumb]')
    expect(bodyThumb).toHaveClass('opacity-0')
    fireEvent.scroll(body, { target: { scrollTop: 80 } })
    expect(bodyThumb).toHaveStyle({ top: '25%', height: '75%' })
    expect(list.nextElementSibling?.querySelector('[data-thumb]')).toHaveStyle({ top: '50%', height: '50%' })
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }))
    expect(list).not.toBeInTheDocument()
    expect(screen.getByTestId('new-provider-key-input')).toBeInTheDocument()
  })

  it('keeps the dialog frame compact and identical across Custom, Subscription and API Key', async () => {
    const providers = [
      { id: 'oauth-vendor', name: 'OAuth Vendor', oauth: 'OAuth', apiKey: null, configured: false },
      { id: 'key-vendor', name: 'Key Vendor', oauth: null, apiKey: 'Key', configured: false },
    ]
    vi.mocked(ipcClient.invoke).mockReset().mockResolvedValue({ providers })
    const onClose = vi.fn()
    render(<ProviderAddDialog open existingProviders={{}} onConfirm={vi.fn()} onClose={onClose} />)

    const form = screen.getByTestId('provider-add-form')
    expect(form).toHaveClass(
      'max-h-[min(86vh,520px)]',
      'w-full',
      'max-w-[540px]',
      'flex-col',
      'overflow-hidden',
    )
    expect(form).not.toHaveClass('h-[min(86vh,520px)]')
    const header = form.firstElementChild as HTMLElement
    expect(header).toHaveClass('shrink-0')
    const bodyRegion = screen.getByTestId('provider-add-body')
    expect(bodyRegion).toHaveClass('flex', 'h-[322px]', 'min-h-0', 'flex-col')
    expect(bodyRegion).toBe(form.children[1])
    expect(bodyRegion).toBe(form.lastElementChild)
    const tabs = screen.getByTestId('provider-add-tabs')
    expect(tabs).toHaveClass('flex', 'shrink-0', 'items-center', 'justify-between', 'gap-2')
    expect(tabs).toBe(bodyRegion.children[0])
    const bodyHost = bodyRegion.children[1] as HTMLElement
    expect(bodyHost).toHaveClass('flex', 'flex-col', 'min-h-0', 'flex-1')
    expect(bodyHost).not.toContainElement(tabs)
    const footer = screen.getByTestId('provider-add-footer')
    expect(footer).toHaveClass('items-center', 'justify-between', 'py-2.5')
    expect(footer).not.toHaveClass('h-[52px]')
    expect(footer.parentElement).toBe(bodyRegion)
    expect(footer).toBe(bodyRegion.lastElementChild)
    expect(within(footer).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual([
      'Close',
      'Create Provider',
    ])
    expect(screen.getByTestId('confirm-add-provider-btn')).toBeInTheDocument()

    for (const [category, rowText] of [
      ['Subscription', 'OAuth Vendor'],
      ['API Key', 'Key Vendor'],
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name: category }))
      const row = await screen.findByText(rowText)
      expect(screen.getByTestId('provider-add-form')).toBe(form)
      expect(screen.getByTestId('provider-add-body')).toBe(bodyRegion)
      expect(bodyRegion).toHaveClass('h-[322px]')
      expect(screen.getByTestId('provider-add-tabs')).toBe(tabs)
      expect(screen.queryByTestId('provider-add-footer')).toBeNull()
      expect(screen.queryByTestId('confirm-add-provider-btn')).toBeNull()
      expect(screen.queryByTestId('new-provider-key-input')).toBeNull()
      const list = row.closest('.overlay-scroll-pane')!
      expect(list).toHaveClass('min-h-[260px]', 'max-h-[260px]', 'overflow-y-auto')
      expect(bodyHost).toContainElement(list.parentElement!)
    }

    fireEvent.click(screen.getByRole('button', { name: 'Custom' }))
    expect(screen.getByTestId('provider-add-form')).toBe(form)
    expect(screen.getByTestId('provider-add-body')).toBe(bodyRegion)
    const restoredFooter = screen.getByTestId('provider-add-footer')
    expect(restoredFooter).toHaveClass('items-center', 'justify-between', 'py-2.5')
    expect(restoredFooter.parentElement).toBe(bodyRegion)
    expect(restoredFooter).toBe(bodyRegion.lastElementChild)
    expect(screen.getByTestId('confirm-add-provider-btn')).toBeInTheDocument()
    expect(screen.getByTestId('new-provider-key-input')).toBeInTheDocument()

    fireEvent.click(within(restoredFooter).getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each(['Subscription', 'API Key'])('keeps the %s list height stable while loading and empty', async (category) => {
    let resolveProviders!: (value: unknown) => void
    const pending = new Promise((resolve) => {
      resolveProviders = resolve
    })
    vi.mocked(ipcClient.invoke).mockReset().mockReturnValueOnce(pending)
    render(<ProviderAddDialog open existingProviders={{}} onConfirm={vi.fn()} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: category }))

    const loading = await screen.findByText('Loading…')
    const list = loading.closest('.overlay-scroll-pane')!
    expect(list).toHaveClass('min-h-[260px]', 'max-h-[260px]', 'overflow-y-auto')
    expect(loading.closest('[data-testid="provider-auth-empty"]')).toHaveClass(
      'flex',
      'min-h-[260px]',
      'items-center',
      'justify-center',
      'text-center',
    )
    expect(screen.queryByTestId('provider-add-footer')).toBeNull()

    await act(async () => {
      resolveProviders({ providers: [] })
    })
    if (category === 'Subscription') {
      const emptyText = await screen.findByText('No OAuth subscription providers found')
      expect(emptyText.closest('.overlay-scroll-pane')).toBe(list)
      expect(emptyText.closest('[data-testid="provider-auth-empty"]')).toHaveClass(
        'min-h-[260px]',
        'items-center',
        'justify-center',
      )
    } else {
      const ollamaRow = await screen.findByText('Ollama')
      expect(ollamaRow.closest('.overlay-scroll-pane')).toBe(list)
      expect(ollamaRow.closest('[data-testid="api-key-provider-ollama"]')).not.toBeNull()
    }
  })

  it('keeps custom validation, footer close and keyboard/focus behavior working', async () => {
    const onClose = vi.fn()
    render(
      <ProviderAddDialog
        open
        existingProviders={{ cpa: { baseUrl: 'https://cpa.example/v1' } }}
        onConfirm={vi.fn()}
        onClose={onClose}
      />,
    )
    const keyInput = screen.getByTestId('new-provider-key-input')
    const urlInput = screen.getByTestId('new-provider-baseurl-input')
    const confirm = screen.getByTestId('confirm-add-provider-btn')
    expect(confirm).toHaveClass('settings-btn-primary')
    expect(confirm).not.toHaveClass('hover:opacity-92')
    const footer = screen.getByTestId('provider-add-footer')

    await waitFor(() => expect(keyInput).toHaveFocus())
    expect(confirm).toBeDisabled()
    fireEvent.change(keyInput, { target: { value: 'bad key!' } })
    expect(screen.getByText(/Use letters, digits/)).toBeInTheDocument()
    expect(confirm).toBeDisabled()
    fireEvent.change(keyInput, { target: { value: 'cpa' } })
    expect(screen.getByText(/already exists/)).toBeInTheDocument()
    expect(confirm).toBeDisabled()
    fireEvent.change(keyInput, { target: { value: 'newapi' } })
    fireEvent.change(urlInput, { target: { value: 'https://example.test/v1' } })
    expect(confirm).toBeEnabled()

    fireEvent.click(within(footer).getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('shows DeepSeek OAuth in the subscription list and starts its OAuth login', async () => {
    vi.mocked(ipcClient.invoke).mockResolvedValueOnce({
      providers: [
        { id: 'deepseek-oauth', name: 'DeepSeek OAuth', oauth: 'Sign in with DeepSeek', apiKey: null, configured: false },
        { id: 'configured-oauth', name: 'Configured OAuth', oauth: 'OAuth', apiKey: null, configured: true },
      ],
    })
    render(<ProviderAddDialog open existingProviders={{}} onConfirm={vi.fn()} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Subscription' }))
    expect(await screen.findByText('DeepSeek OAuth')).toBeInTheDocument()
    expect(screen.getByText('Sign in with DeepSeek')).toBeInTheDocument()
    expect(screen.queryByText('configured-oauth')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(useCliDialogStore.getState().dialog).toEqual({
      kind: 'auth',
      mode: 'login',
      providerId: 'deepseek-oauth',
      authType: 'oauth',
    })
  })

  it('displays clean provider ID (never "自定义中转") when name is blank, and renames provider ID in-place', () => {
    const onRename = vi.fn(() => true)
    const onUpdate = vi.fn()
    render(
      <ModelsProviderCard
        pid="my-proxy"
        cardIndex={0}
        config={{
          providers: {
            'my-proxy': {
              baseUrl: 'https://relay.example/v1',
              api: 'openai-completions',
              models: [],
            },
          },
        }}
        open
        onToggleOpen={vi.fn()}
        fetching={false}
        remoteIds={[]}
        apiKeyVisible={false}
        onToggleApiKeyVisible={vi.fn()}
        expandedLocalModel={{}}
        onToggleLocalModel={vi.fn()}
        onApplyPreset={vi.fn()}
        onUpdateProvider={onUpdate}
        onRenameProvider={onRename}
        onFetchRemote={vi.fn()}
        onManualAdd={vi.fn()}
        onRemoveProvider={vi.fn()}
        onAddModel={vi.fn()}
        onAddAllNew={vi.fn()}
        onUpdateModel={vi.fn()}
        onRemoveModel={vi.fn()}
      />,
    )

    // Header shows 'my-proxy' cleanly without forced "Custom relay / 自定义中转"
    expect(screen.queryByText('自定义中转')).not.toBeInTheDocument()

    // Rename 'my-proxy' -> 'cpa-2' via in-place Provider ID input
    const keyField = screen.getByTestId('provider-key-input-my-proxy')
    fireEvent.change(keyField, { target: { value: 'cpa-2' } })
    fireEvent.blur(keyField)
    expect(onRename).toHaveBeenCalledWith('cpa-2')
  })
})

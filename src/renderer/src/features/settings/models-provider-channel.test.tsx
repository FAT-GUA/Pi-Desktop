// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useCliDialogStore } from '@renderer/features/cli/cli-dialog-store'
import {
  PROVIDER_PRESETS,
  clonePresetConfig,
  isBuiltInSdkProviderId,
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
  })

  it('creates a clean custom channel with user-chosen ID and 0 default models, and warns on built-in collision', () => {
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

    // Typing 'openai' triggers SDK built-in collision warning & 1-click isolate button
    fireEvent.change(keyInput, { target: { value: 'openai' } })
    fireEvent.change(urlInput, { target: { value: 'https://my-relay.example/v1' } })
    const isolateBtn = screen.getByRole('button', { name: /openai-custom/i })
    expect(isolateBtn).toBeInTheDocument()

    // Clicking isolate switches ID to 'openai-custom'
    fireEvent.click(isolateBtn)
    expect((keyInput as HTMLInputElement).value).toBe('openai-custom')

    // User can also type their own exact ID like 'newapi'
    fireEvent.change(keyInput, { target: { value: 'newapi' } })
    fireEvent.click(screen.getByTestId('confirm-add-provider-btn'))

    expect(onConfirm).toHaveBeenCalledWith('newapi', {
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
    const emptyText = await screen.findByText(
      category === 'Subscription' ? 'No OAuth subscription providers found' : 'No API key providers found',
    )
    expect(emptyText.closest('.overlay-scroll-pane')).toBe(list)
    expect(emptyText.closest('[data-testid="provider-auth-empty"]')).toHaveClass(
      'min-h-[260px]',
      'items-center',
      'justify-center',
    )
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
        isBuiltInCollision={false}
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

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from '@renderer/lib/ipc-client'
import { clearAvailableModelsCacheForTests } from '@renderer/lib/available-models-cache'
import { ModelDefaultsSection, changedModelDefaults } from './model-defaults-section'
import { commitAllSettingsSlices, discardAllSettingsSlices, getDirtySettingsSlices } from './settings-dirty-registry'

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn() },
  onAppEvent: vi.fn(() => () => {}),
}))
vi.mock('@renderer/lib/composer-run-display', () => ({ refreshComposerRunDisplay: vi.fn(async () => {}) }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}))

const invoke = vi.mocked(ipcClient.invoke)
let stored: Record<string, unknown>

beforeEach(() => {
  clearAvailableModelsCacheForTests()
  stored = {
    defaultProvider: 'legacy',
    defaultModel: 'saved',
    defaultThinkingLevel: 'medium',
    modelThinkingLevels: { 'anthropic/opus': 'max' },
  }
  invoke.mockReset()
  invoke.mockImplementation(async (method: string, req?: unknown) => {
    if (method === 'pi.settings.get') return { settings: stored }
    if (method === 'pi.settings.set') {
      stored = { ...stored, ...(req as { patch: Record<string, unknown> }).patch }
      return { ok: true }
    }
    if (method === 'model.list') {
      return {
        models: [
          { provider: 'anthropic', id: 'opus', available: true },
          { provider: 'openai', id: 'gpt-6', available: true },
        ],
      }
    }
    return {}
  })
})

describe('ModelDefaultsSection', () => {
  it('lists available models, keeps an unavailable configured default visible, and shows bindings', async () => {
    render(<ModelDefaultsSection />)
    const defaultModel = await screen.findByRole('combobox', { name: 'settings:modelDefaults.defaultModel' })
    await waitFor(() =>
      expect([...defaultModel.querySelectorAll('option')].map((o) => o.getAttribute('value'))).toEqual([
        '',
        'legacy/saved',
        'anthropic/opus',
        'openai/gpt-6',
      ]),
    )
    expect(defaultModel).toHaveValue('legacy/saved')
    expect(within(defaultModel).getByRole('option', { name: /legacy\/saved · settings:modelDefaults.bindingMissing/ })).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('model.list', { scope: 'available' })
    // The bindings block starts collapsed: only its header (with the count) shows.
    const head = screen.getByRole('button', { name: /settings:modelDefaults.bindingsTitle/ })
    expect(head).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('combobox', { name: 'settings:modelDefaults.bindingLevel' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'settings:modelDefaults.pickModel' })).toBeNull()
    fireEvent.click(head)
    expect(head).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('combobox', { name: 'settings:modelDefaults.bindingLevel' })).toHaveValue('max')
  })

  it('binds a level to a model and saves only the changed keys', async () => {
    render(<ModelDefaultsSection />)
    fireEvent.click(await screen.findByRole('button', { name: /settings:modelDefaults.bindingsTitle/ }))
    const picker = await screen.findByRole('combobox', { name: 'settings:modelDefaults.pickModel' })
    await waitFor(() => expect(within(picker).getByRole('option', { name: 'gpt-6' })).toBeInTheDocument())
    fireEvent.change(picker, { target: { value: 'openai/gpt-6' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'settings:modelDefaults.pickLevel' }), { target: { value: 'xhigh' } })
    fireEvent.click(screen.getByRole('button', { name: /settings:modelDefaults.addBinding/ }))

    expect(getDirtySettingsSlices().map((slice) => slice.id)).toContain('model-defaults')
    await act(async () => {
      await commitAllSettingsSlices()
    })
    const setCall = invoke.mock.calls.find(([method]) => method === 'pi.settings.set')
    expect(setCall?.[1]).toEqual({
      patch: { modelThinkingLevels: { 'anthropic/opus': 'max', 'openai/gpt-6': 'xhigh' } },
    })
  })

  it.each([
    { settings: null },
    { settings: [] },
    { settings: 'invalid' },
    { ok: false, settings: {} },
  ])('does not edit invalid initial response %j and can retry', async (response) => {
    invoke.mockResolvedValueOnce(response)
    render(<ModelDefaultsSection />)
    const retry = await screen.findByRole('button', { name: 'common:retry' })
    expect(screen.queryByRole('combobox', { name: 'settings:modelDefaults.defaultModel' })).toBeNull()
    expect(getDirtySettingsSlices()).toHaveLength(0)
    fireEvent.click(retry)
    expect(await screen.findByRole('combobox', { name: 'settings:modelDefaults.defaultModel' })).toHaveValue('legacy/saved')
  })

  it('tracks parsed scope and clearing without blur, keeping the typed separators', async () => {
    stored.enabledModels = ['anthropic/*']
    render(<ModelDefaultsSection />)
    const scope = await screen.findByRole('textbox', { name: 'settings:modelDefaults.cycleScope' })
    scope.focus()
    fireEvent.change(scope, { target: { value: 'anthropic/*, openai/*, ' } })
    expect(scope).toHaveValue('anthropic/*, openai/*, ')
    expect(getDirtySettingsSlices()).toHaveLength(1)
    fireEvent.change(scope, { target: { value: ' anthropic/*, ' } })
    expect(getDirtySettingsSlices()).toHaveLength(0)
    fireEvent.change(scope, { target: { value: '' } })
    expect(getDirtySettingsSlices()).toHaveLength(1)
    await act(commitAllSettingsSlices)
    expect(invoke).toHaveBeenCalledWith('pi.settings.set', { patch: { enabledModels: null } })
    expect(getDirtySettingsSlices()).toHaveLength(0)
  })

  it('returns to clean when clearing a new pattern over an initially empty scope', async () => {
    stored.enabledModels = []
    render(<ModelDefaultsSection />)
    const scope = await screen.findByRole('textbox', { name: 'settings:modelDefaults.cycleScope' })
    fireEvent.change(scope, { target: { value: 'openai/*' } })
    expect(getDirtySettingsSlices()).toHaveLength(1)
    fireEvent.change(scope, { target: { value: '' } })
    expect(getDirtySettingsSlices()).toHaveLength(0)
  })

  it('keeps newer edits across a pending write and late read, discarding to the submitted pair', async () => {
    render(<ModelDefaultsSection />)
    const model = await screen.findByRole('combobox', { name: 'settings:modelDefaults.defaultModel' })
    await within(model).findByRole('option', { name: 'opus' })
    const scope = screen.getByRole('textbox', { name: 'settings:modelDefaults.cycleScope' })
    fireEvent.change(model, { target: { value: 'anthropic/opus' } })
    const submitted = { ...stored, defaultProvider: 'anthropic', defaultModel: 'opus' }
    let finishWrite!: () => void
    let finishRead!: () => void
    invoke.mockImplementationOnce(() => new Promise((resolve) => { finishWrite = () => resolve({ ok: true }) }))
    invoke.mockImplementationOnce(() => new Promise((resolve) => { finishRead = () => resolve({ settings: submitted }) }))
    const saving = commitAllSettingsSlices()
    expect(invoke).toHaveBeenCalledWith('pi.settings.set', { patch: { defaultProvider: 'anthropic', defaultModel: 'opus' } })
    fireEvent.change(model, { target: { value: 'openai/gpt-6' } })
    await act(async () => { finishWrite() })
    fireEvent.change(scope, { target: { value: 'openai/*, ' } })
    await act(async () => {
      finishRead()
      await saving
    })
    expect(model).toHaveValue('openai/gpt-6')
    expect(scope).toHaveValue('openai/*, ')
    expect(getDirtySettingsSlices()).toHaveLength(1)
    await act(discardAllSettingsSlices)
    expect(model).toHaveValue('anthropic/opus')
    expect(scope).toHaveValue('')
    expect(getDirtySettingsSlices()).toHaveLength(0)
  })

  it('keeps a failed draft, then confirms it despite an unavailable readback', async () => {
    render(<ModelDefaultsSection />)
    const level = await screen.findByRole('combobox', { name: 'settings:modelDefaults.defaultThinking' })
    fireEvent.change(level, { target: { value: 'high' } })
    invoke.mockResolvedValueOnce({ ok: false, error: 'write failed' })
    await expect(commitAllSettingsSlices()).rejects.toThrow('write failed')
    expect(level).toHaveValue('high')
    expect(getDirtySettingsSlices()).toHaveLength(1)
    invoke.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error('read failed'))
    await act(commitAllSettingsSlices)
    expect(level).toHaveValue('high')
    expect(getDirtySettingsSlices()).toHaveLength(0)
    fireEvent.change(level, { target: { value: 'low' } })
    await act(discardAllSettingsSlices)
    expect(level).toHaveValue('high')
  })

  it('clears the cycling scope with null (IPC drops undefined)', () => {
    const base = { modelThinkingLevels: {}, enabledModels: ['anthropic/*'] }
    expect(changedModelDefaults({ ...base, enabledModels: undefined }, base)).toEqual({ enabledModels: null })
  })
})

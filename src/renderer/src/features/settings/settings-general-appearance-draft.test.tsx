import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readShortcutBindings } from '@renderer/lib/shortcut-bindings'
import { useUIStore } from '@renderer/stores/ui-store'
import { SettingsDraftProvider } from './settings-draft-context'
import { GeneralSettings } from './settings-general-appearance'
import { SettingsSaveBar } from './settings-save-bar'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  platform: 'Linux',
  translation: {
    t: (key: string) => key,
    i18n: {
      language: 'en',
      changeLanguage(language: string) { this.language = language },
    },
  },
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => mocks.translation,
  initReactI18next: { type: '3rdParty', init: () => {} },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), message: vi.fn(), error: vi.fn() } }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke } }))
vi.mock('@renderer/lib/platform', () => ({
  get isLinux() { return mocks.platform === 'Linux' },
  get isWindows() { return mocks.platform === 'Windows' },
  get isMac() { return mocks.platform === 'Mac' },
}))
vi.mock('./pi-settings-panel', () => ({ PiSettingsPanel: () => null }))
vi.mock('./runtime-settings-panel', () => ({ RuntimeSettingsPanel: () => null }))
vi.mock('./appearance-settings', () => ({ AppearanceSettings: () => null }))

function page(general = true) {
  return (
    <SettingsDraftProvider>
      {general ? <GeneralSettings /> : <div>Other panel</div>}
      <SettingsSaveBar />
    </SettingsDraftProvider>
  )
}

function toggle(name: string) {
  return within(screen.getByRole('group', { name: `settings:general.${name}` })).getByRole('switch')
}

function expectDirty(dirty: boolean) {
  for (const key of ['save', 'discard']) {
    const button = screen.getByText(`common:${key}`)
    if (dirty) expect(button).toBeEnabled()
    else expect(button).toBeDisabled()
  }
}

function storedDrawer() {
  return JSON.parse(localStorage.getItem('pi-desktop-ui')!).state.sidebarActiveSessionsDrawer
}

beforeEach(() => {
  mocks.platform = 'Linux'
  mocks.translation.i18n.language = 'en'
  mocks.invoke.mockReset().mockImplementation(async (method: string) => {
    if (method === 'settings.get') return { settings: {} }
    if (method === 'pi.settings.get') return { settings: { cacheWarming: 'idle' } }
    return { ok: true }
  })
  useUIStore.setState({ sidebarActiveSessionsDrawer: true, sidebarActiveSessionsOpen: false })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useUIStore.setState(useUIStore.getInitialState(), true)
  localStorage.clear()
  document.documentElement.classList.remove('dark')
})

describe('GeneralSettings with the global settings draft', () => {
  it.each([
    ['Linux', {}, false, true],
    ['Windows', {}, false, true],
    ['Mac', {}, false, false],
    ['Mac', { closeToTray: true }, false, true],
    ['Linux', { autoOpenLastProject: true, closeToTray: false }, true, false],
    ['Linux', { autoOpenLastProject: false, closeToTray: true }, false, true],
  ] as const)('loads startup options on %s from %j', async (platform, settings, open, tray) => {
    mocks.platform = platform
    mocks.invoke.mockResolvedValue({ settings })
    render(page())
    const minimize = await screen.findByText('settings:general.minimizeToTray')
    expect(minimize).toHaveAttribute('aria-pressed', String(tray))
    if (platform === 'Mac') expect(minimize).toBeDisabled()
    expect(toggle('openLastProject')).toHaveAttribute('aria-checked', String(open))
    expectDirty(false)
  })

  it('saves the prevent-sleep-while-running setting', async () => {
    render(page())
    const row = await screen.findByText('settings:general.preventSleepWhileRunning')
    expect(row).toBeInTheDocument()
    const sw = toggle('preventSleepWhileRunning')
    expect(sw).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(sw)
    expect(sw).toHaveAttribute('aria-checked', 'false')
    expectDirty(true)
    fireEvent.click(screen.getByText('common:save'))
    await waitFor(() => expectDirty(false))
    expect(mocks.invoke).toHaveBeenCalledWith('settings.set', { key: 'sleepBlockWhileRunning', value: false })
  })

  it('previews language edits by keyboard and restores the last saved language on discard', async () => {
    const user = userEvent.setup()
    render(page())
    const english = await screen.findByRole('button', { name: 'settings:general.langEn', pressed: true })
    const russian = screen.getByRole('button', { name: 'settings:general.langRu', pressed: false })
    english.focus()
    await user.tab()
    expect(russian).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(russian).toHaveAttribute('aria-pressed', 'true')
    expect(mocks.translation.i18n.language).toBe('ru')
    expectDirty(true)
    fireEvent.click(english)
    expectDirty(false)
    expect(mocks.translation.i18n.language).toBe('en')
    fireEvent.click(screen.getByText('settings:general.langZh'))
    fireEvent.click(screen.getByText('common:discard'))
    await waitFor(() => expectDirty(false))
    expect(mocks.translation.i18n.language).toBe('en')
    expect(english).toHaveAttribute('aria-pressed', 'true')
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.anything())

    fireEvent.click(screen.getByText('settings:general.langJa'))
    fireEvent.click(screen.getByText('common:save'))
    await waitFor(() => expectDirty(false))
    expect(mocks.invoke).toHaveBeenCalledWith('settings.set', { key: 'language', value: 'ja' })
    fireEvent.click(english)
    fireEvent.click(screen.getByText('common:discard'))
    await waitFor(() => expectDirty(false))
    expect(mocks.translation.i18n.language).toBe('ja')
    expect(screen.getByText('settings:general.langJa')).toHaveAttribute('aria-pressed', 'true')
  })

  it('reverts close and notification choices to baseline and only persists submitted values', async () => {
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    render(page())
    await screen.findByText('settings:general.minimizeToTray')
    const choose = (name: string) => {
      const button = screen.getByText(`settings:general.${name}`)
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-pressed', 'true')
    }
    for (const [next, original] of [
      ['closeApplication', 'minimizeToTray'],
      ['alertPreview.fixed', 'alertPreview.response'],
      ['alertDelivery.auto', 'alertDelivery.system'],
      ['alertDnd.3m', 'alertDnd.off'],
    ]) {
      choose(next)
      expectDirty(true)
      choose(original)
      expectDirty(false)
    }
    choose('closeApplication')
    choose('alertPreview.fixed')
    choose('alertDelivery.custom')
    choose('alertDnd.1h')
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.anything())
    fireEvent.click(screen.getByText('common:save'))
    await waitFor(() => expectDirty(false))
    for (const [key, value] of Object.entries({
      closeToTray: false,
      completionNotificationPreview: 'fixed',
      completionNotificationDelivery: 'custom',
      completionNotificationDndUntil: now + 60 * 60_000,
    })) {
      expect(mocks.invoke).toHaveBeenCalledWith('settings.set', { key, value })
    }
  })

  it('marks DND presets only within five seconds of their duration, not as off while counting down', async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const view = render(page())
    const preset = await screen.findByText('settings:general.alertDnd.30m')
    fireEvent.click(preset)
    clock.mockReturnValue(now + 4_999)
    view.rerender(page())
    expect(preset).toHaveAttribute('aria-pressed', 'true')
    clock.mockReturnValue(now + 5_000)
    view.rerender(page())
    expect(preset).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText('settings:general.alertDnd.off')).toHaveAttribute('aria-pressed', 'false')
  })

  it('retries a failed settings read without previewing defaults or writing other settings on drawer save', async () => {
    document.documentElement.classList.add('dark')
    mocks.invoke.mockRejectedValueOnce(new Error('settings unavailable'))
    render(page())
    const retry = await screen.findByRole('button', { name: 'common:retry' })
    expect(document.documentElement).toHaveClass('dark')
    expect(screen.queryByText('common:save')).toBeNull()
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.anything())

    mocks.invoke.mockResolvedValueOnce({ settings: { theme: 'dark', autoOpenLastProject: true, closeToTray: false } })
    fireEvent.click(retry)
    await screen.findByText('settings:general.activeSessionsDrawer')
    expect(toggle('openLastProject')).toBeChecked()
    expect(screen.getByText('settings:general.minimizeToTray')).toHaveAttribute('aria-pressed', 'false')
    mocks.invoke.mockClear()
    fireEvent.click(toggle('activeSessionsDrawer'))
    fireEvent.click(screen.getByText('common:save'))
    await waitFor(() => expectDirty(false))
    expect(storedDrawer()).toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(document.documentElement).toHaveClass('dark')
  })

  it.each([true, false])('drafts the persisted drawer value %s across panel switches until discard or save', async (initial) => {
    useUIStore.setState({ sidebarActiveSessionsDrawer: initial })
    const view = render(page())
    await screen.findByText('settings:general.activeSessionsDrawer')
    const drawer = () => toggle('activeSessionsDrawer')
    expect(drawer()).toHaveAttribute('aria-checked', String(initial))
    expectDirty(false)
    fireEvent.click(drawer())
    expectDirty(true)
    expect(storedDrawer()).toBe(initial)
    fireEvent.click(drawer())
    expectDirty(false)
    fireEvent.click(drawer())
    view.rerender(page(false))
    expectDirty(true)
    view.rerender(page())
    expect(drawer()).toHaveAttribute('aria-checked', String(!initial))
    fireEvent.click(screen.getByText('common:discard'))
    await waitFor(() => expectDirty(false))
    expect(drawer()).toHaveAttribute('aria-checked', String(initial))
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.anything())
    mocks.invoke.mockClear()
    fireEvent.click(drawer())
    fireEvent.click(screen.getByText('common:save'))
    await waitFor(() => expectDirty(false))
    expect(storedDrawer()).toBe(!initial)
    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(useUIStore.getState().sidebarActiveSessionsOpen).toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.objectContaining({ key: 'sidebarActiveSessionsDrawer' }))
    expect(mocks.invoke).not.toHaveBeenCalledWith('pi.settings.set', expect.anything())
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.objectContaining({ key: 'recentProjectsFixedOrder' }))
  })

  it('persists only the submitted drawer value and keeps an edit during save dirty', async () => {
    render(page())
    await screen.findByText('settings:general.activeSessionsDrawer')
    const drawer = toggle('activeSessionsDrawer')
    fireEvent.click(drawer)
    fireEvent.click(screen.getByText('settings:pi.cacheWarmingOff'))
    let finish!: () => void
    mocks.invoke.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    fireEvent.click(screen.getByText('common:save'))
    expect(mocks.invoke).toHaveBeenLastCalledWith('pi.settings.set', { patch: { cacheWarming: 'off' } })
    expect(screen.getByText('common:saving')).toBeDisabled()
    expect(storedDrawer()).toBe(true)
    fireEvent.click(drawer)
    await act(async () => finish())
    expectDirty(true)
    expect(storedDrawer()).toBe(false)
    expect(drawer).toBeChecked()
    fireEvent.click(screen.getByText('common:discard'))
    await waitFor(() => expectDirty(false))
    expect(drawer).not.toBeChecked()
  })

  it('does not apply the drawer or clear edits when the cache warming write fails, and allows retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(page())
    await screen.findByText('settings:general.activeSessionsDrawer')
    fireEvent.click(toggle('activeSessionsDrawer'))
    fireEvent.click(screen.getByText('settings:pi.cacheWarmingOff'))
    mocks.invoke.mockImplementation(async (method: string) => method === 'pi.settings.set' ? { ok: false } : { ok: true })
    fireEvent.click(screen.getByText('common:save'))
    await waitFor(() => expectDirty(true))
    expect(storedDrawer()).toBe(true)
    expect(toggle('activeSessionsDrawer')).not.toBeChecked()
    expect(screen.getByText('settings:pi.cacheWarmingOff')).toHaveAttribute('aria-pressed', 'true')
    mocks.invoke.mockResolvedValue({ ok: true })
    fireEvent.click(screen.getByText('common:save'))
    await waitFor(() => expectDirty(false))
    expect(storedDrawer()).toBe(false)
  })

  it('tracks each fixed-order, cache and shortcut edit independently, including edits back to baseline', async () => {
    render(page())
    await screen.findByText('settings:general.fixedOrder')
    fireEvent.click(toggle('fixedOrder'))
    expectDirty(true)
    fireEvent.click(toggle('fixedOrder'))
    expectDirty(false)
    fireEvent.click(screen.getByText('settings:pi.cacheWarmingOff'))
    expectDirty(true)
    fireEvent.click(screen.getByText('settings:pi.cacheWarmingIdle'))
    expectDirty(false)
    const shortcut = screen.getByRole('button', { name: 'common:shortcuts.commandPalette' })
    for (const key of ['j', 'k']) {
      fireEvent.click(shortcut)
      fireEvent.keyDown(shortcut, { key, ctrlKey: true })
      expectDirty(key !== 'k')
    }
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.anything())
    expect(mocks.invoke).not.toHaveBeenCalledWith('pi.settings.set', expect.anything())
  })

  it('stages fixed order, warming and shortcuts, then writes them only on save from another panel', async () => {
    const view = render(page())
    await screen.findByText('settings:general.fixedOrder')
    const edit = () => {
      fireEvent.click(toggle('fixedOrder'))
      fireEvent.click(screen.getByText('settings:pi.cacheWarmingOff'))
      const shortcut = screen.getByRole('button', { name: 'common:shortcuts.commandPalette' })
      fireEvent.click(shortcut)
      fireEvent.keyDown(shortcut, { key: 'j', ctrlKey: true })
    }
    edit()
    view.rerender(page(false))
    expectDirty(true)
    view.rerender(page())
    expect(toggle('fixedOrder')).toBeChecked()
    expect(screen.getByText('settings:pi.cacheWarmingOff')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Ctrl+J')).toBeInTheDocument()
    fireEvent.click(screen.getByText('common:discard'))
    await waitFor(() => expectDirty(false))
    expect(toggle('fixedOrder')).not.toBeChecked()
    expect(screen.getByText('settings:pi.cacheWarmingIdle')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Ctrl+K')).toBeInTheDocument()
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.anything())
    expect(mocks.invoke).not.toHaveBeenCalledWith('pi.settings.set', expect.anything())
    edit()
    expect(readShortcutBindings().commandPalette.key).toBe('k')
    view.rerender(page(false))
    fireEvent.click(screen.getByText('common:save'))
    await waitFor(() => expectDirty(false))
    expect(mocks.invoke).toHaveBeenCalledWith('settings.set', { key: 'recentProjectsFixedOrder', value: true })
    expect(mocks.invoke).toHaveBeenCalledWith('pi.settings.set', { patch: { cacheWarming: 'off' } })
    expect(readShortcutBindings().commandPalette.key).toBe('j')
  })
})

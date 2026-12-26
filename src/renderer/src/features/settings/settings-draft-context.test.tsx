import { StrictMode, type ReactNode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { refreshAfterArchivePolicySave } from '@renderer/lib/session-archive'
import { getDirtySettingsSlices, registerSettingsDirtySlice } from './settings-dirty-registry'
import { SettingsDraftProvider, takeLastSettingsSaveError, useSettingsDraft } from './settings-draft-context'
import type { ThemeChoice } from './settings-draft'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  translation: { t: (key: string) => key, i18n: { language: 'en' } },
}))

vi.mock('react-i18next', () => ({ useTranslation: () => mocks.translation }))
vi.mock('@renderer/lib/session-archive', () => ({ refreshAfterArchivePolicySave: vi.fn() }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke } }))
vi.mock('@renderer/lib/right-panel-runtime', () => ({ invalidateRightPanelCatalog: vi.fn() }))
vi.mock('@renderer/components/icons', () => ({ applyIconTheme: vi.fn() }))
vi.mock('@renderer/lib/theme/background-layer', () => ({ applyBackground: vi.fn() }))
vi.mock('@renderer/lib/theme/inject-theme', () => ({ applyCustomTheme: vi.fn() }))
vi.mock('@renderer/lib/theme/inject-custom-css', () => ({ injectCustomCssOverride: vi.fn() }))
vi.mock('@renderer/lib/theme/apply-ui-customization', () => ({ applyUiCustomizationToDocument: vi.fn() }))
vi.mock('@renderer/stores/ui-store', () => ({
  useUIStore: {
    getState: () => ({
      sidebarActiveSessionsDrawer: true,
      setTheme: vi.fn(),
      setTimelineMaxAutoExpandedTools: vi.fn(),
      setTimelineVisibleTurns: vi.fn(),
      applyRightPanelRuntime: vi.fn(),
    }),
  },
}))

function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function setup(settings: Record<string, unknown> = {}) {
  vi.mocked(refreshAfterArchivePolicySave).mockClear()
  mocks.invoke.mockClear()
  const firstWrite = deferred()
  const writes: ThemeChoice[] = []
  let savedTheme: ThemeChoice = 'light'
  mocks.invoke.mockImplementation(async (method: string, params?: { key: string; value: ThemeChoice }) => {
    if (method === 'settings.get') return { settings: { theme: savedTheme, ...settings } }
    if (method === 'rightPanels.catalog') return { catalog: [] }
    if (method === 'settings.set' && params?.key === 'theme') {
      writes.push(params.value)
      if (writes.length === 1) await firstWrite.promise
      savedTheme = params.value
    }
  })
  const { result, unmount } = renderHook(useSettingsDraft, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <StrictMode><SettingsDraftProvider>{children}</SettingsDraftProvider></StrictMode>
    ),
  })
  await act(async () => {})
  expect(result.current.draft.theme).toBe('light')
  return { result, unmount, firstWrite, writes }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.documentElement.classList.remove('dark')
  document.documentElement.removeAttribute('data-user-msg-style')
})

describe('SettingsDraftProvider save', () => {
  it('commits both archive options as a single policy after ordinary settings and only when changed', async () => {
    const { result, firstWrite } = await setup({ sessionAutoArchiveDays: 30, closeToTray: false })
    expect(result.current.draft.sessionAutoArchiveDays).toBe(30)
    await act(async () => {
      result.current.setCloseToTray(true)
      result.current.setSessionAutoArchiveDays(7)
      result.current.setSessionAutoArchivePinned(true)
    })
    await act(async () => {
      firstWrite.resolve()
      expect(await result.current.save()).toBe(true)
    })
    expect(mocks.invoke).toHaveBeenCalledWith('settings.set', { key: 'closeToTray', value: true })
    expect(mocks.invoke).toHaveBeenLastCalledWith('settings.set', {
      key: 'sessionAutoArchivePolicy', value: { days: 7, includePinned: true },
    })
    expect(result.current.dirty).toBe(false)
    await act(async () => {
      result.current.setTheme('dark')
      expect(await result.current.save()).toBe(true)
    })
    expect(mocks.invoke.mock.calls.filter(([method, params]) =>
      method === 'settings.set' && params.key.startsWith('sessionAutoArchive'),
    )).toHaveLength(1)
    expect(refreshAfterArchivePolicySave).toHaveBeenCalledTimes(1)
  })

  it('tracks archive days alone, restores on discard and does not submit a policy after a failed write', async () => {
    const { result, firstWrite } = await setup({ sessionAutoArchiveDays: 9, sessionAutoArchivePinned: true })
    expect(result.current.draft.sessionAutoArchiveDays).toBe(0)
    await act(async () => result.current.setSessionAutoArchiveDays(14))
    expect(result.current.dirty).toBe(true)
    await act(async () => result.current.discard())
    expect(result.current.draft.sessionAutoArchiveDays).toBe(0)
    expect(result.current.dirty).toBe(false)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('write failed')
    await act(async () => {
      result.current.setTheme('dark')
      result.current.setSessionAutoArchiveDays(7)
      firstWrite.reject(failure)
      expect(await result.current.save()).toBe(false)
    })
    expect(takeLastSettingsSaveError()).toBe(failure)
    expect(result.current.dirty).toBe(true)
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.objectContaining({ key: 'sessionAutoArchivePolicy' }))
    expect(refreshAfterArchivePolicySave).not.toHaveBeenCalled()
    await act(async () => { expect(await result.current.save()).toBe(true) })
    expect(mocks.invoke).toHaveBeenLastCalledWith('settings.set', {
      key: 'sessionAutoArchivePolicy', value: { days: 7, includePinned: true },
    })
  })

  it('does not refresh or advance the baseline after a refused policy write', async () => {
    const { result } = await setup({ sessionAutoArchiveDays: 14 })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.invoke.mockImplementation(async (_method: string, params?: { key?: string }) =>
      params?.key === 'sessionAutoArchivePolicy' ? { ok: false, error: 'policy refused' } : { ok: true },
    )
    await act(async () => {
      result.current.setSessionAutoArchivePinned(true)
      expect(await result.current.save()).toBe(false)
    })
    expect(takeLastSettingsSaveError()).toEqual(new Error('policy refused'))
    expect(refreshAfterArchivePolicySave).not.toHaveBeenCalled()
    expect(result.current.dirty).toBe(true)
    expect(result.current.draft.sessionAutoArchivePinned).toBe(true)
    await act(async () => result.current.setSessionAutoArchivePinned(false))
    expect(result.current.dirty).toBe(false)
  })

  it('tracks a successful prefix across a refused policy, edits during save and reverting saved values on retry', async () => {
    const { result } = await setup({ closeToTray: false, sessionAutoArchiveDays: 30 })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const policy = deferred()
    mocks.invoke.mockClear().mockImplementation(async (_method: string, params: { key?: string }) => {
      if (params.key === 'sessionAutoArchivePolicy') {
        await policy.promise
        return { ok: false, error: 'policy refused' }
      }
      return { ok: true }
    })
    let saving!: Promise<boolean>
    await act(async () => {
      result.current.setCloseToTray(true)
      result.current.setCacheWarming('off')
      result.current.setRecentProjectsFixedOrder(true)
      result.current.setSessionAutoArchiveDays(7)
      saving = result.current.save()
    })
    const policyWrite = ['settings.set', { key: 'sessionAutoArchivePolicy', value: { days: 7, includePinned: false } }]
    expect(mocks.invoke.mock.calls).toEqual([
      ['settings.set', { key: 'closeToTray', value: true }],
      ['pi.settings.set', { patch: { cacheWarming: 'off' } }],
      ['settings.set', { key: 'recentProjectsFixedOrder', value: true }],
      policyWrite,
    ])
    await act(async () => {
      result.current.setCacheWarming('streaming')
      result.current.setTheme('dark')
      policy.resolve()
      expect(await saving).toBe(false)
    })
    expect(takeLastSettingsSaveError()).toEqual(new Error('policy refused'))
    expect(refreshAfterArchivePolicySave).not.toHaveBeenCalled()
    expect(result.current.draft).toMatchObject({
      closeToTray: true, cacheWarming: 'streaming', recentProjectsFixedOrder: true, sessionAutoArchiveDays: 7, theme: 'dark',
    })
    expect(result.current.dirty).toBe(true)
    expect(document.documentElement).toHaveClass('dark')
    mocks.invoke.mockClear().mockResolvedValue({ ok: true })
    await act(async () => {
      result.current.setRecentProjectsFixedOrder(false)
      expect(await result.current.save()).toBe(true)
    })
    expect(mocks.invoke.mock.calls).toEqual([
      ['settings.set', { key: 'theme', value: 'dark' }],
      ['pi.settings.set', { patch: { cacheWarming: 'streaming' } }],
      ['settings.set', { key: 'recentProjectsFixedOrder', value: false }],
      policyWrite,
    ])
    expect(refreshAfterArchivePolicySave).toHaveBeenCalledTimes(1)
    expect(result.current.dirty).toBe(false)
  })

  it('retries only the refused policy without repeating a layout save, warming write or fixed-order notification', async () => {
    const { result } = await setup()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    const policyWrite = ['settings.set', { key: 'sessionAutoArchivePolicy', value: { days: 14, includePinned: false } }]
    mocks.invoke.mockClear().mockImplementation(async (_method: string, params: { key?: string }) => ({
      ok: params.key !== 'sessionAutoArchivePolicy',
    }))
    await act(async () => {
      result.current.setUiCustomization({ ...result.current.draft.uiCustomization })
      result.current.setRightPanelPref('run', true)
      result.current.setCacheWarming('idle')
      result.current.setRecentProjectsFixedOrder(true)
      result.current.setSessionAutoArchiveDays(14)
      expect(await result.current.save()).toBe(false)
    })
    expect(takeLastSettingsSaveError()).toEqual(new Error('SAVE_FAILED'))
    expect(result.current.dirty).toBe(true)
    mocks.invoke.mockResolvedValue({ ok: true })
    await act(async () => { expect(await result.current.save()).toBe(true) })
    expect(mocks.invoke.mock.calls).toEqual([
      ['rightPanels.saveLayout', { prefs: { run: true }, order: [] }],
      ['pi.settings.set', { patch: { cacheWarming: 'idle' } }],
      ['settings.set', { key: 'recentProjectsFixedOrder', value: true }],
      policyWrite,
      policyWrite,
    ])
    expect(dispatch.mock.calls.filter(([e]) => e.type === 'pi-desktop:settings-changed')).toHaveLength(1)
    expect(refreshAfterArchivePolicySave).toHaveBeenCalledTimes(1)
    expect(result.current.dirty).toBe(false)
  })

  it('discards to the acknowledged values when a later ordinary setting fails', async () => {
    const { result } = await setup({ closeToTray: false })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.invoke.mockClear().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false })
    await act(async () => {
      result.current.setTheme('dark')
      result.current.setCloseToTray(true)
      expect(await result.current.save()).toBe(false)
    })
    expect(takeLastSettingsSaveError()).toEqual(new Error('SAVE_FAILED'))
    expect(result.current.dirty).toBe(true)
    await act(async () => result.current.setTheme('light'))
    await act(async () => result.current.discard())
    expect(mocks.invoke.mock.calls).toEqual([
      ['settings.set', { key: 'theme', value: 'dark' }],
      ['settings.set', { key: 'closeToTray', value: true }],
    ])
    expect(result.current.draft).toMatchObject({ theme: 'dark', closeToTray: false })
    expect(document.documentElement).toHaveClass('dark')
    expect(result.current.dirty).toBe(false)
  })

  it('restores immediately and keeps edits made while another slice is discarding', async () => {
    const earlier = deferred()
    const unregister = registerSettingsDirtySlice({
      id: 'earlier', isDirty: () => false, commit: async () => {}, discard: () => earlier.promise,
    })
    try {
      const { result } = await setup({ closeToTray: false })
      mocks.invoke.mockClear()
      let discarding!: Promise<void>
      await act(async () => {
        result.current.setCloseToTray(true)
        discarding = result.current.discard()
        result.current.setTheme('dark')
      })
      expect(result.current.draft.closeToTray).toBe(false)
      await act(async () => {
        earlier.resolve()
        await discarding
      })
      expect(result.current.draft.theme).toBe('dark')
      expect(document.documentElement).toHaveClass('dark')
      expect(result.current.dirty).toBe(true)
      expect(getDirtySettingsSlices().map((slice) => slice.id)).toEqual(['app'])
      expect(mocks.invoke).not.toHaveBeenCalled()
    } finally {
      await act(async () => unregister())
    }
  })

  it.each(['system', 'light'] as const)('keeps a concurrent edit to %s dirty until discard restores the submitted theme', async (theme) => {
    const { result, firstWrite, writes } = await setup()
    await act(async () => result.current.setTheme('dark'))
    let saving!: Promise<boolean>
    await act(async () => { saving = result.current.save() })
    expect(writes).toEqual(['dark'])
    expect(result.current.saving).toBe(true)
    await act(async () => result.current.setTheme(theme))
    await act(async () => {
      firstWrite.resolve()
      expect(await saving).toBe(true)
    })
    expect(result.current.saving).toBe(false)
    expect(result.current.draft.theme).toBe(theme)
    expect(result.current.dirty).toBe(true)
    expect(result.current.dirtySliceLabels).toEqual(['settings:general.appAndRightPanels'])
    expect(getDirtySettingsSlices().map((slice) => slice.id)).toEqual(['app'])
    expect(document.documentElement.classList.contains('dark')).toBe(false)

    await act(async () => result.current.discard())
    expect(result.current.draft.theme).toBe('dark')
    expect(result.current.dirty).toBe(false)
    expect(getDirtySettingsSlices()).toEqual([])
    expect(writes).toEqual(['dark'])
  })

  it('keeps the committed theme globally when the provider unmounts before save completes', async () => {
    const { result, unmount, firstWrite, writes } = await setup()
    await act(async () => result.current.setTheme('dark'))
    let saving!: Promise<boolean>
    await act(async () => { saving = result.current.save() })
    expect(writes).toEqual(['dark'])
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    await act(async () => result.current.setTheme('system'))
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    unmount()
    await act(async () => {
      firstWrite.resolve()
      expect(await saving).toBe(true)
    })
    expect(writes).toEqual(['dark'])
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('coalesces same-tick saves, preserves edits batched with completion, and allows saving again', async () => {
    const { result, firstWrite, writes } = await setup()
    await act(async () => result.current.setTheme('dark'))
    await act(async () => {
      const first = result.current.save()
      const second = result.current.save()
      result.current.setTheme('system')
      firstWrite.resolve()
      expect(await Promise.all([first, second])).toEqual([true, true])
    })
    expect(writes).toEqual(['dark'])
    expect(result.current.draft.theme).toBe('system')
    expect(result.current.dirty).toBe(true)
    await act(async () => { expect(await result.current.save()).toBe(true) })
    expect(writes).toEqual(['dark', 'system'])
    expect(result.current.dirty).toBe(false)
  })

  it('keeps the previous baseline and latest edit after a failed save and permits retry', async () => {
    const { result, firstWrite, writes } = await setup()
    const error = new Error('write failed')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => result.current.setTheme('dark'))
    let saving!: Promise<boolean>
    await act(async () => { saving = result.current.save() })
    await act(async () => result.current.setTheme('system'))
    await act(async () => {
      firstWrite.reject(error)
      expect(await saving).toBe(false)
    })
    expect(takeLastSettingsSaveError()).toBe(error)
    expect(result.current.saving).toBe(false)
    expect(result.current.draft.theme).toBe('system')
    expect(result.current.dirty).toBe(true)
    await act(async () => result.current.setTheme('light'))
    expect(result.current.dirty).toBe(false)
    await act(async () => {
      result.current.setTheme('system')
      expect(await result.current.save()).toBe(true)
    })
    expect(writes).toEqual(['dark', 'system'])
    expect(result.current.dirty).toBe(false)
  })

  it('treats editing back to the submitted value as clean after success', async () => {
    const { result, firstWrite, writes } = await setup()
    await act(async () => result.current.setTheme('dark'))
    let saving!: Promise<boolean>
    await act(async () => { saving = result.current.save() })
    await act(async () => result.current.setTheme('system'))
    await act(async () => result.current.setTheme('dark'))
    await act(async () => {
      firstWrite.resolve()
      expect(await saving).toBe(true)
    })
    expect(result.current.dirty).toBe(false)
    expect(result.current.dirtySliceLabels).toEqual([])
    expect(getDirtySettingsSlices()).toEqual([])
    expect(writes).toEqual(['dark'])
  })

  it.each([
    { submitted: 'dark', edited: 'light', expectedWrites: ['dark'] },
    { submitted: 'light', edited: 'system', expectedWrites: [] },
  ] as const)('preserves the submitted app theme $submitted while another slice commits first', async ({ submitted, edited, expectedWrites }) => {
    const earlier = deferred()
    let dirty = true
    const unregister = registerSettingsDirtySlice({
      id: 'earlier',
      isDirty: () => dirty,
      commit: async () => {
        await earlier.promise
        dirty = false
      },
      discard: () => {},
    })
    try {
      const { result, firstWrite, writes } = await setup()
      await act(async () => result.current.setTheme(submitted))
      let saving!: Promise<boolean>
      await act(async () => { saving = result.current.save() })
      expect(writes).toEqual([])
      await act(async () => result.current.setTheme(edited))
      await act(async () => {
        earlier.resolve()
        firstWrite.resolve()
        expect(await saving).toBe(true)
      })
      expect(writes).toEqual(expectedWrites)
      expect(result.current.draft.theme).toBe(edited)
      expect(result.current.dirty).toBe(true)
    } finally {
      await act(async () => unregister())
    }
  })
})

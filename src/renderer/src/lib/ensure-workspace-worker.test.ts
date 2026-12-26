import { beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke } }))
vi.mock('@renderer/lib/composer-run-display', () => ({ refreshComposerRunDisplay: vi.fn() }))
vi.mock('@renderer/lib/extension-ui-channel', () => ({ clearExtensionDialogDedupe: vi.fn() }))

async function loadBoot() {
  const { ensureWorkspaceWorkerOnBoot: boot } = await import('./ensure-workspace-worker')
  const { useUIStore: store } = await import('@renderer/stores/ui-store')
  return { boot, store }
}

describe('ensureWorkspaceWorkerOnBoot', () => {
  beforeEach(() => {
    vi.resetModules()
    invoke.mockReset().mockResolvedValue({})
    localStorage.clear()
  })

  it.each([false, undefined, 'true'])('starts a new chat without probing the previous project for %s', async (enabled) => {
    const { boot, store } = await loadBoot()
    invoke.mockResolvedValueOnce({ settings: { autoOpenLastProject: enabled } })
    await boot()
    expect(store.getState()).toMatchObject({ currentWorkspace: null, ephemeralSandboxDraft: true })
    expect(invoke).toHaveBeenCalledWith('settings.get', { key: 'autoOpenLastProject' })
    expect(invoke).not.toHaveBeenCalledWith('settings.get', expect.objectContaining({ key: 'currentProject' }))
    expect(invoke).toHaveBeenCalledWith('settings.set', { key: 'currentProject', value: null })
  })

  it('restores only the last project home once, without opening history or starting a worker', async () => {
    const { boot, store } = await loadBoot()
    invoke.mockResolvedValueOnce({ settings: { autoOpenLastProject: true } })
      .mockResolvedValueOnce({ settings: { currentProject: '/repo' } })
    await Promise.all([boot(), boot()])
    expect(store.getState()).toMatchObject({ currentWorkspace: '/repo', ephemeralSandboxDraft: false, currentSessionId: null })
    expect(invoke.mock.calls).toEqual([
      ['settings.get', { key: 'autoOpenLastProject' }],
      ['settings.get', { key: 'currentProject', refresh: true }],
    ])
  })

  it('keeps an explicit workspace ahead of the startup preference', async () => {
    const { boot, store } = await loadBoot()
    store.getState().setWorkspace('/chosen')
    await boot()
    expect(store.getState().currentWorkspace).toBe('/chosen')
    expect(invoke.mock.calls).toEqual([['settings.set', { key: 'currentProject', value: '/chosen' }]])
  })

  it.each([null, '/app/sandbox-workspaces/temp', '   '])('falls back to a draft when the project is unavailable: %s', async (path) => {
    const { boot, store } = await loadBoot()
    invoke.mockResolvedValueOnce({ settings: { autoOpenLastProject: true } })
      .mockResolvedValueOnce({ settings: { currentProject: path } })
    await boot()
    expect(store.getState()).toMatchObject({ currentWorkspace: null, ephemeralSandboxDraft: true })
    expect(invoke).toHaveBeenCalledWith('session.setEphemeralDraft', { active: true })
  })

  it('keeps a usable new chat if the startup read fails', async () => {
    const { boot, store } = await loadBoot()
    invoke.mockRejectedValueOnce(new Error('unavailable'))
    await boot()
    expect(store.getState().ephemeralSandboxDraft).toBe(true)
  })

  it.each(['workspace', 'new chat', 'session', 'navigation'])('does not replace a later %s or write a stale selection', async (action) => {
    const { boot, store } = await loadBoot()
    const { enterBlankSession } = await import('./blank-session-transition')
    const { beginSessionNavigation } = await import('./session-navigation')
    let finishRead!: (result: unknown) => void
    const delayed = new Promise((resolve) => { finishRead = resolve })
    invoke.mockResolvedValueOnce({ settings: { autoOpenLastProject: true } }).mockReturnValueOnce(delayed)
    const pending = boot()
    await Promise.resolve()
    expect(invoke).toHaveBeenCalledWith('settings.get', { key: 'currentProject', refresh: true })
    if (action === 'workspace') store.getState().setWorkspace('/chosen')
    else if (action === 'new chat') enterBlankSession('ephemeral-sandbox')
    else if (action === 'session') store.getState().setCurrentSession('selected')
    else beginSessionNavigation()
    const selected = store.getState()
    invoke.mockClear()
    finishRead({ settings: { currentProject: action === 'workspace' ? null : '/old' } })
    await pending
    expect(store.getState()).toBe(selected)
    expect(invoke).not.toHaveBeenCalled()
  })
})

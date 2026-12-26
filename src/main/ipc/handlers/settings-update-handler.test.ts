import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (request: Record<string, unknown>) => Promise<unknown>>(),
  checkGitHubReleaseUpdate: vi.fn(),
  scanAutoArchive: vi.fn(),
  setSessionAutoArchivePolicy: vi.fn((days: number, includePinned: boolean) => {
    mocks.config.set('sessionAutoArchiveDays', days)
    mocks.config.set('sessionAutoArchivePinned', includePinned)
  }),
  config: new Map<string, unknown>(),
  openExternal: vi.fn(),
}))

vi.mock('../registry', () => ({
  registerHandler: (channel: string, handler: (request: Record<string, unknown>) => Promise<unknown>) => {
    mocks.handlers.set(channel, handler)
  },
  registerHandlerWithSchema: (
    channel: string,
    _schema: unknown,
    handler: (request: Record<string, unknown>) => Promise<unknown>,
  ) => {
    mocks.handlers.set(channel, handler)
  },
}))

vi.mock('../../github-release-check', () => ({
  checkGitHubReleaseUpdate: mocks.checkGitHubReleaseUpdate,
}))

vi.mock('../../config-store', () => ({
  configStore: {
    get: vi.fn((key: string) => mocks.config.get(key)),
    getAll: vi.fn(() => ({})),
    setSessionAutoArchivePolicy: mocks.setSessionAutoArchivePolicy,
    set: vi.fn((key: string, value: unknown) => mocks.config.set(key, value)),
  },
}))
vi.mock('../../session-archive', () => ({ scanAutoArchive: mocks.scanAutoArchive }))
vi.mock('../../../extension-compat/adapter-loader', () => ({ invalidateAdapterCatalog: vi.fn() }))
vi.mock('../../worker-manager', () => ({ workerManager: { hasActiveTurns: false, stop: vi.fn() } }))
vi.mock('../../sdk-manager', () => ({ invalidateSdkManagerCaches: vi.fn() }))
vi.mock('../sdk-session', () => ({ invalidateListSessionsCache: vi.fn() }))
vi.mock('../../window', () => ({ getMainWindow: vi.fn() }))
vi.mock('electron', () => ({ shell: { openExternal: mocks.openExternal } }))

import { registerSettingsHandlers } from './settings'

const availableResult = {
  ok: true,
  currentVersion: '0.5.6',
  latestVersion: '0.5.7',
  hasUpdate: true,
  releaseUrl: 'https://example.test/releases/0.5.7',
  releaseNotes: 'Fixes',
  downloadUrl: 'https://example.test/setup.exe',
  downloadName: 'setup.exe',
  assets: [
    {
      name: 'setup.exe',
      url: 'https://example.test/setup.exe',
      size: 42,
      kind: 'setup' as const,
    },
  ],
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.handlers.clear()
  mocks.config.clear()
  mocks.checkGitHubReleaseUpdate.mockReset()
  mocks.openExternal.mockReset()
  mocks.setSessionAutoArchivePolicy.mockClear()
  mocks.scanAutoArchive.mockReset()
  mocks.scanAutoArchive.mockResolvedValue([])
  registerSettingsHandlers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('session auto archive settings', () => {
  it('applies both policy fields before the only scan and replies after it settles', async () => {
    const set = mocks.handlers.get('ipc:settings.set')!
    mocks.config.set('sessionAutoArchiveDays', 30)
    mocks.config.set('sessionAutoArchivePinned', true)
    const request = { key: 'sessionAutoArchivePolicy', value: { days: 7, includePinned: false } }
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    let atScan: Record<string, unknown> | undefined
    mocks.scanAutoArchive.mockImplementationOnce(() => {
      atScan = Object.fromEntries(mocks.config)
      return pending
    })
    const replied = vi.fn()
    const response = set(request).then(replied)
    await vi.runAllTimersAsync()
    expect(atScan).toEqual({ sessionAutoArchiveDays: 7, sessionAutoArchivePinned: false })
    expect(replied).not.toHaveBeenCalled()
    finish()
    await response
    expect(replied).toHaveBeenCalledWith(request)
    await set(request)
    await vi.runAllTimersAsync()
    expect(mocks.setSessionAutoArchivePolicy).toHaveBeenCalledOnce()
    expect(mocks.config.has('sessionAutoArchivePolicy')).toBe(false)
    expect(mocks.scanAutoArchive).toHaveBeenCalledOnce()
    expect(mocks.scanAutoArchive).toHaveBeenCalledWith({ refresh: true })
  })

  it('refreshes when only the opt-in for pinned sessions changes', async () => {
    mocks.config.set('sessionAutoArchiveDays', 14)
    mocks.config.set('sessionAutoArchivePinned', false)
    const request = { key: 'sessionAutoArchivePolicy', value: { days: 14, includePinned: true } }
    await mocks.handlers.get('ipc:settings.set')!(request)
    expect(mocks.setSessionAutoArchivePolicy).toHaveBeenCalledWith(14, true)
    expect(mocks.scanAutoArchive).toHaveBeenCalledOnce()
  })

  it('absorbs a queued single-key scan and skips disabled policies', async () => {
    const set = mocks.handlers.get('ipc:settings.set')!
    await set({ key: 'sessionAutoArchiveDays', value: 7 })
    await set({ key: 'sessionAutoArchivePolicy', value: { days: 7, includePinned: true } })
    await vi.runAllTimersAsync()
    expect(mocks.scanAutoArchive).toHaveBeenCalledOnce()
    await set({ key: 'sessionAutoArchivePolicy', value: { days: 0, includePinned: false } })
    await vi.runAllTimersAsync()
    expect(mocks.scanAutoArchive).toHaveBeenCalledOnce()
    expect(Object.fromEntries(mocks.config)).toEqual({ sessionAutoArchiveDays: 0, sessionAutoArchivePinned: false })
  })

  it('keeps a saved policy on scan failure but propagates write errors without scanning', async () => {
    const set = mocks.handlers.get('ipc:settings.set')!
    const request = { key: 'sessionAutoArchivePolicy', value: { days: 14, includePinned: true } }
    mocks.setSessionAutoArchivePolicy.mockImplementationOnce(() => { throw new Error('write failed') })
    await expect(set(request)).rejects.toThrow('write failed')
    expect(mocks.scanAutoArchive).not.toHaveBeenCalled()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.scanAutoArchive.mockRejectedValueOnce(new Error('scan failed'))
    await expect(set(request)).resolves.toEqual(request)
    expect(errorSpy).toHaveBeenCalledOnce()
    errorSpy.mockRestore()
    expect(Object.fromEntries(mocks.config)).toEqual({ sessionAutoArchiveDays: 14, sessionAutoArchivePinned: true })
  })

  it('schedules one non-blocking refresh scan for changed archive settings', async () => {
    const set = mocks.handlers.get('ipc:settings.set')!

    await set({ key: 'sessionAutoArchiveDays', value: 7 })
    await set({ key: 'sessionAutoArchivePinned', value: true })
    expect(mocks.scanAutoArchive).not.toHaveBeenCalled()

    await vi.runAllTimersAsync()

    expect(mocks.scanAutoArchive).toHaveBeenCalledOnce()
    expect(mocks.scanAutoArchive).toHaveBeenCalledWith({ refresh: true })
  })

  it('does not scan for same values or when auto archive is disabled, and keeps saved values on scan failure', async () => {
    mocks.config.set('sessionAutoArchiveDays', 0)
    mocks.config.set('sessionAutoArchivePinned', false)
    const set = mocks.handlers.get('ipc:settings.set')!

    await set({ key: 'sessionAutoArchiveDays', value: 0 })
    await set({ key: 'sessionAutoArchivePinned', value: false })
    await vi.runAllTimersAsync()
    expect(mocks.scanAutoArchive).not.toHaveBeenCalled()

    mocks.scanAutoArchive.mockRejectedValueOnce(new Error('scan failed'))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await set({ key: 'sessionAutoArchiveDays', value: 7 })
    await vi.runAllTimersAsync()
    expect(mocks.config.get('sessionAutoArchiveDays')).toBe(7)
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })
})

describe('manual update check terminal result', () => {
  it('returns an available result directly without emitting the automatic prompt event', async () => {
    mocks.checkGitHubReleaseUpdate.mockResolvedValue(availableResult)

    const result = await mocks.handlers.get('ipc:app.checkUpdate')!({})

    expect(result).toEqual({
      status: 'available',
      update: {
        currentVersion: '0.5.6',
        latestVersion: '0.5.7',
        releaseUrl: 'https://example.test/releases/0.5.7',
        releaseNotes: 'Fixes',
        downloadUrl: 'https://example.test/setup.exe',
        downloadName: 'setup.exe',
        assets: availableResult.assets,
      },
    })
  })

  it('returns up-to-date instead of leaving the renderer waiting', async () => {
    mocks.checkGitHubReleaseUpdate.mockResolvedValue({
      ...availableResult,
      latestVersion: '0.5.6',
      hasUpdate: false,
      downloadUrl: null,
      downloadName: null,
      assets: [],
    })

    await expect(mocks.handlers.get('ipc:app.checkUpdate')!({})).resolves.toEqual({
      status: 'up-to-date',
      currentVersion: '0.5.6',
      latestVersion: '0.5.6',
    })
  })

  it('returns a stable error without exposing the raw network detail', async () => {
    mocks.checkGitHubReleaseUpdate.mockResolvedValue({
      ...availableResult,
      ok: false,
      latestVersion: null,
      hasUpdate: false,
      error: 'Unable to read GitHub Releases: proxy http://user:secret@example.test',
    })

    await expect(mocks.handlers.get('ipc:app.checkUpdate')!({})).resolves.toEqual({ status: 'error' })
  })

  it('returns error when the release check rejects', async () => {
    mocks.checkGitHubReleaseUpdate.mockRejectedValue(new Error('network failure'))

    await expect(mocks.handlers.get('ipc:app.checkUpdate')!({})).resolves.toEqual({ status: 'error' })
  })
})

describe('release page opener repo wiring', () => {
  let previousRepo: string | undefined

  beforeEach(() => {
    previousRepo = process.env.PI_DESKTOP_GITHUB_REPO
    delete process.env.PI_DESKTOP_GITHUB_REPO
  })

  afterEach(() => {
    if (previousRepo === undefined) delete process.env.PI_DESKTOP_GITHUB_REPO
    else process.env.PI_DESKTOP_GITHUB_REPO = previousRepo
  })

  it('opens the project fork releases page when no url is supplied', async () => {
    await expect(mocks.handlers.get('ipc:app.openRelease')!({})).resolves.toEqual({ ok: true })

    expect(mocks.openExternal).toHaveBeenCalledWith('https://github.com/FAT-GUA/Pi-Desktop/releases')
  })

  it('allows overriding the release repo with PI_DESKTOP_GITHUB_REPO', async () => {
    process.env.PI_DESKTOP_GITHUB_REPO = 'example/custom-fork'

    await expect(mocks.handlers.get('ipc:app.openRelease')!({})).resolves.toEqual({ ok: true })

    expect(mocks.openExternal).toHaveBeenCalledWith('https://github.com/example/custom-fork/releases')
  })
})

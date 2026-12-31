import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (request: Record<string, unknown>) => Promise<unknown>>(),
  readModelsConfig: vi.fn(),
  readModelsConfigRaw: vi.fn(),
  testModel: vi.fn(),
  writeModelsConfig: vi.fn(),
  reloadModels: vi.fn(),
  sendEvent: vi.fn(),
  getAllWindows: vi.fn(() => [] as Array<{ id: number }>),
  readSdkStatusCached: vi.fn(),
  readWslSdkStatusCached: vi.fn(),
  runtime: vi.fn(),
  cleanup: vi.fn(),
  stopWorker: vi.fn(),
  startWorker: vi.fn(),
  probe: vi.fn(),
  commit: vi.fn(),
  rollback: vi.fn(),
  spawn: vi.fn(),
  userData: '',
  listRegistryVersionsCached: vi.fn(),
  listRegistryVersions: vi.fn(),
  installVersion: vi.fn(),
  finalizeVersionInstall: vi.fn(),
  readSdkSelection: vi.fn(),
  getFocusedWindow: vi.fn(() => undefined as { id: number } | undefined),
  switchTo: vi.fn(),
  isAllowedSdkVersion: vi.fn(),
  confirmSdkSelection: vi.fn(),
  stopPreview: vi.fn(),
  workerRunning: true,
  cwd: '',
  installNpm: vi.fn(),
  upgradeNpm: vi.fn(),
  uninstallNpm: vi.fn(),
  readNpmStatus: vi.fn<() => { installed: boolean; version: string | null; managed: boolean }>(() => ({ installed: false, version: null, managed: false })),
  planRuntimeUninstall: vi.fn(),
  uninstallRuntime: vi.fn(),
  invalidateSdkManagerCaches: vi.fn(),
  activeTurns: false,
}))

vi.mock('./registry', () => ({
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
  sendEvent: mocks.sendEvent,
}))

vi.mock('../pi-models-json', () => ({
  readModelsConfig: mocks.readModelsConfig,
  readModelsConfigRaw: mocks.readModelsConfigRaw,
  writeModelsConfig: mocks.writeModelsConfig,
  fetchRemoteModelIds: vi.fn(),
}))

vi.mock('../worker-manager', () => ({
  workerManager: {
    get isRunning() {
      return mocks.workerRunning
    },
    reloadModels: mocks.reloadModels,
    get hasActiveTurns() { return mocks.activeTurns },
    get cwd() { return mocks.cwd },
    stop: mocks.stopWorker,
    start: mocks.startWorker,
    lastSdkFallback: false,
  },
}))

vi.mock('../config-store', () => ({ configStore: { get: vi.fn(() => '/saved-project') } }))
vi.mock('../pi-info', () => ({ readPiInfo: vi.fn(), readResourceList: vi.fn() }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const simulated = { ...fs, rmSync: vi.fn(fs.rmSync) }
  return { ...simulated, default: simulated }
})
vi.mock('child_process', () => {
  const simulated = { spawn: mocks.spawn, spawnSync: vi.fn() }
  return { ...simulated, default: simulated }
})
vi.mock('../sdk-manager-npm', () => ({
  downloadLazyNpm: async () => 'fake-npm-cli.js',
  installManagedNpm: mocks.installNpm,
  upgradeManagedNpm: mocks.upgradeNpm,
  readManagedNpmStatus: mocks.readNpmStatus,
  uninstallManagedNpm: mocks.uninstallNpm,
  resolveManagedNpmCli: () => 'fake-npm-cli.js',
}))
vi.mock('../operation-events', () => ({ emitOperationEvent: vi.fn() }))
vi.mock('../sdk-loader', async (importOriginal) => ({
  ...await importOriginal<typeof import('../sdk-loader')>(),
  readSdkSelection: mocks.readSdkSelection,
}))
vi.mock('../sdk-manager', () => ({
  readSdkStatusCached: mocks.readSdkStatusCached,
  readWslSdkStatusCached: mocks.readWslSdkStatusCached,
  commitVersionInstall: mocks.commit,
  listRegistryVersionsCached: mocks.listRegistryVersionsCached,
  listRegistryVersions: mocks.listRegistryVersions,
  installVersion: mocks.installVersion,
  finalizeVersionInstall: mocks.finalizeVersionInstall,
  switchTo: mocks.switchTo,
  isAllowedSdkVersion: mocks.isAllowedSdkVersion,
  rollbackVersionInstall: mocks.rollback,
  invalidateSdkManagerCaches: mocks.invalidateSdkManagerCaches,
  planRuntimeUninstall: mocks.planRuntimeUninstall,
  uninstallRuntime: mocks.uninstallRuntime,
}))
vi.mock('./sdk-session', () => ({ probeSelectedSdk: mocks.probe }))
vi.mock('../sdk-selection-transaction', () => ({ confirmSdkSelection: mocks.confirmSdkSelection }))
vi.mock('../session-preview-process', () => ({
  sessionPreviewProcess: { stop: mocks.stopPreview, testModel: mocks.testModel },
}))
vi.mock('../wsl/runtime-config', () => ({
  getAgentRuntimeConfig: mocks.runtime,
}))
vi.mock('../wsl/sdk-resolve', () => ({ assertWslSdkAvailable: vi.fn(), invalidateWslSdkResolveCache: vi.fn() }))
// The post-install cleanup touches the real agent dir; keep the test hermetic.
vi.mock('../google-ai-plan/service', () => ({
  cleanupObsoleteGoogleAiPlanExtension: mocks.cleanup,
}))
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => mocks.userData) },
  BrowserWindow: { getFocusedWindow: mocks.getFocusedWindow, getAllWindows: mocks.getAllWindows },
}))

import { registerPiSdkHandlers } from './handlers/pi-sdk'

const config = {
  providers: {
    custom: {
      name: 'Custom provider',
      baseUrl: 'https://example.invalid/v1',
      models: [{ id: 'model-a' }],
    },
  },
}

beforeEach(() => {
  mocks.handlers.clear()
  mocks.runtime.mockReset().mockReturnValue({ mode: 'host', distro: null })
  mocks.readWslSdkStatusCached.mockReset()
  mocks.cleanup.mockReset().mockReturnValue({ removed: false })
  mocks.stopWorker.mockReset()
  mocks.startWorker.mockReset()
  mocks.probe.mockReset()
  mocks.commit.mockReset()
  mocks.rollback.mockReset()
  mocks.spawn.mockReset()
  mocks.userData = ''
  mocks.readModelsConfig.mockReset()
  mocks.readModelsConfigRaw.mockReset().mockReturnValue({ path: 'active-agent/models.json', config: { providers: {} } })
  mocks.testModel.mockReset()
  mocks.writeModelsConfig.mockReset()
  mocks.reloadModels.mockReset()
  mocks.sendEvent.mockReset()
  mocks.getAllWindows.mockReset().mockReturnValue([])
  mocks.readSdkStatusCached.mockReset().mockReturnValue({ active: { kind: 'builtin' } })
  mocks.listRegistryVersionsCached.mockReset()
  mocks.listRegistryVersions.mockReset().mockResolvedValue(['0.83.0'])
  mocks.installVersion.mockReset().mockResolvedValue({ userDir: 'user-new' })
  mocks.finalizeVersionInstall.mockReset()
  mocks.readSdkSelection.mockReset().mockReturnValue({ kind: 'builtin' })
  mocks.getFocusedWindow.mockReset().mockReturnValue(undefined)
  mocks.switchTo.mockReset().mockResolvedValue(undefined)
  mocks.isAllowedSdkVersion.mockReset().mockReturnValue(true)
  mocks.confirmSdkSelection.mockReset().mockResolvedValue({ kind: 'builtin', version: '0.83.0' })
  mocks.stopPreview.mockReset()
  mocks.cwd = ''
  mocks.workerRunning = true
  mocks.installNpm.mockReset().mockResolvedValue('fake-npm-cli.js')
  mocks.upgradeNpm.mockReset().mockResolvedValue({
    upgraded: true,
    cli: 'fake-npm-cli.js',
    status: { installed: true, version: '13.0.0', managed: true },
  })
  mocks.uninstallNpm.mockReset().mockReturnValue({ removed: true, status: { installed: false, version: null, managed: false } })
  mocks.readNpmStatus.mockReset().mockReturnValue({ installed: true, version: '12.2.3', managed: true })
  mocks.planRuntimeUninstall.mockReset().mockReturnValue({ removable: false, reason: 'none' })
  mocks.uninstallRuntime.mockReset().mockReturnValue({ removed: false, active: { kind: 'builtin', version: '' } })
  mocks.invalidateSdkManagerCaches.mockReset()
  mocks.activeTurns = false
  registerPiSdkHandlers()
})

describe('pi.models IPC handlers', () => {
  it('tests a configured model connectivity through the preview process', async () => {
    mocks.readModelsConfigRaw.mockReturnValue({ path: 'active-agent/models.json', config })
    mocks.testModel.mockResolvedValue({ ok: true, latencyMs: 12, status: 200, responseText: 'OK' })

    const response = await mocks.handlers.get('ipc:pi.models.test')!({
      providerKey: 'custom',
      modelId: 'model-a',
    })

    expect(response).toEqual({ ok: true, latencyMs: 12, status: 200, responseText: 'OK' })
    expect(mocks.testModel).toHaveBeenCalledWith({
      providerKey: 'custom',
      provider: config.providers.custom,
      model: config.providers.custom.models[0],
      agentDir: expect.any(String),
    })
  })

  it('rejects a connectivity test for an unknown provider or model', async () => {
    mocks.readModelsConfigRaw.mockReturnValue({ path: 'active-agent/models.json', config })
    await expect(mocks.handlers.get('ipc:pi.models.test')!({
      providerKey: 'missing',
      modelId: 'model-a',
    })).resolves.toEqual({ ok: false, error: 'Provider not found: missing' })
    expect(mocks.testModel).not.toHaveBeenCalled()
  })

  it('returns the install-npm hint before registry lookup or npm download when npm is missing', async () => {
    mocks.readNpmStatus.mockReturnValue({ installed: false, version: null, managed: false })
    const response = await mocks.handlers.get('ipc:sdk.install')!({ version: '0.83.0' })
    expect(response).toEqual({
      ok: false,
      error: '未安装 npm，请先在 设置 → 运行时 安装 npm',
    })
    expect(mocks.listRegistryVersions).not.toHaveBeenCalled()
    expect(mocks.installVersion).not.toHaveBeenCalled()
    expect(mocks.stopPreview).not.toHaveBeenCalled()
  })

  it.each([
    ['ipc:sdk.install', { version: '0.83.0' }],
    ['ipc:sdk.switch', { target: 'builtin' }],
  ])('stops preview before %s changes the selected SDK', async (channel, request) => {
    const order: string[] = []
    mocks.stopPreview.mockImplementation(() => order.push('preview-stop'))
    mocks.installVersion.mockImplementation(async () => {
      order.push('install')
      return { userDir: 'user-new' }
    })
    mocks.switchTo.mockImplementation(async () => {
      order.push('switch')
    })

    await expect(mocks.handlers.get(channel)!(request)).resolves.toMatchObject({ ok: true })

    expect(order[0]).toBe('preview-stop')
    expect(order).toContain(channel === 'ipc:sdk.install' ? 'install' : 'switch')
  })

  it('writes through the production owner and reloads the running Worker before success', async () => {
    mocks.writeModelsConfig.mockResolvedValue({ ok: true, path: 'active-agent/models.json' })
    mocks.reloadModels.mockResolvedValue(undefined)

    const response = await mocks.handlers.get('ipc:pi.models.set')!({ config })

    expect(mocks.writeModelsConfig).toHaveBeenCalledWith(config)
    expect(mocks.reloadModels).toHaveBeenCalledOnce()
    expect(response).toEqual({ ok: true, path: 'active-agent/models.json' })
  })

  it('reloads live background slots even when no foreground worker is running', async () => {
    mocks.workerRunning = false
    mocks.writeModelsConfig.mockResolvedValue({ ok: true, path: 'active-agent/models.json' })
    mocks.reloadModels.mockResolvedValue(undefined)

    const response = await mocks.handlers.get('ipc:pi.models.set')!({ config })

    expect(mocks.reloadModels).toHaveBeenCalledOnce()
    expect(response).toEqual({ ok: true, path: 'active-agent/models.json' })
  })

  it('returns an explicit failure when the file was written but Worker reload fails', async () => {
    mocks.writeModelsConfig.mockResolvedValue({ ok: true, path: 'active-agent/models.json' })
    mocks.reloadModels.mockRejectedValue(new Error('reload failed'))

    const response = await mocks.handlers.get('ipc:pi.models.set')!({ config })

    expect(response).toEqual({
      ok: false,
      path: 'active-agent/models.json',
      error: '模型配置已写入，但重载失败: reload failed',
    })
  })

  it('returns the same active configuration owner used by the get handler', async () => {
    mocks.readModelsConfig.mockResolvedValue({
      path: 'active-agent/models.json',
      config,
      warnings: ['normalized'],
    })

    const response = await mocks.handlers.get('ipc:pi.models.get')!({})

    expect(mocks.readModelsConfig).toHaveBeenCalledOnce()
    expect(response).toEqual({
      path: 'active-agent/models.json',
      config,
      parseError: undefined,
      schemaError: undefined,
      warnings: ['normalized'],
    })
  })

  it.each([['0.83.0', null], [null, '0.82.0']])('reports WSL %s independently of host %s', async (version, host) => {
    mocks.runtime.mockReturnValue({ mode: 'wsl', distro: 'Debian' })
    mocks.readSdkStatusCached.mockReturnValue({ runtimeVersion: host, userVersion: host })
    const active = { kind: version ? 'global' : 'builtin', version: version || '' }
    mocks.readWslSdkStatusCached.mockResolvedValue({ active, globalVersion: version })
    await expect(mocks.handlers.get('ipc:sdk.status')!({ refresh: true })).resolves.toMatchObject({
      active,
      runtimeVersion: version,
      globalVersion: version,
      userVersion: null,
      npmAvailable: false,
      npm: { installed: false, version: null, managed: false },
      runtimeManaged: false,
    })
    expect(mocks.readSdkStatusCached).not.toHaveBeenCalled()
    expect(mocks.readWslSdkStatusCached).toHaveBeenCalledWith('Debian', { refresh: true })
  })

  it('commits after a project-free probe and still reports success if cleanup throws', async () => {
    const transaction = await vi.importActual<typeof import('../sdk-selection-transaction')>('../sdk-selection-transaction')
    mocks.confirmSdkSelection.mockImplementationOnce(transaction.confirmSdkSelection)
    const active = { kind: 'user', version: '0.83.0' }
    mocks.probe.mockResolvedValue(active)
    mocks.cleanup.mockImplementation(() => { throw new Error('cleanup denied') })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(mocks.handlers.get('ipc:sdk.install')!({ version: active.version })).resolves.toEqual({ ok: true, active })
      expect(mocks.startWorker).toHaveBeenCalledOnce()
      const [verificationCwd] = mocks.startWorker.mock.calls[0] as [string]
      expect(verificationCwd.startsWith(join(tmpdir(), 'pi-sdk-verify-'))).toBe(true)
      expect(verificationCwd).not.toBe('/saved-project')
      expect(mocks.stopWorker).toHaveBeenCalledTimes(2)
      expect(mocks.probe).toHaveBeenCalledBefore(mocks.commit)
      expect(mocks.commit).toHaveBeenCalledWith('user-new')
      expect(mocks.commit).toHaveBeenCalledBefore(mocks.cleanup)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('cleanup'), 'cleanup denied')
    } finally {
      warn.mockRestore()
    }
  })

  it('notifies every renderer only after an SDK install succeeds', async () => {
    const windows = [{ id: 1 }, { id: 2 }]
    mocks.getAllWindows.mockReturnValue(windows)
    mocks.getFocusedWindow.mockReturnValue(windows[0])
    mocks.installVersion.mockResolvedValue({ userDir: 'user-new' })
    mocks.confirmSdkSelection.mockResolvedValue({ kind: 'user', version: '0.83.0' })

    const response = await mocks.handlers.get('ipc:sdk.install')!({ version: '0.83.0' })

    expect(response).toEqual({ ok: true, active: { kind: 'user', version: '0.83.0' } })
    expect(mocks.finalizeVersionInstall).toHaveBeenCalledWith('user-new')
    expect(mocks.sendEvent.mock.calls.slice(-2)).toEqual([
      [windows[0], { type: 'sdk-runtime-changed' }],
      [windows[1], { type: 'sdk-runtime-changed' }],
    ])
  })

  it('passes the exact previous user generation into install rollback', async () => {
    mocks.readSdkSelection.mockReturnValue({ kind: 'user', userDir: 'user-old' })
    mocks.installVersion.mockResolvedValue({ userDir: 'user-new' })
    mocks.confirmSdkSelection.mockRejectedValue(new Error('Worker validation failed'))

    const response = await mocks.handlers.get('ipc:sdk.install')!({ version: '0.83.0' })

    expect(response).toEqual({ ok: false, error: 'Worker validation failed' })
    expect(mocks.confirmSdkSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'user',
        targetVersion: '0.83.0',
        rollbackTarget: { kind: 'user', userDir: 'user-old' },
      }),
    )
    expect(mocks.finalizeVersionInstall).toHaveBeenCalledWith('user-new')
  })

  it.each(['download failed', 'install busy', 'spawn failed'])('does not finalize a previous installation on %s', async (error) => {
    mocks.readSdkSelection.mockReturnValue({ kind: 'user', userDir: 'user-old' })
    mocks.installVersion.mockRejectedValueOnce(new Error(error))
    const install = mocks.handlers.get('ipc:sdk.install')!
    await expect(install({ version: '0.83.0' })).resolves.toEqual({ ok: false, error })
    expect(mocks.finalizeVersionInstall).not.toHaveBeenCalled()
    await expect(install({ version: '0.83.0' })).resolves.toMatchObject({ ok: true })
  })

  it('rejects concurrent installs and switches until confirmation finishes, then allows retry', async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    mocks.confirmSdkSelection.mockImplementationOnce(async () => {
      await blocked
      throw new Error('Worker rejected candidate')
    })
    const install = mocks.handlers.get('ipc:sdk.install')!
    const first = install({ version: '0.83.0' })
    await vi.waitFor(() => expect(mocks.confirmSdkSelection).toHaveBeenCalledOnce())
    const busy = { ok: false, error: expect.stringContaining('正在安装') }
    await expect(install({ version: '0.83.0' })).resolves.toEqual(busy)
    await expect(mocks.handlers.get('ipc:sdk.switch')!({ target: 'user' })).resolves.toEqual(busy)
    expect(mocks.listRegistryVersions).toHaveBeenCalledOnce()
    expect(mocks.finalizeVersionInstall).not.toHaveBeenCalled()
    release()
    await expect(first).resolves.toEqual({ ok: false, error: 'Worker rejected candidate' })
    expect(mocks.finalizeVersionInstall).toHaveBeenCalledWith('user-new')
    await expect(install({ version: '0.83.0' })).resolves.toMatchObject({ ok: true })
  })

  it('notifies every renderer only after an SDK switch succeeds', async () => {
    const windows = [{ id: 1 }, { id: 2 }]
    mocks.getAllWindows.mockReturnValue(windows)
    mocks.confirmSdkSelection.mockResolvedValue({ kind: 'global', version: '0.83.0' })

    const response = await mocks.handlers.get('ipc:sdk.switch')!({ target: 'global' })

    expect(response).toEqual({ ok: true, active: { kind: 'global', version: '0.83.0' } })
    expect(mocks.sendEvent.mock.calls).toEqual([
      [windows[0], { type: 'sdk-runtime-changed' }],
      [windows[1], { type: 'sdk-runtime-changed' }],
    ])
  })

  it('does not notify renderers when an SDK switch fails', async () => {
    mocks.switchTo.mockRejectedValue(new Error('switch failed'))

    const response = await mocks.handlers.get('ipc:sdk.switch')!({ target: 'global' })

    expect(response).toEqual({ ok: false, error: 'switch failed' })
    expect(mocks.sendEvent).not.toHaveBeenCalled()
  })
})

describe.each([
  ['ipc:sdk.switch', { target: 'user' }],
  ['ipc:sdk.install', { version: '0.83.0' }],
] as const)('%s verification lifecycle', (channel, request) => {
  const change = () => mocks.handlers.get(channel)!(request)
  const install = channel === 'ipc:sdk.install'
  const active = { kind: 'user', version: '0.83.0' }
  const win = { id: 1 }
  const done = { type: 'sdk-install-progress', version: active.version, done: true }
  const changed = [win, { type: 'sdk-runtime-changed' }]
  const warn = vi.fn()
  const stopWarning = '[SDK] verification cleanup: failed to stop worker'
  const removeWarning = '[SDK] verification cleanup: failed to remove temporary directory'
  const finalizeWarning = '[SDK] install cleanup: failed to finalize installation'

  beforeEach(async () => {
    const transaction = await vi.importActual<typeof import('../sdk-selection-transaction')>('../sdk-selection-transaction')
    vi.spyOn(console, 'warn').mockImplementation(warn.mockReset())
    mocks.confirmSdkSelection.mockImplementation(transaction.confirmSdkSelection)
    mocks.getAllWindows.mockReturnValue([win])
    mocks.probe.mockImplementation(async (kind) => ({ kind, version: '0.83.0' }))
    mocks.startWorker.mockImplementation(async (cwd: string) => {
      expect(existsSync(cwd)).toBe(true)
    })
  })

  afterEach(() => { vi.restoreAllMocks() })

  it('keeps the confirmed pointer, invalidates stale status and notifies after a cleanup stop failure', async () => {
    // Exercise the real pointer and TTL cache, but never run npm or load an installed SDK.
    const manager = await vi.importActual<typeof import('../sdk-manager')>('../sdk-manager')
    const loader = await vi.importActual<typeof import('../sdk-loader')>('../sdk-loader')
    mocks.userData = mkdtempSync(join(tmpdir(), 'pi-sdk-pointer-'))
    const writeSdk = (prefix: string) => {
      const root = join(prefix, 'node_modules', '@earendil-works', 'pi-coding-agent')
      mkdirSync(root, { recursive: true })
      writeFileSync(join(root, 'package.json'), JSON.stringify({
        name: '@earendil-works/pi-coding-agent', version: active.version, main: 'index.js',
      }))
      writeFileSync(join(root, 'index.js'), '')
    }
    mocks.spawn.mockImplementation((_cmd, args: string[]) => {
      writeSdk(args[args.indexOf('--prefix') + 1])
      const child = new EventEmitter()
      queueMicrotask(() => child.emit('close', 0))
      return child
    })
    mocks.probe.mockImplementation(async () => {
      const { kind, version } = loader.resolveActiveSdk(mocks.userData)
      return { kind, version }
    })
    mocks.readSdkSelection.mockImplementation(loader.readSdkSelection)
    mocks.readSdkStatusCached.mockImplementation(manager.readSdkStatusCached)
    mocks.switchTo.mockImplementation(manager.switchTo)
    mocks.installVersion.mockImplementation(manager.installVersion)
    mocks.commit.mockImplementation(manager.commitVersionInstall)
    mocks.rollback.mockImplementation(manager.rollbackVersionInstall)
    mocks.finalizeVersionInstall.mockImplementation(manager.finalizeVersionInstall)
    mocks.stopWorker.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('private stop detail'))
    const status = () => mocks.handlers.get('ipc:sdk.status')!({})
    try {
      manager.invalidateSdkManagerCaches()
      await expect(status()).resolves.toMatchObject({ active: { kind: 'builtin' } })
      if (!install) {
        writeSdk(join(mocks.userData, 'sdk', 'user-existing'))
        writeFileSync(join(mocks.userData, 'sdk', 'current.json'), JSON.stringify({ active: 'user', userDir: 'user-existing' }))
      }
      await expect(status()).resolves.toMatchObject({ active: { kind: 'builtin' } })
      await expect(change()).resolves.toEqual({ ok: true, active })
      const userDir = install ? mocks.commit.mock.calls[0][0] : 'user-existing'
      expect(loader.readSdkPointer(mocks.userData).userDir).toBe(userDir)
      expect(loader.readSdkSelection(mocks.userData)).toEqual({ kind: 'user', userDir })
      await expect(status()).resolves.toMatchObject({ active })
      expect(manager.isInstalling()).toBe(false)
      expect(mocks.stopWorker).toHaveBeenCalledTimes(2)
      expect(mocks.rollback).not.toHaveBeenCalled()
      expect(mocks.switchTo.mock.calls).toEqual(install ? [] : [[{ kind: 'user' }]])
      expect(mocks.cleanup).toHaveBeenCalledOnce()
      expect(mocks.sendEvent.mock.calls).toEqual(install
        ? [[win, { type: 'sdk-install-progress', version: active.version, line: expect.any(String) }], [win, done], changed]
        : [changed])
      expect(warn.mock.calls).toEqual([[stopWarning]])
      const [cwd] = mocks.startWorker.mock.calls[0] as [string]
      expect(cwd.startsWith(join(tmpdir(), 'pi-sdk-verify-'))).toBe(true)
      expect(existsSync(cwd)).toBe(false)
      await expect(change()).resolves.toEqual({ ok: true, active })
      expect(existsSync(mocks.startWorker.mock.calls[1][0])).toBe(false)
    } finally {
      manager.invalidateSdkManagerCaches()
      rmSync(mocks.userData, { recursive: true, force: true })
    }
  })

  it.each(['restart', 'probe', 'rollback'])('preserves %s failure and rollback despite cleanup failures', async (stage) => {
    const previous = { kind: 'user', userDir: 'user-old' }
    mocks.readSdkSelection.mockReturnValue(previous)
    if (stage === 'restart') {
      mocks.stopWorker.mockRejectedValueOnce(new Error('restart failed'))
    } else {
      mocks.stopWorker.mockResolvedValueOnce(undefined)
      mocks.probe.mockRejectedValueOnce(new Error('probe failed'))
      if (stage === 'rollback') mocks.probe.mockRejectedValueOnce(new Error('rollback failed'))
    }
    mocks.stopWorker.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('private stop detail'))
    if (install) mocks.finalizeVersionInstall.mockImplementationOnce(() => { throw new Error('private finalize detail') })
    const error = stage === 'rollback'
      ? '目标失败: probe failed；回滚失败: rollback failed'
      : `目标失败: ${stage} failed；已回滚到 user`
    await expect(change()).resolves.toEqual({ ok: false, error })
    expect(mocks.commit).not.toHaveBeenCalled()
    expect(mocks.switchTo.mock.calls).toEqual(install ? [] : [[{ kind: 'user' }], [previous]])
    expect(mocks.rollback.mock.calls).toEqual(install ? [[previous]] : [])
    expect(mocks.probe).toHaveBeenCalledTimes(stage === 'restart' ? 1 : 2)
    expect(mocks.cleanup).not.toHaveBeenCalled()
    expect(mocks.sendEvent.mock.calls).toEqual(install ? [[win, { ...done, error }]] : [])
    expect(warn.mock.calls).toEqual(install ? [[finalizeWarning], [stopWarning]] : [[stopWarning]])
    const [cwd] = mocks.startWorker.mock.calls[0] as [string]
    expect(cwd.startsWith(join(tmpdir(), 'pi-sdk-verify-'))).toBe(true)
    expect(existsSync(cwd)).toBe(false)
    await expect(change()).resolves.toEqual({ ok: true, active })
    expect(existsSync(mocks.startWorker.mock.calls.at(-1)![0])).toBe(false)
  })

  it('reports success and warns without paths when removing the verification directory fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-rm-test-'))
    for (const key of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(key, root)
    vi.mocked(rmSync).mockImplementationOnce((path) => { throw new Error(`denied: ${path}`) })
    try {
      await expect(change()).resolves.toEqual({ ok: true, active })
      expect(warn.mock.calls).toEqual([[removeWarning]])
      expect(mocks.sendEvent.mock.calls).toEqual(install ? [[win, done], changed] : [changed])
      expect(existsSync(mocks.startWorker.mock.calls[0][0])).toBe(true)
      await expect(change()).resolves.toEqual({ ok: true, active })
      expect(existsSync(mocks.startWorker.mock.calls[1][0])).toBe(false)
    } finally {
      vi.unstubAllEnvs()
      vi.mocked(rmSync).mockReset()
      rmSync(root, { recursive: true, force: true })
    }
  })

  if (install) it('still removes the verification cwd and releases the guard if finalization throws after commit', async () => {
    mocks.finalizeVersionInstall.mockImplementationOnce(() => { throw new Error('private finalize detail') })
    await expect(change()).resolves.toEqual({ ok: true, active })
    expect(mocks.commit).toHaveBeenCalledWith('user-new')
    expect(warn.mock.calls).toEqual([[finalizeWarning]])
    expect(mocks.sendEvent.mock.calls).toEqual([[win, done], changed])
    expect(existsSync(mocks.startWorker.mock.calls[0][0])).toBe(false)
    await expect(change()).resolves.toEqual({ ok: true, active })
  })

  it('releases the runtime and pending install when temp creation fails', async () => {
    const missing = mkdtempSync(join(tmpdir(), 'pi-missing-tmp-'))
    rmSync(missing, { recursive: true })
    try {
      for (const key of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(key, missing)
      await expect(change()).resolves.toMatchObject({ ok: false, error: expect.stringContaining('ENOENT') })
    } finally {
      vi.unstubAllEnvs()
    }
    expect(mocks.switchTo).not.toHaveBeenCalled()
    expect(mocks.confirmSdkSelection).not.toHaveBeenCalled()
    expect(mocks.cleanup).not.toHaveBeenCalled()
    expect(mocks.sendEvent.mock.calls).toEqual(install ? [[win, { ...done, error: expect.stringContaining('ENOENT') }]] : [])
    if (install) expect(mocks.finalizeVersionInstall).toHaveBeenCalledWith('user-new')
    await expect(change()).resolves.toMatchObject({ ok: true })
  })

  it('preserves a pre-existing workspace even with a verification-like name', async () => {
    mocks.cwd = mkdtempSync(join(tmpdir(), 'pi-sdk-verify-'))
    try {
      await expect(change()).resolves.toMatchObject({ ok: true })
      expect(mocks.startWorker).toHaveBeenCalledWith(mocks.cwd)
      expect(existsSync(mocks.cwd)).toBe(true)
    } finally {
      rmSync(mocks.cwd, { recursive: true, force: true })
    }
  })
})

describe('runtime and npm management handlers', () => {
  it('installs app-managed npm explicitly and reports the refreshed npm status', async () => {
    const win = { id: 1 }
    mocks.getAllWindows.mockReturnValue([win])
    mocks.getFocusedWindow.mockReturnValue(win)
    mocks.readNpmStatus.mockReturnValue({ installed: true, version: '12.2.3', managed: true })
    mocks.installNpm.mockImplementation(async (onProgress: (line: string) => void) => {
      onProgress('正在下载 npm…')
      return 'fake-npm-cli.js'
    })

    await expect(mocks.handlers.get('ipc:sdk.installNpm')!({})).resolves.toEqual({
      ok: true,
      npm: { installed: true, version: '12.2.3', managed: true },
    })

    expect(mocks.installNpm).toHaveBeenCalledOnce()
    expect(mocks.invalidateSdkManagerCaches).toHaveBeenCalledOnce()
    expect(mocks.sendEvent).toHaveBeenCalledWith(win, {
      type: 'sdk-install-progress',
      version: 'npm',
      line: '正在下载 npm…',
    })
    expect(mocks.sendEvent).toHaveBeenCalledWith(win, {
      type: 'sdk-install-progress',
      version: 'npm',
      done: true,
    })
    expect(mocks.stopWorker).not.toHaveBeenCalled()
  })

  it('upgrades app-managed npm explicitly and reports the refreshed status', async () => {
    const win = { id: 1 }
    mocks.getAllWindows.mockReturnValue([win])
    mocks.getFocusedWindow.mockReturnValue(win)
    mocks.readNpmStatus.mockReturnValue({ installed: true, version: '12.2.3', managed: true })
    mocks.upgradeNpm.mockImplementation(async (onProgress: (line: string) => void) => {
      onProgress('正在下载 npm…')
      return {
        upgraded: true,
        cli: 'fake-npm-cli.js',
        status: { installed: true, version: '13.0.0', managed: true },
      }
    })

    await expect(mocks.handlers.get('ipc:sdk.upgradeNpm')!({})).resolves.toEqual({
      ok: true,
      upgraded: true,
      npm: { installed: true, version: '13.0.0', managed: true },
    })

    expect(mocks.upgradeNpm).toHaveBeenCalledWith(expect.any(Function), mocks.userData)
    expect(mocks.invalidateSdkManagerCaches).toHaveBeenCalledOnce()
    expect(mocks.sendEvent).toHaveBeenCalledWith(win, {
      type: 'sdk-install-progress',
      version: 'npm',
      line: '正在下载 npm…',
    })
    expect(mocks.sendEvent).toHaveBeenCalledWith(win, {
      type: 'sdk-install-progress',
      version: 'npm',
      done: true,
    })
    expect(mocks.stopWorker).not.toHaveBeenCalled()
  })

  it('reports npm upgrade failures clearly without invalidating or lying', async () => {
    mocks.getAllWindows.mockReturnValue([])
    mocks.upgradeNpm.mockRejectedValueOnce(new Error('升级 npm 失败: HTTP 503'))
    await expect(mocks.handlers.get('ipc:sdk.upgradeNpm')!({})).resolves.toEqual({
      ok: false,
      error: '升级 npm 失败: HTTP 503',
    })
    expect(mocks.invalidateSdkManagerCaches).not.toHaveBeenCalled()
  })

  it('refuses to upgrade when npm is missing or not app-managed', async () => {
    mocks.readNpmStatus.mockReturnValue({ installed: false, version: null, managed: false })
    await expect(mocks.handlers.get('ipc:sdk.upgradeNpm')!({})).resolves.toEqual({
      ok: false,
      error: '未安装 npm，请先在 设置 → 运行时 安装 npm',
    })
    mocks.readNpmStatus.mockReturnValue({ installed: true, version: '1.0.0', managed: false })
    await expect(mocks.handlers.get('ipc:sdk.upgradeNpm')!({})).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('不是应用托管版本'),
    })
    expect(mocks.upgradeNpm).not.toHaveBeenCalled()
  })

  it('returns failures from npm install clearly without invalidating or lying', async () => {
    mocks.getAllWindows.mockReturnValue([])
    mocks.installNpm.mockRejectedValueOnce(new Error('下载 npm 失败: HTTP 503'))
    await expect(mocks.handlers.get('ipc:sdk.installNpm')!({})).resolves.toEqual({
      ok: false,
      error: '下载 npm 失败: HTTP 503',
    })
    expect(mocks.invalidateSdkManagerCaches).not.toHaveBeenCalled()
  })

  it('uninstalls only app-managed npm and returns the fresh status', async () => {
    mocks.uninstallNpm.mockReturnValue({
      removed: true,
      status: { installed: false, version: null, managed: false },
    })
    await expect(mocks.handlers.get('ipc:sdk.uninstallNpm')!({})).resolves.toEqual({
      ok: true,
      removed: true,
      npm: { installed: false, version: null, managed: false },
    })
    expect(mocks.uninstallNpm).toHaveBeenCalledWith(mocks.userData)
    expect(mocks.invalidateSdkManagerCaches).toHaveBeenCalledOnce()
  })

  it('is idempotent and clear on npm uninstall failures', async () => {
    mocks.uninstallNpm.mockReturnValueOnce({
      removed: false,
      status: { installed: false, version: null, managed: false },
    })
    await expect(mocks.handlers.get('ipc:sdk.uninstallNpm')!({})).resolves.toMatchObject({ ok: true, removed: false })
    mocks.uninstallNpm.mockImplementationOnce(() => { throw new Error('卸载 npm 失败: EACCES') })
    await expect(mocks.handlers.get('ipc:sdk.uninstallNpm')!({})).resolves.toEqual({
      ok: false,
      error: '卸载 npm 失败: EACCES',
    })
  })

  it('stops preview and workers before uninstalling an app-managed runtime and notifies renderers', async () => {
    const win = { id: 1 }
    const order: string[] = []
    mocks.getAllWindows.mockReturnValue([win])
    mocks.planRuntimeUninstall.mockReturnValue({
      removable: true,
      generation: 'runtime-aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa',
    })
    mocks.stopPreview.mockImplementation(() => { order.push('preview') })
    mocks.stopWorker.mockImplementation(async () => { order.push('worker') })
    mocks.uninstallRuntime.mockImplementation(() => {
      order.push('uninstall')
      return { removed: true, active: { kind: 'builtin', version: '' } }
    })

    await expect(mocks.handlers.get('ipc:sdk.uninstallRuntime')!({})).resolves.toEqual({
      ok: true,
      active: { kind: 'builtin', version: '' },
      removed: true,
    })

    expect(order).toEqual(['preview', 'worker', 'uninstall'])
    expect(mocks.sendEvent).toHaveBeenCalledWith(win, { type: 'sdk-runtime-changed' })
  })

  it('stops preview and workers and notifies renderers for a legacy-only managed runtime plan', async () => {
    const win = { id: 2 }
    const order: string[] = []
    mocks.getAllWindows.mockReturnValue([win])
    mocks.planRuntimeUninstall.mockReturnValue({ removable: true, legacy: true })
    mocks.stopPreview.mockImplementation(() => { order.push('preview') })
    mocks.stopWorker.mockImplementation(async () => { order.push('worker') })
    mocks.uninstallRuntime.mockImplementation(() => {
      order.push('uninstall')
      return { removed: true, active: { kind: 'builtin', version: '' } }
    })

    await expect(mocks.handlers.get('ipc:sdk.uninstallRuntime')!({})).resolves.toEqual({
      ok: true,
      active: { kind: 'builtin', version: '' },
      removed: true,
    })

    expect(order).toEqual(['preview', 'worker', 'uninstall'])
    expect(mocks.sendEvent).toHaveBeenCalledWith(win, { type: 'sdk-runtime-changed' })
  })

  it('refuses to uninstall non-managed runtimes and never stops workers', async () => {
    mocks.planRuntimeUninstall.mockReturnValue({ removable: false, reason: 'not-managed' })
    await expect(mocks.handlers.get('ipc:sdk.uninstallRuntime')!({})).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('不是应用托管的版本'),
    })
    expect(mocks.stopPreview).not.toHaveBeenCalled()
    expect(mocks.stopWorker).not.toHaveBeenCalled()
    expect(mocks.uninstallRuntime).not.toHaveBeenCalled()
  })

  it('refuses runtime uninstall while an agent turn is active', async () => {
    mocks.activeTurns = true
    await expect(mocks.handlers.get('ipc:sdk.uninstallRuntime')!({})).resolves.toMatchObject({ ok: false })
    expect(mocks.uninstallRuntime).not.toHaveBeenCalled()
  })

  it('returns a clear error when deleting an app-managed runtime fails', async () => {
    mocks.planRuntimeUninstall.mockReturnValue({
      removable: true,
      generation: 'runtime-aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa',
    })
    mocks.uninstallRuntime.mockImplementationOnce(() => { throw new Error('卸载运行时失败: EACCES') })
    await expect(mocks.handlers.get('ipc:sdk.uninstallRuntime')!({})).resolves.toEqual({
      ok: false,
      error: '卸载运行时失败: EACCES',
    })
    expect(mocks.sendEvent).not.toHaveBeenCalled()
  })

  it('blocks npm and runtime management in WSL mode', async () => {
    mocks.runtime.mockReturnValue({ mode: 'wsl', distro: 'Debian' })
    await expect(mocks.handlers.get('ipc:sdk.installNpm')!({})).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('WSL'),
    })
    await expect(mocks.handlers.get('ipc:sdk.upgradeNpm')!({})).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('WSL'),
    })
    await expect(mocks.handlers.get('ipc:sdk.uninstallNpm')!({})).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('WSL'),
    })
    await expect(mocks.handlers.get('ipc:sdk.uninstallRuntime')!({})).resolves.toEqual({
      ok: false,
      error: expect.stringContaining('WSL'),
    })
    expect(mocks.installNpm).not.toHaveBeenCalled()
    expect(mocks.upgradeNpm).not.toHaveBeenCalled()
    expect(mocks.uninstallNpm).not.toHaveBeenCalled()
    expect(mocks.uninstallRuntime).not.toHaveBeenCalled()
  })

  it('rejects concurrent npm operations while one is running', async () => {
    mocks.getAllWindows.mockReturnValue([])
    let release!: () => void
    mocks.installNpm.mockImplementationOnce(() => new Promise<string>((resolve) => {
      release = () => resolve('fake-npm-cli.js')
    }))
    const first = mocks.handlers.get('ipc:sdk.installNpm')!({})
    await vi.waitFor(() => expect(mocks.installNpm).toHaveBeenCalledOnce())
    await expect(mocks.handlers.get('ipc:sdk.upgradeNpm')!({})).resolves.toMatchObject({ ok: false })
    await expect(mocks.handlers.get('ipc:sdk.uninstallNpm')!({})).resolves.toMatchObject({ ok: false })
    await expect(mocks.handlers.get('ipc:sdk.uninstallRuntime')!({})).resolves.toMatchObject({ ok: false })
    release()
    await expect(first).resolves.toMatchObject({ ok: true })
    expect(mocks.upgradeNpm).not.toHaveBeenCalled()
    expect(mocks.uninstallNpm).not.toHaveBeenCalled()
  })
})

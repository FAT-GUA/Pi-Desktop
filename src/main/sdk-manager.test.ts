import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  failPublish: false,
  spawn: vi.fn(),
  download: vi.fn(),
  userDataDir: '',
  runtime: vi.fn(),
  assertWsl: vi.fn(),
}))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const simulated = {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (mocks.failPublish && to.endsWith('current.json')) throw new Error('rename denied')
      fs.renameSync(from, to)
    },
  }
  return { ...simulated, default: simulated }
})
vi.mock('electron', () => ({ app: { getPath: () => mocks.userDataDir } }))
vi.mock('child_process', () => ({ default: { spawn: mocks.spawn, spawnSync: vi.fn() }, spawn: mocks.spawn, spawnSync: vi.fn() }))
vi.mock('./wsl/sdk-resolve', () => ({
  resolveWslActiveSdk: vi.fn(),
  assertWslSdkAvailable: mocks.assertWsl,
  invalidateWslSdkResolveCache: vi.fn(),
}))
vi.mock('./wsl/wsl-exec', () => ({ invalidateWslEnvCaches: vi.fn() }))
vi.mock('./sdk-manager-npm', () => ({ downloadLazyNpm: mocks.download }))
vi.mock('./wsl/runtime-config', () => ({ getAgentRuntimeConfig: mocks.runtime }))
vi.mock('./operation-events', () => ({ emitOperationEvent: vi.fn() }))

import {
  commitVersionInstall,
  finalizeVersionInstall,
  installVersion,
  invalidateSdkManagerCaches,
  isInstalling,
  listRegistryVersionsCached,
  readSdkStatus,
  rollbackVersionInstall,
  switchTo,
} from './sdk-manager'
import { readSdkSelection, resolveActiveSdk, type SdkKind } from './sdk-loader'
import { confirmSdkSelection } from './sdk-selection-transaction'
import { getActiveSdkModule, probeSelectedSdk } from './ipc/sdk-session'

const cli = '/fake/npm-cli.js'
const current = () => join(mocks.userDataDir, 'sdk', 'current.json')
const runtime = () => join(mocks.userDataDir, 'runtime')
const active = () => resolveActiveSdk(mocks.userDataDir)
const candidate = () => {
  const args = mocks.spawn.mock.calls.at(-1)![1] as string[]
  return args[args.indexOf('--prefix') + 1]
}

function writeSdk(prefix: string, version: string, marker = version, windows = false) {
  const root = join(prefix, windows ? '' : 'lib', 'node_modules', '@earendil-works', 'pi-coding-agent')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-coding-agent', version, type: 'module', exports: './index.js',
  }))
  writeFileSync(join(root, 'index.js'), `export const marker = ${JSON.stringify(marker)};\n` + (marker === 'broken' ? '' : `
    export function getAgentDir() {}
    ${marker === 'no-bus' ? '' : `export function createEventBus() {
      if (marker === 'bad-bus') throw new Error('event bus failed')
      return { on() {}, emit() {} }
    }`}
    export const SessionManager = { create() {} }
    export class ModelRuntime {}
    export function createAgentSessionRuntime() {}
    export function createAgentSessionServices() {}
    export function createAgentSessionFromServices() {}
  `))
}

function npmResult(result: number | Error, prepare?: (prefix: string) => void) {
  mocks.spawn.mockImplementationOnce((_cmd, args: string[]) => {
    const child = new EventEmitter()
    prepare?.(args[args.indexOf('--prefix') + 1])
    queueMicrotask(() => child.emit(result instanceof Error ? 'error' : 'close', result))
    return child
  })
}

function npmSuccess(version: string, marker = version, windows = false) {
  npmResult(0, (prefix) => writeSdk(prefix, version, marker, windows))
}

function prepareLegacy() {
  writeSdk(runtime(), '1.0.0', 'stable')
  mkdirSync(join(mocks.userDataDir, 'sdk'), { recursive: true })
  writeFileSync(current(), JSON.stringify({ active: 'user' }))
}

const verify = (target: SdkKind) => probeSelectedSdk(target, mocks.userDataDir)
async function upgrade(version: string, verifySelection = verify, restartWorker = async (_target: SdkKind) => {}) {
  const rollbackTarget = readSdkSelection(mocks.userDataDir)
  const installed = await installVersion(version, vi.fn())
  try {
    return await confirmSdkSelection({
      target: 'user', targetVersion: version, rollbackTarget, restartWorker, verifySelection,
      commitSelection: () => commitVersionInstall(installed.userDir),
      rollbackSelection: rollbackVersionInstall,
    })
  } finally {
    finalizeVersionInstall(installed.userDir)
  }
}

beforeEach(() => {
  mocks.userDataDir = mkdtempSync(join(tmpdir(), 'pi-sdk-generation-'))
  mocks.failPublish = false
  mocks.spawn.mockReset()
  mocks.download.mockReset().mockResolvedValue(cli)
  mocks.runtime.mockReset().mockReturnValue({ mode: 'host' })
  invalidateSdkManagerCaches()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  rmSync(mocks.userDataDir, { recursive: true, force: true })
})

describe('independent runtime upgrades', () => {
  it.each(['win32', 'linux'] as const)('loads the %s npm prefix on first install', async (platform) => {
    npmSuccess('1.3.0', 'new', platform === 'win32')
    await upgrade('1.3.0', async (target) => {
      expect(existsSync(current())).toBe(false)
      expect(active().entryPath).toContain(candidate())
      return verify(target)
    })
    const prefix = candidate()
    expect(prefix).toMatch(/^.+[/\\]runtime[/\\]runtime-[0-9a-f-]+$/)
    expect(mocks.spawn).toHaveBeenCalledWith(process.execPath,
      [cli, 'install', '-g', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', prefix, '@earendil-works/pi-coding-agent@1.3.0'],
      expect.objectContaining({ windowsHide: true, env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: '1' }) }),
    )
    expect(readSdkStatus(mocks.userDataDir)).toMatchObject({ runtimeVersion: '1.3.0', globalVersion: null })
    expect(isInstalling()).toBe(false)
  })

  it('imports distinct ESM graphs, retaining the last generation and retiring only its predecessor', async () => {
    npmSuccess('1.0.0', 'one')
    await upgrade('1.0.0')
    const old = candidate()
    const oldEntry = active().entryPath
    const oldPointer = readFileSync(current(), 'utf8')
    expect(await getActiveSdkModule(mocks.userDataDir)).toMatchObject({ marker: 'one' })
    const unrelated = join(runtime(), 'runtime-aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa')
    mkdirSync(unrelated)
    npmSuccess('2.0.0', 'two')
    await upgrade('2.0.0', async (target) => {
      expect(existsSync(old)).toBe(true)
      expect(active().entryPath).not.toBe(oldEntry)
      expect(readFileSync(current(), 'utf8')).toBe(oldPointer)
      // A new loader instance simulates restart during verification, without the override.
      vi.resetModules()
      const fresh = await import('./sdk-loader')
      expect(fresh.resolveActiveSdk(mocks.userDataDir).entryPath).toBe(oldEntry)
      expect(await getActiveSdkModule(mocks.userDataDir)).toMatchObject({ marker: 'two' })
      return verify(target)
    })
    const second = candidate()
    expect(existsSync(old)).toBe(true)
    expect(JSON.parse(readFileSync(current(), 'utf8'))).toEqual({
      active: 'user', userDir: basename(second), previousUserDir: basename(old),
    })
    npmSuccess('3.0.0')
    await upgrade('3.0.0')
    expect(existsSync(second)).toBe(true)
    expect(existsSync(old)).toBe(false)
    expect(existsSync(unrelated)).toBe(true)
    expect(existsSync(candidate())).toBe(true)
  })

  it('rolls back the worker and candidate when publishing the verified pointer fails', async () => {
    npmSuccess('1.0.0')
    await upgrade('1.0.0')
    const old = active()
    const before = readFileSync(current(), 'utf8')
    const restarts: string[] = []
    npmSuccess('2.0.0')
    mocks.failPublish = true
    await expect(upgrade('2.0.0', verify, async () => { restarts.push(active().entryPath) }))
      .rejects.toThrow('目标失败: rename denied；已回滚到 user')
    mocks.failPublish = false
    expect(restarts).toEqual([expect.stringContaining(candidate()), old.entryPath])
    expect(readFileSync(current(), 'utf8')).toBe(before)
    expect(readdirSync(join(mocks.userDataDir, 'sdk'))).toEqual(['current.json'])
    expect(existsSync(candidate())).toBe(false)
    expect(active()).toEqual(old)
    expect(isInstalling()).toBe(false)
    npmSuccess('2.0.0')
    await upgrade('2.0.0')
  })

  it.each([['no-bus', 'SDK 缺少 createEventBus export'], ['bad-bus', 'event bus failed']])(
    'rejects an otherwise valid SDK with %s without starting a project', async (marker, message) => {
      npmSuccess('1.0.0')
      await upgrade('1.0.0')
      const old = active()
      const before = readFileSync(current(), 'utf8')
      npmSuccess('2.0.0', marker)
      await expect(upgrade('2.0.0')).rejects.toThrow(message)
      expect(active()).toEqual(old)
      expect(readFileSync(current(), 'utf8')).toBe(before)
      expect(existsSync(old.entryPath)).toBe(true)
      expect(existsSync(candidate())).toBe(false)
    },
  )

  it.each(['same', 'legacy', 'unrelated', 'link'])('does not retire a %s directory from an invalid pointer', async (kind) => {
    npmSuccess('1.0.0')
    await upgrade('1.0.0')
    const old = candidate()
    const other = join(runtime(), 'runtime-aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa')
    const external = join(mocks.userDataDir, 'external')
    writeSdk(external, '9.0.0')
    writeSdk(runtime(), '0.1.0')
    if (kind === 'link') symlinkSync(external, other, 'junction')
    else mkdirSync(other)
    const previousUserDir = kind === 'same' ? basename(old) : kind === 'legacy' ? 'lib' : basename(other)
    writeFileSync(current(), JSON.stringify({ active: 'user', userDir: basename(old), previousUserDir }))
    npmSuccess('2.0.0')
    await upgrade('2.0.0')
    for (const path of [old, other, join(runtime(), 'lib'), join(external, 'lib')]) expect(existsSync(path)).toBe(true)
  })

  it.each(['legacy', 'generation'])('restores the %s module and restarts on failed real import validation', async (layout) => {
    if (layout === 'legacy') prepareLegacy()
    else {
      npmSuccess('1.0.0', 'stable')
      await upgrade('1.0.0')
    }
    const old = active()
    const oldFile = readFileSync(current(), 'utf8')
    const oldModule = readFileSync(old.entryPath, 'utf8')
    const restarts: string[] = []
    const checked: string[] = []
    npmSuccess('2.0.0', 'broken')
    await expect(upgrade('2.0.0', async (target) => {
      const module = await getActiveSdkModule(mocks.userDataDir)
      checked.push(Reflect.get(module, 'marker'))
      return verify(target)
    }, async () => { restarts.push(active().entryPath) })).rejects.toThrow('目标失败: SDK 缺少 getAgentDir export；已回滚到 user')
    expect(checked).toEqual(['broken', 'stable'])
    expect(restarts).toEqual([expect.stringContaining(candidate()), old.entryPath])
    expect(active()).toEqual(old)
    expect(readFileSync(old.entryPath, 'utf8')).toBe(oldModule)
    expect(readFileSync(current(), 'utf8')).toBe(oldFile)
    expect(existsSync(candidate())).toBe(false)
    expect(isInstalling()).toBe(false)
    npmSuccess('2.0.0', 'retry')
    await expect(upgrade('2.0.0')).resolves.toMatchObject({ version: '2.0.0' })
  })

  it('restores the uninstalled state without trying to start or import a nonexistent previous SDK', async () => {
    npmSuccess('2.0.0', 'broken')
    const probe = vi.fn(verify)
    const restart = vi.fn(async (_target: SdkKind) => {})
    await expect(upgrade('2.0.0', probe, restart)).rejects.toThrow('SDK 缺少 getAgentDir export')
    expect(probe).toHaveBeenCalledOnce()
    expect(restart).toHaveBeenLastCalledWith('builtin')
    expect(existsSync(current())).toBe(false)
    expect(existsSync(candidate())).toBe(false)
    expect(readSdkStatus(mocks.userDataDir)).toMatchObject({ runtimeVersion: null, npmAvailable: true })
  })

  it('holds the lock through confirmation and ignores unrelated or unsafe finalize calls', async () => {
    prepareLegacy()
    npmSuccess('2.0.0')
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const probe = vi.fn(async (target: SdkKind) => { await blocked; return verify(target) })
    const first = upgrade('2.0.0', probe)
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce())
    finalizeVersionInstall('../runtime')
    finalizeVersionInstall('')
    expect(isInstalling()).toBe(true)
    await expect(installVersion('3.0.0', vi.fn())).rejects.toThrow('正在安装')
    await expect(switchTo({ kind: 'user' })).rejects.toThrow('正在安装')
    expect(mocks.spawn).toHaveBeenCalledOnce()
    release()
    await first
    expect(isInstalling()).toBe(false)
    expect(existsSync(candidate())).toBe(true)
    npmSuccess('3.0.0')
    await upgrade('3.0.0')
  })

  it.each([
    ['download', 'download failed'],
    ['exit', 'npm 退出码 1'],
    ['sync', 'npm 启动失败: sync failed'],
    ['async', 'npm 启动失败: async failed'],
    ['missing', '独立环境入口缺失'],
    ['wrong version', '预期 2.0.0，实际 1.0.0'],
  ])('leaves the legacy runtime intact on %s failure and allows a retry', async (failure, message) => {
    prepareLegacy()
    const old = active()
    const before = readFileSync(current(), 'utf8')
    if (failure === 'download') mocks.download.mockRejectedValueOnce(new Error('download failed'))
    if (failure === 'exit') npmResult(1)
    if (failure === 'sync') mocks.spawn.mockImplementationOnce(() => { throw new Error('sync failed') })
    if (failure === 'async') npmResult(new Error('async failed'))
    if (failure === 'missing') npmResult(0)
    if (failure === 'wrong version') npmSuccess('1.0.0')
    await expect(installVersion('2.0.0', vi.fn())).rejects.toThrow(message)
    expect(active()).toEqual(old)
    expect(readFileSync(current(), 'utf8')).toBe(before)
    if (failure !== 'download') expect(existsSync(candidate())).toBe(false)
    expect(isInstalling()).toBe(false)
    npmSuccess('2.0.0')
    await upgrade('2.0.0')
    expect(existsSync(old.entryPath)).toBe(true)
  })

  it('kills a hung npm without waiting for close and releases the lock', async () => {
    vi.useFakeTimers()
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() })
    mocks.spawn.mockReturnValueOnce(child)
    const failed = expect(installVersion('2.0.0', vi.fn())).rejects.toThrow('npm install timeout')
    await vi.advanceTimersByTimeAsync(300_000)
    await failed
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(existsSync(candidate())).toBe(false)
    expect(isInstalling()).toBe(false)
    npmSuccess('2.0.0')
    await upgrade('2.0.0')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('refuses a host global switch and leaves the host pointer untouched for WSL', async () => {
    prepareLegacy()
    const before = readFileSync(current(), 'utf8')
    await expect(switchTo({ kind: 'global' })).rejects.toThrow('全局 Pi 不可用')
    mocks.runtime.mockReturnValue({ mode: 'wsl', distro: 'Debian' })
    await switchTo({ kind: 'global' })
    expect(mocks.assertWsl).toHaveBeenCalledWith('Debian', { refresh: true })
    expect(readFileSync(current(), 'utf8')).toBe(before)
  })

  it('retries a failed registry lookup immediately and caches the successful result', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      ok: true, json: async () => ({ versions: { '2.0.0': {} }, 'dist-tags': { latest: '2.0.0' } }),
    })
    vi.stubGlobal('fetch', fetch)
    expect(await listRegistryVersionsCached()).toEqual({ versions: [], latest: null })
    expect(await listRegistryVersionsCached()).toEqual({ versions: ['2.0.0'], latest: '2.0.0' })
    expect(await listRegistryVersionsCached()).toMatchObject({ latest: '2.0.0' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

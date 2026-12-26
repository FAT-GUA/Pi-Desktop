import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

const mocks = vi.hoisted(() => ({
  fork: vi.fn(),
  resolveUtilityEntry: vi.fn(() => 'C:\\app\\preview.mjs'),
  resolveActiveSdk: vi.fn(() => ({ kind: 'builtin' as const, entryPath: 'builtin' })),
  isWslRuntimeActive: vi.fn(() => false),
  resolveLazyNpmCommand: vi.fn(),
  downloadLazyNpm: vi.fn(),
  ensureLazyNpm: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => 'C:\\data') },
  utilityProcess: { fork: mocks.fork },
}))
vi.mock('./utility-entry-path', () => ({ resolveUtilityEntry: mocks.resolveUtilityEntry }))
vi.mock('./sdk-loader', () => ({ resolveActiveSdk: mocks.resolveActiveSdk }))
vi.mock('./wsl/runtime-config', () => ({ isWslRuntimeActive: mocks.isWslRuntimeActive }))
vi.mock('./operation-events', () => ({ emitOperationEvent: vi.fn() }))
vi.mock('./sdk-manager-npm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sdk-manager-npm')>()
  return {
    ...actual,
    resolveLazyNpmCommand: mocks.resolveLazyNpmCommand,
    downloadLazyNpm: mocks.downloadLazyNpm,
    ensureLazyNpm: mocks.ensureLazyNpm,
  }
})

import { SessionPreviewProcess } from './session-preview-process'

function fakeProcess() {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: PassThrough
    stderr: PassThrough
    postMessage: ReturnType<typeof vi.fn>
    kill: ReturnType<typeof vi.fn>
  }
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.postMessage = vi.fn()
  proc.kill = vi.fn()
  return proc
}

describe('Host session preview process lifecycle', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.stubEnv('PI_OFFLINE', '')
    mocks.fork.mockReset()
    mocks.resolveActiveSdk.mockReset()
    mocks.resolveActiveSdk.mockReturnValue({ kind: 'builtin', entryPath: 'builtin' })
    mocks.isWslRuntimeActive.mockReset()
    mocks.isWslRuntimeActive.mockReturnValue(false)
    mocks.resolveLazyNpmCommand.mockReset()
    mocks.resolveLazyNpmCommand.mockResolvedValue([process.execPath, '/data/npm-cli.js'])
    mocks.downloadLazyNpm.mockReset()
    mocks.ensureLazyNpm.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('does not create unhandled rejections when stopped while idle or stopped repeatedly', async () => {
    const preview = new SessionPreviewProcess()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)

    try {
      preview.stop()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])

      preview.stop()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('routes settings writes through the host preview process without an AgentSession', async () => {
    const proc = fakeProcess()
    const preview = new SessionPreviewProcess()
    mocks.fork.mockReturnValueOnce(proc)

    const request = preview.setPiSettings({ defaultProvider: 'openai', defaultModel: 'gpt-5' }, 'C:\\Project')
    await vi.waitFor(() => expect(proc.postMessage).toHaveBeenCalledOnce())
    const message = proc.postMessage.mock.calls[0][0] as { requestId: string }
    proc.emit('message', { requestId: message.requestId, ok: true, result: null })

    await expect(request).resolves.toBeNull()
    expect(proc.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'pi.settings.set',
      payload: {
        cwd: 'C:\\Project',
        patch: { defaultProvider: 'openai', defaultModel: 'gpt-5' },
      },
    }))
  })

  it('sends the app-managed npm CLI with package updates so host /usr/bin/npm is never used', async () => {
    const proc = fakeProcess()
    const preview = new SessionPreviewProcess()
    mocks.fork.mockReturnValueOnce(proc)

    const request = preview.packageOp({ op: 'update', cwd: 'C:\\Project', agentDir: 'C:\\Agent' })
    await vi.waitFor(() => expect(proc.postMessage).toHaveBeenCalledOnce())
    const message = proc.postMessage.mock.calls[0][0] as { requestId: string; payload: Record<string, unknown> }
    expect(message.payload).toMatchObject({ npmCommand: [process.execPath, '/data/npm-cli.js'] })
    proc.emit('message', { requestId: message.requestId, ok: true, result: { ok: true, updated: [] } })
    await expect(request).resolves.toEqual({ ok: true, updated: [] })
  })

  it('turns a npm spawn ENOENT from the preview process into a friendly error', async () => {
    const proc = fakeProcess()
    const preview = new SessionPreviewProcess()
    mocks.fork.mockReturnValueOnce(proc)

    const request = preview.packageOp({ op: 'install', cwd: 'C:\\Project', agentDir: 'C:\\Agent', source: 'npm:a' })
    await vi.waitFor(() => expect(proc.postMessage).toHaveBeenCalledOnce())
    const message = proc.postMessage.mock.calls[0][0] as { requestId: string }
    proc.emit('message', { requestId: message.requestId, ok: false, error: `spawn ${process.execPath} ENOENT` })
    await expect(request).rejects.toThrow('npm 启动失败')
  })

  it('fails package ops with an install-npm hint and never downloads when npm is missing', async () => {
    const preview = new SessionPreviewProcess()
    mocks.resolveLazyNpmCommand.mockRejectedValue(new Error('未安装 npm，请先在 设置 → 运行时 安装 npm'))
    await expect(preview.packageOp({ op: 'install', cwd: 'C:\\Project', agentDir: 'C:\\Agent', source: 'npm:a' }))
      .rejects.toThrow('未安装 npm，请先在 设置 → 运行时 安装 npm')
    await expect(preview.installExtensionPackage({ cwd: 'C:\\Project', agentDir: 'C:\\Agent', source: 'npm:b' }))
      .rejects.toThrow('未安装 npm')
    expect(mocks.fork).not.toHaveBeenCalled()
    expect(mocks.downloadLazyNpm).not.toHaveBeenCalled()
    expect(mocks.ensureLazyNpm).not.toHaveBeenCalled()
    expect(mocks.resolveLazyNpmCommand).toHaveBeenCalledTimes(2)
  })

  it('skips npm resolution for offline update checks', async () => {
    vi.stubEnv('PI_OFFLINE', '1')
    const proc = fakeProcess()
    const preview = new SessionPreviewProcess()
    mocks.fork.mockReturnValueOnce(proc)

    const request = preview.packageOp({ op: 'checkUpdates', cwd: 'C:\\Project', agentDir: 'C:\\Agent' })
    await vi.waitFor(() => expect(proc.postMessage).toHaveBeenCalledOnce())
    const message = proc.postMessage.mock.calls[0][0] as { requestId: string; payload: Record<string, unknown> }
    expect(message.payload).not.toHaveProperty('npmCommand')
    expect(mocks.resolveLazyNpmCommand).not.toHaveBeenCalled()
    proc.emit('message', { requestId: message.requestId, ok: true, result: { ok: true, updates: [] } })
    await expect(request).resolves.toEqual({ ok: true, updates: [] })
  })

  it('rejects a request when stop fires while a deferred active-SDK resolution is in progress', async () => {
    vi.useFakeTimers()
    const proc = fakeProcess()
    const preview = new SessionPreviewProcess()
    let release!: () => void
    const activeSdk = new Promise<{ kind: 'builtin'; entryPath: string }>((resolve) => {
      release = () => resolve({ kind: 'builtin', entryPath: 'builtin' })
    })
    mocks.fork.mockReturnValueOnce(proc)
    mocks.resolveActiveSdk.mockReturnValueOnce(activeSdk as unknown as ReturnType<typeof mocks.resolveActiveSdk>)

    const request = preview.listSessions('/foreground')
    await vi.waitFor(() => expect(mocks.resolveActiveSdk).toHaveBeenCalledOnce())
    preview.stop()
    release()

    await expect(request).rejects.toThrow('Preview process stopped')
    expect(proc.kill).toHaveBeenCalledOnce()
    expect(proc.postMessage).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    expect(preview.inspectLifecycleForTest()).toEqual({ process: false, pending: 0 })
  })
})

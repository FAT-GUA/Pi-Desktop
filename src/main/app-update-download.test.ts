import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const electron = vi.hoisted(() => {
  const window = {
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  }
  return {
    getPath: vi.fn(() => join(tmpdir(), 'pi-desktop-update-download-test')),
    fetch: vi.fn(),
    openPath: vi.fn(),
    relaunch: vi.fn(),
    quit: vi.fn(),
    getMainWindow: vi.fn(() => window),
    window,
  }
})

const childProcess = vi.hoisted(() => ({ spawn: vi.fn() }))
const fsMock = vi.hoisted(() => ({ existsSync: vi.fn(() => true) }))
const closeGuard = vi.hoisted(() => ({ allowQuitForAppUpdate: vi.fn() }))

vi.mock('electron', () => ({
  app: {
    getPath: electron.getPath,
    relaunch: electron.relaunch,
    quit: electron.quit,
  },
  net: { fetch: electron.fetch },
  shell: { openPath: electron.openPath },
}))

vi.mock('node:child_process', () => ({
  spawn: childProcess.spawn,
  default: { spawn: childProcess.spawn },
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const actualDefault = (actual as unknown as { default?: Record<string, unknown> }).default ?? actual
  return {
    ...actual,
    existsSync: fsMock.existsSync,
    default: { ...actualDefault, existsSync: fsMock.existsSync },
  }
})

vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn() },
}))

vi.mock('./window', () => ({ getMainWindow: electron.getMainWindow }))
vi.mock('./window-close-guard', () => ({
  allowQuitForAppUpdate: closeGuard.allowQuitForAppUpdate,
}))

import { downloadAndLaunchUpdate } from './app-update-download'

const url = 'https://example.test/pi-desktop-update.exe'
const fileName = 'pi-desktop-update-test.exe'
const rpmUrl = 'https://example.test/Pi-Desktop-0.0.7-x86_64.rpm'
const rpmFileName = 'Pi-Desktop-0.0.7-x86_64.rpm'
const rpmExecPath = '/opt/Pi/pi-desktop-humanities'

const originalPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function response(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-length': String(Buffer.byteLength(body)) },
  })
}

type FakeChild = EventEmitter & {
  stdout: { resume: ReturnType<typeof vi.fn> }
  stderr: EventEmitter
}

function createChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdout = { resume: vi.fn() }
  child.stderr = new EventEmitter()
  return child
}

function mockSpawnExit(code: number | null, stderr = ''): void {
  childProcess.spawn.mockImplementation(() => {
    const child = createChild()
    queueMicrotask(() => {
      if (stderr) child.stderr.emit('data', Buffer.from(stderr))
      child.emit('close', code, null)
    })
    return child
  })
}

function mockSpawnError(code: string): void {
  childProcess.spawn.mockImplementation(() => {
    const child = createChild()
    queueMicrotask(() => {
      const error = Object.assign(new Error(`spawn failed: ${code}`), { code })
      child.emit('error', error)
    })
    return child
  })
}

async function waitForRelaunchTimer(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 250))
}

function sentPhases(): string[] {
  return electron.window.webContents.send.mock.calls.map(
    (call) => (call[1] as { phase: string }).phase,
  )
}

describe('downloadAndLaunchUpdate network wiring', () => {
  beforeEach(async () => {
    electron.fetch.mockReset()
    electron.openPath.mockReset()
    electron.openPath.mockResolvedValue('')
    electron.relaunch.mockReset()
    electron.quit.mockReset()
    electron.getMainWindow.mockClear()
    electron.window.webContents.send.mockReset()
    childProcess.spawn.mockReset()
    fsMock.existsSync.mockReset()
    fsMock.existsSync.mockReturnValue(true)
    closeGuard.allowQuitForAppUpdate.mockReset()
    setPlatform('linux')
    await rm(electron.getPath(), { recursive: true, force: true })
  })

  afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    await rm(electron.getPath(), { recursive: true, force: true })
    vi.unstubAllGlobals()
  })

  it('returns a stable error for a non-2xx download response', async () => {
    electron.fetch.mockResolvedValue(response('server error', 503))

    const result = await downloadAndLaunchUpdate({ url, fileName })

    expect(result).toEqual({ ok: false, error: 'download_http_503' })
    expect(electron.openPath).not.toHaveBeenCalled()
  })

  it('returns a stable error when the download response has no body', async () => {
    electron.fetch.mockResolvedValue(new Response(null, { status: 200 }))

    const result = await downloadAndLaunchUpdate({ url, fileName })

    expect(result).toEqual({ ok: false, error: 'download_http_200' })
    expect(electron.openPath).not.toHaveBeenCalled()
  })

  it('allows a retry after a failed download clears in-flight state', async () => {
    electron.fetch
      .mockResolvedValueOnce(response('server error', 503))
      .mockResolvedValueOnce(response('installer-bytes'))

    const failed = await downloadAndLaunchUpdate({ url, fileName })
    const retried = await downloadAndLaunchUpdate({ url, fileName })

    expect(failed).toEqual({ ok: false, error: 'download_http_503' })
    expect(retried.ok).toBe(true)
    expect(electron.fetch).toHaveBeenCalledTimes(2)
  })

  it('returns shell.openPath failures and permits a retry', async () => {
    electron.fetch
      .mockResolvedValueOnce(response('installer-bytes'))
      .mockResolvedValueOnce(response('installer-bytes-retry'))
    electron.openPath.mockResolvedValueOnce('installer launch failed').mockResolvedValueOnce('')

    const failed = await downloadAndLaunchUpdate({ url, fileName })
    const retried = await downloadAndLaunchUpdate({ url, fileName })

    expect(failed).toEqual({ ok: false, error: 'installer launch failed' })
    expect(retried.ok).toBe(true)
    expect(electron.openPath).toHaveBeenCalledTimes(2)
  })

  it('uses Electron net.fetch while preserving download progress and output', async () => {
    const globalFetch = vi.fn(() => {
      throw new Error('Node global fetch must not be used for updates')
    })
    vi.stubGlobal('fetch', globalFetch)
    electron.fetch.mockResolvedValue(response('installer-bytes'))

    const result = await downloadAndLaunchUpdate({ url, fileName })

    expect(result.ok).toBe(true)
    expect(globalFetch).not.toHaveBeenCalled()
    expect(electron.fetch).toHaveBeenCalledTimes(1)
    expect(electron.fetch).toHaveBeenCalledWith(url, {
      headers: { 'User-Agent': 'pi-desktop', Accept: 'application/octet-stream' },
      redirect: 'follow',
    })
    expect(electron.openPath).toHaveBeenCalledWith(result.path)
    await expect(readFile(result.path!, 'utf8')).resolves.toBe('installer-bytes')
    expect(sentPhases()).toEqual(['downloading', 'downloading', 'launching', 'done'])
    expect(electron.window.webContents.send.mock.calls.at(-1)?.[1]).toMatchObject({
      phase: 'done',
      percent: 100,
    })
  })

  it('still uses shell.openPath for non-rpm Linux packages', async () => {
    electron.fetch.mockResolvedValue(response('deb-bytes'))

    const result = await downloadAndLaunchUpdate({ url, fileName: 'pi-desktop-test.deb' })

    expect(result.ok).toBe(true)
    expect(electron.openPath).toHaveBeenCalledWith(result.path)
    expect(childProcess.spawn).not.toHaveBeenCalled()
  })

  it('makes a downloaded AppImage executable before opening it', async () => {
    electron.fetch.mockResolvedValue(response('appimage-bytes'))

    const result = await downloadAndLaunchUpdate({ url: 'https://example.test/Pi.AppImage', fileName: 'Pi-Desktop-0.1.4-x86_64.AppImage' })

    expect(result.ok).toBe(true)
    expect(electron.openPath).toHaveBeenCalledWith(result.path)
    const { stat } = await import('node:fs/promises')
    const mode = (await stat(result.path!)).mode
    expect(mode & 0o111).not.toBe(0)
  })
})

describe('downloadAndLaunchUpdate Linux rpm install', () => {
  beforeEach(async () => {
    electron.fetch.mockReset()
    electron.openPath.mockReset()
    electron.openPath.mockResolvedValue('')
    electron.relaunch.mockReset()
    electron.quit.mockReset()
    electron.window.webContents.send.mockReset()
    childProcess.spawn.mockReset()
    fsMock.existsSync.mockReset()
    fsMock.existsSync.mockReturnValue(true)
    closeGuard.allowQuitForAppUpdate.mockReset()
    setPlatform('linux')
    await rm(electron.getPath(), { recursive: true, force: true })
  })

  afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    await rm(electron.getPath(), { recursive: true, force: true })
  })

  it('installs the rpm through pkexec dnf and relaunches the installed binary', async () => {
    electron.fetch.mockResolvedValue(response('rpm-bytes'))
    mockSpawnExit(0)

    const result = await downloadAndLaunchUpdate({ url: rpmUrl, fileName: rpmFileName })

    expect(result.ok).toBe(true)
    expect(electron.openPath).not.toHaveBeenCalled()
    expect(childProcess.spawn).toHaveBeenCalledTimes(1)
    expect(childProcess.spawn).toHaveBeenCalledWith(
      '/usr/bin/pkexec',
      ['/usr/bin/dnf', 'install', '-y', '--nogpgcheck', result.path],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    expect(sentPhases()).toEqual(['downloading', 'downloading', 'installing', 'launching', 'done'])
    expect(electron.window.webContents.send.mock.calls[2]?.[1]).toMatchObject({
      phase: 'installing',
      percent: 100,
    })

    await waitForRelaunchTimer()

    expect(closeGuard.allowQuitForAppUpdate).toHaveBeenCalledOnce()
    expect(electron.relaunch).toHaveBeenCalledWith({
      execPath: rpmExecPath,
      args: process.argv.slice(1),
    })
    expect(electron.quit).toHaveBeenCalledOnce()
  })

  it('falls back to default relaunch when the installed rpm binary is missing', async () => {
    electron.fetch.mockResolvedValue(response('rpm-bytes'))
    mockSpawnExit(0)
    fsMock.existsSync.mockReturnValue(false)

    const result = await downloadAndLaunchUpdate({ url: rpmUrl, fileName: rpmFileName })

    expect(result.ok).toBe(true)
    await waitForRelaunchTimer()
    expect(electron.relaunch).toHaveBeenCalledWith()
    expect(electron.quit).toHaveBeenCalledOnce()
  })

  it('reports non-zero dnf exit without relaunching and keeps the old app', async () => {
    electron.fetch.mockResolvedValue(response('rpm-bytes'))
    mockSpawnExit(1, '\u001b[31mError: package conflicts\u001b[0m with installed pi')

    const result = await downloadAndLaunchUpdate({ url: rpmUrl, fileName: rpmFileName })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('installer_failed_1')
    expect(result.error).toContain('package conflicts')
    expect(result.error?.length).toBeLessThan(400)
    expect(sentPhases()).toEqual(['downloading', 'downloading', 'installing', 'error'])
    await waitForRelaunchTimer()
    expect(electron.relaunch).not.toHaveBeenCalled()
    expect(electron.quit).not.toHaveBeenCalled()
    expect(closeGuard.allowQuitForAppUpdate).not.toHaveBeenCalled()
  })

  it('reports cancelled authorization on exit code 126 without relaunching', async () => {
    electron.fetch.mockResolvedValue(response('rpm-bytes'))
    mockSpawnExit(126)

    const result = await downloadAndLaunchUpdate({ url: rpmUrl, fileName: rpmFileName })

    expect(result.ok).toBe(false)
    expect(result.error).toBe('pkexec_authorization_cancelled')
    expect(sentPhases().at(-1)).toBe('error')
    expect(electron.relaunch).not.toHaveBeenCalled()
    expect(electron.quit).not.toHaveBeenCalled()
  })

  it('reports pkexec unavailable on exit code 127 or spawn ENOENT without relaunching', async () => {
    electron.fetch.mockResolvedValue(response('rpm-bytes'))
    mockSpawnExit(127)

    const result127 = await downloadAndLaunchUpdate({ url: rpmUrl, fileName: rpmFileName })
    expect(result127).toEqual({ ok: false, error: 'pkexec_unavailable' })

    electron.fetch.mockResolvedValue(response('rpm-bytes'))
    mockSpawnError('ENOENT')

    const resultMissing = await downloadAndLaunchUpdate({ url: rpmUrl, fileName: rpmFileName })
    expect(resultMissing).toEqual({ ok: false, error: 'pkexec_unavailable' })
    await waitForRelaunchTimer()
    expect(electron.relaunch).not.toHaveBeenCalled()
    expect(electron.quit).not.toHaveBeenCalled()
  })

  it('keeps the in-flight lock during installation and releases it afterwards', async () => {
    electron.fetch.mockResolvedValue(response('rpm-bytes'))
    let child: FakeChild | null = null
    childProcess.spawn.mockImplementation(() => {
      child = createChild()
      return child
    })

    const first = downloadAndLaunchUpdate({ url: rpmUrl, fileName: rpmFileName })
    await vi.waitFor(() => expect(childProcess.spawn).toHaveBeenCalledOnce())

    const concurrent = await downloadAndLaunchUpdate({ url: rpmUrl, fileName: rpmFileName })
    expect(concurrent).toEqual({ ok: false, error: 'download_in_progress' })

    child!.emit('close', 0, null)
    const result = await first
    expect(result.ok).toBe(true)
    await waitForRelaunchTimer()

    electron.fetch.mockResolvedValue(response('rpm-bytes-retry'))
    mockSpawnExit(0)
    const retry = await downloadAndLaunchUpdate({ url: rpmUrl, fileName: rpmFileName })
    expect(retry.ok).toBe(true)
    await waitForRelaunchTimer()
  })
})

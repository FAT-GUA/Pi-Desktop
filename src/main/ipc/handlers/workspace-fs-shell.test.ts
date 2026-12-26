import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shell } from 'electron'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerWorkspaceFsHandlers } from './workspace-fs'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (req: { path: string }) => Promise<unknown>>(),
  runtime: { mode: 'wsl', distro: 'Ubuntu' },
  child: { on: vi.fn(), unref: vi.fn() },
}))
vi.mock('node:child_process', () => {
  const childProcess = { spawn: vi.fn(() => mocks.child), execFile: vi.fn(), execFileSync: vi.fn() }
  return { ...childProcess, default: childProcess }
})
vi.mock('electron', () => ({ shell: { openPath: vi.fn(), showItemInFolder: vi.fn() } }))
vi.mock('../registry', () => ({
  registerHandler: (name: string, handler: (req: { path: string }) => Promise<unknown>) => mocks.handlers.set(name, handler),
  registerHandlerWithSchema: (name: string, _schema: unknown, handler: (req: { path: string }) => Promise<unknown>) => mocks.handlers.set(name, handler),
}))
vi.mock('../../wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => mocks.runtime }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.mocked(shell.openPath).mockReset().mockResolvedValue('')
  vi.mocked(shell.showItemInFolder).mockReset()
  mocks.runtime.mode = 'wsl'
  registerWorkspaceFsHandlers()
})
afterEach(() => vi.restoreAllMocks())

describe('workspace shell file operations', () => {
  it.each([
    ['/home/user/output/实验报告.pdf', '\\\\wsl.localhost\\Ubuntu\\home\\user\\output\\实验报告.pdf'],
    ['/mnt/d/reports/实验报告.pdf', 'D:\\reports\\实验报告.pdf'],
    ['C:\\reports\\report.pdf', 'C:\\reports\\report.pdf'],
    ['\\\\wsl.localhost\\Debian\\home\\user\\report.pdf', '\\\\wsl.localhost\\Debian\\home\\user\\report.pdf'],
  ])('opens and reveals the host path for %s', async (path, expected) => {
    await expect(mocks.handlers.get('ipc:shell.openPath')!({ path })).resolves.toEqual({ ok: true })
    await mocks.handlers.get('ipc:shell.showItemInFolder')!({ path })
    expect(shell.openPath).toHaveBeenCalledWith(expected)
    expect(shell.showItemInFolder).toHaveBeenCalledWith(expected)
  })

  it('surfaces shell failures instead of reporting success', async () => {
    vi.mocked(shell.openPath).mockResolvedValue('File not found')
    await expect(mocks.handlers.get('ipc:shell.openPath')!({ path: '/home/user/missing.pdf' })).resolves.toEqual({ ok: false, error: 'File not found' })
  })

  it('launches xdg-open detached for native Linux files', async ({ onTestFinished }) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const dir = mkdtempSync(join(tmpdir(), 'pi-open-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'report.pdf')
    writeFileSync(file, 'x')
    await expect(mocks.handlers.get('ipc:shell.openPath')!({ path: file })).resolves.toEqual({ ok: true })
    await expect(mocks.handlers.get('ipc:shell.openPath')!({ path: join(dir, 'missing.pdf') })).resolves.toMatchObject({ ok: false })
    expect(spawn).toHaveBeenCalledExactlyOnceWith('xdg-open', [file], { detached: true, stdio: 'ignore' })
    expect(mocks.child.unref).toHaveBeenCalledOnce()
    expect(shell.openPath).not.toHaveBeenCalled()
  })

  it('uses the system shell for native Windows files', async () => {
    mocks.runtime.mode = 'host'
    await mocks.handlers.get('ipc:shell.openPath')!({ path: 'C:\\report.pdf' })
    expect(shell.openPath).toHaveBeenLastCalledWith('C:\\report.pdf')
  })
})

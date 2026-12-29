import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shell } from 'electron'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerWorkspaceFsHandlers } from './workspace-fs'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (req: { path: string; workspaceRoot?: string; cwd?: string; candidateRoots?: string[] }) => Promise<unknown>>(),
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

  it('opens and resolves generated files with CJK, spaces and parentheses outside the project', async ({ onTestFinished }) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const dir = mkdtempSync(join(tmpdir(), 'pi-open-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const folder = join(dir, 'AI工作区', 'AI会话', '匿名评审3 (副本)')
    mkdirSync(folder, { recursive: true })
    const files = ['形象照_微侧身_主推.jpg', '肖像.png', '报告.docx', '报告.pdf', '数据.csv']
    for (const name of files) {
      writeFileSync(join(folder, name), name.endsWith('.png')
        ? Buffer.from([0x89, 0x50, 0x4e, 0x47])
        : Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    }
    for (const name of files) {
      const file = join(folder, name)
      await expect(mocks.handlers.get('ipc:fs.resolvePath')!({ path: file, workspaceRoot: '/project' }))
        .resolves.toMatchObject({ exists: true, path: file })
      await expect(mocks.handlers.get('ipc:shell.openPath')!({ path: file })).resolves.toEqual({ ok: true })
    }
    for (const [index, name] of files.entries()) {
      expect(spawn).toHaveBeenNthCalledWith(index + 1, 'xdg-open', [join(folder, name)], { detached: true, stdio: 'ignore' })
    }
    expect(shell.openPath).not.toHaveBeenCalled()
    await expect(mocks.handlers.get('ipc:fs.resolvePath')!({ path: encodeURI(join(folder, files[0])), workspaceRoot: '/project' }))
      .resolves.toMatchObject({ exists: true, path: join(folder, files[0]) })
  })

  it('resolves relative tool outputs through candidate roots before the workspace', async ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-relative-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const folder = join(dir, 'AI工作区', 'AI会话', '匿名评审3 (副本)')
    mkdirSync(folder, { recursive: true })
    const file = join(folder, '形象照_微侧身_主推.jpg')
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    const project = join(dir, 'project')
    mkdirSync(project, { recursive: true })
    await expect(mocks.handlers.get('ipc:fs.resolvePath')!({
      path: '形象照_微侧身_主推.jpg', workspaceRoot: project, candidateRoots: [folder],
    })).resolves.toEqual({ exists: true, path: file, exact: true, fuzzy: false })
    await expect(mocks.handlers.get('ipc:fs.resolvePath')!({
      path: 'AI会话/匿名评审3 (副本)/形象照_微侧身_主推...jpg', workspaceRoot: project, cwd: join(dir, 'AI工作区'),
    })).resolves.toEqual({ exists: true, path: file, exact: false, fuzzy: true })
    await expect(mocks.handlers.get('ipc:fs.resolvePath')!({
      path: 'AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg', workspaceRoot: project, cwd: join(dir, 'AI工作区'),
    })).resolves.toEqual({ exists: true, path: file, exact: true, fuzzy: false })
  })

  it('uses the system shell for native Windows files', async () => {
    mocks.runtime.mode = 'host'
    await mocks.handlers.get('ipc:shell.openPath')!({ path: 'C:\\report.pdf' })
    expect(shell.openPath).toHaveBeenLastCalledWith('C:\\report.pdf')
  })
})

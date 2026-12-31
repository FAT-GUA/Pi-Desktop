import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const mocks = vi.hoisted(() => ({
  trustedRoot: null as string | null,
  wslRuntime: false,
  watchers: [] as Array<{ path: string; options: unknown; listener: (event: string, filename: string | null) => void; closed: boolean }>,
}))

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  const watch = ((path: string, options: unknown, listener: (event: string, filename: string | null) => void) => {
    const entry = { path: String(path), options, listener, closed: false }
    mocks.watchers.push(entry)
    return { close: () => { entry.closed = true } }
  }) as unknown as typeof actual.watch
  const mod = { ...actual, watch }
  return { ...mod, default: mod }
})
vi.mock('../trusted-workspace', () => ({ getTrustedWorkspaceRoot: () => mocks.trustedRoot }))
vi.mock('../wsl/runtime-config', () => ({
  isWslRuntimeActive: () => mocks.wslRuntime,
  getAgentRuntimeConfig: () => (mocks.wslRuntime ? { mode: 'wsl', distro: 'Ubuntu' } : { mode: 'host', distro: null }),
}))
vi.mock('../wsl/git-delegate', () => ({ runGitInWsl: vi.fn(), runGitInWslAsync: vi.fn() }))

import { readGitWorkspaceSnapshot } from '../git-workspace'
import { refreshGitWorkspaceWatch, stopGitWorkspaceWatch } from '../git-workspace-watch'

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
const dirs: string[] = []
const lines = (edit: (n: number) => string) => Array.from({ length: 30 }, (_, i) => edit(i + 1)).join('\n') + '\n'

function repo(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'pi-git-hard-')))
  dirs.push(dir)
  git(dir, 'init', '-q')
  git(dir, 'config', 'user.email', 't@example.com')
  git(dir, 'config', 'user.name', 'T')
  writeFileSync(join(dir, 'a.txt'), lines((n) => `line ${n}`))
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

beforeEach(() => {
  mocks.trustedRoot = null
  mocks.wslRuntime = false
  mocks.watchers.length = 0
})
afterEach(() => {
  stopGitWorkspaceWatch()
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('R11 watch real git metadata', () => {
  const win = () => {
    const send = vi.fn()
    return { send, win: { isDestroyed: () => false, webContents: { send } } as never }
  }

  it('should_watch_git_dir_once_when_repository_is_plain', async () => {
    const dir = repo()
    mocks.trustedRoot = dir
    await refreshGitWorkspaceWatch(win().win)
    expect(mocks.watchers.map((watcher) => resolve(watcher.path))).toEqual([join(dir, '.git')])
  })

  it('should_notify_when_worktree_index_or_shared_refs_change', async () => {
    const dir = repo()
    const worktree = `${dir}-wt`
    dirs.push(worktree)
    git(dir, 'worktree', 'add', '-q', worktree)
    expect(readFileSync(join(worktree, '.git'), 'utf8')).toMatch(/^gitdir:/)
    mocks.trustedRoot = worktree
    const { send, win: window } = win()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await refreshGitWorkspaceWatch(window)

    const live = mocks.watchers.filter((watcher) => !watcher.closed)
    expect(live.map((watcher) => resolve(watcher.path))).toEqual([join(dir, '.git')])
    live[0].listener('change', 'worktrees/' + worktree.split(/[\\/]/).pop() + '/index')
    vi.advanceTimersByTime(400)
    expect(send).toHaveBeenCalledWith('ipc:git-workspace-changed', { cwd: worktree })
    live[0].listener('change', 'refs/heads/main.lock')
    live[0].listener('change', 'refs/heads/main')
    vi.advanceTimersByTime(400)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('should_install_only_latest_project_watch_when_project_switches_during_resolution', async () => {
    const a = repo()
    const b = repo()
    mocks.trustedRoot = a
    const first = refreshGitWorkspaceWatch(win().win)
    mocks.trustedRoot = b
    const second = refreshGitWorkspaceWatch(win().win)
    await Promise.all([first, second])
    const live = mocks.watchers.filter((watcher) => !watcher.closed)
    expect(live.map((watcher) => resolve(watcher.path))).toEqual([join(b, '.git')])
  })

  it('should_close_watchers_and_pending_notification_when_stopped', async () => {
    const dir = repo()
    mocks.trustedRoot = dir
    const { send, win: window } = win()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await refreshGitWorkspaceWatch(window)
    mocks.watchers[0].listener('change', 'index')
    stopGitWorkspaceWatch()
    vi.advanceTimersByTime(1000)
    expect(mocks.watchers.every((watcher) => watcher.closed)).toBe(true)
    expect(send).not.toHaveBeenCalled()
  })

  it('should_not_use_host_watch_when_workspace_is_wsl_unc', async () => {
    mocks.trustedRoot = '\\\\wsl.localhost\\Ubuntu\\home\\u\\p'
    await refreshGitWorkspaceWatch(win().win)
    expect(mocks.watchers).toHaveLength(0)
  })
})

describe('readGitWorkspaceSnapshot untracked files and directories', () => {
  it('should_expand_untracked_directory_files_and_include_line_diffs', async () => {
    const dir = repo()
    mkdirSync(join(dir, 'src', 'new-dir'), { recursive: true })
    writeFileSync(join(dir, 'src', 'new-dir', 'created.ts'), 'export const x = 1\nexport const y = 2\n')

    const snap = await readGitWorkspaceSnapshot(dir)
    expect(snap.isRepo).toBe(true)
    expect(snap.status).toContain('?? src/new-dir/created.ts')
    expect(snap.raw).toContain('diff --git a/src/new-dir/created.ts b/src/new-dir/created.ts')
    expect(snap.raw).toContain('@@ -0,0 +1,2 @@')
    expect(snap.raw).toContain('+export const x = 1')
    expect(snap.raw).toContain('+export const y = 2')
  })
})


import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mainLabel } from '@shared/main-labels'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../config-store', () => ({
  configStore: {
    get: vi.fn(() => undefined),
  },
}))

import { readGitWorkspaceSnapshot } from '../git-workspace'

const tempDirs: string[] = []

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pi-desktop-git-'))
  tempDirs.push(dir)
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] })
  git(['init', '-q'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'test'])
  writeFileSync(join(dir, 'a.txt'), 'hello\n')
  git(['add', '.'])
  git(['commit', '-q', '-m', 'init'])
  return dir
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('git-workspace host mode', () => {
  it('readGitWorkspaceSnapshot reports not-a-repo for a plain directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-desktop-notrepo-'))
    tempDirs.push(dir)
    const r = await readGitWorkspaceSnapshot(dir)
    expect(r.isRepo).toBe(false)
    // The message follows the app language (packages/shared/main-labels.ts).
    expect([mainLabel('zh', 'git.notRepo'), mainLabel('en', 'git.notRepo'), mainLabel('ru', 'git.notRepo'), mainLabel('ja', 'git.notRepo')]).toContain(
      r.message,
    )
  })

  it('readGitWorkspaceSnapshot returns repo metadata', async () => {
    const dir = makeRepo()
    const snap = await readGitWorkspaceSnapshot(dir)
    expect(snap.isRepo).toBe(true)
    expect(snap.branch).toMatch(/^(master|main)$/)
    expect(typeof snap.raw).toBe('string')
    expect(typeof snap.stagedRaw).toBe('string')
    expect(typeof snap.status).toBe('string')
    expect(snap.log).toContain('init')
  })

  it('readGitWorkspaceSnapshot_keeps_staged_and_untracked_diffs', async () => {
    const dir = makeRepo()
    writeFileSync(join(dir, 'a.txt'), 'hello\nworld\n')
    execFileSync('git', ['add', 'a.txt'], { cwd: dir, stdio: 'ignore' })
    writeFileSync(join(dir, 'extra.txt'), 'fresh\n')
    const snap = await readGitWorkspaceSnapshot(dir)
    expect(snap.stagedRaw).toContain('world')
    expect(snap.status).toContain('extra.txt')
    expect(snap.raw).toContain('fresh')
  })
})

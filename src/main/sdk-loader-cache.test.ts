import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discoverGlobalPiCodingAgentRoot } from './global-sdk-resolve'
import { clearGlobalSdkPathCache, listManagedLegacyRuntimeEntries, readSdkSelection, resolveActiveSdk, resolveUserSdkPath } from './sdk-loader'

vi.mock('./global-sdk-resolve', async (importOriginal) => ({
  ...await importOriginal<typeof import('./global-sdk-resolve')>(),
  discoverGlobalPiCodingAgentRoot: vi.fn(() => '/fake/terminal/pi'),
}))

let dir: string
function select(active: string, userDir?: string) {
  const file = join(dir, 'sdk', 'current.json')
  writeFileSync(file, JSON.stringify({ active, userDir }))
  return file
}

function writeSdk(...parts: string[]) {
  const root = join(dir, ...parts, 'node_modules', '@earendil-works', 'pi-coding-agent')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-coding-agent', version: '1.0.0', main: 'index.js',
  }))
  writeFileSync(join(root, 'index.js'), 'export const marker = 1')
  return root
}

beforeEach(() => {
  clearGlobalSdkPathCache()
  dir = mkdtempSync(join(tmpdir(), 'pi-sdk-loader-'))
  mkdirSync(join(dir, 'sdk'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
  expect(discoverGlobalPiCodingAgentRoot).not.toHaveBeenCalled()
})

describe('independent host SDK resolution', () => {
  it('reports not installed for an obsolete global selection, even with terminal Pi available', () => {
    select('global')
    const first = resolveActiveSdk(dir)
    expect(first).toMatchObject({ kind: 'builtin', version: '', entryPath: '', fallbackReason: 'runtime-not-installed' })
    expect(resolveActiveSdk(dir)).toBe(first)
    expect(readSdkSelection(dir)).toEqual({ kind: 'builtin' })
  })

  it.each(['global', 'builtin', 'user'])('recognizes an existing legacy runtime with %s selected', (kind) => {
    select(kind)
    const root = writeSdk('runtime', 'lib')
    expect(resolveActiveSdk(dir)).toMatchObject({ kind: 'user', version: '1.0.0', entryPath: join(root, 'index.js') })
    expect(readSdkSelection(dir)).toEqual({ kind: 'user' })
  })

  it('resolves Windows runtime without current.json and gives it precedence over stale SDK installs', () => {
    writeSdk('sdk', 'current')
    const root = writeSdk('runtime')
    expect(resolveUserSdkPath(dir)).toBe(root)
    expect(readSdkSelection(dir)).toEqual({ kind: 'user' })
  })

  it('identifies app-managed legacy runtime layouts but not a symlinked runtime root', () => {
    writeSdk('runtime', 'lib')
    expect(listManagedLegacyRuntimeEntries(dir)).toEqual(['lib/node_modules'])
    rmSync(join(dir, 'runtime'), { recursive: true, force: true })
    writeSdk('runtime')
    expect(listManagedLegacyRuntimeEntries(dir)).toEqual(['node_modules'])
    const external = join(dir, 'external')
    writeSdk('external', 'lib')
    rmSync(join(dir, 'runtime'), { recursive: true, force: true })
    symlinkSync(external, join(dir, 'runtime'), 'junction')
    expect(listManagedLegacyRuntimeEntries(dir)).toEqual([])
  })

  it('recomputes a historical sdk/<userDir> selection when the config mtime changes', () => {
    select('global')
    expect(resolveActiveSdk(dir).kind).toBe('builtin')
    const root = writeSdk('sdk', 'user-old')
    const file = select('user', 'user-old')
    const future = new Date(Date.now() + 5_000)
    utimesSync(file, future, future)
    expect(resolveActiveSdk(dir).entryPath).toBe(join(root, 'index.js'))
    expect(readSdkSelection(dir)).toEqual({ kind: 'user', userDir: 'user-old' })
  })

  it('rechecks the uninstalled state after the short cache expires', () => {
    vi.useFakeTimers()
    select('global')
    expect(resolveActiveSdk(dir).kind).toBe('builtin')
    writeSdk('sdk', 'current')
    vi.advanceTimersByTime(31_000)
    expect(resolveActiveSdk(dir).kind).toBe('user')
  })

  it.each(['..', '../other', '..\\other', '/absolute'])('never resolves unsafe pointer %s', (pointer) => {
    writeSdk()
    writeSdk('other')
    select('user', pointer)
    expect(resolveUserSdkPath(dir, pointer)).toBeNull()
    expect(resolveActiveSdk(dir).kind).toBe('builtin')
  })
})

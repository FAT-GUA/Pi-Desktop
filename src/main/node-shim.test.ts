import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBundledNodeShim, hasNodeOnPath, posixNodeShimScript } from './node-shim'

describe('ensureBundledNodeShim', () => {
  it('creates a POSIX node shim and prepends it to PATH when node is absent', () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-node-shim-'))
    try {
      const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' }
      const dir = ensureBundledNodeShim({ baseDir: root, platform: 'linux', execPath: '/opt/Pi/pi-desktop-humanities', env })
      expect(dir).toBe(join(root, 'bin'))
      expect(env.PATH).toContain(`${dir}:/usr/bin:/bin`)
      expect(posixNodeShimScript('/opt/Pi/pi-desktop-humanities')).toContain("ELECTRON_RUN_AS_NODE=1")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('only treats node.exe (not a .cmd wrapper) as usable on Windows', () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-node-shim-'))
    const fakeBin = join(root, 'system-bin')
    try {
      mkdirSync(fakeBin, { recursive: true })
      writeFileSync(join(fakeBin, 'node.cmd'), '@echo off\r\n')
      expect(hasNodeOnPath(fakeBin, 'win32')).toBe(false)
      writeFileSync(join(fakeBin, 'node.exe'), 'stub')
      expect(hasNodeOnPath(fakeBin, 'win32')).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not shadow an existing node executable on PATH', () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-node-shim-'))
    const fakeBin = join(root, 'system-bin')
    try {
      mkdirSync(fakeBin, { recursive: true })
      const nodePath = join(fakeBin, 'node')
      writeFileSync(nodePath, '#!/bin/sh\n', { mode: 0o755 })
      expect(hasNodeOnPath(fakeBin, 'linux')).toBe(true)
      const env: NodeJS.ProcessEnv = { PATH: fakeBin }
      expect(ensureBundledNodeShim({ baseDir: join(root, 'app'), platform: 'linux', execPath: '/bin/true', env })).toBeNull()
      expect(env.PATH).toBe(fakeBin)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('the shim actually runs the executable in Node mode', () => {
    if (process.platform === 'win32') return
    const root = mkdtempSync(join(tmpdir(), 'pi-node-shim-'))
    try {
      const env: NodeJS.ProcessEnv = { PATH: '/nonexistent' }
      const dir = ensureBundledNodeShim({ baseDir: root, platform: process.platform, execPath: process.execPath, env })
      expect(dir).toBeTruthy()
      const run = spawnSync(join(dir!, 'node'), ['-e', 'process.stdout.write("shim-ok")'], {
        encoding: 'utf8',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
      })
      expect(run.status).toBe(0)
      expect(run.stdout).toBe('shim-ok')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

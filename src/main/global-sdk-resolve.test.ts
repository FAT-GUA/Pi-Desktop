import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resolvePackageEntryPath } from './global-sdk-resolve'

describe('resolvePackageEntryPath', () => {
  it('resolves main and exports entries', () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-sdk-entry-'))
    try {
      writeFileSync(join(root, 'index.js'), '')
      writeFileSync(join(root, 'package.json'), JSON.stringify({ main: './index.js' }))
      expect(resolvePackageEntryPath(root)).toBe(join(root, 'index.js'))
      writeFileSync(join(root, 'package.json'), JSON.stringify({ exports: { '.': { import: './index.js' } } }))
      expect(resolvePackageEntryPath(root)).toBe(join(root, 'index.js'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns null for a missing package or entry', () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-sdk-entry-'))
    try {
      expect(resolvePackageEntryPath(root)).toBeNull()
      writeFileSync(join(root, 'package.json'), JSON.stringify({ main: './missing.js' }))
      expect(resolvePackageEntryPath(root)).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

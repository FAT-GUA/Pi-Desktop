import { describe, expect, it } from 'vitest'
import { detectLocalFilePath, isKnownBareFileName } from './file-kind'

describe('path + suffix file link detection', () => {
  it('requires both a folder path and a file suffix', () => {
    for (const name of ['node', 'npm', 'node.exe', 'node.cmd', 'test-file.md', 'test-image.jpg', 'test-empty.rpm']) {
      expect(detectLocalFilePath(name)).toBeNull()
    }
    for (const path of ['src/main/node-shim.test.ts', './test-file.md', '/tmp/test-image.jpg', '/tmp/bin/node.exe', '../out/report.pdf', 'C:\\work\\report.docx']) {
      expect(detectLocalFilePath(path)).toBe(path)
    }
  })

  it('keeps extensionless paths plain in automatic links', () => {
    expect(detectLocalFilePath('/home/zty/.pi/agent/bin/npm')).toBeNull()
    expect(detectLocalFilePath('~/.config/pi-desktop-humanities/bin/node')).toBeNull()
    expect(detectLocalFilePath('/tmp/bin/node')).toBeNull()
  })

  it('still links absolute document/file paths with ordinary extensions', () => {
    expect(detectLocalFilePath('/home/zty/.pi/agent/skills/cnki-search/SKILL.md')).toBe('/home/zty/.pi/agent/skills/cnki-search/SKILL.md')
  })

  it('supports line suffixes after the extension', () => {
    expect(detectLocalFilePath('src/main/index.ts:12:3')).toBe('src/main/index.ts:12:3')
  })
})

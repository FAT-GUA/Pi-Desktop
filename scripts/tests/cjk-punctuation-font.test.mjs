import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')

describe('CJK full-width punctuation font', () => {
  it('routes curly quotes and full-width punctuation through a CJK face before the Latin stack', () => {
    const face = css.match(/@font-face\s*\{\s*font-family:\s*'Pi CJK Punct';[\s\S]*?\}/)?.[0] ?? ''
    assert.ok(face, 'missing Pi CJK Punct @font-face')
    assert.match(face, /U\+2018-201F/)
    assert.match(face, /local\('Noto Sans CJK SC'\)/)
    assert.doesNotMatch(face, /Microsoft YaHei UI/)
    assert.match(css, /--font-sans-base:\s*'Pi CJK Punct',\s*system-ui/)
  })
})

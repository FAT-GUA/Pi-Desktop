import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

function inlineScriptHashes(html) {
  const hashes = []
  const re = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g
  let match
  while ((match = re.exec(html))) {
    if (!match[1].trim()) continue
    hashes.push(`sha256-${createHash('sha256').update(match[1], 'utf8').digest('base64')}`)
  }
  return hashes
}

describe('renderer CSP inline script hashes', () => {
  it('allows every inline script in src/renderer/index.html', () => {
    const html = readFileSync(join(root, 'src/renderer/index.html'), 'utf8')
    const main = readFileSync(join(root, 'src/main/index.ts'), 'utf8')
    const hashes = inlineScriptHashes(html)
    assert.ok(hashes.length > 0, 'expected inline scripts in index.html')
    for (const hash of hashes) {
      assert.ok(main.includes(`'${hash}'`), `src/main/index.ts CSP is missing '${hash}' for an inline script in index.html`)
    }
  })
})

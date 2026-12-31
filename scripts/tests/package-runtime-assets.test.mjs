import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const builder = readFileSync(join(root, 'electron-builder.yml'), 'utf8')

describe('package runtime assets and renderer-only dependencies', () => {
  it('keeps renderer-only packages out of production dependencies', () => {
    for (const dep of ['react', 'react-dom', 'mermaid', 'katex', 'zustand', 'sonner', 'i18next']) {
      assert.equal(pkg.dependencies[dep], undefined, `${dep} must not ship in app.asar dependencies`)
      assert.ok(pkg.devDependencies[dep], `${dep} should remain in devDependencies for renderer builds`)
    }
  })

  it('ships only mermaid.min.js as an extra resource for the remote gateway', () => {
    assert.match(builder, /extraResources:[\s\S]*from:\s*node_modules\/mermaid\/dist\/mermaid\.min\.js[\s\S]*to:\s*mermaid\.min\.js/)
    const host = readFileSync(join(root, 'src/main/remote-host-electron.ts'), 'utf8')
    assert.match(host, /join\(process\.resourcesPath,\s*name\)/)
  })
})

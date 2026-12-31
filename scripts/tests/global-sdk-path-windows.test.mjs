import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()

describe('global SDK path discovery', () => {
  it('does not cache failed global resolve', () => {
    const src = readFileSync(join(root, 'src/main/sdk-loader.ts'), 'utf8')
    assert.match(src, /clearGlobalSdkPathCache/)
    assert.doesNotMatch(src, /globalSdkPathCache = null/)
  })

  it('resolves package entries without synchronous subprocess discovery', () => {
    const src = readFileSync(join(root, 'src/main/global-sdk-resolve.ts'), 'utf8')
    assert.match(src, /export function resolvePackageEntryPath/)
    assert.doesNotMatch(src, /spawnSync|execFileSync|child_process/)
  })
})

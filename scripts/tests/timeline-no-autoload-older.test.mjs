import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const source = readFileSync(join(process.cwd(), 'src/renderer/src/features/timeline/timeline.tsx'), 'utf8')

describe('timeline older-history default collapsed', () => {
  it('does not auto-fetch older pages just because the first viewport is underfilled', () => {
    assert.doesNotMatch(source, /autoFilledRef/)
    assert.doesNotMatch(source, /loadMoreHistory\(false\)/)
    assert.match(source, /onClick=\{\(\) => loadMoreHistory\(\)\}/)
    assert.match(source, /if \(followLiveRef\.current && el\.scrollTop > TIMELINE_LOAD_OLDER_SCROLL_TOP_PX\) return\n    const storeState = useUIStore\.getState\(\)/)
  })
})

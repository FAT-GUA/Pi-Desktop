import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const timeline = readFileSync(join(process.cwd(), 'src/renderer/src/features/timeline/timeline.tsx'), 'utf8')

describe('timeline markdown renderer loading', () => {
  it('imports MarkdownView eagerly so a session never paints raw markdown before rendering', () => {
    assert.match(timeline, /import MarkdownView from '\.\/markdown-view'/)
    assert.doesNotMatch(timeline, /lazy\(\(\) => import\('\.\/markdown-view'\)\)/)
    assert.doesNotMatch(timeline, /whitespace-pre-wrap break-words\}>\{displayText\}/)
  })
})

import { describe, expect, it } from 'vitest'
import { takeStreamUpdate } from './stream-merge'

describe('takeStreamUpdate', () => {
  it('appends ordinary deltas', () => {
    expect(takeStreamUpdate('hel', 'lo', 'delta')).toEqual({ chunk: 'lo', cumulative: 'hello' })
  })

  it('does not repeat a cumulative snapshot sent as delta', () => {
    const full = 'Additions plan: '.repeat(20)
    const first = takeStreamUpdate('', full, 'delta')
    expect(first).toEqual({ chunk: full, cumulative: full })
    expect(takeStreamUpdate(first.cumulative, full, 'delta')).toEqual({ chunk: '', cumulative: full })
  })

  it('only appends the new suffix when a delta grows as a cumulative snapshot', () => {
    const first = takeStreamUpdate('', 'abc', 'delta')
    expect(takeStreamUpdate(first.cumulative, 'abcdef', 'delta')).toEqual({
      chunk: 'def',
      cumulative: 'abcdef',
    })
  })

  it('handles snapshot growth and reset', () => {
    expect(takeStreamUpdate('abc', 'abcdef', 'snapshot')).toEqual({ chunk: 'def', cumulative: 'abcdef' })
    expect(takeStreamUpdate('abcdef', 'abc', 'snapshot')).toEqual({ chunk: 'abc', cumulative: 'abc', reset: true })
  })
})

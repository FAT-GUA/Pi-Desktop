import { describe, expect, it } from 'vitest'
import { budgetedTailRows, buildTimelineRenderWindow, rowsForTurns, splitTimelineRenderSegments, sliceHistoryForViewport, STEADY_TIMELINE_BLOCKS, turnsForRows } from './timeline-render-segments'
import type { TimelineItem } from '@renderer/stores/ui-store-types'

describe('splitTimelineRenderSegments', () => {
  it('bounds long live turns and dense Markdown without truncating any row', () => {
    const rows: TimelineItem[] = Array.from({ length: 96 }, (_, n) => ({
      id: String(n), type: n ? 'assistant-message' : 'user-message', text: 'x'.repeat(6000), timestamp: n,
    }))
    const { history, liveHead } = splitTimelineRenderSegments(rows, { streamingAssistantId: '95' })
    expect(liveHead).toHaveLength(32)
    expect([...history, ...liveHead]).toEqual(rows)
    expect(budgetedTailRows(history, history.length, 18, 8000)).toBe(1)
    expect(budgetedTailRows(history, history.length, 18, 100)).toBe(1)
  })

  it('keeps live head from last user when streaming', () => {
    const items: TimelineItem[] = [
      { id: '1', type: 'assistant-message', text: 'old', timestamp: 1 },
      { id: '2', type: 'user-message', text: 'q', timestamp: 2 },
      { id: '3', type: 'assistant-message', text: '...', timestamp: 3 },
    ]
    const { history, liveHead } = splitTimelineRenderSegments(items, { streamingAssistantId: '3' })
    expect(history.map((i) => i.id)).toEqual(['1'])
    expect(liveHead.map((i) => i.id)).toEqual(['2', '3'])
  })
})

describe('default display window', () => {
  const tools = (count: number): TimelineItem[] => Array.from({ length: count }, (_, i) => ({
    id: 't' + i, type: 'tool-call', toolPhase: 'end', timestamp: i,
  }))
  const prompt: TimelineItem = { id: 'q', type: 'user-message', text: 'question', timestamp: 0 }
  const windowFor = (items: TimelineItem[], running = false) => {
    const segments = splitTimelineRenderSegments(items, { streamingAssistantId: null, agentRunning: running })
    return buildTimelineRenderWindow(segments, segments.history.length, STEADY_TIMELINE_BLOCKS, !running)
  }

  it('keeps live-turn activity flat and history intact until the turn settles', () => {
    const items = [prompt, ...tools(90)]
    const open = windowFor(items, true)
    // Live turns render the whole bounded history window: no block-cost clipping yet.
    expect(open.visibleItems).toEqual(items)
    expect(open.displayItems).toHaveLength(items.length)
    expect(open.renderCount).toBe(items.length - 32)
    const reply: TimelineItem = { id: 'a', type: 'assistant-message', text: 'result', timestamp: 91 }
    const all = [...items, reply]
    const live = windowFor(all, true)
    // Mid-turn prose does not seal the live turn: rows stay flat and count one block each.
    expect(live.displayItems.every(b => b.kind === 'single')).toBe(true)
    expect(live.displayItems).toHaveLength(all.length)
    expect(live.visibleItems).toEqual(all)
    expect(live.renderCount).toBe(all.length - 32)
    // Settlement folds the same activity into one summary block, fitting the whole turn.
    const settled = windowFor(all, false)
    expect(settled.displayItems.map(b => b.kind)).toEqual(['single', 'tool-group', 'single'])
    expect(settled.visibleItems).toEqual(all)
    expect(settled.renderCount).toBe(all.length)
  })

  it('keeps completed history tool groups sealed while only the live turn stays flat', () => {
    const items: TimelineItem[] = [
      { id: 'u1', type: 'user-message', text: 'old', timestamp: 1 },
      { id: 't1', type: 'tool-call', toolPhase: 'end', timestamp: 2 },
      { id: 'a1', type: 'assistant-message', text: 'old answer', timestamp: 3 },
      { id: 'u2', type: 'user-message', text: 'live', timestamp: 4 },
      { id: 'th2', type: 'assistant-message', text: '', thinkingText: 'plan', timestamp: 5 },
      { id: 't2', type: 'tool-call', toolPhase: 'end', timestamp: 6 },
      { id: 'a2', type: 'assistant-message', text: 'live answer', timestamp: 7 },
    ]
    const live = windowFor(items, true)
    expect(live.displayItems.map(b => b.kind)).toEqual([
      'single',
      'tool-group',
      'single',
      'single',
      'single',
      'single',
      'single',
    ])
    expect(live.visibleItems).toEqual(items)
    const settled = windowFor(items, false)
    expect(settled.displayItems.map(b => b.kind)).toEqual([
      'single',
      'tool-group',
      'single',
      'single',
      'tool-group',
      'single',
    ])
  })

  it('keeps whole recent turns within the text budget and bounds a single huge group', () => {
    const reply: TimelineItem = { id: 'a', type: 'assistant-message', text: 'x'.repeat(9000), timestamp: 12 }
    const dense = windowFor([prompt, reply, { ...prompt, id: 'q2' }, ...tools(80), { ...reply, id: 'a2' }])
    expect(dense.visibleItems[0].id).toBe('q2')
    expect(dense.renderCount).toBe(82)
    expect(dense.displayItems).toHaveLength(3)
    expect(windowFor([prompt, ...tools(2000)]).renderCount).toBe(384)
    expect(windowFor([prompt, { ...reply, text: 'x'.repeat(20000) }]).renderCount).toBe(1)
  })

  it('grows the live window monotonically as tool and thinking rows stream in, then restores clipping on settle', () => {
    const prior: TimelineItem[] = Array.from({ length: 80 }, (_, i) => ({
      id: 'h' + i,
      type: i % 2 === 0 ? 'user-message' : 'assistant-message',
      text: i % 2 === 0 ? 'old question ' + i : 'old answer ' + i,
      timestamp: i,
    }))
    const livePrompt: TimelineItem = { id: 'live-prompt', type: 'user-message', text: 'run a long task', timestamp: 1000 }
    let all = [...prior, livePrompt]
    let previousVisible = 0
    let previousDisplay = 0
    let previousRender = 0
    for (let step = 0; step < 80; step++) {
      const row: TimelineItem = step % 3 === 2
        ? { id: 'think-' + step, type: 'assistant-message', text: '', thinkingText: 'planning ' + step, timestamp: 1001 + step }
        : { id: 'tool-' + step, type: 'tool-call', toolName: 'read', toolPhase: 'end', timestamp: 1001 + step }
      all = [...all, row]
      const segments = splitTimelineRenderSegments(all, { streamingAssistantId: 'live-stream', agentRunning: true })
      // While live, the whole requested history window renders regardless of liveHead length.
      const live = buildTimelineRenderWindow(segments, segments.history.length, STEADY_TIMELINE_BLOCKS, false)
      expect(live.visibleItems.length).toBeGreaterThanOrEqual(previousVisible)
      expect(live.displayItems.length).toBeGreaterThanOrEqual(previousDisplay)
      expect(live.renderCount).toBeGreaterThanOrEqual(previousRender)
      expect(live.visibleItems.length).toBeGreaterThan(0)
      expect(live.displayItems.length).toBeGreaterThan(0)
      // The live prompt and the tail of history stay mounted throughout the turn.
      const historyTail = segments.history[segments.history.length - 1]
      if (historyTail) expect(live.visibleItems).toContain(historyTail)
      expect(live.visibleItems.some((item) => item.id === 'live-prompt')).toBe(true)
      expect(live.visibleItems[live.visibleItems.length - 1].id).toBe(row.id)
      previousVisible = live.visibleItems.length
      previousDisplay = live.displayItems.length
      previousRender = live.renderCount
    }
    // Settlement folds the long activity and restores the block/char clipping window.
    const settledSegments = splitTimelineRenderSegments(all, { streamingAssistantId: null, agentRunning: false })
    const settled = buildTimelineRenderWindow(
      settledSegments,
      rowsForTurns(settledSegments.history, 10),
      STEADY_TIMELINE_BLOCKS,
      true,
    )
    expect(settled.displayItems.some((block) => block.kind === 'tool-group')).toBe(true)
    expect(settled.visibleItems.some((item) => item.id === 'live-prompt')).toBe(true)
    expect(settled.displayItems.some((block) => block.kind === 'single' && block.item.id === 'live-prompt')).toBe(true)
    expect(settled.renderCount).toBeLessThan(all.length)
  })

  it('drops the row char budget but not history when a live first-paint window has a full live tail', () => {
    const items = [prompt, ...tools(60)]
    const segments = splitTimelineRenderSegments(items, { streamingAssistantId: 'stream', agentRunning: true })
    expect(segments.history).toHaveLength(29)
    expect(segments.liveHead).toHaveLength(32)
    const live = buildTimelineRenderWindow(segments, segments.history.length, 18, false)
    // Non-steady live count uses the row budget directly instead of subtracting liveHead.
    expect(live.renderCount).toBe(18)
    expect(live.visibleItems).toEqual(items.slice(-(18 + 32)))
    expect(live.displayItems).toHaveLength(18 + 32)
  })

})

describe('sliceHistoryForViewport', () => {
  it('takes tail window of history only', () => {
    const h = [1, 2, 3, 4, 5].map((n) => ({ id: String(n), type: 'assistant-message' as const, text: '', timestamp: n }))
    expect(sliceHistoryForViewport(h, 2).map((i) => i.id)).toEqual(['4', '5'])
  })
})
describe('turn-based window', () => {
  const u = { type: 'user-message' }
  const a = { type: 'assistant-message' }
  const t = { type: 'tool-call' }
  // preamble, then 3 turns: [u a] [u t t t a] [u a]
  const history = [a, u, a, u, t, t, t, a, u, a]

  it('counts rows covering the last N user turns, whole turns only', () => {
    expect(rowsForTurns(history, 1)).toBe(2)
    expect(rowsForTurns(history, 2)).toBe(7)
    expect(rowsForTurns(history, 3)).toBe(9)
    expect(rowsForTurns(history, 10)).toBe(10)
    expect(rowsForTurns(history, 0)).toBe(0)
  })

  it('finds how many turns include a row', () => {
    expect(turnsForRows(history, 1)).toBe(1)
    expect(turnsForRows(history, 4)).toBe(2) // a tool call inside turn 2
    expect(turnsForRows(history, 10)).toBe(4) // preamble → all turns + 1
    expect(rowsForTurns(history, turnsForRows(history, 4))).toBeGreaterThanOrEqual(4)
  })
})

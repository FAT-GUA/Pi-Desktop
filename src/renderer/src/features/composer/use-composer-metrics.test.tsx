import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import { useComposerMetrics } from './use-composer-metrics'

vi.mock('@renderer/features/context/use-session-context-preview', () => ({
  useSessionContextPreview: () => ({ preview: null }),
}))

function stream(text: string, thinkingText = '', id = 'answer') {
  useUIStore.setState({
    streamingAssistantId: id,
    timelineItems: [{ id, type: 'assistant-message', text, thinkingText, timestamp: 1 }],
  })
}

function advance(ms: number) {
  act(() => { vi.advanceTimersByTime(ms) })
}

beforeEach(() => {
  vi.useFakeTimers()
  stream('')
})

afterEach(() => {
  vi.useRealTimers()
})

it('renders at the rate sampling cadence, not on every streamed batch', () => {
  let renders = 0
  const { result } = renderHook(() => {
    renders++
    return useComposerMetrics()
  })
  renders = 0
  // Separate store flushes and clock ticks so React cannot batch them together.
  for (let i = 1; i <= 120; i++) {
    act(() => stream('文'.repeat(i), 'abcd'))
    advance(10)
  }
  expect(result.current.tps).toBeCloseTo(121 / 0.9)
  expect(renders).toBe(2)
})

it('counts both blocks, including split CJK, replacements and a short final delta', () => {
  const { result } = renderHook(() => useComposerMetrics())
  advance(600) // no tokens yet
  act(() => stream('\ud840', '思'))
  advance(300)
  act(() => stream('𠀀', '思考'))
  advance(599)
  act(() => stream('𠀀abcd', '思考'))
  advance(1)
  expect(result.current.tps).toBeCloseTo(4 / 0.6)
  act(() => stream('', '想'))
  advance(300)
  expect(result.current.tps).toBeCloseTo(1 / 0.9)
  act(() => stream(''))
  advance(300)
  expect(result.current.tps).toBeNull()
  act(() => stream('短'))
  advance(900)
  expect(result.current.tps).toBeCloseTo(1 / 0.6)
})

it('isolates reused row ids across sessions, batched restarts, disable and unmount', () => {
  stream('旧回复')
  const { result, rerender, unmount } = renderHook((enabled) => useComposerMetrics({ enabled }), {
    initialProps: true,
  })
  advance(900)
  expect(result.current.tps).toBeCloseTo(3 / 0.6)
  act(() => {
    useUIStore.setState({
      historySessionFile: '/sessions/b.jsonl',
      streamingAssistantId: 'answer',
      timelineItems: [
        { id: 'answer', type: 'assistant-message', text: '新', timestamp: 1 },
        { id: 'tool', type: 'tool-call', text: 'ignored', timestamp: 2 },
      ],
    })
  })
  expect(result.current.tps).toBeNull()
  advance(900)
  expect(result.current.tps).toBeCloseTo(1 / 0.6)
  act(() => {
    useUIStore.getState().clearTimeline()
    stream('重启')
  })
  expect(result.current.tps).toBeNull()
  advance(899)
  act(() => stream('切', '', 'other'))
  advance(1)
  expect(result.current.tps).toBeNull()
  advance(899)
  expect(result.current.tps).toBeCloseTo(1 / 0.6)
  rerender(false)
  expect(result.current.tps).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  rerender(true)
  expect(result.current.tps).toBeNull()
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not delay terminal text or leave a rate after a sub-interval reply', () => {
  const { result } = renderHook(() => useComposerMetrics())
  act(() => useUIStore.getState().appendDeltaToStreamingAssistant('短'))
  advance(50)
  act(() => useUIStore.getState().setStreamingAssistantFinalText('短答'))
  advance(900)
  expect(useUIStore.getState().timelineItems.at(-1)?.text).toBe('短答')
  expect(result.current.tps).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

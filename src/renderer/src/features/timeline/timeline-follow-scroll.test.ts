import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  TIMELINE_NEAR_BOTTOM_PX,
  TIMELINE_STREAM_TAIL_PAD_PX,
  cancelScheduledTimelineScrollToBottom,
  distanceFromBottom,
  isTimelineNearBottom,
  scheduleTimelineScrollToBottom,
  useTimelineLiveFollow,
} from './timeline-follow-scroll'

describe('isTimelineNearBottom', () => {
  it('true when within threshold of bottom', () => {
    const el = {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 1000 - 400 - (TIMELINE_NEAR_BOTTOM_PX - 10),
    } as HTMLElement
    expect(isTimelineNearBottom(el)).toBe(true)
  })

  it('false when scrolled up beyond threshold', () => {
    const el = {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 100,
    } as HTMLElement
    expect(isTimelineNearBottom(el)).toBe(false)
    expect(distanceFromBottom(el)).toBeGreaterThan(TIMELINE_NEAR_BOTTOM_PX)
  })
})

describe('stream tail pad constant', () => {
  it('keeps a modest blank under live stream (not a full screen gap)', () => {
    expect(TIMELINE_STREAM_TAIL_PAD_PX).toBeGreaterThanOrEqual(48)
    expect(TIMELINE_STREAM_TAIL_PAD_PX).toBeLessThanOrEqual(120)
  })
})

describe('scheduleTimelineScrollToBottom', () => {
  it('sets scrollTop to scrollHeight after animation frames', async () => {
    let top = 0
    const el = { scrollHeight: 2000, clientHeight: 400 } as HTMLElement
    Object.defineProperty(el, 'scrollTop', {
      get: () => top,
      set: (v: number) => {
        top = v
      },
      configurable: true,
    })
    scheduleTimelineScrollToBottom(el)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(top).toBe(2000)
  })

  it('coalesces multiple schedule calls into one pin', async () => {
    let top = 0
    let writes = 0
    const el = { scrollHeight: 1500, clientHeight: 400 } as HTMLElement
    Object.defineProperty(el, 'scrollTop', {
      get: () => top,
      set: (v: number) => {
        top = v
        writes += 1
      },
      configurable: true,
    })
    scheduleTimelineScrollToBottom(el)
    scheduleTimelineScrollToBottom(el)
    scheduleTimelineScrollToBottom(el)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(top).toBe(1500)
    // One primary pin (+ optional settle only if height changed). Coalesced callers must not
    // produce one write per schedule.
    expect(writes).toBeLessThanOrEqual(2)
  })

  it('cancels a queued pin before it writes scrollTop', async () => {
    let writes = 0
    const el = { scrollHeight: 2000, clientHeight: 400 } as HTMLElement
    Object.defineProperty(el, 'scrollTop', {
      get: () => 0,
      set: () => {
        writes += 1
      },
      configurable: true,
    })
    scheduleTimelineScrollToBottom(el)
    cancelScheduledTimelineScrollToBottom(el)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    expect(writes).toBe(0)
  })
})

interface HookHarness {
  pane: HTMLDivElement
  content: HTMLDivElement
  writes: () => number
  scrollTop: () => number
  setHeights: (contentHeight: number, scrollHeight: number) => void
}

function installFakeResizeObserver(): { trigger: () => void; restore: () => void } {
  const originalGlobal = globalThis.ResizeObserver
  const originalWindow = window.ResizeObserver
  const instances: Array<{ active: boolean; cb: ResizeObserverCallback }> = []
  class FakeResizeObserver {
    private entry: { active: boolean; cb: ResizeObserverCallback }
    constructor(cb: ResizeObserverCallback) {
      this.entry = { active: true, cb }
      instances.push(this.entry)
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {
      this.entry.active = false
    }
  }
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  window.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  return {
    trigger: () => {
      for (const entry of instances) {
        if (entry.active) entry.cb([], {} as ResizeObserver)
      }
    },
    restore: () => {
      globalThis.ResizeObserver = originalGlobal
      window.ResizeObserver = originalWindow
    },
  }
}

function createHookHarness(): HookHarness {
  const pane = document.createElement('div')
  const content = document.createElement('div')
  const CLIENT_HEIGHT = 400
  let contentHeight = 1000
  let scrollHeight = 1000
  let rawTop = 0
  let writes = 0
  const maxTop = () => Math.max(0, scrollHeight - CLIENT_HEIGHT)
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => scrollHeight })
  Object.defineProperty(pane, 'clientHeight', { configurable: true, get: () => CLIENT_HEIGHT })
  Object.defineProperty(pane, 'scrollTop', {
    configurable: true,
    get: () => Math.min(rawTop, maxTop()),
    set: (value: number) => {
      rawTop = Math.max(0, Math.min(value, maxTop()))
      writes += 1
    },
  })
  content.getBoundingClientRect = () =>
    ({ top: 0, bottom: contentHeight, left: 0, right: 1000, width: 1000, height: contentHeight, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  return {
    pane,
    content,
    writes: () => writes,
    scrollTop: () => rawTop,
    setHeights: (nextContent, nextScroll) => {
      contentHeight = nextContent
      scrollHeight = nextScroll
    },
  }
}

async function flushFrames(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    })
  }
}

describe('useTimelineLiveFollow basic follow', () => {
  const opts = (over: Record<string, unknown> = {}) => ({
    lastTailId: 'tail-1',
    streamingAssistantId: null,
    streamingTailLen: 0,
    contentEpoch: 'epoch-1',
    ...over,
  })

  it('pins on any content height change while following, including shrink', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        opts(),
      ),
    )
    try {
      await flushFrames()
      expect(harness.writes()).toBe(0)

      // Growth while following pins to the new bottom.
      harness.setHeights(1300, 1300)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(1)
      expect(harness.scrollTop()).toBe(1300 - 400)

      // Shrink while following still schedules a pin (restored original follow behavior).
      harness.setHeights(900, 900)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(2)
      expect(harness.scrollTop()).toBe(900 - 400)
      expect(view.result.current.followLiveRef.current).toBe(true)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('detaches follow on an upward gesture and re-attaches near the bottom', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        opts(),
      ),
    )
    try {
      await flushFrames()
      act(() => view.result.current.onUserScrollIntent(-120))
      expect(view.result.current.followLiveRef.current).toBe(false)
      harness.setHeights(1300, 1300)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(0)

      harness.pane.scrollTop = 1300 - 400
      act(() => view.result.current.onUserScrollIntent(120))
      expect(view.result.current.followLiveRef.current).toBe(true)
      harness.setHeights(1500, 1500)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBeGreaterThan(0)
      expect(harness.scrollTop()).toBe(1500 - 400)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('keeps a manually detached reader detached through later height changes', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        opts(),
      ),
    )
    try {
      await flushFrames()
      act(() => view.result.current.onUserScrollIntent(-120))
      expect(view.result.current.followLiveRef.current).toBe(false)

      harness.setHeights(1400, 1400)
      act(() => ro.trigger())
      act(() => view.result.current.syncFollowFromScroll())
      await flushFrames()
      expect(view.result.current.followLiveRef.current).toBe(false)
      expect(harness.writes()).toBe(0)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('pins when a stream starts and again when it ends near the bottom', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    type FollowOpts = Parameters<typeof useTimelineLiveFollow>[2]
    const makeOpts = (over: Partial<FollowOpts> = {}): FollowOpts => opts(over)
    const view = renderHook(
      ({ currentOpts }: { currentOpts: FollowOpts }) =>
        useTimelineLiveFollow({ current: harness.pane }, { current: harness.content }, currentOpts),
      { initialProps: { currentOpts: makeOpts() } },
    )
    try {
      await flushFrames()
      expect(harness.writes()).toBe(0)

      // null → streaming id: pin for the new streaming round.
      view.rerender({ currentOpts: makeOpts({ streamingAssistantId: 'a-1', lastTailId: 'tail-2', contentEpoch: 'epoch-2' }) })
      await flushFrames()
      expect(harness.writes()).toBe(1)
      expect(harness.scrollTop()).toBe(600)
      const afterStart = harness.writes()

      // Stream ends at the bottom: re-engage follow and pin to the finalized leaf.
      view.rerender({ currentOpts: makeOpts({ streamingAssistantId: null, lastTailId: 'tail-3', contentEpoch: 'epoch-3' }) })
      await flushFrames()
      expect(harness.writes()).toBe(afterStart + 1)
      expect(harness.scrollTop()).toBe(600)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('suppresses automatic pins while completion jump owns the viewport', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    const paused = { current: true }
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        opts({ autoPinPausedRef: paused }),
      ),
    )
    try {
      await flushFrames()
      harness.setHeights(1300, 1300)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(0)
      expect(view.result.current.followLiveRef.current).toBe(true)
    } finally {
      view.unmount()
      ro.restore()
    }
  })
})

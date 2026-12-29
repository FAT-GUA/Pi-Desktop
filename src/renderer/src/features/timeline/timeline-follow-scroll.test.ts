import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  TIMELINE_CONTENT_GROWTH_TOLERANCE_PX,
  TIMELINE_LIVE_SHRINK_SPACER_MAX_PX,
  TIMELINE_LIVE_SHRINK_SPACER_VAR,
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

describe('useTimelineLiveFollow content-height follow', () => {
  it('pins on growth, ignores collapse shrink, and resumes pinning on the next growth', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        {
          lastTailId: 'tail-1',
          streamingAssistantId: null,
          streamingTailLen: 0,
          contentEpoch: 'epoch-1',
        },
      ),
    )
    try {
      // Initial observation height must not schedule a pin.
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(0)

      // Growth while following pins to the new bottom.
      harness.setHeights(1300, 1300)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(1)
      expect(harness.scrollTop()).toBe(1300 - 400)

      // Collapse/shrink (thinking fold, auto-folded code, tool collapse): no pin.
      harness.setHeights(900, 900)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(1)
      expect(harness.pane.scrollTop).toBe(900 - 400)
      expect(view.result.current.followLiveRef.current).toBe(true)

      // Next real growth pins again without needing a new user scroll.
      harness.setHeights(1400, 1400)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(2)
      expect(harness.scrollTop()).toBe(1400 - 400)

      // Subpixel / DPR jitter inside tolerance does not pin.
      harness.setHeights(1400 + TIMELINE_CONTENT_GROWTH_TOLERANCE_PX * 0.5, 1400)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(2)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('does not follow growth after an upward gesture until the reader returns near the bottom', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        {
          lastTailId: 'tail-1',
          streamingAssistantId: null,
          streamingTailLen: 0,
          contentEpoch: 'epoch-1',
        },
      ),
    )
    try {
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

  it('pins once when streaming starts and ignores tail/epoch/agentRunning churn or shrink', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    type FollowOpts = Parameters<typeof useTimelineLiveFollow>[2]
    const makeOpts = (over: Partial<FollowOpts> = {}): FollowOpts => ({
      lastTailId: 'tail-1',
      streamingAssistantId: null,
      streamingTailLen: 0,
      contentEpoch: 'epoch-1',
      ...over,
    })
    const view = renderHook(
      ({ opts }: { opts: FollowOpts }) =>
        useTimelineLiveFollow({ current: harness.pane }, { current: harness.content }, opts),
      { initialProps: { opts: makeOpts() } },
    )
    try {
      await flushFrames()
      expect(harness.writes()).toBe(0)

      // null → streaming id: pin exactly once for the new streaming round.
      view.rerender({ opts: makeOpts({ streamingAssistantId: 'a-1', lastTailId: 'tail-2', contentEpoch: 'epoch-2' }) })
      await flushFrames()
      expect(harness.writes()).toBe(1)
      const afterStart = harness.writes()

      // New tail rows / renderCount epochs / agentRunning changes during the same
      // stream must not force another pin.
      view.rerender({ opts: makeOpts({ streamingAssistantId: 'a-1', lastTailId: 'tail-3', contentEpoch: 'epoch-3', agentRunning: true }) })
      await flushFrames()
      view.rerender({ opts: makeOpts({ streamingAssistantId: 'a-1', lastTailId: 'tool-4', contentEpoch: 'epoch-4', agentRunning: true }) })
      await flushFrames()
      expect(harness.writes()).toBe(afterStart)

      // Height shrink alongside an epoch change (placeholder replacement/folding) never pins.
      harness.setHeights(800, 800)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(afterStart)

      // Real growth still pins through ResizeObserver even after epochs changed.
      harness.setHeights(1300, 1300)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(afterStart + 1)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('ignores shrink clamp scroll events: keeps follow, never pins up or down, resumes on growth', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        {
          lastTailId: 'tail-1',
          streamingAssistantId: null,
          streamingTailLen: 0,
          contentEpoch: 'epoch-1',
        },
      ),
    )
    try {
      await flushFrames()
      // Growth pins to the bottom once.
      harness.setHeights(1300, 1300)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(1)
      expect(harness.scrollTop()).toBe(900)

      // Content shrinks while following: browser clamps scrollTop and fires scroll.
      harness.setHeights(900, 900)
      act(() => ro.trigger())
      expect(harness.pane.scrollTop).toBe(500)
      act(() => view.result.current.syncFollowFromScroll())
      await flushFrames()
      expect(harness.writes()).toBe(1)
      expect(harness.pane.scrollTop).toBe(500)
      expect(view.result.current.followLiveRef.current).toBe(true)

      // A trailing layout scroll event must not drop follow or schedule another pin.
      act(() => view.result.current.syncFollowFromScroll())
      await flushFrames()
      expect(harness.writes()).toBe(1)
      expect(view.result.current.followLiveRef.current).toBe(true)

      // Next real growth still pins down to the new bottom.
      harness.setHeights(1400, 1400)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.writes()).toBe(2)
      expect(harness.scrollTop()).toBe(1000)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('keeps a manually detached reader detached through a content shrink scroll', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        {
          lastTailId: 'tail-1',
          streamingAssistantId: null,
          streamingTailLen: 0,
          contentEpoch: 'epoch-1',
        },
      ),
    )
    try {
      await flushFrames()
      expect(harness.writes()).toBe(0)
      act(() => view.result.current.onUserScrollIntent(-120))
      expect(view.result.current.followLiveRef.current).toBe(false)

      harness.setHeights(900, 900)
      act(() => ro.trigger())
      act(() => view.result.current.syncFollowFromScroll())
      await flushFrames()
      expect(view.result.current.followLiveRef.current).toBe(false)
      expect(harness.writes()).toBe(0)

      harness.setHeights(1400, 1400)
      act(() => ro.trigger())
      await flushFrames()
      expect(view.result.current.followLiveRef.current).toBe(false)
      expect(harness.writes()).toBe(0)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('pins once on mount when already streaming and not on later epoch churn', async () => {
    const ro = installFakeResizeObserver()
    const harness = createHookHarness()
    type FollowOpts = Parameters<typeof useTimelineLiveFollow>[2]
    const makeOpts = (over: Partial<FollowOpts> = {}): FollowOpts => ({
      lastTailId: 'tail-1',
      streamingAssistantId: 'a-1',
      streamingTailLen: 0,
      contentEpoch: 'epoch-1',
      ...over,
    })
    const view = renderHook(
      ({ opts }: { opts: FollowOpts }) =>
        useTimelineLiveFollow({ current: harness.pane }, { current: harness.content }, opts),
      { initialProps: { opts: makeOpts() } },
    )
    try {
      await flushFrames()
      expect(harness.writes()).toBe(1)
      view.rerender({ opts: makeOpts({ lastTailId: 'tail-2', contentEpoch: 'epoch-2', agentRunning: true }) })
      await flushFrames()
      expect(harness.writes()).toBe(1)
    } finally {
      view.unmount()
      ro.restore()
    }
  })
})

interface LiveShrinkHarness {
  pane: HTMLDivElement
  content: HTMLDivElement
  writes: () => number
  scrollTop: () => number
  setRealHeight: (height: number) => void
  spacerHeight: () => number
  contentHeight: () => number
}

function createLiveShrinkHarness(): LiveShrinkHarness {
  const pane = document.createElement('div')
  const content = document.createElement('div')
  const CLIENT_HEIGHT = 400
  let realContentHeight = 1000
  let rawTop = 0
  let writes = 0
  const spacerHeight = (): number => {
    const raw = content.style.getPropertyValue(TIMELINE_LIVE_SHRINK_SPACER_VAR)
    if (!raw) return 0
    const value = parseFloat(raw)
    return Number.isFinite(value) ? value : 0
  }
  const totalContentHeight = (): number => realContentHeight + spacerHeight()
  const maxTop = (): number => Math.max(0, totalContentHeight() - CLIENT_HEIGHT)
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => totalContentHeight() })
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
    ({ top: 0, bottom: totalContentHeight(), left: 0, right: 1000, width: 1000, height: totalContentHeight(), x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  return {
    pane,
    content,
    writes: () => writes,
    scrollTop: () => Math.min(rawTop, maxTop()),
    setRealHeight: (height: number) => {
      realContentHeight = height
    },
    spacerHeight,
    contentHeight: totalContentHeight,
  }
}

function liveShrinkOpts(over: Record<string, unknown> = {}) {
  return {
    lastTailId: 'tail-1',
    streamingAssistantId: null,
    streamingTailLen: 0,
    contentEpoch: 'epoch-1',
    liveTurnActive: true,
    ...over,
  }
}

describe('useTimelineLiveFollow live shrink compensation spacer', () => {
  it('compensates a live shrink with a spacer, leaves scrollTop untouched, and does not double count on re-observe', async () => {
    const ro = installFakeResizeObserver()
    const harness = createLiveShrinkHarness()
    const view = renderHook(
      ({ active, epoch }: { active: boolean; epoch: string }) =>
        useTimelineLiveFollow(
          { current: harness.pane },
          { current: harness.content },
          liveShrinkOpts({ liveTurnActive: active, contentEpoch: epoch }),
        ),
      { initialProps: { active: true, epoch: 'epoch-1' } },
    )
    try {
      act(() => ro.trigger())
      await flushFrames()
      // Simulate the reader already at the scrolled-to-bottom position.
      harness.pane.scrollTop = harness.contentHeight()
      const writesAtBottom = harness.writes()
      expect(harness.scrollTop()).toBe(600)
      expect(harness.spacerHeight()).toBe(0)

      // (a) Live+follow shrink 1000→900: spacer takes the missing 100px, no scroll write.
      harness.setRealHeight(900)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeGreaterThanOrEqual(100)
      expect(harness.writes()).toBe(writesAtBottom)
      expect(harness.scrollTop()).toBe(600)
      expect(harness.contentHeight()).toBe(1000)
      expect(view.result.current.followLiveRef.current).toBe(true)

      // (b) Spacer's own layout/paint re-observation sees the restored 1000px height:
      // measured real height is unchanged (spacer is subtracted), so no further
      // accumulation and no scroll write.
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeCloseTo(100, 1)
      expect(harness.writes()).toBe(writesAtBottom)
      expect(harness.scrollTop()).toBe(600)

      // (c) Real growth to 950 consumes the spacer (peak stays 1000): spacer recycles to
      // 50px, total stays 1000 and the reader is not pushed up.
      harness.setRealHeight(950)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeCloseTo(50, 1)
      expect(harness.contentHeight()).toBe(1000)
      expect(harness.scrollTop()).toBe(600)

      // (d) Real growth past the peak to 1100 zeroes the spacer (no residual blank) and
      // pins downward only.
      harness.setRealHeight(1100)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.contentHeight()).toBe(1100)
      expect(harness.writes()).toBe(writesAtBottom + 1)
      expect(harness.scrollTop()).toBe(1100 - 400)

      // (e) Settle (liveTurnActive false): spacer clears to 0px and no extra pin fires.
      view.rerender({ active: false, epoch: 'epoch-1' })
      await flushFrames()
      expect(harness.content.style.getPropertyValue(TIMELINE_LIVE_SHRINK_SPACER_VAR)).toBe('0px')
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.contentHeight()).toBe(1100)
      expect(harness.writes()).toBe(writesAtBottom + 1)

      // Starting a later live turn inherits no spacer from the settled turn.
      view.rerender({ active: true, epoch: 'epoch-2' })
      await flushFrames()
      expect(harness.spacerHeight()).toBe(0)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('never accumulates the spacer across repeated shrink/growth rounds', async () => {
    const ro = installFakeResizeObserver()
    const harness = createLiveShrinkHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        liveShrinkOpts(),
      ),
    )
    try {
      act(() => ro.trigger())
      await flushFrames()
      harness.pane.scrollTop = harness.contentHeight()
      const writesAtBottom = harness.writes()

      // 1000 → 900 → 1000 → 850 → 1000 → 1200
      harness.setRealHeight(900)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeCloseTo(100, 1)
      expect(harness.contentHeight()).toBe(1000)

      harness.setRealHeight(1000)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.contentHeight()).toBe(1000)

      harness.setRealHeight(850)
      act(() => ro.trigger())
      await flushFrames()
      // Peak stays 1000, so the spacer is exactly 150 (not 100 + 150 accumulated).
      expect(harness.spacerHeight()).toBeCloseTo(150, 1)
      expect(harness.contentHeight()).toBe(1000)

      harness.setRealHeight(1000)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBe(0)

      // A new peak zeroes the spacer permanently for this round and pins down only.
      harness.setRealHeight(1200)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.contentHeight()).toBe(1200)
      expect(harness.scrollTop()).toBe(1200 - 400)
      expect(harness.writes()).toBe(writesAtBottom + 1)
      expect(view.result.current.followLiveRef.current).toBe(true)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('clears the spacer and peak on manual detach, and resumes compensating after re-follow', async () => {
    const ro = installFakeResizeObserver()
    const harness = createLiveShrinkHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        liveShrinkOpts(),
      ),
    )
    try {
      act(() => ro.trigger())
      await flushFrames()
      harness.pane.scrollTop = harness.contentHeight()

      // Live shrink while following builds a spacer.
      harness.setRealHeight(900)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeCloseTo(100, 1)
      const writesBeforeDetach = harness.writes()

      // Manual upward gesture detaches and drops the compensation immediately.
      act(() => view.result.current.onUserScrollIntent(-120))
      expect(view.result.current.followLiveRef.current).toBe(false)
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.contentHeight()).toBe(900)
      expect(harness.writes()).toBe(writesBeforeDetach)

      // While detached, further shrink is not compensated at all.
      harness.setRealHeight(800)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.contentHeight()).toBe(800)
      expect(harness.writes()).toBe(writesBeforeDetach)

      // Returning to the bottom re-follows and re-seeds the peak from the current height.
      harness.pane.scrollTop = harness.contentHeight()
      const writesBeforeReturn = harness.writes()
      act(() => view.result.current.onUserScrollIntent(120))
      expect(view.result.current.followLiveRef.current).toBe(true)
      harness.setRealHeight(700)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeCloseTo(100, 1)
      expect(harness.contentHeight()).toBe(800)
      expect(harness.writes()).toBe(writesBeforeReturn)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('clears the spacer when a layout-driven upward scroll detaches follow', async () => {
    const ro = installFakeResizeObserver()
    const harness = createLiveShrinkHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        liveShrinkOpts(),
      ),
    )
    try {
      act(() => ro.trigger())
      await flushFrames()
      harness.pane.scrollTop = harness.contentHeight()
      act(() => view.result.current.syncFollowFromScroll())

      harness.setRealHeight(900)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeCloseTo(100, 1)

      // Slow scrollbar drag (no wheel gesture): the scroll event itself detaches and drops
      // the compensatory blank instead of leaving it in the transcript.
      harness.pane.scrollTop = 300
      const writesAfterDrag = harness.writes()
      act(() => view.result.current.syncFollowFromScroll())
      expect(view.result.current.followLiveRef.current).toBe(false)
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.contentHeight()).toBe(900)
      expect(harness.writes()).toBe(writesAfterDrag)

      // Returning near the bottom re-follows; the next shrink is compensated from the
      // current height, not the pre-detach peak.
      harness.pane.scrollTop = harness.contentHeight()
      act(() => view.result.current.onUserScrollIntent(120))
      expect(view.result.current.followLiveRef.current).toBe(true)
      const writesAfterReturn = harness.writes()
      harness.setRealHeight(800)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeCloseTo(100, 1)
      expect(harness.contentHeight()).toBe(900)
      expect(harness.writes()).toBe(writesAfterReturn)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('resets the spacer and peak when the session key changes', async () => {
    const ro = installFakeResizeObserver()
    const harness = createLiveShrinkHarness()
    const view = renderHook(
      ({ sessionKey }: { sessionKey: string }) =>
        useTimelineLiveFollow(
          { current: harness.pane },
          { current: harness.content },
          liveShrinkOpts({ sessionKey }),
        ),
      { initialProps: { sessionKey: 'session-1' } },
    )
    try {
      act(() => ro.trigger())
      await flushFrames()
      harness.pane.scrollTop = harness.contentHeight()
      harness.setRealHeight(900)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeCloseTo(100, 1)

      // Session switch replaces the content: no spacer or peak from the previous session survives.
      view.rerender({ sessionKey: 'session-2' })
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.contentHeight()).toBe(900)

      // The next shrink measures its peak from the new session's own height.
      harness.setRealHeight(800)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeCloseTo(100, 1)
      expect(harness.contentHeight()).toBe(900)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('ignores an anomalous live shrink instead of growing a viewport-filling spacer', async () => {
    const ro = installFakeResizeObserver()
    const harness = createLiveShrinkHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        liveShrinkOpts(),
      ),
    )
    try {
      act(() => ro.trigger())
      await flushFrames()
      harness.pane.scrollTop = harness.contentHeight()
      harness.setRealHeight(5000)
      act(() => ro.trigger())
      await flushFrames()
      const writesAfterGrowth = harness.writes()

      // A window/layout replacement drops thousands of pixels at once: never turn that
      // delta into a blank spacer that hides the transcript.
      harness.setRealHeight(1000)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.contentHeight()).toBe(1000)
      expect(harness.writes()).toBe(writesAfterGrowth)
      expect(view.result.current.followLiveRef.current).toBe(true)

      // Normal small shrinks are still compensated, bounded by the max spacer.
      harness.setRealHeight(800)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBeGreaterThan(0)
      expect(harness.spacerHeight()).toBeLessThanOrEqual(TIMELINE_LIVE_SHRINK_SPACER_MAX_PX)
      expect(harness.contentHeight()).toBeLessThan(5000)
      expect(harness.writes()).toBe(writesAfterGrowth)
      expect(view.result.current.followLiveRef.current).toBe(true)

      // Further shrink cannot push the spacer past the cap.
      harness.setRealHeight(650)
      act(() => ro.trigger())
      await flushFrames()
      expect(harness.spacerHeight()).toBe(TIMELINE_LIVE_SHRINK_SPACER_MAX_PX)
      expect(harness.contentHeight()).toBe(650 + TIMELINE_LIVE_SHRINK_SPACER_MAX_PX)
      expect(harness.writes()).toBe(writesAfterGrowth)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('does not compensate shrink while the reader manually detached follow', async () => {
    const ro = installFakeResizeObserver()
    const harness = createLiveShrinkHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        liveShrinkOpts(),
      ),
    )
    try {
      act(() => ro.trigger())
      harness.pane.scrollTop = harness.contentHeight()
      const writesBefore = harness.writes()

      act(() => view.result.current.onUserScrollIntent(-120))
      expect(view.result.current.followLiveRef.current).toBe(false)

      harness.setRealHeight(900)
      act(() => ro.trigger())
      await flushFrames()
      expect(view.result.current.followLiveRef.current).toBe(false)
      expect(harness.spacerHeight()).toBe(0)
      expect(harness.writes()).toBe(writesBefore)
    } finally {
      view.unmount()
      ro.restore()
    }
  })

  it('resets the spacer variable on unmount', () => {
    const ro = installFakeResizeObserver()
    const harness = createLiveShrinkHarness()
    const view = renderHook(() =>
      useTimelineLiveFollow(
        { current: harness.pane },
        { current: harness.content },
        liveShrinkOpts(),
      ),
    )
    try {
      act(() => ro.trigger())
      harness.setRealHeight(900)
      act(() => ro.trigger())
      expect(harness.spacerHeight()).toBeGreaterThan(0)
      view.unmount()
      expect(harness.content.style.getPropertyValue(TIMELINE_LIVE_SHRINK_SPACER_VAR)).toBe('0px')
    } finally {
      ro.restore()
    }
  })
})

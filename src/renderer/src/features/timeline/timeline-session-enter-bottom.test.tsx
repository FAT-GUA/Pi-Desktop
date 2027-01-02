// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Timeline } from './timeline'
import { useUIStore } from '@renderer/stores/ui-store'
import type { TimelineItem } from '@renderer/stores/ui-store-types'
import { requestTimelineViewEntry } from './timeline-view-jump'
import { ipcClient } from '@renderer/lib/ipc-client'
import { clearSessionHistoryCache } from '@renderer/lib/session-history'
import {
  clearSessionShellForTests,
  focusSessionSync,
  hydrateSessionView,
} from '@renderer/lib/session-shell'

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && 'defaultValue' in opts ? String(opts.defaultValue) : key,
  }),
}))
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn(async () => ({ items: [], totalCount: 0, sourceCount: 0 })) },
  onAppEvent: () => () => {},
}))
vi.mock('@renderer/lib/session-rewind', () => ({ navigateSessionToEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/session-fork', () => ({ forkSessionFromEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/reload-current-session-data', () => ({
  reloadCurrentSessionData: vi.fn(async () => {}),
}))
vi.mock('@renderer/lib/session-chrome', () => ({
  useSessionChrome: () => ({ canStop: false, showSpinner: false, sessionKey: '/tmp/proj/a.jsonl' }),
}))

const ROW_HEIGHT = 120
const CLIENT_HEIGHT = 600
const HEADER_HEIGHT = 40

function rows(prefix: string, count: number): TimelineItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i}`,
    type: i % 2 === 0 ? 'user-message' : 'assistant-message',
    text: `${prefix} row ${i}`,
    timestamp: i,
    sessionEntryId: `${prefix}-e-${i}`,
  }) as TimelineItem)
}

function sessionState(file: string | null, items: TimelineItem[], extra: Record<string, unknown> = {}) {
  return {
    currentWorkspace: '/tmp/proj',
    currentSessionId: 'session-a',
    historySessionFile: file,
    timelineItems: items,
    historyTotalCount: items.length,
    historyLoadedCount: items.length,
    historyLoading: false,
    streamingAssistantId: null,
    optimisticPendingUserText: null,
    agentTurnBootstrapping: false,
    runState: { status: 'idle', toolCount: 0, errorCount: 0 } as never,
    sessionRuntimeRunning: {},
    workerLiveSnapshot: { status: 'idle' } as never,
    ...extra,
  }
}

interface TimelineLayout {
  maxTop: () => number
  setExtra: (px: number) => void
  scrollMetrics: () => { top: number; max: number; height: number; client: number }
  disconnect: () => void
}

/** Simulate a real scroll pane: height derives from mounted rows, scrollTop clamps, and
 * scroll events fire asynchronously when the effective position changes (like Chromium). */
function attachLayout(pane: HTMLElement): TimelineLayout {
  let rawTop = Number((pane as unknown as { scrollTop?: number }).scrollTop) || 0
  let reportedTop = rawTop
  let extra = 0
  let pendingScroll = false
  const height = () => document.querySelectorAll('[data-item-id]').length * ROW_HEIGHT + HEADER_HEIGHT + extra
  const maxTop = () => Math.max(0, height() - CLIENT_HEIGHT)
  const effectiveTop = () => Math.min(Math.max(0, rawTop), maxTop())
  const notify = () => {
    const next = effectiveTop()
    if (next === reportedTop) return
    reportedTop = next
    if (pendingScroll) return
    pendingScroll = true
    setTimeout(() => {
      pendingScroll = false
      pane.dispatchEvent(new Event('scroll'))
    }, 0)
  }
  Object.defineProperty(pane, 'clientHeight', { configurable: true, get: () => CLIENT_HEIGHT })
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => height() })
  Object.defineProperty(pane, 'scrollTop', {
    configurable: true,
    get: () => effectiveTop(),
    set: (value: number) => {
      rawTop = Math.min(Math.max(0, value), maxTop())
      notify()
    },
  })
  const observer = new MutationObserver(notify)
  observer.observe(pane, { childList: true, subtree: true })
  return {
    maxTop,
    setExtra: (px: number) => {
      extra = px
      notify()
    },
    scrollMetrics: () => ({ top: effectiveTop(), max: maxTop(), height: height(), client: CLIENT_HEIGHT }),
    disconnect: () => observer.disconnect(),
  }
}

function getPane(container: HTMLElement): HTMLElement {
  const pane = container.querySelector('.timeline-scroll-with-dock-pane') as HTMLElement | null
  if (!pane) throw new Error('timeline scroll pane not rendered')
  return pane
}

/** Let timers/rAF run between commits (React act would otherwise batch across frames). */
async function flushFrames(frames = 8): Promise<void> {
  for (let i = 0; i < frames; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 16))
    })
  }
}

function expectAtBottom(pane: HTMLElement, layout: TimelineLayout): void {
  const { top, max, height, client } = layout.scrollMetrics()
  expect(max).toBeGreaterThan(0)
  expect(Math.abs(top - (height - client))).toBeLessThanOrEqual(1)
  expect(top).toBe(max)
}

interface TrackedResizeObserver {
  target: Element
  trigger: () => void
}

function installTrackedResizeObserver(): { triggerAll: (target: Element) => void; restore: () => void } {
  const originalGlobal = globalThis.ResizeObserver
  const originalWindow = window.ResizeObserver
  const observers: TrackedResizeObserver[] = []
  class FakeResizeObserver {
    private active = true
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element): void {
      observers.push({
        target,
        trigger: () => {
          if (this.active) this.callback([], this as unknown as ResizeObserver)
        },
      })
    }
    unobserve(): void {}
    disconnect(): void {
      this.active = false
    }
  }
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  window.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  return {
    triggerAll: (target) => {
      for (const entry of observers) {
        if (entry.target === target) entry.trigger()
      }
    },
    restore: () => {
      globalThis.ResizeObserver = originalGlobal
      window.ResizeObserver = originalWindow
    },
  }
}

let scrollIntoView: ReturnType<typeof vi.fn>
let jumpTargetTop: number | null = null

beforeEach(() => {
  jumpTargetTop = null
  scrollIntoView = vi.fn()
  Element.prototype.scrollIntoView = scrollIntoView as unknown as typeof Element.prototype.scrollIntoView
  Element.prototype.animate = vi.fn(
    () => ({ finished: Promise.resolve(), cancel: vi.fn() }) as unknown as Animation,
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Timeline opens old sessions at the bottom', () => {
  it('cold-opens an old session (skeleton → paginated history) and ends at the bottom', async () => {
    useUIStore.setState(sessionState('/tmp/proj/a.jsonl', [], { historyLoading: true }))
    const { container } = render(<Timeline />)
    await flushFrames(2)
    expect(container.querySelector('.timeline-scroll-with-dock-pane')).toBeNull()

    // Tail page arrives first (history still declared incomplete).
    act(() => {
      useUIStore.setState(
        sessionState('/tmp/proj/a.jsonl', rows('a', 80), {
          historyTotalCount: 160,
          historyLoadedCount: 80,
        }),
      )
    })
    const pane = getPane(container)
    const layout = attachLayout(pane)
    try {
      await flushFrames()
      expectAtBottom(pane, layout)

      // Older history / late full load completes while the session is still being entered.
      act(() => {
        useUIStore.setState(
          sessionState('/tmp/proj/a.jsonl', rows('a', 160), {
            historyTotalCount: 160,
            historyLoadedCount: 160,
          }),
        )
      })
      await flushFrames()
      expectAtBottom(pane, layout)
    } finally {
      layout.disconnect()
    }
  })

  it('re-renders a partial initial window and still lands at the bottom as history fills in', async () => {
    useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 60)))
    const { container } = render(<Timeline />)
    const pane = getPane(container)
    const layout = attachLayout(pane)
    try {
      await flushFrames()
      expectAtBottom(pane, layout)

      // Hydration replaces the first tail with a longer full history page.
      act(() => {
        useUIStore.setState(
          sessionState('/tmp/proj/a.jsonl', rows('a', 120), {
            historyTotalCount: 120,
            historyLoadedCount: 120,
          }),
        )
      })
      await flushFrames()
      expectAtBottom(pane, layout)
    } finally {
      layout.disconnect()
    }
  })

  it('switch A (scrolled middle) → B → A still lands at the bottom on switch-back', async () => {
    useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 80)))
    const { container } = render(<Timeline />)
    const pane = getPane(container)
    const layout = attachLayout(pane)
    try {
      await flushFrames()
      expectAtBottom(pane, layout)

      // User reads the middle of A.
      const middle = Math.floor(layout.maxTop() / 2)
      act(() => {
        pane.scrollTop = middle
      })
      fireEvent.wheel(pane, { deltaY: -120 })
      act(() => {
        pane.scrollTop = middle
      })
      fireEvent.scroll(pane)
      await flushFrames(3)
      expect(pane.scrollTop).toBe(middle)

      // Switch to B: B opens at the bottom.
      act(() => {
        useUIStore.setState(sessionState('/tmp/proj/b.jsonl', rows('b', 80)))
      })
      await flushFrames()
      expectAtBottom(pane, layout)

      // Switch back to A (cached rows): must reopen at the bottom, not inherit B/A position.
      act(() => {
        useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 80)))
      })
      // Window growth is gated on the entry fade settling (~216ms) before the pane has height.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 360))
      })
      await flushFrames()
      expectAtBottom(pane, layout)
    } finally {
      layout.disconnect()
    }
  })

  it('does not pull a user back down after they scroll up manually', async () => {
    useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 80)))
    const { container } = render(<Timeline />)
    const pane = getPane(container)
    const layout = attachLayout(pane)
    try {
      await flushFrames()
      expectAtBottom(pane, layout)

      const middle = Math.floor(layout.maxTop() / 2)
      fireEvent.wheel(pane, { deltaY: -120 })
      act(() => {
        pane.scrollTop = middle
      })
      fireEvent.scroll(pane)
      await flushFrames(8)

      // Late layout growth / re-renders must not re-pin a detached reader.
      layout.setExtra(240)
      act(() => {
        useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 80)))
      })
      await flushFrames(8)
      expect(pane.scrollTop).toBe(middle)
    } finally {
      layout.disconnect()
    }
  })

  it('verifies the bottom again after async content growth (images/markdown/fonts)', async () => {
    const ro = installTrackedResizeObserver()
    try {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 80)))
      const { container } = render(<Timeline />)
      const pane = getPane(container)
      const layout = attachLayout(pane)
      try {
        await flushFrames()
        expectAtBottom(pane, layout)
        const contentEl = container.querySelector('[data-pi-slot="timeline-column"]') as HTMLElement
        layout.setExtra(360)
        act(() => {
          ro.triggerAll(contentEl)
        })
        await flushFrames()
        expectAtBottom(pane, layout)
      } finally {
        layout.disconnect()
      }
    } finally {
      ro.restore()
    }
  })

  it('keeps an explicit message view jump on its target instead of defaulting to the bottom', async () => {
    useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 80)))
    const { container } = render(<Timeline />)
    const pane = getPane(container)
    const layout = attachLayout(pane)
    try {
      const targetTop = 720
      jumpTargetTop = targetTop
      scrollIntoView.mockImplementation(function (this: HTMLElement) {
        if (jumpTargetTop != null) pane.scrollTop = jumpTargetTop
        return this
      })
      act(() => requestTimelineViewEntry('a-e-60'))
      await flushFrames(10)

      expect(scrollIntoView).toHaveBeenCalled()
      const target = scrollIntoView.mock.contexts[0] as HTMLElement
      expect(target?.dataset?.sessionEntryId).toBe('a-e-60')
      expect(pane.scrollTop).toBe(targetTop)
      expect(pane.scrollTop).not.toBe(layout.maxTop())
    } finally {
      layout.disconnect()
    }
  })

  it('keeps the overlay scrollbar thumb hidden for programmatic follow and content growth', async () => {
    const ro = installTrackedResizeObserver()
    try {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 80)))
      const { container } = render(<Timeline />)
      const pane = getPane(container)
      const layout = attachLayout(pane)
      try {
        await flushFrames()
        expectAtBottom(pane, layout)
        const thumb = container.querySelector('.timeline-scroll-viewport .overlay-scrollbar-rail__thumb') as HTMLElement
        expect(thumb).toHaveClass('opacity-0')

        const host = container.querySelector('.timeline-scroll-viewport') as HTMLElement
        fireEvent.mouseEnter(host)
        fireEvent.mouseMove(host)
        expect(thumb).toHaveClass('opacity-0')
        fireEvent.mouseLeave(host)

        const contentEl = container.querySelector('[data-pi-slot="timeline-column"]') as HTMLElement
        layout.setExtra(360)
        act(() => {
          ro.triggerAll(contentEl)
        })
        await flushFrames()
        expect(thumb).toHaveClass('opacity-0')

        // Explicit user input still reveals the rail.
        fireEvent.wheel(pane, { deltaY: 120 })
        expect(thumb).toHaveClass('opacity-100')
      } finally {
        layout.disconnect()
      }
    } finally {
      ro.restore()
    }
  })

  it('identical disk hydrate on a cached reopen keeps the rows and a manual scroll position', async () => {
    const sessionFile = '/tmp/proj/same-hydrate.jsonl'
    const cached = rows('h', 80)
    const ipc = vi.mocked(ipcClient.invoke)
    const originalInvoke = ipc.getMockImplementation()
    clearSessionShellForTests()
    clearSessionHistoryCache()
    ipc.mockImplementation(async (method: string) => {
      if (method === 'session.isArchived') return { archived: false }
      if (method === 'session.getMessages') {
        return { items: cached, sourceCount: cached.length, totalCount: cached.length }
      }
      return { items: [], totalCount: 0, sourceCount: 0 }
    })
    useUIStore.setState(sessionState(sessionFile, cached))
    focusSessionSync('session-h', sessionFile)
    const { container } = render(<Timeline />)
    const pane = getPane(container)
    const layout = attachLayout(pane)
    try {
      await flushFrames()
      expectAtBottom(pane, layout)

      const middle = Math.floor(layout.maxTop() / 2)
      fireEvent.wheel(pane, { deltaY: -120 })
      act(() => {
        pane.scrollTop = middle
      })
      fireEvent.scroll(pane)
      await flushFrames(3)
      expect(pane.scrollTop).toBe(middle)

      const itemsBefore = useUIStore.getState().timelineItems
      await act(async () => {
        await hydrateSessionView(sessionFile, 'session-h')
      })
      await flushFrames(8)

      expect(useUIStore.getState().timelineItems).toBe(itemsBefore)
      expect(pane.scrollTop).toBe(middle)
    } finally {
      layout.disconnect()
      clearSessionHistoryCache()
      if (originalInvoke) ipc.mockImplementation(originalInvoke)
    }
  })

  it('keeps a view jump requested during the initial skeleton load on its target', async () => {
    useUIStore.setState(sessionState(null, [], { historyLoading: true, currentSessionId: null }))
    const { container } = render(<Timeline />)
    act(() => requestTimelineViewEntry('a-e-60'))
    const targetTop = 720
    jumpTargetTop = targetTop
    scrollIntoView.mockImplementation(() => {
      const livePane = container.querySelector('.timeline-scroll-with-dock-pane') as HTMLElement | null
      if (livePane && jumpTargetTop != null) livePane.scrollTop = jumpTargetTop
    })

    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 80)))
    })
    const pane = getPane(container)
    const layout = attachLayout(pane)
    try {
      await flushFrames(12)

      expect(scrollIntoView).toHaveBeenCalled()
      expect(pane.scrollTop).toBe(targetTop)
      expect(pane.scrollTop).not.toBe(layout.maxTop())
    } finally {
      layout.disconnect()
    }
  })
})

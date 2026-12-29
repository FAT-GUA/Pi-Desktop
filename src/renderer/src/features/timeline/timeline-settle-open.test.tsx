// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Timeline, TIMELINE_CONTENT_ENTER_MS } from './timeline'
import { useUIStore } from '@renderer/stores/ui-store'
import type { TimelineItem } from '@renderer/stores/ui-store-types'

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
    historyLoadError: null,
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

const VEIL_SELECTOR = '[data-pi-slot="timeline-settle-veil"]'
const LOADER_SELECTOR = '.session-pixel-loading'
const COLUMN_SELECTOR = '[data-pi-slot="timeline-column"]'
const FADE_CLASS = 'timeline-content-fade-in'
const globalsCss = readFileSync(resolve(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')

async function flushFrames(frames = 4): Promise<void> {
  for (let i = 0; i < frames; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 16))
    })
  }
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn() as unknown as typeof Element.prototype.scrollIntoView
  Element.prototype.animate = vi.fn(
    () => ({ finished: Promise.resolve(), cancel: vi.fn() }) as unknown as Animation,
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Timeline first-open animation plays once', () => {
  it('cold open: loader → content skips the settle veil', async () => {
    useUIStore.setState(sessionState('/tmp/proj/a.jsonl', [], { historyLoading: true }))
    const { container } = render(<Timeline />)
    await flushFrames(2)
    expect(container.querySelector(LOADER_SELECTOR)).not.toBeNull()
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(container.querySelector(COLUMN_SELECTOR)).toBeNull()

    // Hydration writes items while historyLoading is still true: content mounts with its fade class.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 40), { historyLoading: true }))
    })
    expect(container.querySelector(LOADER_SELECTOR)).toBeNull()
    const node = container.querySelector<HTMLElement>(COLUMN_SELECTOR)
    expect(node).not.toBeNull()
    expect(node?.classList.contains(FADE_CLASS)).toBe(true)
    await flushFrames(2)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()

    // Loading completes: same content node, no second refresh animation.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 40)))
    })
    await flushFrames(4)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(container.querySelector(COLUMN_SELECTOR)).toBe(node)

    // Later item growth must not trigger the skipped veil either.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 60)))
    })
    await flushFrames(2)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(container.querySelector(COLUMN_SELECTOR)).toBe(node)
  })

  it('cold open: message content has its fade class on the first rendered frame after the loader', async () => {
    useUIStore.setState(sessionState('/tmp/proj/c.jsonl', [], { historyLoading: true }))
    const { container } = render(<Timeline />)
    await flushFrames(2)
    expect(container.querySelector(LOADER_SELECTOR)).not.toBeNull()
    expect(container.querySelector(COLUMN_SELECTOR)).toBeNull()
    const column = () => container.querySelector<HTMLElement>(COLUMN_SELECTOR)

    // Hydration fills the transcript while loading is still true: the column must mount
    // already carrying the fade class, with no classless first frame.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/c.jsonl', rows('c', 20), { historyLoading: true }))
    })
    const node = column()
    expect(node).not.toBeNull()
    expect(node?.classList.contains(FADE_CLASS)).toBe(true)

    await flushFrames(2)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(column()).toBe(node)
    expect(node?.classList.contains(FADE_CLASS)).toBe(true)

    // Loading completes: class stays on the same node, so the CSS animation is not replayed.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/c.jsonl', rows('c', 20)))
    })
    await flushFrames(4)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(column()).toBe(node)
    expect(node?.classList.contains(FADE_CLASS)).toBe(true)

    // Later item growth does not replay the fade (same DOM node, no remount).
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/c.jsonl', rows('c', 30)))
    })
    await flushFrames(2)
    expect(column()).toBe(node)
    expect(column()?.classList.contains(FADE_CLASS)).toBe(true)
  })

  it('content fade-in is opacity-only and disabled for reduced motion', () => {
    const keyframes = globalsCss.match(/@keyframes timeline-content-fade-in\s*\{([\s\S]*?)\n  \}/)?.[1] ?? ''
    expect(keyframes).toContain('opacity: 0')
    expect(keyframes).toContain('opacity: 1')
    expect(keyframes).not.toMatch(/transform|translate/)
    expect(TIMELINE_CONTENT_ENTER_MS).toBe(80)
    expect(globalsCss).toMatch(
      new RegExp(`\\.timeline-content-fade-in\\s*\\{\\s*animation:\\s*timeline-content-fade-in ${TIMELINE_CONTENT_ENTER_MS}ms ease-out both;`),
    )
    expect(globalsCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.timeline-content-fade-in \{ animation: none; \}/,
    )
  })

  it('cold open: content fade adds no timer-driven DOM, scroll, or layout writes', () => {
    vi.useFakeTimers()
    try {
      useUIStore.setState(sessionState('/tmp/proj/d.jsonl', [], { historyLoading: true }))
      const { container } = render(<Timeline />)
      act(() => {
        vi.advanceTimersByTime(32)
      })
      const column = () => container.querySelector<HTMLElement>(COLUMN_SELECTOR)
      expect(column()).toBeNull()

      act(() => {
        useUIStore.setState(sessionState('/tmp/proj/d.jsonl', rows('d', 20), { historyLoading: true }))
      })
      act(() => {
        vi.advanceTimersByTime(32)
      })
      const pane = container.querySelector<HTMLElement>('.overlay-scroll-pane')
      expect(pane).not.toBeNull()
      const node = column()
      expect(node).not.toBeNull()
      expect(node?.classList.contains(FADE_CLASS)).toBe(true)

      act(() => {
        useUIStore.setState(sessionState('/tmp/proj/d.jsonl', rows('d', 20)))
      })
      act(() => {
        vi.advanceTimersByTime(64)
      })
      expect(column()).toBe(node)
      expect(node?.classList.contains(FADE_CLASS)).toBe(true)
      let scrollWrites = 0
      let scrollTop = 0
      Object.defineProperty(pane as HTMLElement, 'scrollTop', {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = value
          scrollWrites += 1
        },
      })
      const styleBefore = node?.getAttribute('style') ?? ''

      // The class is permanent for this mounted node; the animation runs once and no
      // timer later removes it or touches style/scroll.
      act(() => {
        vi.advanceTimersByTime(400)
      })
      expect(column()).toBe(node)
      expect(node?.classList.contains(FADE_CLASS)).toBe(true)
      expect(scrollWrites).toBe(0)
      expect(node?.getAttribute('style') ?? '').toBe(styleBefore)
      expect(node?.style.transform ?? '').toBe('')
      expect(node?.style.height ?? '').toBe('')
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('cached rows without loader fade on first render, with no veil or replay after loading completes', async () => {
    // Items are already present, so the Pi loader never renders for this session.
    useUIStore.setState(sessionState('/tmp/proj/b.jsonl', rows('b', 40), { historyLoading: true }))
    const { container } = render(<Timeline />)
    const node = container.querySelector<HTMLElement>(COLUMN_SELECTOR)
    expect(container.querySelector(LOADER_SELECTOR)).toBeNull()
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(node).not.toBeNull()
    expect(node?.classList.contains(FADE_CLASS)).toBe(true)

    await flushFrames(2)
    expect(container.querySelector(COLUMN_SELECTOR)).toBe(node)
    expect(node?.classList.contains(FADE_CLASS)).toBe(true)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()

    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/b.jsonl', rows('b', 40)))
    })
    await flushFrames(1)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(container.querySelector(COLUMN_SELECTOR)).toBe(node)
    expect(node?.classList.contains(FADE_CLASS)).toBe(true)

    // Later same-session growth must not remount/replay the fade.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/b.jsonl', rows('b', 60)))
    })
    await flushFrames(2)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(container.querySelector(COLUMN_SELECTOR)).toBe(node)
    expect(node?.classList.contains(FADE_CLASS)).toBe(true)
  })

  it('switching to another session mid-hydration fades the new session once, with no veil', async () => {
    useUIStore.setState(sessionState('/tmp/proj/a.jsonl', [], { historyLoading: true }))
    const { container } = render(<Timeline />)
    await flushFrames(2)
    expect(container.querySelector(LOADER_SELECTOR)).not.toBeNull()
    const column = () => container.querySelector<HTMLElement>(COLUMN_SELECTOR)
    expect(column()).toBeNull()

    // Hydrate filled A's rows, but historyLoading is still true when the user clicks B.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 20), { historyLoading: true }))
    })
    const nodeA = column()
    expect(nodeA).not.toBeNull()
    expect(nodeA?.classList.contains(FADE_CLASS)).toBe(true)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()

    // B has cached rows and no loader; switching sessions remounts the column with its fade class.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/b.jsonl', rows('b', 20), { historyLoading: true }))
    })
    const nodeB = column()
    expect(container.querySelector(LOADER_SELECTOR)).toBeNull()
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(nodeB).not.toBeNull()
    expect(nodeB).not.toBe(nodeA)
    expect(nodeB?.classList.contains(FADE_CLASS)).toBe(true)

    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/b.jsonl', rows('b', 20)))
    })
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(column()).toBe(nodeB)
    expect(nodeB?.classList.contains(FADE_CLASS)).toBe(true)
  })

  it('failed hydrate clears the loader marker and a later retry success still fades, with no veil', async () => {
    useUIStore.setState(sessionState('/tmp/proj/a.jsonl', [], { historyLoading: true }))
    const { container } = render(<Timeline />)
    await flushFrames(2)
    expect(container.querySelector(LOADER_SELECTOR)).not.toBeNull()
    const column = () => container.querySelector<HTMLElement>(COLUMN_SELECTOR)
    expect(column()).toBeNull()

    // Hydrate fails: loading ends empty with an error; no veil and no content column.
    act(() => {
      useUIStore.setState(
        sessionState('/tmp/proj/a.jsonl', [], {
          historyLoadError: 'disk failed',
          historyTotalCount: 5,
        }),
      )
    })
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(container.textContent).toContain('timeline:historyLoadFailed')
    expect(column()).toBeNull()

    // A later successful populate for the same file mounts content with one fade.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 20)))
    })
    const node = column()
    expect(node).not.toBeNull()
    expect(node?.classList.contains(FADE_CLASS)).toBe(true)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
  })

  it('cached hit on first render has the fade class immediately, remounts per session switch, and does not fade without a session file', async () => {
    useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 20)))
    const { container } = render(<Timeline />)
    const column = () => container.querySelector<HTMLElement>(COLUMN_SELECTOR)
    const nodeA = column()
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(nodeA).not.toBeNull()
    expect(nodeA?.classList.contains(FADE_CLASS)).toBe(true)

    // Same-session item growth (streaming/hydration updates) keeps the same DOM node,
    // so the CSS animation is not replayed.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 24)))
    })
    await flushFrames(2)
    expect(column()).toBe(nodeA)
    expect(nodeA?.classList.contains(FADE_CLASS)).toBe(true)
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()

    // Switch to cached B: a new content node mounts with the fade class, no veil.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/b.jsonl', rows('b', 20)))
    })
    const nodeB = column()
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(nodeB).not.toBeNull()
    expect(nodeB).not.toBe(nodeA)
    expect(nodeB?.classList.contains(FADE_CLASS)).toBe(true)

    // Switch back to cached A: re-entering mounts a fresh node with the fade class.
    act(() => {
      useUIStore.setState(sessionState('/tmp/proj/a.jsonl', rows('a', 24)))
    })
    const nodeA2 = column()
    expect(container.querySelector(VEIL_SELECTOR)).toBeNull()
    expect(nodeA2).not.toBeNull()
    expect(nodeA2).not.toBe(nodeB)
    expect(nodeA2?.classList.contains(FADE_CLASS)).toBe(true)

    // No session file: content renders without the entry fade.
    act(() => {
      useUIStore.setState(sessionState(null, rows('d', 5)))
    })
    const nodeDraft = column()
    expect(nodeDraft).not.toBeNull()
    expect(nodeDraft).not.toBe(nodeA2)
    expect(nodeDraft?.classList.contains(FADE_CLASS)).toBe(false)
  })
})

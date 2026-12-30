import { act, fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Timeline } from './timeline'
import { useUIStore } from '@renderer/stores/ui-store'
import { ipcClient } from '@renderer/lib/ipc-client'
import type { TimelineItem } from '@renderer/stores/ui-store-types'
import {
  scheduleTimelineScrollToBottom,
  scrollTimelineToBottom,
} from './timeline-follow-scroll'

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn(async () => ({ items: [], totalCount: 0, sourceCount: 0 })) },
}))
vi.mock('@renderer/lib/session-rewind', () => ({ navigateSessionToEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/session-fork', () => ({ forkSessionFromEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/reload-current-session-data', () => ({
  reloadCurrentSessionData: vi.fn(async () => {}),
}))
vi.mock('@renderer/lib/session-chrome', () => ({
  useSessionChrome: () => ({ canStop: false, showSpinner: false, sessionKey: '/tmp/proj/s.jsonl' }),
}))
vi.mock('./timeline-follow-scroll', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./timeline-follow-scroll')>()
  return { ...actual, scrollTimelineToBottom: vi.fn(actual.scrollTimelineToBottom) }
})

const userMessage: TimelineItem = {
  id: 'u-1',
  type: 'user-message',
  text: 'question',
  timestamp: 1000,
  sessionEntryId: 'entry-u1',
} as TimelineItem
const streamingAssistant: TimelineItem = {
  id: 'a-1',
  type: 'assistant-message',
  text: 'partial answer',
  timestamp: 1100,
  sessionEntryId: 'entry-a1',
} as TimelineItem

function baseState(overrides: Record<string, unknown> = {}) {
  return {
    currentWorkspace: '/tmp/proj',
    currentSessionId: 's-1',
    historySessionFile: '/tmp/proj/s.jsonl',
    timelineItems: [] as TimelineItem[],
    historyTotalCount: 0,
    historyLoadedCount: 0,
    historyLoading: false,
    streamingAssistantId: null,
    optimisticPendingUserText: null,
    agentTurnBootstrapping: false,
    ephemeralSandboxDraft: false,
    pendingNewSessionPlaceholder: false,
    runState: { status: 'idle', toolCount: 0, errorCount: 0 } as never,
    sessionRuntimeRunning: {},
    workerLiveSnapshot: { status: 'idle' } as never,
    ...overrides,
  }
}

async function flushRaf(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)))
    })
  }
}

function mockPromptLayout() {
  const pane = document.querySelector('.timeline-scroll-with-dock-pane') as HTMLElement
  if (!pane) throw new Error('timeline scroll pane not rendered')
  const content = document.querySelector('[data-pi-slot="timeline-column"]') as HTMLElement
  const promptRow = content.querySelector('[data-item-id="u-1"]') as HTMLElement
  if (!promptRow) throw new Error('user prompt row not rendered')
  const scrollHeight = 3000
  const clientHeight = 800
  // A following reader is already at the bottom when the turn settles.
  let scrollTop = scrollHeight - clientHeight
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => scrollHeight })
  Object.defineProperty(pane, 'clientHeight', { configurable: true, get: () => clientHeight })
  Object.defineProperty(pane, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, scrollHeight - clientHeight))
    },
  })
  const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
    scrollTop = top ?? scrollTop
  })
  ;(pane as HTMLElement & { scrollTo: typeof scrollTo }).scrollTo = scrollTo
  pane.getBoundingClientRect = () => ({ top: 0, bottom: clientHeight, left: 0, right: 1000, width: 1000, height: clientHeight, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  content.getBoundingClientRect = () => ({ top: 0, bottom: scrollHeight, left: 0, right: 1000, width: 1000, height: scrollHeight, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  promptRow.getBoundingClientRect = () => ({ top: -200, bottom: -150, left: 0, right: 500, width: 500, height: 50, x: 0, y: -200, toJSON: () => ({}) }) as DOMRect
  content.style.paddingTop = '0px'
  return { pane, scrollTo, getScrollTop: () => scrollTop }
}

function installTrackedResizeObserver(): { trigger: (target: Element) => void; restore: () => void } {
  const originalGlobal = globalThis.ResizeObserver
  const originalWindow = window.ResizeObserver
  const tracked: Array<{ observed: Element; trigger: () => void }> = []
  class FakeResizeObserver {
    private active = true
    private targets = new Set<Element>()
    constructor(private cb: ResizeObserverCallback) {}
    observe(target: Element): void {
      this.targets.add(target)
      tracked.push({
        observed: target,
        trigger: () => {
          if (this.active && this.targets.has(target)) this.cb([], this as unknown as ResizeObserver)
        },
      })
    }
    unobserve(target: Element): void {
      this.targets.delete(target)
    }
    disconnect(): void {
      this.active = false
      this.targets.clear()
    }
  }
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  window.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  return {
    trigger: (target) => {
      for (const entry of tracked) {
        if (entry.observed === target) entry.trigger()
      }
    },
    restore: () => {
      globalThis.ResizeObserver = originalGlobal
      window.ResizeObserver = originalWindow
    },
  }
}

/** Completion layout with mutable content/pane heights for growth verification. */
function mockTurnLayout(initialHeight = 3000) {
  const pane = document.querySelector('.timeline-scroll-with-dock-pane') as HTMLElement
  if (!pane) throw new Error('timeline scroll pane not rendered')
  const content = document.querySelector('[data-pi-slot="timeline-column"]') as HTMLElement
  const promptRow = content.querySelector('[data-item-id="u-1"]') as HTMLElement
  if (!promptRow) throw new Error('user prompt row not rendered')
  const clientHeight = 800
  let contentHeight = initialHeight
  let scrollHeight = initialHeight
  let scrollTop = 0
  const maxTop = () => Math.max(0, scrollHeight - clientHeight)
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => scrollHeight })
  Object.defineProperty(pane, 'clientHeight', { configurable: true, get: () => clientHeight })
  Object.defineProperty(pane, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, maxTop()))
    },
  })
  const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
    if (top != null) scrollTop = Math.max(0, Math.min(top, maxTop()))
  })
  ;(pane as HTMLElement & { scrollTo: typeof scrollTo }).scrollTo = scrollTo
  pane.getBoundingClientRect = () => ({ top: 0, bottom: clientHeight, left: 0, right: 1000, width: 1000, height: clientHeight, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  content.getBoundingClientRect = () => ({ top: 0, bottom: contentHeight, left: 0, right: 1000, width: 1000, height: contentHeight, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  promptRow.getBoundingClientRect = () => ({ top: -200, bottom: -150, left: 0, right: 500, width: 500, height: 50, x: 0, y: -200, toJSON: () => ({}) }) as DOMRect
  content.style.paddingTop = '0px'
  return {
    pane,
    content,
    scrollTo,
    getScrollTop: () => scrollTop,
    setHeight: (next: number) => {
      contentHeight = next
      scrollHeight = next
    },
  }
}

beforeEach(() => {
  useUIStore.setState(baseState())
  vi.mocked(ipcClient.invoke).mockClear()
  const origScrollTo = HTMLElement.prototype.scrollTo
  const origAnimate = Element.prototype.animate
  Element.prototype.animate = vi.fn(
    () => ({ finished: Promise.resolve(), cancel: vi.fn() }) as unknown as Animation,
  )
  return () => {
    HTMLElement.prototype.scrollTo = origScrollTo
    Element.prototype.animate = origAnimate
  }
})

describe('Timeline turn completion reading position', () => {
  it('folds live-turn thinking/tool activity after prose even before settle', async () => {
    const thinkingRow = {
      id: 'a-think',
      type: 'assistant-message',
      text: '',
      thinkingText: 'checking files',
      timestamp: 1150,
      sessionEntryId: 'entry-a-think',
    } as TimelineItem
    const liveTool = {
      id: 't-live',
      type: 'tool-call',
      toolName: 'read',
      toolPhase: 'end',
      toolArgs: { path: 'src/a.ts' },
      timestamp: 1160,
    } as unknown as TimelineItem
    const proseRow = {
      id: 'a-prose',
      type: 'assistant-message',
      text: 'mid answer',
      timestamp: 1170,
      sessionEntryId: 'entry-a-prose',
    } as TimelineItem
    useUIStore.setState(baseState({
      timelineItems: [userMessage, thinkingRow, liveTool, proseRow],
      streamingAssistantId: 'a-prose',
    }))
    render(<Timeline />)

    // Following prose seals the preceding thinking/tool segment into one summary line,
    // matching settled history instead of keeping the live turn flat.
    expect(document.querySelectorAll('[data-pi-slot="timeline-tool-group"]')).toHaveLength(1)
    expect(document.querySelectorAll('.tool-call-row-hit')).toHaveLength(0)

    act(() => {
      useUIStore.setState({ streamingAssistantId: null })
    })
    await flushRaf()

    expect(document.querySelectorAll('[data-pi-slot="timeline-tool-group"]')).toHaveLength(1)
    expect(document.querySelectorAll('.tool-call-row-hit')).toHaveLength(0)
  })

  it('makes one smooth upward jump to the prompt on settle', async () => {
    const thinkingRow = {
      id: 'a-think',
      type: 'assistant-message',
      text: '',
      thinkingText: 'checking files',
      timestamp: 1150,
      sessionEntryId: 'entry-a-think',
    } as TimelineItem
    const liveTool = {
      id: 't-live',
      type: 'tool-call',
      toolName: 'read',
      toolPhase: 'end',
      toolArgs: { path: 'src/a.ts' },
      timestamp: 1160,
    } as unknown as TimelineItem
    const proseRow = {
      id: 'a-prose',
      type: 'assistant-message',
      text: 'mid answer',
      timestamp: 1170,
      sessionEntryId: 'entry-a-prose',
    } as TimelineItem
    useUIStore.setState(baseState({
      timelineItems: [userMessage, thinkingRow, liveTool, proseRow],
      streamingAssistantId: 'a-prose',
    }))
    render(<Timeline />)
    const { scrollTo } = mockPromptLayout()
    await flushRaf()
    vi.mocked(scrollTimelineToBottom).mockClear()

    act(() => {
      useUIStore.setState({ streamingAssistantId: null })
    })
    await flushRaf()

    expect(document.querySelectorAll('[data-pi-slot="timeline-tool-group"]')).toHaveLength(1)
    expect(scrollTimelineToBottom).not.toHaveBeenCalled()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1984, behavior: 'smooth' }))
  })

  it('jumps to the prompt top when a turn that was already live on mount settles', async () => {
    useUIStore.setState(baseState({
      timelineItems: [userMessage, streamingAssistant],
      streamingAssistantId: 'a-1',
    }))
    render(<Timeline />)
    const { scrollTo } = mockPromptLayout()

    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage, { ...streamingAssistant, text: 'final answer' }],
      })
    })
    await flushRaf()

    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1984, behavior: 'smooth' }))
  })

  it('jumps after the first message flows from an ephemeral draft into its live turn', async () => {
    useUIStore.setState(baseState({
      currentWorkspace: null,
      currentSessionId: '__ephemeral_draft__',
      historySessionFile: null,
      ephemeralSandboxDraft: true,
      timelineItems: [],
    }))
    const view = render(<Timeline />)
    expect(view.container.textContent).toMatch(/New chat|timeline:newChat/)

    act(() => {
      useUIStore.setState({
        currentWorkspace: '/tmp/sandboxes/new1',
        ephemeralSandboxDraft: false,
        historySessionFile: '/tmp/sandboxes/new1/s.jsonl',
        timelineItems: [userMessage, streamingAssistant],
        streamingAssistantId: 'a-1',
      })
    })
    const { scrollTo } = mockPromptLayout()

    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage, { ...streamingAssistant, text: 'final answer' }],
      })
    })
    await flushRaf()

    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1984, behavior: 'smooth' }))
  })

  it('does not jump when opening an already settled historical session', async () => {
    useUIStore.setState(baseState({
      timelineItems: [userMessage, { ...streamingAssistant, text: 'old answer' }],
      historyTotalCount: 2,
      historyLoadedCount: 2,
    }))
    render(<Timeline />)
    const { scrollTo } = mockPromptLayout()
    await flushRaf()

    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('does not jump when the reader scrolled up before the reply finished', async () => {
    useUIStore.setState(baseState({
      timelineItems: [userMessage, streamingAssistant],
      streamingAssistantId: 'a-1',
    }))
    render(<Timeline />)
    const { pane, scrollTo } = mockPromptLayout()
    // Simulate the viewport actually moving up before the upward wheel gesture.
    pane.scrollTop = 0
    fireEvent.wheel(pane, { deltaY: -120 })

    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage, { ...streamingAssistant, text: 'final answer' }],
      })
    })
    await flushRaf()

    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('does not force a bottom scroll write before the smooth prompt jump', async () => {
    useUIStore.setState(baseState({
      timelineItems: [userMessage, streamingAssistant],
      streamingAssistantId: 'a-1',
    }))
    render(<Timeline />)
    const { scrollTo, getScrollTop } = mockPromptLayout()
    await flushRaf()
    vi.mocked(scrollTimelineToBottom).mockClear()

    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage, { ...streamingAssistant, text: 'final answer' }],
      })
    })
    await flushRaf()

    expect(scrollTimelineToBottom).not.toHaveBeenCalled()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1984, behavior: 'smooth' }))
    expect(getScrollTop()).toBe(1984)
  })

  it('cancels a queued pin-to-bottom before the completion prompt jump', async () => {
    useUIStore.setState(baseState({
      timelineItems: [userMessage, streamingAssistant],
      streamingAssistantId: 'a-1',
    }))
    render(<Timeline />)
    const { pane, scrollTo, getScrollTop } = mockPromptLayout()
    await flushRaf()

    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage, { ...streamingAssistant, text: 'final answer' }],
      })
    })
    // A ResizeObserver/stream-settle pin queued behind the completion frame must not
    // yank the smooth prompt jump back to the bottom.
    scheduleTimelineScrollToBottom(pane)
    await flushRaf()

    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1984, behavior: 'smooth' }))
    expect(getScrollTop()).toBe(1984)
  })

  it('keeps a pending completion jump across post-settle item updates and only jumps once', async () => {
    useUIStore.setState(baseState({
      timelineItems: [userMessage, streamingAssistant],
      streamingAssistantId: 'a-1',
    }))
    render(<Timeline />)
    const { scrollTo } = mockPromptLayout()

    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage, { ...streamingAssistant, text: 'final answer' }],
      })
    })
    // A late hydration row update lands before the queued completion frame.
    act(() => {
      useUIStore.setState({
        timelineItems: [
          userMessage,
          { ...streamingAssistant, text: 'final answer', sessionEntryId: 'persisted-a1' },
        ],
      })
    })
    await flushRaf()
    expect(scrollTo).toHaveBeenCalledTimes(1)

    act(() => {
      useUIStore.setState({
        timelineItems: [
          userMessage,
          { ...streamingAssistant, text: 'final answer', sessionEntryId: 'persisted-a1' },
        ],
      })
    })
    await flushRaf()
    expect(scrollTo).toHaveBeenCalledTimes(1)
  })

  it('does not pin on growth while the completion jump is pending and detaches follow after it lands', async () => {
    const ro = installTrackedResizeObserver()
    try {
      useUIStore.setState(baseState({
        timelineItems: [userMessage, streamingAssistant],
        streamingAssistantId: 'a-1',
      }))
      render(<Timeline />)
      const layout = mockTurnLayout()
      await flushRaf()
      expect(layout.getScrollTop()).toBe(2200)

      act(() => {
        useUIStore.setState({
          streamingAssistantId: null,
          timelineItems: [userMessage, { ...streamingAssistant, text: 'final answer' }],
        })
      })
      // Content grows before the completion rAF: auto-pin is paused, so no bottom pin.
      layout.setHeight(3400)
      act(() => ro.trigger(layout.content))
      await flushRaf()
      expect(layout.scrollTo).toHaveBeenCalledTimes(1)
      expect(layout.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1984, behavior: 'smooth' }))
      expect(layout.getScrollTop()).toBe(1984)

      // Successful jump detached follow: later growth must not re-pin to the leaf.
      layout.setHeight(3600)
      act(() => ro.trigger(layout.content))
      await flushRaf()
      expect(layout.scrollTo).toHaveBeenCalledTimes(1)
      expect(layout.getScrollTop()).toBe(1984)
    } finally {
      ro.restore()
    }
  })

  it('retries and jumps when the settled reply lands after the live→idle transition', async () => {
    useUIStore.setState(baseState({
      timelineItems: [userMessage, streamingAssistant],
      streamingAssistantId: 'a-1',
    }))
    render(<Timeline />)
    const layout = mockTurnLayout()
    await flushRaf()

    // Reply row not in the store yet at the transition: remember the pending check.
    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage],
      })
    })
    await flushRaf()
    expect(layout.scrollTo).not.toHaveBeenCalled()

    act(() => {
      useUIStore.setState({
        timelineItems: [userMessage, { ...streamingAssistant, text: 'final answer' }],
      })
    })
    await flushRaf()
    expect(layout.scrollTo).toHaveBeenCalledTimes(1)
    expect(layout.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1984, behavior: 'smooth' }))
  })

  it('cancels the pending completion jump when the user scrolls up before it runs', async () => {
    useUIStore.setState(baseState({
      timelineItems: [userMessage, streamingAssistant],
      streamingAssistantId: 'a-1',
    }))
    render(<Timeline />)
    const layout = mockTurnLayout()
    await flushRaf()

    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage, { ...streamingAssistant, text: 'final answer' }],
      })
    })
    act(() => {
      fireEvent.wheel(layout.pane, { deltaY: -120 })
    })
    await flushRaf()

    expect(layout.scrollTo).not.toHaveBeenCalled()
    expect(layout.getScrollTop()).toBe(2200)
  })

  it.each([
    ['error', { ...streamingAssistant, text: 'boom', isError: true } as unknown as TimelineItem],
    ['aborted', { ...streamingAssistant, text: 'partial', errorKind: 'aborted' } as TimelineItem],
    ['empty', { ...streamingAssistant, text: '   ' } as TimelineItem],
  ])('does not jump when the finished reply is %s', async (_label, reply) => {
    useUIStore.setState(baseState({
      timelineItems: [userMessage, streamingAssistant],
      streamingAssistantId: 'a-1',
    }))
    render(<Timeline />)
    const layout = mockTurnLayout()
    await flushRaf()

    act(() => {
      useUIStore.setState({ streamingAssistantId: null, timelineItems: [userMessage, reply] })
    })
    await flushRaf()

    expect(layout.scrollTo).not.toHaveBeenCalled()
    expect(layout.getScrollTop()).toBe(2200)
  })
})

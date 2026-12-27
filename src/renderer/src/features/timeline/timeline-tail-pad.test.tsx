import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Timeline } from './timeline'
import { useUIStore } from '@renderer/stores/ui-store'
import { ipcClient } from '@renderer/lib/ipc-client'
import type { TimelineItem } from '@renderer/stores/ui-store-types'
import { TIMELINE_LIVE_SHRINK_SPACER_VAR, TIMELINE_STREAM_TAIL_PAD_PX } from './timeline-follow-scroll'

const chrome = vi.hoisted(() => ({
  canStop: false,
  showSpinner: false,
  phase: 'idle',
  sessionKey: '/tmp/proj/s.jsonl',
}))

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn(async () => ({ items: [], totalCount: 0, sourceCount: 0 })) },
}))
vi.mock('@renderer/lib/session-rewind', () => ({ navigateSessionToEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/session-fork', () => ({ forkSessionFromEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/reload-current-session-data', () => ({
  reloadCurrentSessionData: vi.fn(async () => {}),
}))
vi.mock('@renderer/lib/session-chrome', () => ({
  useSessionChrome: () => ({
    canStop: chrome.canStop,
    showSpinner: chrome.showSpinner,
    phase: chrome.phase,
    sessionKey: chrome.sessionKey,
  }),
}))

const userMessage: TimelineItem = {
  id: 'u-1',
  type: 'user-message',
  text: 'question',
  timestamp: 1000,
  sessionEntryId: 'entry-u1',
} as TimelineItem
const thinkingAssistant: TimelineItem = {
  id: 'a-1',
  type: 'assistant-message',
  text: '',
  thinkingText: 'thinking through options',
  timestamp: 1100,
  sessionEntryId: 'entry-a1',
} as TimelineItem
const streamingAssistant: TimelineItem = {
  id: 'a-1',
  type: 'assistant-message',
  text: 'partial answer',
  timestamp: 1100,
  sessionEntryId: 'entry-a1',
} as TimelineItem
const finalAssistant: TimelineItem = {
  id: 'a-1',
  type: 'assistant-message',
  text: 'final answer',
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

function tailPadHeight(): string {
  const el = document.querySelector('.timeline-stream-tail-pad') as HTMLElement | null
  if (!el) throw new Error('timeline stream tail pad not rendered')
  return el.style.height
}

beforeEach(() => {
  chrome.canStop = false
  chrome.showSpinner = false
  chrome.phase = 'idle'
  useUIStore.setState(baseState())
  vi.mocked(ipcClient.invoke).mockClear()
})

describe('Timeline stream tail pad', () => {
  it('uses the live 72px pad while running and the 16px idle pad on a static session', () => {
    useUIStore.setState(baseState({ timelineItems: [userMessage, finalAssistant] }))
    const view = render(<Timeline />)
    const live = `${TIMELINE_STREAM_TAIL_PAD_PX}px`

    expect(tailPadHeight()).toBe('16px')

    // Agent running (e.g. thinking before any token): 16 → 72.
    chrome.canStop = true
    view.rerender(<Timeline />)
    expect(tailPadHeight()).toBe(live)

    // Stream starts with a thinking-only assistant row, then thinking ends into prose.
    act(() => {
      useUIStore.setState({
        streamingAssistantId: 'a-1',
        timelineItems: [userMessage, thinkingAssistant],
      })
    })
    expect(tailPadHeight()).toBe(live)

    act(() => {
      useUIStore.setState({
        streamingAssistantId: 'a-1',
        timelineItems: [userMessage, streamingAssistant],
      })
    })
    expect(tailPadHeight()).toBe(live)

    // Spinner-only running state while the thinking segment collapses.
    chrome.canStop = false
    chrome.showSpinner = true
    view.rerender(<Timeline />)
    expect(tailPadHeight()).toBe(live)

    // Turn completion: 72 → 16.
    chrome.showSpinner = false
    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage, finalAssistant],
      })
    })
    expect(tailPadHeight()).toBe('16px')
  })

  it('renders the skeleton placeholder then hands off to the thinking activity row', () => {
    const optimisticReply: TimelineItem = {
      id: 'opt-a-1',
      type: 'assistant-message',
      text: '',
      thinkingText: '',
      timestamp: 1200,
    } as TimelineItem
    chrome.canStop = true
    chrome.showSpinner = true
    chrome.phase = 'working'
    useUIStore.setState(
      baseState({
        timelineItems: [userMessage, optimisticReply],
        agentTurnBootstrapping: true,
        pendingTurnStage: 'sending',
        runState: { status: 'running', toolCount: 0, errorCount: 0 } as never,
        sessionRuntimeRunning: { '/tmp/proj/s.jsonl': true },
        workerLiveSnapshot: { status: 'running', sessionFile: '/tmp/proj/s.jsonl', sessionId: 's' } as never,
      }),
    )
    render(<Timeline />)
    const expected = `${TIMELINE_STREAM_TAIL_PAD_PX}px`
    expect(tailPadHeight()).toBe(expected)

    const placeholderRow = document.querySelector('.reply-placeholder')?.closest('.timeline-message-row')
    expect(placeholderRow).not.toBeNull()
    expect(placeholderRow).toHaveClass('timeline-activity-item')
    expect(document.querySelectorAll('.reply-placeholder-skeleton > span')).toHaveLength(3)
    expect(placeholderRow?.querySelectorAll('.timeline-activity-row')).toHaveLength(1)

    act(() => {
      useUIStore.setState({
        agentTurnBootstrapping: false,
        streamingAssistantId: 'a-1',
        timelineItems: [userMessage, thinkingAssistant],
      })
    })

    expect(document.querySelector('.reply-placeholder')).toBeNull()
    expect(document.querySelector('.reply-placeholder-skeleton')).toBeNull()
    expect(tailPadHeight()).toBe(expected)
    const thinkingRow = document
      .querySelector('[data-pi-slot="timeline-thinking"]')
      ?.closest('.timeline-message-row')
    expect(thinkingRow).not.toBeNull()
    expect(thinkingRow).toHaveClass('timeline-activity-item')
    expect(thinkingRow?.querySelectorAll('.timeline-activity-row')).toHaveLength(1)
  })

  it('renders the live shrink spacer after the tail pad and clears its CSS variable on settle', () => {
    useUIStore.setState(
      baseState({
        streamingAssistantId: 'a-1',
        timelineItems: [userMessage, streamingAssistant],
      }),
    )
    const view = render(<Timeline />)
    const column = document.querySelector('[data-pi-slot="timeline-column"]') as HTMLElement | null
    const tailPad = document.querySelector('.timeline-stream-tail-pad')
    const spacer = document.querySelector('[data-pi-slot="timeline-live-shrink-spacer"]') as HTMLElement | null
    expect(column).not.toBeNull()
    expect(spacer).not.toBeNull()
    expect(tailPad?.nextElementSibling).toBe(spacer)
    expect(spacer).toHaveClass('timeline-live-shrink-spacer')
    expect(spacer).toHaveAttribute('aria-hidden', 'true')
    // Height must stay CSS-variable driven, never an inline React height.
    expect(spacer?.style.height).toBe('')

    column?.style.setProperty(TIMELINE_LIVE_SHRINK_SPACER_VAR, '120px')
    act(() => {
      useUIStore.setState({
        streamingAssistantId: null,
        timelineItems: [userMessage, finalAssistant],
      })
    })
    expect(column?.style.getPropertyValue(TIMELINE_LIVE_SHRINK_SPACER_VAR)).toBe('0px')
    view.unmount()
  })
})

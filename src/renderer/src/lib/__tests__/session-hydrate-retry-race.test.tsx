import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimelineItem } from '@renderer/stores/ui-store-types'

const historyMock = vi.hoisted(() => ({
  fetch: vi.fn(),
}))

vi.mock('@renderer/lib/session-history', () => ({
  SESSION_HISTORY_PAGE: 80,
  fetchSessionHistoryTail: historyMock.fetch,
  fetchSessionHistoryOlder: vi.fn(),
  invalidateSessionHistoryCache: vi.fn(),
  clearSessionHistoryCache: vi.fn(),
  getSessionMessagesFromDiskViaIpc: vi.fn(),
}))
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: {
    invoke: vi.fn(async (method: string) => {
      if (method === 'session.isArchived') return { archived: false }
      if (method === 'session.tree') return { nodes: [], leafId: null }
      if (method === 'backgroundTasks.list') return { tasks: [], activeAdaptersBySession: {} }
      if (method === 'settings.get') return { settings: {} }
      if (method === 'session.list') return { sessions: [] }
      return {}
    }),
  },
}))
vi.mock('@renderer/lib/session-display-meta', () => ({
  applyComposerDisplayMeta: vi.fn(async () => {}),
}))
vi.mock('@renderer/lib/rewind-metadata', () => ({
  refreshSessionTree: vi.fn(async () => {}),
}))
vi.mock('@renderer/lib/composer-run-display', () => ({
  refreshComposerRunDisplay: vi.fn(async () => {}),
}))
vi.mock('@renderer/lib/reload-current-session-data', () => ({
  reloadCurrentSessionData: vi.fn(async () => ({ ok: true })),
}))
const captureSpy = vi.hoisted(() => vi.fn())
vi.mock('@renderer/lib/capture-live-session-timeline', async () => {
  const actual = await vi.importActual<typeof import('../capture-live-session-timeline')>(
    '../capture-live-session-timeline',
  )
  return {
    ...actual,
    captureVisibleLiveSessionTimeline: () => {
      captureSpy()
      return actual.captureVisibleLiveSessionTimeline()
    },
  }
})
vi.mock('@renderer/lib/session-chrome', () => ({
  useSessionChrome: () => ({ canStop: false, showSpinner: false, phase: 'idle', sessionKey: null }),
}))
vi.mock('@renderer/lib/session-rewind', () => ({ navigateSessionToEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/session-fork', () => ({ forkSessionFromEntry: vi.fn(async () => true) }))
vi.mock('@renderer/lib/session-edit-message', () => ({
  editSessionMessageInPlace: vi.fn(async () => true),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

import { switchSessionInPlace } from '../activate-workspace'
import {
  focusSessionSync,
  getSessionHydrateEpoch,
  getSessionView,
  clearSessionShellForTests,
} from '../session-shell'
import { clearStreamPending } from '@renderer/stores/ui-store-stream'
import { useUIStore } from '@renderer/stores/ui-store'
import { Timeline } from '@renderer/features/timeline/timeline'

const sessionA = '/workspace/a.jsonl'
const sessionB = '/workspace/b.jsonl'

const aItems: TimelineItem[] = [
  { id: 'a-user', type: 'user-message', text: 'A question', timestamp: 1 },
  { id: 'a-answer', type: 'assistant-message', text: 'A answer', timestamp: 2 },
]
const bItems: TimelineItem[] = [
  { id: 'b-user', type: 'user-message', text: 'B question', timestamp: 3 },
  { id: 'b-answer', type: 'assistant-message', text: 'B answer', timestamp: 4 },
]
const staleAItems: TimelineItem[] = [
  { id: 'a-stale', type: 'user-message', text: 'stale A', timestamp: 0 },
]

type HistoryResult = {
  items: TimelineItem[]
  sourceCount: number
  totalCount: number
  error?: string
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function historyOf(items: TimelineItem[]): HistoryResult {
  return { items, sourceCount: items.length, totalCount: items.length }
}

function itemIds(): string[] {
  return useUIStore.getState().timelineItems.map((item) => item.id)
}

beforeEach(() => {
  historyMock.fetch.mockReset()
  captureSpy.mockReset()
  clearStreamPending()
  clearSessionShellForTests()
  useUIStore.setState({
    currentWorkspace: '/workspace',
    currentSessionId: null,
    historySessionFile: null,
    timelineItems: [],
    historyTotalCount: 0,
    historyLoadedCount: 0,
    historyLoadError: null,
    historyLoading: false,
    streamingAssistantId: null,
    optimisticPendingUserText: null,
    agentTurnBootstrapping: false,
    pendingSteering: [],
    pendingFollowUp: [],
    sessionRuntimeRunning: {},
    runState: { status: 'idle', toolCount: 0, errorCount: 0 },
    workerLiveSnapshot: { sessionId: null, sessionFile: null, status: 'idle' },
    sessions: [],
    archivedSessions: [],
    subagentSessionGroup: null,
    ephemeralSandboxDraft: false,
    pendingNewSessionPlaceholder: false,
  })
})

afterEach(() => {
  cleanup()
})

describe('session hydrate stale requests and retry', () => {
  it.each(['resolve', 'reject'] as const)(
    'stale A hydrate (%s) after switching to B never overwrites B items, phase or loading',
    async (outcome) => {
      const slowA = deferred<HistoryResult>()
      historyMock.fetch.mockReturnValueOnce(slowA.promise)
      historyMock.fetch.mockResolvedValueOnce(historyOf(bItems))

      const pA = switchSessionInPlace('a', sessionA)
      await vi.waitFor(() => expect(historyMock.fetch).toHaveBeenCalledTimes(1))
      const pB = switchSessionInPlace('b', sessionB)
      await pB

      expect(useUIStore.getState().historySessionFile).toBe(sessionB)
      expect(itemIds()).toEqual(['b-user', 'b-answer'])
      expect(getSessionView(sessionB)?.phase).toBe('ready')
      expect(useUIStore.getState().historyLoading).toBe(false)

      if (outcome === 'resolve') slowA.resolve(historyOf(staleAItems))
      else slowA.reject(new Error('old hydrate failed'))
      await pA

      const state = useUIStore.getState()
      expect(state.historySessionFile).toBe(sessionB)
      expect(itemIds()).toEqual(['b-user', 'b-answer'])
      expect(getSessionView(sessionB)?.phase).toBe('ready')
      expect(state.historyLoading).toBe(false)
      expect(state.historyLoadError).toBeNull()
    },
  )

  it('hydrate failure records retryable state and does not show the misleading empty placeholder', async () => {
    historyMock.fetch.mockResolvedValueOnce({
      items: [],
      sourceCount: 0,
      totalCount: 0,
      error: 'disk busy',
    })

    await switchSessionInPlace('a', sessionA)

    const failed = useUIStore.getState()
    expect(failed.historySessionFile).toBe(sessionA)
    expect(failed.timelineItems).toEqual([])
    expect(failed.historyLoading).toBe(false)
    expect(failed.historyLoadError).toBe('disk busy')
    expect(getSessionView(sessionA)?.phase).toBe('error')

    render(<Timeline />)
    expect(screen.queryByText('timeline:placeholder')).not.toBeInTheDocument()
    expect(screen.getByText('timeline:historyLoadFailed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'timeline:honestyReload' })).toBeInTheDocument()
    cleanup()

    historyMock.fetch.mockResolvedValueOnce(historyOf(aItems))
    await switchSessionInPlace('a', sessionA)

    expect(historyMock.fetch).toHaveBeenCalledTimes(2)
    const recovered = useUIStore.getState()
    expect(itemIds()).toEqual(['a-user', 'a-answer'])
    expect(recovered.historyLoadError).toBeNull()
    expect(recovered.historyLoading).toBe(false)
    expect(getSessionView(sessionA)?.phase).toBe('ready')
  })

  it('hydrate exception records retryable state and clicking the same file recovers', async () => {
    historyMock.fetch.mockRejectedValueOnce(new Error('ipc crashed'))

    await switchSessionInPlace('a', sessionA)

    const failed = useUIStore.getState()
    expect(failed.timelineItems).toEqual([])
    expect(failed.historyLoading).toBe(false)
    expect(failed.historyLoadError).toBe('ipc crashed')
    expect(getSessionView(sessionA)?.phase).toBe('error')

    historyMock.fetch.mockResolvedValueOnce(historyOf(aItems))
    await switchSessionInPlace('a', sessionA)

    expect(historyMock.fetch).toHaveBeenCalledTimes(2)
    expect(itemIds()).toEqual(['a-user', 'a-answer'])
    expect(useUIStore.getState().historyLoadError).toBeNull()
    expect(getSessionView(sessionA)?.phase).toBe('ready')
  })

  it('does not rehydrate a normally loaded current session on repeated click', async () => {
    historyMock.fetch.mockResolvedValueOnce(historyOf(aItems))
    await switchSessionInPlace('a', sessionA)
    expect(historyMock.fetch).toHaveBeenCalledTimes(1)
    historyMock.fetch.mockClear()

    await switchSessionInPlace('a', sessionA)

    expect(historyMock.fetch).not.toHaveBeenCalled()
    expect(itemIds()).toEqual(['a-user', 'a-answer'])
    expect(useUIStore.getState().historyLoadError).toBeNull()
  })

  it('does not rehydrate a successfully loaded empty current session on repeated click', async () => {
    historyMock.fetch.mockResolvedValueOnce({ items: [], sourceCount: 0, totalCount: 0 })
    await switchSessionInPlace('a', sessionA)
    expect(getSessionView(sessionA)?.phase).toBe('ready')
    historyMock.fetch.mockClear()

    await switchSessionInPlace('a', sessionA)

    expect(historyMock.fetch).not.toHaveBeenCalled()
    expect(getSessionView(sessionA)?.phase).toBe('ready')
  })

  it.each(['resolve', 'reject'] as const)(
    'rapid A->B->A keeps hydrating when stale A settles (%s), then shows A history',
    async (outcome) => {
      const slowA1 = deferred<HistoryResult>()
      const slowA2 = deferred<HistoryResult>()
      historyMock.fetch.mockReturnValueOnce(slowA1.promise)
      historyMock.fetch.mockResolvedValueOnce(historyOf(bItems))
      historyMock.fetch.mockReturnValueOnce(slowA2.promise)

      const pA1 = switchSessionInPlace('a', sessionA)
      await vi.waitFor(() => expect(historyMock.fetch).toHaveBeenCalledTimes(1))
      const pB = switchSessionInPlace('b', sessionB)
      await pB

      const pA2 = switchSessionInPlace('a', sessionA)
      await vi.waitFor(() => expect(historyMock.fetch).toHaveBeenCalledTimes(3))
      expect(useUIStore.getState().historySessionFile).toBe(sessionA)
      expect(getSessionView(sessionA)?.phase).toBe('hydrating')
      expect(useUIStore.getState().historyLoading).toBe(true)

      if (outcome === 'resolve') slowA1.resolve(historyOf(staleAItems))
      else slowA1.reject(new Error('stale A failed'))
      await pA1

      expect(getSessionView(sessionA)?.phase).toBe('hydrating')
      expect(useUIStore.getState().historyLoading).toBe(true)
      expect(itemIds()).toEqual([])
      expect(useUIStore.getState().historyLoadError).toBeNull()

      slowA2.resolve(historyOf(aItems))
      await pA2

      const state = useUIStore.getState()
      expect(state.historySessionFile).toBe(sessionA)
      expect(itemIds()).toEqual(['a-user', 'a-answer'])
      expect(state.historyLoading).toBe(false)
      expect(state.historyLoadError).toBeNull()
      expect(getSessionView(sessionA)?.phase).toBe('ready')
    },
  )

  it('cache-hit reopen with an identical disk tail paints once without replacing rows or bumping epoch', async () => {
    historyMock.fetch.mockResolvedValueOnce(historyOf(aItems))
    await switchSessionInPlace('a', sessionA)
    expect(getSessionView(sessionA)?.phase).toBe('ready')
    historyMock.fetch.mockResolvedValueOnce(historyOf(bItems))
    await switchSessionInPlace('b', sessionB)

    captureSpy.mockClear()
    const epochBefore = getSessionHydrateEpoch(sessionA)
    const diskCopy = aItems.map((item) => ({ ...item }))
    historyMock.fetch.mockResolvedValueOnce(historyOf(diskCopy))

    let contentCommits = 0
    let lastItems = useUIStore.getState().timelineItems
    const loadingSeen: boolean[] = []
    const unsubscribe = useUIStore.subscribe((state) => {
      loadingSeen.push(state.historyLoading)
      if (state.timelineItems !== lastItems) {
        lastItems = state.timelineItems
        contentCommits += 1
      }
    })

    const opening = switchSessionInPlace('a', sessionA)
    const paintedItems = useUIStore.getState().timelineItems
    expect(useUIStore.getState().historySessionFile).toBe(sessionA)
    expect(useUIStore.getState().historyLoading).toBe(false)
    await opening
    await vi.waitFor(() => expect(getSessionView(sessionA)?.phase).toBe('ready'))
    unsubscribe()

    expect(contentCommits).toBe(1)
    expect(loadingSeen.every((loading) => loading === false)).toBe(true)
    expect(captureSpy).toHaveBeenCalledTimes(1)
    expect(useUIStore.getState().timelineItems).toBe(paintedItems)
    expect(useUIStore.getState().timelineItems.map((item) => item.text)).toEqual([
      'A question',
      'A answer',
    ])
    expect(getSessionHydrateEpoch(sessionA)).toBe(epochBefore)
    expect(getSessionView(sessionA)?.phase).toBe('ready')
    expect(useUIStore.getState().historyLoading).toBe(false)
  })

  it('cache-hit reopen with changed disk rows replaces the rows and bumps the hydrate epoch', async () => {
    historyMock.fetch.mockResolvedValueOnce(historyOf(aItems))
    await switchSessionInPlace('a', sessionA)
    historyMock.fetch.mockResolvedValueOnce(historyOf(bItems))
    await switchSessionInPlace('b', sessionB)

    const epochBefore = getSessionHydrateEpoch(sessionA)
    const changed = [
      ...aItems,
      { id: 'a-user-2', type: 'user-message', text: 'A follow up', timestamp: 5, sessionEntryId: 'a-e-3' },
    ] as TimelineItem[]
    historyMock.fetch.mockResolvedValueOnce(historyOf(changed))

    const opening = switchSessionInPlace('a', sessionA)
    const paintedItems = useUIStore.getState().timelineItems
    await opening
    await vi.waitFor(() => expect(itemIds()).toContain('a-user-2'))

    expect(useUIStore.getState().timelineItems).not.toBe(paintedItems)
    expect(itemIds()).toEqual(['a-user', 'a-answer', 'a-user-2'])
    expect(getSessionHydrateEpoch(sessionA)).toBeGreaterThan(epochBefore)
    await vi.waitFor(() => expect(getSessionView(sessionA)?.phase).toBe('ready'))
    expect(useUIStore.getState().historyLoading).toBe(false)
  })

  it('keeps archived sessions unopened on click', async () => {
    useUIStore.setState({
      currentSessionId: 'a',
      historySessionFile: sessionA,
      timelineItems: aItems,
      historyTotalCount: aItems.length,
      historyLoadedCount: aItems.length,
      archivedSessions: [sessionB],
    })
    focusSessionSync('a', sessionA)

    await switchSessionInPlace('b', sessionB)

    expect(historyMock.fetch).not.toHaveBeenCalled()
    expect(useUIStore.getState().historySessionFile).toBe(sessionA)
    expect(itemIds()).toEqual(['a-user', 'a-answer'])
  })

  it('does not force-reload a live running current session even when its visible rows are empty', async () => {
    useUIStore.setState({
      currentSessionId: 'a',
      historySessionFile: sessionA,
      timelineItems: [],
      historyTotalCount: 0,
      historyLoadedCount: 0,
      streamingAssistantId: 'live-assistant',
      sessionRuntimeRunning: { [sessionA]: true },
      runState: { status: 'running', activeRunId: 'run-a', toolCount: 0, errorCount: 0 },
      workerLiveSnapshot: { sessionId: 'a', sessionFile: sessionA, status: 'running' },
    })
    focusSessionSync('a', sessionA)
    useUIStore.setState({ historyLoading: false })

    await act(async () => {
      await switchSessionInPlace('a', sessionA)
    })

    expect(historyMock.fetch).not.toHaveBeenCalled()
    expect(useUIStore.getState().streamingAssistantId).toBe('live-assistant')
    expect(useUIStore.getState().runState.status).toBe('running')
    expect(useUIStore.getState().historyLoading).toBe(false)
  })
})

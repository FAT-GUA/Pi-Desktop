import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn().mockResolvedValue({ items: [], totalCount: 0 }) },
}))
vi.mock('@renderer/lib/session-history', () => ({
  fetchSessionHistoryTail: vi.fn().mockResolvedValue({
    items: [
      { id: 'u1', type: 'user-message', text: 'hello', timestamp: 1 },
      { id: 'a1', type: 'assistant-message', text: 'world', timestamp: 2 },
    ],
    totalCount: 2,
  }),
}))
vi.mock('@renderer/lib/session-worker-sync', async () => {
  const actual = await vi.importActual<typeof import('../session-worker-sync')>('../session-worker-sync')
  return {
    ...actual,
    fetchWorkerLiveSnapshot: vi.fn().mockResolvedValue({
      sessionId: null,
      sessionFile: '/tmp/s.jsonl',
      status: 'idle',
    }),
  }
})
vi.mock('@renderer/lib/session-display-meta', () => ({
  applyComposerDisplayMeta: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@renderer/stores/ui-store-stream', () => ({
  flushStreamPendingSync: vi.fn(),
  flushAllStreamPendingSync: vi.fn(),
}))

import { useUIStore } from '@renderer/stores/ui-store'
import {
  MAX_SESSION_VIEWS,
  clearSessionShellForTests,
  captureFocusFromUiStore,
  focusSessionSync,
  hydrateSessionView,
  getSessionHydrateEpoch,
  getSessionView,
  listSessionViewKeys,
  evictSessionViewsIfNeeded,
  timelineRowsEqual,
} from '../session-shell'
import { ipcClient } from '@renderer/lib/ipc-client'
import { fetchSessionHistoryTail } from '@renderer/lib/session-history'
import { applyLiveSnapshotToView, composerTurnActive } from '../session-worker-sync'
import { captureVisibleLiveSessionTimeline } from '../capture-live-session-timeline'
import { markSessionDiskAuthoritative } from '../session-disk-authority'
import { sessionStateForTest } from '@renderer/test/session-state-helpers'
import type { TimelineItem } from '@renderer/stores/ui-store-types'

function richTimelineRows(): TimelineItem[] {
  return [
    {
      id: 'u1',
      type: 'user-message',
      text: 'hello',
      timestamp: 1,
      sessionEntryId: 'e1',
      segments: [
        { type: 'text', text: 'hello' },
        { type: 'file', attachment: { path: '/tmp/a.txt', name: 'a.txt', kind: 'file', line: 1 } },
      ],
      attachments: [{ path: '/tmp/a.txt', name: 'a.txt', kind: 'file' }],
    },
    {
      id: 'a1',
      type: 'assistant-message',
      text: 'answer',
      thinkingText: 'plan then answer',
      thinkingDuration: 1200,
      timestamp: 2,
      sessionEntryId: 'e2',
      model: 'openai/gpt-5',
      provider: 'openai',
    } as TimelineItem,
    {
      id: 't1',
      type: 'tool-call',
      toolName: 'read',
      toolCallId: 'c1',
      toolPhase: 'end',
      toolOutput: 'file contents',
      toolDetails: {
        output: 'file contents',
        nested: { count: 2, tags: ['a', 'b'], meta: { truncated: false } },
      },
      toolArgs: {
        command: 'read /tmp/a.txt',
        path: '/tmp/a.txt',
        options: { limit: 20, raw: false },
      },
      toolDetail: {
        type: 'read',
        path: '/tmp/a.txt',
        offset: 0,
        limit: 20,
        snippet: 'hello',
      },
      toolStatusLine: 'read',
      timestamp: 3,
      sessionEntryId: 'e3',
      toolResultEntryId: 'e4',
    },
  ]
}

describe('session-shell', () => {
  beforeEach(() => {
    clearSessionShellForTests()
    useUIStore.setState({
      currentSessionId: null,
      historySessionFile: null,
      timelineItems: [],
      historyTotalCount: 0,
      historyLoadedCount: 0,
      historyLoading: false,
      streamingAssistantId: null,
      optimisticPendingUserText: null,
      agentTurnBootstrapping: false,
      pendingSteering: [],
      pendingFollowUp: [],
      sessionRuntimeRunning: {},
      runState: { status: 'idle', toolCount: 0, errorCount: 0 },
      workerLiveSnapshot: { sessionId: null, sessionFile: null, status: 'idle' },
    })
  })

  it('instant focus binds cached items without requiring historyLoading', () => {
    useUIStore.setState({
      currentSessionId: 's1',
      historySessionFile: '/tmp/a.jsonl',
      timelineItems: [
        { id: 'u1', type: 'user-message', text: 'a', timestamp: 1 },
        { id: 'a1', type: 'assistant-message', text: 'b', timestamp: 2 },
      ],
      historyTotalCount: 2,
      historyLoadedCount: 2,
    })
    captureFocusFromUiStore()

    useUIStore.setState({
      timelineItems: [],
      historySessionFile: null,
    })

    const { instant } = focusSessionSync('s1', '/tmp/a.jsonl')
    expect(instant).toBe(true)
    expect(useUIStore.getState().timelineItems).toHaveLength(2)
    expect(useUIStore.getState().historyLoading).toBe(false)
    expect(useUIStore.getState().historySessionFile).toBe('/tmp/a.jsonl')
  })

  it('cold focus sets historyLoading until hydrate', () => {
    const { instant } = focusSessionSync('s2', '/tmp/b.jsonl')
    expect(instant).toBe(false)
    expect(useUIStore.getState().historyLoading).toBe(true)
  })

  it('should_not_bind_worker_when_hydrating_read_only_preview', async () => {
    focusSessionSync('child-session', '/tmp/child.jsonl')

    await hydrateSessionView('/tmp/child.jsonl', 'child-session', undefined, {
      bindWorker: false,
    })

    expect(vi.mocked(ipcClient.invoke)).not.toHaveBeenCalledWith('session.setPendingBind', {
      sessionFile: '/tmp/child.jsonl',
    })
  })

  it('non-empty cache is instant even if phase was left hydrating', () => {
    useUIStore.setState({
      currentSessionId: 's1',
      historySessionFile: '/tmp/a.jsonl',
      timelineItems: [
        { id: 'u1', type: 'user-message', text: 'stream', timestamp: 1 },
        { id: 'a1', type: 'assistant-message', text: 'partial...', timestamp: 2 },
      ],
      historyTotalCount: 2,
      historyLoadedCount: 2,
      streamingAssistantId: 'a1',
    })
    captureFocusFromUiStore()
    // Simulate mid-hydrate stuck phase
    const view = getSessionView('/tmp/a.jsonl')
    expect(view?.items.length).toBeGreaterThan(0)

    useUIStore.setState({
      timelineItems: [],
      historySessionFile: '/tmp/other.jsonl',
      historyLoading: true,
      streamingAssistantId: null,
    })
    // Manually mark hydrating if present
    const cached = getSessionView('/tmp/a.jsonl')
    if (cached) {
      // re-focus must still be instant
    }
    const { instant } = focusSessionSync('s1', '/tmp/a.jsonl')
    expect(instant).toBe(true)
    expect(useUIStore.getState().historyLoading).toBe(false)
    expect(useUIStore.getState().timelineItems.length).toBeGreaterThan(0)
  })

  it('evicts LRU idle views but keeps running', () => {
    useUIStore.setState({
      sessionRuntimeRunning: { '/tmp/run.jsonl': true },
    })
    for (let index = 0; index < MAX_SESSION_VIEWS + 3; index++) {
      useUIStore.setState({
        currentSessionId: `s${index}`,
        historySessionFile: `/tmp/s${index}.jsonl`,
        timelineItems: [{ id: `u${index}`, type: 'user-message', text: `${index}`, timestamp: index }],
        historyTotalCount: 1,
        historyLoadedCount: 1,
      })
      captureFocusFromUiStore()
    }
    // Mark one as running via runtime
    useUIStore.setState({
      currentSessionId: 'run',
      historySessionFile: '/tmp/run.jsonl',
      timelineItems: [{ id: 'ur', type: 'user-message', text: 'run', timestamp: 99 }],
      historyTotalCount: 1,
      historyLoadedCount: 1,
      sessionRuntimeRunning: { '/tmp/run.jsonl': true },
    })
    captureFocusFromUiStore()
    evictSessionViewsIfNeeded()
    expect(listSessionViewKeys().length).toBeLessThanOrEqual(MAX_SESSION_VIEWS)
    expect(getSessionView('/tmp/run.jsonl')).not.toBeNull()
  })

  it('does not resurrect a finished stream on repeated session opens after an idle poll', () => {
    const sessionFile = '/tmp/a.jsonl'
    useUIStore.setState({
      currentSessionId: 'a',
      historySessionFile: sessionFile,
      timelineItems: [
        { id: 'u1', type: 'user-message', text: 'hello', timestamp: 1 },
        { id: 'a1', type: 'assistant-message', text: 'answer', timestamp: 2 },
      ],
      streamingAssistantId: 'a1',
      runState: { status: 'running', activeRunId: 'run-a', toolCount: 0, errorCount: 0 },
      workerLiveSnapshot: { sessionId: 'a', sessionFile, status: 'running' },
      sessionRuntimeRunning: { [sessionFile]: true },
    })
    captureVisibleLiveSessionTimeline()
    focusSessionSync('b', '/tmp/b.jsonl')
    focusSessionSync('a', sessionFile)

    // The terminal event was missed, but polling confirms that A has finished.
    applyLiveSnapshotToView(
      sessionFile,
      { sessionId: 'a', sessionFile, status: 'idle' },
      useUIStore.getState(),
    )
    expect(useUIStore.getState().streamingAssistantId).toBeNull()
    expect(sessionStateForTest(sessionFile)?.runState.status).toBe('idle')

    for (let open = 0; open < 2; open++) {
      captureVisibleLiveSessionTimeline()
      focusSessionSync('b', '/tmp/b.jsonl')
      focusSessionSync('a', sessionFile)
      expect(useUIStore.getState().streamingAssistantId).toBeNull()
      expect(composerTurnActive(useUIStore.getState())).toBe(false)
    }
  })

  it('timelineRowsEqual compares render fields on fresh row copies', () => {
    const cached: TimelineItem[] = [
      { id: 'u1', type: 'user-message', text: 'hello', timestamp: 1, sessionEntryId: 'e1' },
      { id: 't1', type: 'tool-call', toolName: 'read', toolCallId: 'c1', toolPhase: 'end', toolOutput: 'ok', timestamp: 2 },
    ]
    expect(timelineRowsEqual(cached, cached.map((row) => ({ ...row })))).toBe(true)
    expect(timelineRowsEqual(cached, [
      { ...cached[0] },
      { ...cached[1], toolPhase: 'start' },
    ])).toBe(false)
    expect(timelineRowsEqual(cached, [
      { ...cached[0], text: 'changed' },
      cached[1],
    ])).toBe(false)
  })

  it('keeps cached rows array and hydrate epoch when disk tail is semantically identical', async () => {
    const file = '/tmp/cached.jsonl'
    const cached: TimelineItem[] = [
      { id: 'u1', type: 'user-message', text: 'hello', timestamp: 1, sessionEntryId: 'e1' },
      { id: 'a1', type: 'assistant-message', text: 'world', timestamp: 2, sessionEntryId: 'e2' },
    ]
    useUIStore.setState({
      currentSessionId: 's1',
      historySessionFile: file,
      timelineItems: cached,
      historyTotalCount: 2,
      historyLoadedCount: 2,
      historyLoading: false,
    })
    focusSessionSync('s1', file)
    const itemsRef = useUIStore.getState().timelineItems
    const epochBefore = getSessionHydrateEpoch(file)

    vi.mocked(fetchSessionHistoryTail).mockResolvedValueOnce({
      items: cached.map((item) => ({ ...item })),
      sourceCount: 2,
      totalCount: 2,
    })
    await hydrateSessionView(file, 's1')

    expect(useUIStore.getState().timelineItems).toBe(itemsRef)
    expect(getSessionHydrateEpoch(file)).toBe(epochBefore)
    expect(getSessionView(file)?.phase).toBe('ready')
    expect(useUIStore.getState().historyLoading).toBe(false)
  })

  it('replaces cached rows and bumps hydrate epoch when disk tail actually changes', async () => {
    const file = '/tmp/cached-changed.jsonl'
    const cached: TimelineItem[] = [
      { id: 'u1', type: 'user-message', text: 'hello', timestamp: 1, sessionEntryId: 'e1' },
      { id: 'a1', type: 'assistant-message', text: 'world', timestamp: 2, sessionEntryId: 'e2' },
    ]
    useUIStore.setState({
      currentSessionId: 's1',
      historySessionFile: file,
      timelineItems: cached,
      historyTotalCount: 2,
      historyLoadedCount: 2,
      historyLoading: false,
    })
    focusSessionSync('s1', file)
    const itemsRef = useUIStore.getState().timelineItems
    const epochBefore = getSessionHydrateEpoch(file)
    const changed: TimelineItem[] = [...cached, { id: 'a2', type: 'assistant-message', text: 'more', timestamp: 3, sessionEntryId: 'e3' }]

    vi.mocked(fetchSessionHistoryTail).mockResolvedValueOnce({
      items: changed,
      sourceCount: 3,
      totalCount: 3,
    })
    await hydrateSessionView(file, 's1')

    expect(useUIStore.getState().timelineItems).not.toBe(itemsRef)
    expect(useUIStore.getState().timelineItems.map((item) => item.id)).toEqual(['u1', 'a1', 'a2'])
    expect(getSessionHydrateEpoch(file)).toBeGreaterThan(epochBefore)
    expect(getSessionView(file)?.phase).toBe('ready')
    expect(useUIStore.getState().historyLoading).toBe(false)
  })

  it('composerTurnActive ignores a running state owned by another session', () => {
    expect(
      composerTurnActive({
        historySessionFile: '/tmp/b.jsonl',
        workerLiveSnapshot: { sessionId: 'b', sessionFile: '/tmp/b.jsonl', status: 'idle' },
        sessionRuntimeRunning: { '/tmp/a.jsonl': true },
      }),
    ).toBe(false)
  })

  it('timelineRowsEqual structurally compares nested tool/attachment payloads on fresh row objects', () => {
    const cached = richTimelineRows()
    const fresh = JSON.parse(JSON.stringify(cached)) as TimelineItem[]
    expect(fresh[1]).not.toBe(cached[1])
    expect(fresh[2].toolDetails).not.toBe(cached[2].toolDetails)
    expect(fresh[2].toolArgs).not.toBe(cached[2].toolArgs)
    expect(fresh[2].toolDetail).not.toBe(cached[2].toolDetail)
    expect(fresh[0].segments).not.toBe(cached[0].segments)
    expect(fresh[0].attachments).not.toBe(cached[0].attachments)
    expect(timelineRowsEqual(cached, fresh)).toBe(true)

    const reordered = JSON.parse(JSON.stringify(cached)) as TimelineItem[]
    reordered[2].toolDetails = {
      nested: { meta: { truncated: false }, tags: ['a', 'b'], count: 2 },
      output: 'file contents',
      ignored: undefined,
    }
    reordered[2].toolArgs = {
      options: { raw: false, limit: 20 },
      path: '/tmp/a.txt',
      command: 'read /tmp/a.txt',
      ignored: undefined,
    }
    expect(timelineRowsEqual(cached, reordered)).toBe(true)
  })

  it('timelineRowsEqual fails when any nested tool or attachment field changes', () => {
    const cached = richTimelineRows()
    const mutations: Array<(rows: TimelineItem[]) => void> = [
      (rows) => {
        ;(rows[2].toolDetails as { output: string }).output = 'changed output'
      },
      (rows) => {
        ;(rows[2].toolArgs as { command: string }).command = 'rm -rf /'
      },
      (rows) => {
        ;(rows[2].toolDetail as { path: string }).path = '/tmp/b.txt'
      },
      (rows) => {
        ;(rows[0].attachments as { name: string }[])[0].name = 'b.txt'
      },
      (rows) => {
        ;(rows[0].segments as { type: string; text?: string }[])[0].text = 'changed'
      },
      (rows) => {
        rows[0].segments = [...(rows[0].segments ?? []), { type: 'text', text: 'extra' }]
      },
    ]
    for (const mutate of mutations) {
      const next = JSON.parse(JSON.stringify(cached)) as TimelineItem[]
      mutate(next)
      expect(timelineRowsEqual(cached, next)).toBe(false)
    }
    const shorter = JSON.parse(JSON.stringify(cached)) as TimelineItem[]
    shorter[0].attachments = []
    expect(timelineRowsEqual(cached, shorter)).toBe(false)
  })

  it('timelineRowsEqual fails closed quickly on huge, deeply nested and cyclic payloads', () => {
    const hugeDetails = {
      items: Array.from({ length: 5000 }, (_, index) => ({ index, text: `item-${index}` })),
    }
    const leftHuge = richTimelineRows()
    const rightHuge = richTimelineRows()
    leftHuge[2].toolDetails = hugeDetails
    rightHuge[2].toolDetails = JSON.parse(JSON.stringify(hugeDetails)) as unknown
    expect(timelineRowsEqual(leftHuge, rightHuge)).toBe(false)

    let deepLeft: Record<string, unknown> = { leaf: true }
    let deepRight: Record<string, unknown> = { leaf: true }
    for (let depth = 0; depth < 12; depth++) {
      deepLeft = { next: deepLeft }
      deepRight = { next: deepRight }
    }
    const leftDeep = richTimelineRows()
    const rightDeep = richTimelineRows()
    leftDeep[2].toolDetails = deepLeft
    rightDeep[2].toolDetails = deepRight
    expect(timelineRowsEqual(leftDeep, rightDeep)).toBe(false)

    const cyclicLeft: Record<string, unknown> = { output: 'loop' }
    cyclicLeft.self = cyclicLeft
    const cyclicRight: Record<string, unknown> = { output: 'loop' }
    cyclicRight.self = cyclicRight
    const leftCyclic = richTimelineRows()
    const rightCyclic = richTimelineRows()
    leftCyclic[2].toolDetails = cyclicLeft
    rightCyclic[2].toolDetails = cyclicRight
    expect(timelineRowsEqual(leftCyclic, rightCyclic)).toBe(false)
  })

  it('skips every store commit when a cache-hit disk tail only has fresh object refs', async () => {
    const file = '/tmp/cached-tools.jsonl'
    const cached = richTimelineRows()
    useUIStore.setState({
      currentSessionId: 's1',
      historySessionFile: file,
      timelineItems: cached,
      historyTotalCount: cached.length,
      historyLoadedCount: cached.length,
      historyLoadError: null,
      historyLoading: false,
    })
    focusSessionSync('s1', file)
    const itemsRef = useUIStore.getState().timelineItems
    const snapshotRef = useUIStore.getState().workerLiveSnapshot
    const epochBefore = getSessionHydrateEpoch(file)

    vi.mocked(fetchSessionHistoryTail).mockResolvedValueOnce({
      items: JSON.parse(JSON.stringify(cached)) as TimelineItem[],
      sourceCount: cached.length,
      totalCount: cached.length,
    })
    markSessionDiskAuthoritative(file)
    let commits = 0
    const unsubscribe = useUIStore.subscribe(() => {
      commits += 1
    })
    await hydrateSessionView(file, 's1')
    unsubscribe()

    expect(commits).toBe(0)
    expect(useUIStore.getState().timelineItems).toBe(itemsRef)
    expect(useUIStore.getState().workerLiveSnapshot).toBe(snapshotRef)
    expect(getSessionHydrateEpoch(file)).toBe(epochBefore)
    expect(getSessionView(file)?.phase).toBe('ready')
  })

  it('replaces rows and bumps hydrate epoch when a nested tool payload really changes', async () => {
    const file = '/tmp/cached-tools-changed.jsonl'
    const cached = richTimelineRows()
    useUIStore.setState({
      currentSessionId: 's1',
      historySessionFile: file,
      timelineItems: cached,
      historyTotalCount: cached.length,
      historyLoadedCount: cached.length,
      historyLoadError: null,
      historyLoading: false,
    })
    focusSessionSync('s1', file)
    const itemsRef = useUIStore.getState().timelineItems
    const epochBefore = getSessionHydrateEpoch(file)
    const changed = JSON.parse(JSON.stringify(cached)) as TimelineItem[]
    ;(changed[2].toolDetails as { output: string }).output = 'changed disk output'
    vi.mocked(fetchSessionHistoryTail).mockResolvedValueOnce({
      items: changed,
      sourceCount: changed.length,
      totalCount: changed.length,
    })
    markSessionDiskAuthoritative(file)
    await hydrateSessionView(file, 's1')

    expect(useUIStore.getState().timelineItems).not.toBe(itemsRef)
    expect(
      (useUIStore.getState().timelineItems[2].toolDetails as { output: string }).output,
    ).toBe('changed disk output')
    expect(getSessionHydrateEpoch(file)).toBeGreaterThan(epochBefore)
    expect(getSessionView(file)?.phase).toBe('ready')
  })
})

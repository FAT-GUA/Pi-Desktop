import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(method: string, request?: unknown) => Promise<unknown>>(),
  anchor: vi.fn<(reason: string) => void>(),
}))

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: (method: string, request?: unknown) => mocks.invoke(method, request) },
}))
vi.mock('@renderer/features/timeline/timeline-bottom-anchor', () => ({
  requestTimelineBottomAnchor: (reason: string) => mocks.anchor(reason),
}))
vi.mock('@renderer/lib/composer-run-display', () => ({
  refreshComposerRunDisplay: vi.fn(async () => {}),
}))

import { useUIStore } from '@renderer/stores/ui-store'
import { enterBlankSession } from '@renderer/lib/blank-session-transition'
import { appendOptimisticOutgoingMessage } from '@renderer/lib/optimistic-send'
import { finalizeEphemeralSandboxOnFirstSend } from '@renderer/lib/ephemeral-sandbox'
import { beginSessionNavigation } from '@renderer/lib/session-navigation'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('finalizeEphemeralSandboxOnFirstSend', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
    mocks.anchor.mockReset()
    mocks.invoke.mockReset().mockImplementation(async (method: string) => {
      if (method === 'workspace.sandbox.create') {
        return { sandbox: { path: '/tmp/sandboxes/new1', label: 'first prompt' } }
      }
      if (method === 'session.new') {
        return { session: { sessionId: 's-new', sessionFile: '/tmp/sandboxes/new1/s.jsonl' } }
      }
      if (method === 'session.list') return { sessions: [] }
      return {}
    })
    useUIStore.setState({
      currentWorkspace: null,
      currentSessionId: null,
      historySessionFile: null,
      timelineItems: [],
      streamingAssistantId: null,
      optimisticPendingUserText: null,
      agentTurnBootstrapping: false,
      ephemeralSandboxDraft: false,
      pendingNewSessionPlaceholder: false,
      sessions: [],
      sessionsWorkspace: null,
      sessionRuntimeRunning: {},
      runState: { status: 'idle', toolCount: 0, errorCount: 0 },
      workerLiveSnapshot: { sessionId: null, sessionFile: null, status: 'idle' },
      historyTotalCount: 0,
      historyLoadedCount: 0,
      historyLoading: false,
    })
  })

  it('keeps the optimistic first turn and anchors it after adopting the sandbox view', async () => {
    enterBlankSession('ephemeral-sandbox')
    appendOptimisticOutgoingMessage('first prompt')
    mocks.anchor.mockClear()
    const snapshots: unknown[] = []
    mocks.anchor.mockImplementation(() => {
      snapshots.push(useUIStore.getState())
    })

    const sessionFile = await finalizeEphemeralSandboxOnFirstSend('first prompt')

    expect(sessionFile).toBe('/tmp/sandboxes/new1/s.jsonl')
    expect(mocks.anchor).toHaveBeenCalledTimes(1)
    expect(mocks.anchor).toHaveBeenCalledWith('message-sent')
    expect(snapshots[0]).toMatchObject({
      currentWorkspace: '/tmp/sandboxes/new1',
      ephemeralSandboxDraft: false,
      timelineItems: expect.arrayContaining([
        expect.objectContaining({ type: 'user-message', text: 'first prompt' }),
        expect.objectContaining({ type: 'assistant-message' }),
      ]),
    })
    expect(useUIStore.getState()).toMatchObject({
      currentWorkspace: '/tmp/sandboxes/new1',
      ephemeralSandboxDraft: false,
      currentSessionId: 's-new',
      historySessionFile: '/tmp/sandboxes/new1/s.jsonl',
    })
    expect(useUIStore.getState().timelineItems.map((item) => item.type)).toEqual([
      'user-message',
      'assistant-message',
    ])
  })

  it('does not anchor or adopt the sandbox when the view navigated away while creating it', async () => {
    enterBlankSession('ephemeral-sandbox')
    appendOptimisticOutgoingMessage('first prompt')
    mocks.anchor.mockClear()
    const sandbox = deferred<unknown>()
    mocks.invoke.mockImplementation(async (method: string) => {
      if (method === 'workspace.sandbox.create') return sandbox.promise
      if (method === 'session.new') {
        return { session: { sessionId: 's-new', sessionFile: '/tmp/sandboxes/new1/s.jsonl' } }
      }
      if (method === 'session.list') return { sessions: [] }
      return {}
    })

    const pending = finalizeEphemeralSandboxOnFirstSend('first prompt')
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('workspace.sandbox.create', expect.anything()))

    beginSessionNavigation()
    useUIStore.setState({
      currentWorkspace: '/tmp/other',
      currentSessionId: 'other-session',
      historySessionFile: '/tmp/other/s.jsonl',
      ephemeralSandboxDraft: false,
      timelineItems: [{ id: 'other-user', type: 'user-message', text: 'other', timestamp: 1 }],
    })
    sandbox.resolve({ sandbox: { path: '/tmp/sandboxes/new1', label: 'first prompt' } })
    await pending

    expect(mocks.anchor).not.toHaveBeenCalled()
    expect(useUIStore.getState()).toMatchObject({
      currentWorkspace: '/tmp/other',
      currentSessionId: 'other-session',
      historySessionFile: '/tmp/other/s.jsonl',
    })
  })
})

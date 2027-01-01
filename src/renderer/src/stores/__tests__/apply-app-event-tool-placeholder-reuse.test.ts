import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppEvent } from '@shared/app-events'
import { clearStreamPending, flushStreamPendingSync } from '../ui-store-stream'
import { useUIStore } from '../ui-store'

const ev = (event: Record<string, unknown>): AppEvent =>
  ({ runId: 'r1', workspaceId: '/w', sessionFile: '/w/s.jsonl', seq: 1, timestamp: 1, ...event }) as unknown as AppEvent

describe('placeholder row reuse on first tool start', () => {
  afterEach(() => {
    clearStreamPending()
    vi.unstubAllGlobals()
  })

  it('converts the optimistic placeholder row into the tool row with the same id', () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
    useUIStore.setState({
      currentWorkspace: '/w',
      currentSessionId: 's',
      historySessionFile: '/w/s.jsonl',
      historyLoading: false,
      timelineItems: [
        { id: 'opt-user-1', type: 'user-message', text: 'hi', timestamp: 0 },
        { id: 'opt-asst-1', type: 'assistant-message', text: '', thinkingText: '', timestamp: 0 },
      ],
      streamingAssistantId: 'opt-asst-1',
      optimisticPendingUserText: 'hi',
      agentTurnBootstrapping: true,
      pendingTurnStage: 'sending',
      sessionRuntimeRunning: { '/w/s.jsonl': true },
      workerLiveSnapshot: { sessionId: 's', sessionFile: '/w/s.jsonl', status: 'running' },
      runState: { status: 'running', toolCount: 0, errorCount: 0 },
    })

    useUIStore.getState().processEvent(ev({
      type: 'tool', phase: 'start', toolCallId: 'tc1', toolName: 'bash', input: { command: 'ls' }, turnId: 't1',
    }))
    flushStreamPendingSync(useUIStore.getState, useUIStore.setState)

    const state = useUIStore.getState()
    expect(state.streamingAssistantId).toBeNull()
    expect(state.timelineItems.map((row) => `${row.type}:${row.id}`)).toEqual([
      'user-message:opt-user-1',
      'tool-call:opt-asst-1',
    ])
    expect(state.timelineItems[1]).toMatchObject({ toolName: 'bash', toolPhase: 'start' })
  })
})

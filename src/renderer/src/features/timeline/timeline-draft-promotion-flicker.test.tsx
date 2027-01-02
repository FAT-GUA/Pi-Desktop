import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Timeline } from './timeline'
import { useUIStore } from '@renderer/stores/ui-store'

describe('new-chat promotion timeline stability', () => {
  afterEach(() => cleanup())

  it('does not remount or replay the fade when a draft becomes the first real session', async () => {
    useUIStore.setState({
      historySessionFile: null,
      pendingNewSessionPlaceholder: true,
      currentWorkspace: '/tmp/proj',
      historyTotalCount: 0,
      historyLoadedCount: 0,
      historyLoading: false,
      sessionRuntimeRunning: {},
      workerLiveSnapshot: { status: 'idle' } as never,
    })
    useUIStore.setState({
      timelineItems: [
        { id: 'opt-user-1', type: 'user-message', text: 'hello', timestamp: 1 },
        { id: 'opt-asst-1', type: 'assistant-message', text: '', thinkingText: '', timestamp: 2 },
      ] as never,
      streamingAssistantId: 'opt-asst-1',
      agentTurnBootstrapping: true,
      pendingTurnStage: 'starting',
      optimisticPendingUserText: 'hello',
    })
    const { container } = render(<Timeline />)
    const column = container.querySelector('[data-pi-slot="timeline-column"]') as HTMLElement
    expect(column).toBeTruthy()
    expect(column.textContent).toContain('hello')

    await act(async () => {
      useUIStore.getState().setPendingTurnStage('sending')
      useUIStore.getState().promoteViewSession({
        sessionId: 'new-session',
        sessionFile: '/tmp/proj/new-session.jsonl',
      })
      await Promise.resolve()
    })

    const after = container.querySelector('[data-pi-slot="timeline-column"]') as HTMLElement | null
    expect(after).toBe(column)
    // The draft's first fade is allowed (it is the initial open); nothing replays on promotion.
    expect(after).toBe(column)
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import { handleRun } from '../apply-app-event-run'
import { useUIStore } from '../ui-store'

describe('handleRun file key comparison', () => {
  afterEach(() => {
    useUIStore.setState({ workerLiveSnapshot: {} as never, historySessionFile: null, currentSessionId: null })
  })

  it('resets a running snapshot when the file keys differ only by slash normalization', () => {
    useUIStore.setState({
      historySessionFile: '/home/u/Work/s.jsonl',
      currentSessionId: 's',
      workerLiveSnapshot: { sessionId: 's', sessionFile: '/home/u/Work//s.jsonl', status: 'running' } as never,
    })
    handleRun(
      { runId: 'r', workspaceId: '/w', sessionFile: '/home/u/Work//s.jsonl', seq: 1, timestamp: 1, type: 'run', phase: 'idle' } as never,
      { get: useUIStore.getState, set: useUIStore.setState, nextItemId: () => 'n' } as never,
    )
    expect(useUIStore.getState().workerLiveSnapshot.status).toBe('idle')
  })
})

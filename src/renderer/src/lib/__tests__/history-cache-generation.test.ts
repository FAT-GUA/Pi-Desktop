import { afterEach, describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: ipc.invoke } }))
vi.mock('@renderer/stores/ui-store', () => ({
  useUIStore: { getState: () => ({ currentWorkspace: '/ws' }) },
}))

import { fetchSessionHistoryOlder, invalidateSessionHistoryCache } from '../session-history'
import { clearTimelineHistoryPageCache, fetchTimelineHistoryPage } from '../session-timeline-sync'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

describe('history cache generation guard', () => {
  afterEach(() => {
    ipc.invoke.mockReset()
    invalidateSessionHistoryCache('/ws/s.jsonl')
    clearTimelineHistoryPageCache()
  })

  it('does not let an in-flight older page refill the cache after invalidation', async () => {
    const d = deferred<{ items: unknown[]; sourceCount: number; totalCount: number }>()
    ipc.invoke.mockReturnValueOnce(d.promise)
    const first = fetchSessionHistoryOlder('/ws/s.jsonl', 80)
    invalidateSessionHistoryCache('/ws/s.jsonl')
    d.resolve({ items: [{ id: 'stale' }], sourceCount: 80, totalCount: 200 })
    expect((await first).items).toHaveLength(1)

    ipc.invoke.mockResolvedValueOnce({ items: [{ id: 'fresh' }], sourceCount: 80, totalCount: 200 })
    const second = await fetchSessionHistoryOlder('/ws/s.jsonl', 80)
    expect(ipc.invoke).toHaveBeenCalledTimes(2)
    expect((second.items[0] as { id: string }).id).toBe('fresh')
  })

  it('timeline page cache: same guard applies', async () => {
    const d = deferred<{ items: never[]; sourceCount: number; totalCount: number }>()
    ipc.invoke.mockReturnValueOnce(d.promise)
    const first = fetchTimelineHistoryPage('/ws/s.jsonl', 80)
    clearTimelineHistoryPageCache('/ws/s.jsonl')
    d.resolve({ items: [], sourceCount: 0, totalCount: 0 })
    await first
    ipc.invoke.mockResolvedValueOnce({ items: [{ id: 'x' }], sourceCount: 80, totalCount: 200 })
    await fetchTimelineHistoryPage('/ws/s.jsonl', 80)
    expect(ipc.invoke).toHaveBeenCalledTimes(2)
  })
})

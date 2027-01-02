import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from '@renderer/lib/ipc-client'
import {
  clearSessionHistoryCache,
  fetchSessionHistoryOlder,
  fetchSessionHistoryTail,
  prefetchSessionHistoryOlder,
} from '../session-history'

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn() },
}))

const page = (n: number) => ({ items: new Array(n).fill({ type: 'user-message' }), sourceCount: n, totalCount: 200 })

describe('session history cache', () => {
  beforeEach(() => {
    clearSessionHistoryCache()
    vi.mocked(ipcClient.invoke).mockReset()
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })
  afterEach(() => vi.useRealTimers())

  it('serves repeated older-page reads from cache and collapses concurrent identical requests', async () => {
    vi.mocked(ipcClient.invoke).mockResolvedValue(page(80))
    const a = fetchSessionHistoryOlder('/s/a.jsonl', 80)
    const b = fetchSessionHistoryOlder('/s/a.jsonl', 80)
    expect(await a).toEqual(await b)
    await fetchSessionHistoryOlder('/s/a.jsonl', 80)
    expect(ipcClient.invoke).toHaveBeenCalledTimes(1)
  })

  it('keys tail pages by leaf so a rewind never reuses the previous branch', async () => {
    vi.mocked(ipcClient.invoke).mockImplementation(async (_m, req) => ({ ...page(3), items: [{ type: 'user-message', id: (req as { leafId?: string }).leafId ?? 'tip' }] }))
    const tip = await fetchSessionHistoryTail('/s/a.jsonl', 80, { leafId: 'leaf-1' })
    const other = await fetchSessionHistoryTail('/s/a.jsonl', 80, { leafId: 'leaf-2' })
    expect(ipcClient.invoke).toHaveBeenCalledTimes(2)
    expect((tip.items[0] as { id: string }).id).toBe('leaf-1')
    expect((other.items[0] as { id: string }).id).toBe('leaf-2')
    await fetchSessionHistoryTail('/s/a.jsonl', 80, { leafId: 'leaf-1' })
    expect(ipcClient.invoke).toHaveBeenCalledTimes(2)
  })

  it('evicts expired pages instead of growing without bound', async () => {
    vi.mocked(ipcClient.invoke).mockResolvedValue(page(80))
    await fetchSessionHistoryOlder('/s/a.jsonl', 80)
    vi.setSystemTime(130_000)
    await fetchSessionHistoryOlder('/s/b.jsonl', 80)
    vi.mocked(ipcClient.invoke).mockClear()
    await fetchSessionHistoryOlder('/s/a.jsonl', 80)
    expect(ipcClient.invoke).toHaveBeenCalledTimes(1)
  })

  it('prefetch is a no-op while a page is cached or in flight', () => {
    vi.mocked(ipcClient.invoke).mockResolvedValue(page(80))
    prefetchSessionHistoryOlder('/s/a.jsonl', 80)
    prefetchSessionHistoryOlder('/s/a.jsonl', 80)
    expect(ipcClient.invoke).toHaveBeenCalledTimes(1)
  })
})

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invalidateSettingsPrefetchCache, ipcClient, prefetchSettingsData } from '../ipc-client'

const original = window.piDesktop
const skills = vi.fn()
const list = () => ipcClient.invoke('skills.list')
const fresh = { complete: true, skills: ['fresh'] }
const stale = { complete: true, skills: ['stale'] }

beforeEach(() => {
  skills.mockReset().mockResolvedValue(fresh)
  window.piDesktop = {
    ...original,
    invoke: async (channel: string) => channel === 'ipc:skills.list' ? skills() : {},
  } as NonNullable<typeof window.piDesktop>
})
afterEach(() => {
  window.piDesktop = original
  invalidateSettingsPrefetchCache()
  vi.useRealTimers()
})

it.each(['prefetch', 'ordinary'])('does not cache incomplete %s skills, but caches complete reads', async (source) => {
  skills.mockResolvedValueOnce({ complete: false, skills: [] })
  if (source === 'prefetch') await prefetchSettingsData()
  else await list()
  await expect(list()).resolves.toEqual(fresh)
  await expect(list()).resolves.toEqual(fresh)
  expect(skills).toHaveBeenCalledTimes(2)
})

it.each(['prefetch', 'ordinary'])('ignores an older %s result after a newer read completes', async (source) => {
  let finish!: (value: unknown) => void
  skills.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  const pending = source === 'prefetch' ? prefetchSettingsData() : list()
  await expect(list()).resolves.toEqual(fresh)
  finish(stale)
  await pending
  await expect(list()).resolves.toEqual(fresh)
  expect(skills).toHaveBeenCalledTimes(2)
})

it.each(['invalidate', 'workspace.open', 'workspace.switch', 'prefetch workspace', 'expiry'])(
  'allows a new prefetch after %s and prevents the old one from replacing it', async (change) => {
    vi.useFakeTimers()
    let finish!: (value: unknown) => void
    skills.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const pending = prefetchSettingsData('A')
    if (change === 'invalidate') invalidateSettingsPrefetchCache()
    if (change === 'expiry') vi.advanceTimersByTime(20_001)
    if (change.startsWith('workspace.')) await ipcClient.invoke(change, { workspaceId: 'B', path: 'B' })
    const newer = prefetchSettingsData(change === 'prefetch workspace' ? 'B' : 'A')
    finish(stale)
    await Promise.all([pending, newer])
    expect(skills).toHaveBeenCalledTimes(2)
    await expect(list()).resolves.toEqual(fresh)
    expect(skills).toHaveBeenCalledTimes(2)
  },
)

it('invalidates a completed skills cache on workspace.open', async () => {
  skills.mockResolvedValueOnce(stale)
  await prefetchSettingsData('A')
  await expect(list()).resolves.toEqual(stale)
  await ipcClient.invoke('workspace.open', { path: 'B' })
  await expect(list()).resolves.toEqual(fresh)
})

it('does not let a superseded prefetch clear the replacement in-flight read', async () => {
  let first!: (value: unknown) => void
  let second!: (value: unknown) => void
  skills.mockReturnValueOnce(new Promise((resolve) => { first = resolve }))
    .mockReturnValueOnce(new Promise((resolve) => { second = resolve }))
  const old = prefetchSettingsData('A')
  const current = prefetchSettingsData('B')
  first(stale)
  await old
  const repeated = prefetchSettingsData('B')
  second(fresh)
  await Promise.all([current, repeated])
  await expect(list()).resolves.toEqual(fresh)
  expect(skills).toHaveBeenCalledTimes(2)
})

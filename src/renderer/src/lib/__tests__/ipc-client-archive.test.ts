import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invalidateSettingsPrefetchCache, ipcClient, prefetchSettingsData } from '../ipc-client'

const invoke = vi.fn()
const original = window.piDesktop
beforeEach(() => {
  invalidateSettingsPrefetchCache()
  invoke.mockReset()
  window.piDesktop = { ...original, invoke } as NonNullable<typeof window.piDesktop>
})
afterEach(() => {
  window.piDesktop = original
  invalidateSettingsPrefetchCache()
})

it.each([
  ['session.archive', { ok: true }],
  ['session.restore', { ok: true, restored: true }],
  ['session.restoreBatch', { ok: true, changed: true }],
  ['session.archived.scan', { entries: [{}] }],
  ['session.archived.delete', { ok: true, deleted: ['a'] }],
] as const)('immediately refreshes archive and sidebar reads after %s', async (method, result) => {
  let revision = 0
  invoke.mockImplementation(async (channel: string) => channel === `ipc:${method}` ? result : { revision })
  const reads = () => Promise.all([
    ipcClient.invoke('session.archived.list', {}), ipcClient.invoke('session.archived.list', { query: 'a' }),
    ...['archivedSessions', 'archivedSessionMeta', 'recentProjects'].map((key) => ipcClient.invoke('settings.get', { key })),
  ])
  await reads()
  await ipcClient.invoke('settings.get', { key: 'language' })
  await ipcClient.invoke(method, {})
  revision++
  expect((await reads()).map((row) => row.revision)).toEqual([1, 1, 1, 1, 1])
  expect(await ipcClient.invoke('settings.get', { key: 'language' })).toEqual({ revision: 0 })
})

it('invalidates archive, pin and sidebar reads made during a policy scan only once the save finishes', async () => {
  const request = { key: 'sessionAutoArchivePolicy', value: { days: 14, includePinned: true } }
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  let revision = 0
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'ipc:settings.set') {
      await pending
      return request
    }
    return { revision }
  })
  const save = ipcClient.invoke('settings.set', request)
  const read = () => Promise.all([
    ipcClient.invoke('session.archived.list', {}), ipcClient.invoke('settings.get', {}),
    ...['archivedSessions', 'archivedSessionMeta', 'pinnedSessions', 'pinnedSessionMeta', 'recentProjects'].map((key) =>
      ipcClient.invoke('settings.get', { key })),
  ])
  await read()
  await ipcClient.invoke('settings.get', { key: 'language' })
  revision++
  finish()
  await save
  expect((await read()).map((row) => row.revision)).toEqual([1, 1, 1, 1, 1, 1, 1])
  expect(await ipcClient.invoke('settings.get', { key: 'language' })).toEqual({ revision: 0 })
})

it('does not repopulate archive data from an older prefetch or sidebar request', async () => {
  let finish!: (result: unknown) => void
  const old = new Promise((resolve) => { finish = resolve })
  invoke.mockImplementation(async (method: string) => method === 'ipc:session.archived.list' || method === 'ipc:settings.get' ? old : {})
  const background = prefetchSettingsData()
  const previous = ipcClient.invoke('settings.get', { key: 'recentProjects' })
  invoke.mockResolvedValueOnce({ ok: true, changed: true }).mockResolvedValue({ revision: 2 })
  await ipcClient.invoke('session.restoreBatch', { sessionFiles: ['a'] })
  const read = () => Promise.all([ipcClient.invoke('session.archived.list', {}), ipcClient.invoke('settings.get', { key: 'recentProjects' })])
  await read()
  finish({ revision: 1 })
  await Promise.all([background, previous])
  expect(await read()).toEqual([{ revision: 2 }, { revision: 2 }])
})

it('replaces the archived list snapshot on manual refresh without invalidating unrelated settings', async () => {
  invoke.mockResolvedValueOnce({ entries: ['old'] }).mockResolvedValueOnce({ language: 'en' })
    .mockResolvedValueOnce({ entries: ['fresh'] })
  await ipcClient.invoke('session.archived.list', {})
  await ipcClient.invoke('settings.get', { key: 'language' })
  expect(await ipcClient.invoke('session.archived.list', { refresh: true })).toEqual({ entries: ['fresh'] })
  expect(await ipcClient.invoke('session.archived.list', {})).toEqual({ entries: ['fresh'] })
  expect(await ipcClient.invoke('settings.get', { key: 'language' })).toEqual({ language: 'en' })
  expect(invoke.mock.calls).toHaveLength(3)
  expect(invoke.mock.calls[2]).toEqual(['ipc:session.archived.list', {}])
})

it('bypasses cached projects on consecutive explicit refreshes and replaces the previous snapshot', async () => {
  invoke.mockResolvedValueOnce('old').mockResolvedValueOnce('first').mockResolvedValueOnce('second')
  const recent = { key: 'recentProjects' }
  await ipcClient.invoke('settings.get', recent)
  expect(await ipcClient.invoke('settings.get', { ...recent, refresh: true })).toBe('first')
  expect(await ipcClient.invoke('settings.get', { ...recent, refresh: true })).toBe('second')
  expect(await ipcClient.invoke('settings.get', recent)).toBe('second')
})

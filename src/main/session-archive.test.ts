import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { restoreSessionsBatch, scanAutoArchive } from './session-archive'

const mocks = vi.hoisted(() => ({
  config: new Map<string, unknown>(),
  set: vi.fn((key: string, value: unknown) => mocks.config.set(key, value)),
  agentDir: '',
  listSessions: vi.fn(),
  invalidateListSessions: vi.fn(async () => {}),
  visible: null as string | null,
  runtime: [] as Array<{ sessionFile: string; running: boolean }>,
}))
vi.mock('./agent-dir', () => ({ resolveActiveAgentDir: () => mocks.agentDir }))
vi.mock('./config-store', () => ({ configStore: { get: (key: string) => mocks.config.get(key), set: mocks.set } }))
vi.mock('./session-display-names', () => ({ resolveSessionListTitle: () => 'Title' }))
vi.mock('./sandbox-workspaces', () => ({ isSandboxWorkspacePath: () => false }))
vi.mock('./session-preview-process', () => ({ sessionPreviewProcess: mocks }))
vi.mock('./completion-notification-events', () => ({ currentVisibleSessionFile: () => mocks.visible }))
vi.mock('./worker-manager', () => ({ workerManager: { listSessionRuntime: () => mocks.runtime } }))

const now = Date.UTC(2026, 4, 1)
const day = 86_400_000
beforeEach(() => {
  mocks.agentDir = mkdtempSync(join(tmpdir(), 'pi-archive-'))
  mocks.config.clear()
  mocks.visible = null
  mocks.runtime = []
  vi.clearAllMocks()
  vi.spyOn(Date, 'now').mockReturnValue(now)
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(mocks.agentDir, { recursive: true, force: true })
})

describe('restoreSessionsBatch', () => {
  it('restores each legacy path once in request order and ignores unarchived files', () => {
    const windows = 'c:\\Sessions\\A.jsonl'
    const unc = '\\\\server\\share\\b.jsonl'
    mocks.config.set('archivedSessions', [windows, unc, '/data/A.jsonl'])
    expect(restoreSessionsBatch(['//server/share/b.jsonl', '/data/a.jsonl', 'C:/Sessions//A.jsonl', windows]))
      .toEqual({ changed: true, restored: [unc, windows] })
    expect(mocks.config.get('archivedSessions')).toEqual(['/data/A.jsonl'])
    expect(mocks.config.get('sessionArchiveRestoredAt')).toEqual({
      '//server/share/b.jsonl': now, 'C:/Sessions/A.jsonl': now,
    })
    expect(mocks.set.mock.calls.map(([key]) => key)).toEqual(['archivedSessions', 'sessionArchiveRestoredAt'])
    mocks.set.mockClear()
    expect(restoreSessionsBatch([windows, '/data/a.jsonl'])).toEqual({ changed: false, restored: [] })
    expect(mocks.set).not.toHaveBeenCalled()
  })

  it('preserves metadata-only archive records and restores their projects', () => {
    const file = join(mocks.agentDir, 'a.jsonl')
    mocks.config.set('archivedSessionMeta', { [file]: { sessionFile: file, workspacePath: mocks.agentDir } })
    mocks.config.set('hiddenWorktrees', [mocks.agentDir])
    expect(restoreSessionsBatch([file])).toEqual({ changed: true, restored: [file] })
    expect(mocks.config.get('archivedSessionMeta')).toEqual({})
    expect(mocks.config.get('recentProjects')).toEqual([mocks.agentDir])
    expect(mocks.config.get('hiddenWorktrees')).toEqual([])
  })

  it('only grants the restored session a full seven-day grace period', async () => {
    const a = join(mocks.agentDir, 'a.jsonl')
    const b = join(mocks.agentDir, 'b.jsonl')
    mocks.config.set('archivedSessions', [a])
    mocks.config.set('sessionAutoArchiveDays', 7)
    mocks.config.set('recentProjects', [mocks.agentDir])
    mocks.listSessions.mockResolvedValue([a, b].map((path) => ({
      id: path, path, modified: new Date(now - 30 * day), messageCount: 1,
    })))
    expect(restoreSessionsBatch([a, b])).toEqual({ changed: true, restored: [a] })
    expect(mocks.config.get('sessionArchiveRestoredAt')).toEqual({ [a]: now })
    vi.mocked(Date.now).mockReturnValue(now + 7 * day - 1)
    await scanAutoArchive()
    expect(mocks.config.get('archivedSessions')).toEqual([b])
    vi.mocked(Date.now).mockReturnValue(now + 7 * day + 1)
    await scanAutoArchive()
    expect(mocks.config.get('archivedSessions')).toEqual([b, a])
  })
})

it('scanAutoArchive protects pinned rows by default and rechecks pins after awaiting lists', async () => {
  mocks.config.set('sessionAutoArchiveDays', 7)
  mocks.config.set('sessionAutoArchivePinned', false)
  mocks.config.set('recentProjects', [mocks.agentDir])
  const files = ['active', 'running', 'pinned', 'restored', 'recent'].map((name) => join(mocks.agentDir, name))
  mocks.listSessions.mockImplementation(async () => {
    mocks.config.set('pinnedSessions', [files[2]])
    mocks.config.set('sessionArchiveRestoredAt', { [files[3]]: now })
    return files.map((path) => ({
      path, id: path, messageCount: 1,
      modified: new Date(path === files[4] && mocks.invalidateListSessions.mock.calls.length ? now : now - 20 * day),
    }))
  })
  expect(await scanAutoArchive({ activeSessionFile: files[0], runningSessionFiles: [files[1]] })).toEqual([])
  expect(mocks.invalidateListSessions).toHaveBeenCalledOnce()
  expect(mocks.set).not.toHaveBeenCalled()
})

it('includes pinned rows when sessionAutoArchivePinned is enabled', async () => {
  mocks.config.set('sessionAutoArchiveDays', 7)
  mocks.config.set('sessionAutoArchivePinned', true)
  mocks.config.set('recentProjects', [mocks.agentDir])
  const file = join(mocks.agentDir, 'pinned.jsonl')
  mocks.config.set('pinnedSessions', [file])
  mocks.listSessions.mockResolvedValue([{
    path: file, id: 'pinned', messageCount: 1, modified: new Date(now - 20 * day),
  }])

  await scanAutoArchive()

  expect(mocks.config.get('archivedSessions')).toEqual([file])
  expect(mocks.config.get('pinnedSessions')).toEqual([])
})

it('does not archive a session pinned while its session list is loading', async () => {
  mocks.config.set('sessionAutoArchiveDays', 7)
  mocks.config.set('sessionAutoArchivePinned', false)
  mocks.config.set('recentProjects', [mocks.agentDir])
  const file = join(mocks.agentDir, 'newly-pinned.jsonl')
  mocks.listSessions.mockImplementation(async () => {
    mocks.config.set('pinnedSessions', [file])
    return [{ path: file, id: 'pinned', messageCount: 1, modified: new Date(now - 20 * day) }]
  })

  await scanAutoArchive()

  expect(mocks.config.get('archivedSessions')).toBeUndefined()
})

it('rechecks the current visible and running sessions when enumeration finishes', async () => {
  const files = ['visible', 'running', 'idle'].map((name) => join(mocks.agentDir, `${name}.jsonl`))
  mocks.config.set('sessionAutoArchiveDays', 7)
  mocks.config.set('recentProjects', [mocks.agentDir])
  mocks.listSessions.mockImplementation(async () => {
    mocks.visible = files[0]
    mocks.runtime = [{ sessionFile: files[1], running: true }, { sessionFile: files[2], running: false }]
    return files.map((path) => ({ path, id: path, messageCount: 1, modified: now - 20 * day }))
  })
  await scanAutoArchive()
  expect(mocks.config.get('archivedSessions')).toEqual([files[2]])
})

it.each([0, 30])('does not apply the old seven-day cutoff when the setting changes to %i mid-scan', async (days) => {
  mocks.config.set('sessionAutoArchiveDays', 7)
  mocks.config.set('recentProjects', [mocks.agentDir])
  mocks.listSessions.mockImplementation(async () => {
    mocks.config.set('sessionAutoArchiveDays', days)
    return [{ path: join(mocks.agentDir, 'old.jsonl'), id: 'old', messageCount: 1, modified: now - 20 * day }]
  })
  expect(await scanAutoArchive()).toEqual([])
  expect(mocks.set).not.toHaveBeenCalled()
})

it('coalesces an in-flight settings trigger and re-enumerates using the new threshold', async () => {
  const file = join(mocks.agentDir, 'old.jsonl')
  mocks.config.set('sessionAutoArchiveDays', 30)
  mocks.config.set('recentProjects', [mocks.agentDir])
  let nextScan: ReturnType<typeof scanAutoArchive> | undefined
  mocks.listSessions.mockImplementation(async () => {
    if (!nextScan) {
      mocks.config.set('sessionAutoArchiveDays', 7)
      nextScan = scanAutoArchive({ refresh: true })
    }
    return [{ path: file, id: 'old', messageCount: 1, modified: now - 20 * day }]
  })
  const entries = await scanAutoArchive()
  expect(await nextScan).toEqual(entries)
  expect(mocks.listSessions).toHaveBeenCalledTimes(2)
  expect(mocks.config.get('archivedSessions')).toEqual([file])
})

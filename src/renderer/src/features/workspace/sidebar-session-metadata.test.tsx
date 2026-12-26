import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import { loadArchivedState, refreshAfterArchivePolicySave } from '@renderer/lib/session-archive'
import { prepareDrawerSession, publishSessionRename } from './sidebar-session-metadata'
import { ProjectSidebar } from './project-sidebar'
import { SidebarActiveSessionsDrawer } from './sidebar-active-sessions-drawer'
import { SidebarPinnedSessionsDrawer } from './sidebar-pinned-sessions-drawer'

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue({}))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke } }))
vi.mock('@renderer/lib/activate-workspace', () => ({ activateWorkspace: vi.fn(), switchSessionInPlace: vi.fn() }))
vi.mock('@renderer/features/timeline/tool-card-registry', () => ({ useToolCardCatalogReady: () => true }))

const file = '/sessions/a.jsonl'
const other = '/sessions/b.jsonl'
const workspaceId = '/12345678'
const item = { sessionFile: file, sessionId: '12345678-aaaa-4000-8000-bbbbbbbbbbbb', workspaceId, title: 'deadbeef', updatedAt: 1, modelId: '' }
const project = <ProjectSidebar onOpenProject={() => {}} openProjectLabel="Open folder" />
const requests = (name: string) => invoke.mock.calls.filter(([method]) => method === name).length

beforeEach(() => {
  invoke.mockReset().mockResolvedValue({})
  useUIStore.setState({ currentWorkspace: null, sessions: [], sessionsWorkspace: null, recentProjects: [],
    pinnedSessions: [], pinnedSessionMeta: {}, archivedSessions: [], archivedSessionMeta: {},
    sessionAttention: {}, sessionLastActiveAt: {}, sidebarCollapsed: false,
    sidebarActiveSessionsDrawer: true, sidebarActiveSessionsOpen: true,
  })
})

it('shares a pending pin repair with the project sidebar and persists the prepared title once', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  invoke.mockImplementation(async (method) => {
    if (method === 'session.prepare') { await gate; return item }
    return {}
  })
  useUIStore.setState({ pinnedSessions: [file], pinnedSessionMeta: { [file]: {
    sessionFile: file, sessionId: item.sessionId, workspacePath: workspaceId, title: '12345678', kind: 'project', pinnedAt: 1,
  } } })
  render(<><SidebarPinnedSessionsDrawer />{project}</>)
  expect(screen.queryByTitle('12345678 · 12345678')).toBeNull()
  await act(async () => finish())
  expect(requests('session.prepare')).toBe(1)
  expect(requests('settings.set')).toBe(2)
  expect(screen.getByText('deadbeef')).toBeInTheDocument()
  expect(useUIStore.getState().pinnedSessionMeta[file].title).toBe('deadbeef')
})

it('coalesces active reads across attention changes without relisting a titled prepare', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  invoke.mockImplementation(async (method) => {
    if (method === 'session.prepare') { await gate; return { ...item, title: 'Prepared' } }
    if (method === 'session.list') return { sessions: [] }
    return {}
  })
  useUIStore.setState({ sessionAttention: { [file]: 'working' } })
  render(<SidebarActiveSessionsDrawer />)
  act(() => useUIStore.setState({ sessionAttention: { [file]: 'done' } }))
  await act(async () => finish())
  expect([requests('session.prepare'), requests('session.list')]).toEqual([1, 0])
  expect(screen.getByText('Prepared')).toBeInTheDocument()
  fireEvent(window, new CustomEvent('pi-desktop:workspace-sessions', { detail: { workspaceId, sessions: [item] } }))
  expect(screen.getByText('deadbeef')).toBeInTheDocument()
})

it('preserves a live hex title, numeric source and first message but not a numeric ID prefix', () => {
  useUIStore.setState({ sessions: [item, { ...item, sessionFile: other, title: '12345678', firstMessage: 'cafebabe' }],
    sessionAttention: { [file]: 'working', [other]: 'done' } })
  render(<SidebarActiveSessionsDrawer />)
  expect(screen.getByTitle('deadbeef · 12345678')).toBeInTheDocument()
  expect(screen.getByTitle('cafebabe · 12345678')).toBeInTheDocument()
  expect(item.title).toBe('deadbeef')
})

it.each([true, false])('searches restored rows in just the affected partially archived project (expanded: %s)', async (expanded) => {
  let restored = false
  const archived = { sessionFile: other, workspacePath: workspaceId, kind: 'project' }
  invoke.mockImplementation(async (method, req) => {
    if (method === 'settings.get') return { settings: {
      recentProjects: ['/current', workspaceId, '/unaffected'], archivedSessions: restored ? [] : [other],
      archivedSessionMeta: restored ? {} : { [other]: archived },
    } }
    if (method === 'session.list') return { sessions: req.workspaceId === workspaceId
      ? [{ ...item, title: 'Existing' }, ...(restored ? [{ ...item, sessionId: 'other', sessionFile: other, title: 'Restored' }] : [])]
      : [{ ...item, sessionFile: req.workspaceId + '/row.jsonl', workspaceId: req.workspaceId, title: req.workspaceId }] }
    return {}
  })
  useUIStore.setState({ currentWorkspace: '/current' })
  const { container } = render(project)
  await screen.findByText('/current', { selector: '.sidebar-session-row *' })
  const toggle = () => fireEvent.click(container.querySelector(`[data-workspace="${workspaceId}"] .sidebar-project-hit`)!)
  toggle()
  await screen.findByText('Existing')
  if (!expanded) toggle()
  fireEvent.click(screen.getByRole('button', { name: 'Search projects' }))
  const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
  search('unaffected')
  await screen.findByText('/unaffected', { selector: '.sidebar-session-row *' })
  search('')
  restored = true
  invoke.mockClear()
  await act(async () => {
    await loadArchivedState()
    window.dispatchEvent(new Event('pi-desktop:sidebar-reload'))
  })
  const reads = () => invoke.mock.calls.filter(([method]) => method === 'session.list').map(([, req]) => req.workspaceId)
  if (!expanded) expect(reads()).toEqual(['/current'])
  search('Restored')
  await act(async () => {})
  expect(reads().sort()).toEqual([workspaceId, '/current'])
  expect(screen.getByText('Restored')).toBeInTheDocument()
})

it('shares only normalized concurrent reads and retries a failed file without touching its sibling', async () => {
  const a = 'C:/sessions/a.jsonl'
  const b = 'C:/sessions/b.jsonl'
  let failing = true
  invoke.mockImplementation(async (method, req) => {
    if (method !== 'session.prepare') return {}
    if (req.sessionFile === b) return { ...item, sessionFile: b, title: '98765432' }
    if (failing) throw new Error('retry')
    return { ...item, sessionFile: a }
  })
  useUIStore.setState({ pinnedSessions: ['c:\\sessions\\a.jsonl'], sessionAttention: { [a]: 'working', [b]: 'done' } })
  render(<><SidebarPinnedSessionsDrawer /><SidebarActiveSessionsDrawer /></>)
  await screen.findByText('98765432')
  expect(requests('session.prepare')).toBe(2)
  failing = false
  act(() => useUIStore.setState({ sidebarCollapsed: true }))
  act(() => useUIStore.setState({ sidebarCollapsed: false }))
  await screen.findAllByText('deadbeef')
  expect(screen.getAllByText('deadbeef')).toHaveLength(2)
  expect(requests('session.prepare')).toBe(3)
  expect(requests('session.list')).toBe(0)
})

it('does not publish drawer fallback reads into the current project, even on unmount', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  invoke.mockImplementation(async (method) => {
    if (method === 'session.prepare') return { ...item, title: '' }
    if (method === 'session.list') { await gate; return { sessions: [item] } }
    return {}
  })
  useUIStore.setState({ currentWorkspace: workspaceId, sessionAttention: { [file]: 'working' } })
  const view = render(<SidebarActiveSessionsDrawer />)
  await act(async () => {})
  expect(requests('session.list')).toBe(1)
  view.unmount()
  await act(async () => finish())
  expect(useUIStore.getState().sessions).toEqual([])
})

it('uses a display name matching an ID prefix as content, not a synthesized list fallback', async () => {
  invoke.mockImplementation(async () => ({ settings: { sessionDisplayNames: { [file]: 'deadbeef' } } }))
  const live = Object.freeze({ ...item, sessionId: 'deadbeef-0000-4000-8000-123456789abc' })
  useUIStore.setState({ sessions: [live], sessionAttention: { [file]: 'working' } })
  render(<SidebarActiveSessionsDrawer />)
  expect(screen.queryByText('deadbeef')).toBeNull()
  expect(await screen.findByTitle('deadbeef · 12345678')).toBeInTheDocument()
})

it('prefers newer workspace rows over a late prepare in both drawers', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  invoke.mockImplementation(async (method) => {
    if (method === 'session.prepare') { await gate; return { ...item, title: 'stale' } }
    return {}
  })
  useUIStore.setState({ pinnedSessions: [file], sessionAttention: { [file]: 'working' } })
  render(<><SidebarPinnedSessionsDrawer /><SidebarActiveSessionsDrawer /></>)
  fireEvent(window, new CustomEvent('pi-desktop:workspace-sessions', { detail: { workspaceId, sessions: [item] } }))
  await act(async () => finish())
  expect(requests('session.prepare')).toBe(1)
  expect(screen.getAllByText('deadbeef')).toHaveLength(2)
  expect(useUIStore.getState().pinnedSessionMeta[file].title).toBe('deadbeef')
})

it('updates a remote row in both drawers when renamed without reloading the workspace', async () => {
  invoke.mockImplementation(async (method) => method === 'session.prepare' ? item : { ok: true })
  useUIStore.setState({ pinnedSessions: [file], sessionAttention: { [file]: 'working' } })
  render(<><SidebarPinnedSessionsDrawer />{project}<SidebarActiveSessionsDrawer /></>)
  await screen.findAllByText('deadbeef')
  fireEvent.contextMenu(screen.getAllByText('deadbeef')[0])
  fireEvent.click(screen.getByText('Rename'))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New title' } })
  fireEvent.click(screen.getByText('OK'))
  await act(async () => {})
  expect(requests('session.rename')).toBe(1)
  expect(screen.getAllByText('New title')).toHaveLength(2)
  expect(requests('session.list')).toBe(0)
})

it('keeps a verified numeric pin even when the filename matches, without a second lookup', async () => {
  const numeric = '/sessions/20260301.jsonl'
  invoke.mockImplementation(async (method) => method === 'session.prepare'
    ? { ...item, sessionFile: numeric, title: '20260301' } : {})
  useUIStore.setState({ pinnedSessions: [numeric] })
  render(<SidebarPinnedSessionsDrawer />)
  await act(async () => {})
  expect(requests('session.prepare')).toBe(1)
  expect(screen.getByText('20260301')).toBeInTheDocument()
})

it('does not force a second list for an empty result when attention changes', async () => {
  invoke.mockImplementation(async (method) => method === 'session.prepare' ? { ...item, title: '' } : { sessions: [] })
  useUIStore.setState({ sessionAttention: { [file]: 'working' } })
  render(<SidebarActiveSessionsDrawer />)
  await act(async () => {})
  act(() => useUIStore.setState({ sessionAttention: { [file]: 'done' } }))
  await act(async () => {})
  expect(requests('session.list')).toBe(1)
})

it('does not rehydrate an archived pin from slow startup settings', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  const pin = { ...item, workspacePath: workspaceId, kind: 'project' as const, pinnedAt: 1 }
  invoke.mockImplementation(async (method, req) => {
    if (method === 'settings.get' && req.key.startsWith('pinned')) {
      await gate
      return { settings: { pinnedSessions: [file, other], pinnedSessionMeta: { [file]: pin } } }
    }
    return {}
  })
  render(project)
  act(() => useUIStore.getState().archiveSessionLocal(file, { ...pin, archivedAt: 2 }))
  await act(async () => finish())
  expect(useUIStore.getState().pinnedSessions).toEqual([other])
  expect(useUIStore.getState().pinnedSessionMeta[file]).toBeUndefined()
})

it('does not reuse or publish a pre-save list after an explicit archive policy save', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  invoke.mockImplementation(async (method) => {
    if (method === 'session.list') {
      if (requests(method) > 1) return { sessions: [item] }
      await gate
      return { sessions: [{ ...item, title: 'Before save' }] }
    }
    return {}
  })
  useUIStore.setState({ currentWorkspace: workspaceId })
  render(project)
  await waitFor(() => expect(requests('session.list')).toBe(1))
  await act(async () => refreshAfterArchivePolicySave())
  await act(async () => finish())
  expect(requests('session.list')).toBe(2)
  expect(invoke).toHaveBeenCalledWith('settings.get', { key: 'recentProjects', refresh: true })
  expect(useUIStore.getState().sessions).toEqual([item])
})

it.each(['12345678', item.sessionId, 'aaaaaaaa-aaaa-4000-8000-123456789abc', 'a', 'a.jsonl'])('rejects title fallback %s in both list and prepare', async (title) => {
  const row = { ...item, workspaceId: '/test-project', title, firstMessage: 'Real prompt' }
  invoke.mockImplementation(async (method) => method === 'session.prepare' ? { ...item, workspaceId: '/test-project', title } : { sessions: [row] })
  useUIStore.setState({ pinnedSessions: [file], sessionAttention: { [file]: 'working' } })
  render(<><SidebarPinnedSessionsDrawer /><SidebarActiveSessionsDrawer /></>)
  await act(async () => {})
  expect(requests('session.prepare')).toBe(1)
  expect(useUIStore.getState().pinnedSessionMeta[file]?.title).not.toBe(title)
  expect(screen.queryByText(title)).toBeNull()
  act(() => useUIStore.setState({ sessions: [row] }))
  expect(screen.getAllByText('Real prompt')).toHaveLength(2)
})

it('keeps an existing name while completing missing pin metadata, not an old prepare preview', async () => {
  invoke.mockImplementation(async (method) => method === 'session.prepare' ? { ...item, title: 'Old preview' } : {})
  useUIStore.setState({ pinnedSessions: [file], pinnedSessionMeta: { [file]: {
    sessionFile: file, sessionId: item.sessionId, workspacePath: '', title: '98765432', kind: 'project', pinnedAt: 1,
  } } })
  render(<SidebarPinnedSessionsDrawer />)
  await act(async () => {})
  expect(useUIStore.getState().pinnedSessionMeta[file]).toMatchObject({ workspacePath: workspaceId, title: '98765432' })
})

it('ignores a different file returned for an ordinary pin', async () => {
  invoke.mockImplementation(async (method) => method === 'session.prepare' ? { ...item, sessionFile: other } : {})
  useUIStore.setState({ pinnedSessions: [file] })
  render(<SidebarPinnedSessionsDrawer />)
  await act(async () => {})
  expect(requests('settings.set')).toBe(0)
})

it('keeps a rename made before the prepare resolves and never reuses a settled request', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  invoke.mockImplementation(async (method) => {
    if (method !== 'session.prepare') return {}
    await gate
    return item
  })
  useUIStore.setState({ pinnedSessions: [file], sessionAttention: { [file]: 'working' } })
  render(<><SidebarPinnedSessionsDrawer /><SidebarActiveSessionsDrawer /></>)
  act(() => publishSessionRename({ sessionFile: file, title: 'Saved title', workspacePath: workspaceId }))
  await act(async () => finish())
  expect(requests('session.prepare')).toBe(1)
  expect(screen.getAllByText('Saved title')).toHaveLength(2)
  expect(useUIStore.getState().pinnedSessionMeta[file].title).toBe('Saved title')
  await prepareDrawerSession(file)
  expect(requests('session.prepare')).toBe(2)
  expect(invoke).toHaveBeenCalledWith('session.prepare', { sessionFile: file, bind: false })
})

it('shares only a non-binding drawer request, never a binding prepare for the same file', async () => {
  invoke.mockImplementation(async (_method, req) => ({ ...item, bound: req.bind !== false }))
  const first = prepareDrawerSession(file)
  const binding = invoke('session.prepare', { sessionFile: file })
  expect(prepareDrawerSession(file)).toBe(first)
  expect(await binding).toMatchObject({ bound: true })
  expect(await first).toMatchObject({ bound: false })
  expect(requests('session.prepare')).toBe(2)
})

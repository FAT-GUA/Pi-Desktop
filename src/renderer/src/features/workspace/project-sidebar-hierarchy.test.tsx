import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { useUIStore } from '@renderer/stores/ui-store'
import { __resetRefreshWorkspaceSessionListsForTests } from '@renderer/lib/refresh-workspace-session-lists'
import { ProjectSidebar } from './project-sidebar'
import type { GitWorktreeList } from '@shared/git-worktree'

/** Collapsed subagent children stay mounted for the height transition but are hidden from AT and focus. */
function expectCollapsedChild(text: string): void {
  const element = screen.queryByText(text)
  if (element) expect(element.closest('[aria-hidden="true"][inert]')).not.toBeNull()
}

function finishGridTransition(grid: Element) {
  fireEvent(grid, Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'grid-template-rows' }))
}

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), activate: vi.fn() }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke } }))
vi.mock('@renderer/lib/activate-workspace', () => ({ activateWorkspace: mocks.activate, switchSessionInPlace: vi.fn(), previewSessionInPlace: vi.fn() }))
vi.mock('@renderer/features/timeline/tool-card-registry', () => ({ useToolCardCatalogReady: () => true }))

const repo: GitWorktreeList = { ok: true, repositoryPath: '/repo', trees: [
  { path: '/repo', branch: 'main', isMain: true, detached: false },
  { path: '/copies/feature', branch: 'feature/sidebar', isMain: false, detached: false },
] }
let failSessions = false
let sessionCount = 1
let sandboxCount = 0

beforeEach(() => {
  __resetRefreshWorkspaceSessionListsForTests()
  mocks.invoke.mockReset()
  mocks.activate.mockReset()
  failSessions = false
  sessionCount = 1
  sandboxCount = 0
  localStorage.removeItem('pi-desktop:sidebar-temp-chats-open')
  localStorage.removeItem('pi-desktop:sidebar-projects-open')
  useUIStore.setState({ currentWorkspace: '/copies/feature', recentProjects: [], projectDisplayNames: {}, sessions: [], sessionsWorkspace: null,
    currentSessionId: null, historySessionFile: null, timelineItems: [], subagentSessionGroup: null,
    sessionAttention: {}, sidebarCollapsed: false, ephemeralSandboxDraft: false,
  })
  mocks.invoke.mockImplementation(async (method: string, req?: { workspaceId?: string; key?: string }) => {
    if (method === 'settings.get') return { settings: { recentProjects: ['/repo', '/copies/feature', '/notes'], recentProjectsFixedOrder: true } }
    if (method === 'desktop.gitWorktrees') return req?.workspaceId === '/notes' ? { ok: true, trees: [], repositoryPath: null } : repo
    if (method === 'workspace.sandbox.list') return { sandboxes: Array.from({ length: sandboxCount }, (_, index) => ({
      id: `standalone-${index}`, path: `/sandbox/${index}`, label: `Standalone ${index}`, createdAt: index, kind: 'sandbox',
    })) }
    if (method === 'session.list') {
      if (failSessions) throw new Error('preview unavailable')
      const path = req?.workspaceId || ''
      return { sessions: Array.from({ length: sessionCount }, (_, index) => ({
        sessionId: `${path}-${index}`, sessionFile: `${path}/session-${index}.jsonl`, workspaceId: path,
        title: index === 0 ? `${path} question` : `Conversation ${index}`,
        firstMessage: 'lookup this prompt', updatedAt: sessionCount - index, modelId: '',
      })) }
    }
    return { ok: true }
  })
})

function sidebar() {
  return render(<ProjectSidebar onOpenProject={() => {}} openProjectLabel="Open folder" />)
}

function expectOverlayPanel(panel: HTMLElement) {
  const host = panel.parentElement!
  expect(host).toHaveClass('overlay-scroll-host', 'min-h-0')
  expect(host).not.toHaveClass('overflow-y-auto')
  expect(panel).toHaveClass('overlay-scroll-pane', 'overflow-y-auto', 'overscroll-contain', 'px-3')
  expect(panel).not.toHaveClass('scrollbar-overlay')
  const rail = host.querySelector<HTMLElement>(':scope > .overlay-scrollbar-rail')!
  const thumb = rail.querySelector<HTMLElement>(':scope > .overlay-scrollbar-rail__thumb')!
  Object.defineProperties(panel, { clientHeight: { value: 100 }, scrollHeight: { value: 400 } })
  fireEvent.mouseEnter(host)
  expect(thumb).toHaveClass('opacity-0')
  fireEvent.mouseEnter(rail)
  expect(thumb).toHaveClass('opacity-100')
  expect(thumb.style.height).toBe('25%')
  fireEvent.mouseLeave(rail)
  return thumb
}

describe('repository / checkout / session sidebar', () => {
  it('keeps project and conversation titles as siblings above their independent content panels', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    const sectionTitles = [...container.querySelectorAll('.sidebar-project-section > .sidebar-section-head .sidebar-section-title, .sidebar-conversation-section > .sidebar-section-head .sidebar-section-title')]
    expect(sectionTitles.map((title) => title.textContent)).toEqual(['Conversations', 'Projects'])
    fireEvent.click(screen.getByRole('button', { name: 'Conversations' }))
    expect(sectionTitles[1].closest('.sidebar-project-section')?.querySelector('.sidebar-project-panel')).toBeTruthy()
    expect(sectionTitles[0].closest('.sidebar-conversation-section')?.querySelector('.sidebar-conversation-panel')).toBeTruthy()
    expect(container.querySelector('.sidebar-scroll-host > .sidebar-conversation-section + .sidebar-project-section')).toBeTruthy()
  })

  it('remembers the two section toggles independently and returns space when either is folded', async () => {
    const { container, unmount } = sidebar()
    await screen.findByText('/copies/feature question')
    const projects = screen.getByRole('button', { name: 'Projects' })
    const conversations = screen.getByRole('button', { name: 'Conversations' })
    expect(projects).toHaveAttribute('aria-expanded', 'true')
    expect(conversations).toHaveAttribute('aria-expanded', 'false')
    for (const toggle of [projects, conversations]) {
      const chevron = toggle.querySelector('.sidebar-section-title + .chevron-expand')
      expect(chevron).toHaveAttribute('aria-hidden', 'true')
      expect(chevron).toHaveAttribute('data-open', toggle.getAttribute('aria-expanded'))
    }
    fireEvent.click(conversations)
    const grid = container.querySelector('.sidebar-project-section > .sidebar-collapse')!
    fireEvent.click(projects)
    expect(projects).toHaveAttribute('aria-expanded', 'false')
    expect(projects.querySelector('.chevron-expand')).toHaveAttribute('data-open', 'false')
    expect(grid).toHaveAttribute('inert')
    expect(grid).toHaveAttribute('aria-hidden', 'true')
    expect(grid).toHaveClass('flex-1')
    expect(projects.closest('.sidebar-project-section')).toHaveClass('flex-1')
    expect(conversations.closest('.sidebar-conversation-section')).toHaveClass('max-h-[50%]')
    finishGridTransition(grid.querySelector('.sidebar-collapse')!)
    expect(grid).toHaveClass('flex-1')
    expect(screen.getByText('/copies/feature question')).toBeInTheDocument()
    finishGridTransition(grid)
    expect(screen.queryByText('/copies/feature question')).toBeNull()
    expect(grid).not.toHaveClass('flex-1')
    expect(projects.closest('.sidebar-project-section')).not.toHaveClass('flex-1')
    expect(conversations.closest('.sidebar-conversation-section')).not.toHaveClass('max-h-[50%]')
    unmount()
    sidebar()
    const restored = screen.getByRole('button', { name: 'Projects' })
    expect(restored).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Conversations' })).toHaveAttribute('aria-expanded', 'true')
    const search = screen.getByRole('button', { name: 'Search projects' })
    fireEvent.click(search)
    expect(restored).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(search)
    expect(restored).toHaveAttribute('aria-expanded', 'false')
    expect(localStorage.getItem('pi-desktop:sidebar-projects-open')).toBe('0')
    fireEvent.click(restored)
    await screen.findByText('/copies/feature question')
    expect(localStorage.getItem('pi-desktop:sidebar-projects-open')).toBe('1')
  })

  it('holds the project space through search exit, rapid reopening and a missing transitionend', async () => {
    localStorage.setItem('pi-desktop:sidebar-projects-open', '0')
    const { container } = sidebar()
    const search = screen.getByRole('button', { name: 'Search projects' })
    const grid = container.querySelector('.sidebar-project-section > .sidebar-collapse')!
    const conversations = container.querySelector('.sidebar-conversation-section')!
    expect(grid).not.toHaveClass('flex-1')
    fireEvent.click(search)
    const row = await screen.findByText('/copies/feature question')
    vi.useFakeTimers()
    try {
      fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' })
      expect(grid).toHaveAttribute('inert')
      expect(grid).toHaveClass('flex-1')
      expect(conversations).toHaveClass('max-h-[50%]')
      fireEvent.click(search)
      act(() => vi.advanceTimersByTime(500))
      expect(screen.getByText('/copies/feature question')).toBe(row)
      expect(grid).not.toHaveAttribute('inert')
      fireEvent.click(search)
      expect(grid).toHaveClass('flex-1')
      act(() => vi.advanceTimersByTime(500))
      expect(row).not.toBeInTheDocument()
      expect(grid).not.toHaveClass('flex-1')
      expect(conversations).not.toHaveClass('max-h-[50%]')
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases project space immediately with reduced motion', async () => {
    const { container } = sidebar()
    const row = await screen.findByText('/copies/feature question')
    vi.mocked(window.matchMedia).mockReturnValueOnce({ ...window.matchMedia('(prefers-reduced-motion: reduce)'), matches: true })
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }))
    expect(row).not.toBeInTheDocument()
    expect(container.querySelector('.sidebar-project-section')).toHaveClass('shrink-0')
    expect(container.querySelector('.sidebar-conversation-section')).not.toHaveClass('max-h-[50%]')
  })

  it('keeps both headers outside their independently scrolling panels with long lists', async () => {
    sessionCount = 125
    sandboxCount = 12
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')

    const host = container.querySelector<HTMLElement>('.sidebar-scroll-host')!
    const projectSection = container.querySelector<HTMLElement>('.sidebar-project-section')!
    const projectHeader = projectSection.querySelector<HTMLElement>(':scope > .sidebar-section-head')!
    const projectSearch = projectHeader.querySelector<HTMLElement>('[data-pi-slot="sidebar-project-search-trigger"]')!
    const projectPanel = projectSection.querySelector<HTMLElement>('.sidebar-project-panel')!
    expect(host).toHaveClass('overflow-hidden')
    expect(host).not.toHaveClass('overflow-y-auto')
    expect(projectHeader).toHaveClass('mx-3', 'shrink-0')
    expect(projectHeader).toContainElement(projectSearch)
    expect(projectPanel).not.toContainElement(projectHeader)
    expect(projectPanel.parentElement).toHaveClass('flex-1')
    const projectThumb = expectOverlayPanel(projectPanel)

    await screen.findByRole('button', { name: /Show more/ })
    fireEvent.click(screen.getByRole('button', { name: /Show more/ }))
    await screen.findByText('Conversation 124')
    expect(projectPanel.querySelectorAll('.sidebar-session-list > [data-session-file]')).toHaveLength(125)
    const nestedList = projectPanel.querySelector<HTMLElement>('.sidebar-session-list.overlay-scroll-pane')!
    Object.defineProperties(nestedList, { clientHeight: { value: 100 }, scrollHeight: { value: 500 } })
    fireEvent.scroll(nestedList)
    expect(nestedList.nextElementSibling).toHaveClass('overlay-scrollbar-rail')
    expect(nestedList.nextElementSibling?.querySelector('[data-thumb]')).toHaveClass('opacity-100')
    expect(projectThumb).toHaveClass('opacity-0')

    fireEvent.click(screen.getByRole('button', { name: 'Conversations' }))
    await screen.findByText('Standalone 11')
    const conversationSection = container.querySelector<HTMLElement>('.sidebar-conversation-section')!
    const conversationHeader = conversationSection.querySelector<HTMLElement>(':scope > .sidebar-section-head')!
    const conversationSearch = conversationHeader.querySelector<HTMLElement>('[data-pi-slot="sidebar-conversation-search-trigger"]')!
    const conversationPanel = conversationSection.querySelector<HTMLElement>('.sidebar-conversation-panel')!
    expect(conversationHeader).toHaveClass('mx-3', 'shrink-0')
    expect(conversationPanel).not.toContainElement(conversationHeader)
    expect(conversationSection).toHaveClass('flex-initial', 'max-h-[50%]')
    expect(conversationSection.querySelector(':scope > .sidebar-collapse')).toHaveClass('min-h-0', 'flex-auto')
    const conversationThumb = expectOverlayPanel(conversationPanel)
    fireEvent.scroll(conversationPanel)
    expect(conversationThumb).toHaveClass('opacity-100')
    expect(projectThumb).toHaveClass('opacity-0')
    const conversationSize = conversationPanel.closest<HTMLElement>('.sidebar-collapse-inner > div')!
    expect(conversationSize).toHaveClass('min-h-0', 'flex-auto')
    expect(conversationPanel.parentElement).toHaveClass('h-full')
    expect(conversationHeader).toContainElement(conversationSearch)
    expect(conversationSection).toContainElement(conversationHeader)
    expect(conversationSection).toContainElement(conversationPanel)
    fireEvent.click(conversationSearch)
    const input = within(conversationHeader).getByRole('searchbox')
    expect(conversationSize.style.height).toBe('')
    fireEvent.change(input, { target: { value: 'Standalone 11' } })
    expect(conversationPanel.querySelectorAll('.sidebar-session-row')).toHaveLength(1)
    const unfilteredHeight = conversationSize.style.height
    expect(unfilteredHeight).not.toBe('')
    fireEvent.change(input, { target: { value: 'missing' } })
    expect(within(conversationPanel).getByRole('status')).toBeInTheDocument()
    expect(conversationSize.style.height).toBe(unfilteredHeight)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(conversationSize.style.height).toBe('')
    expect(host.scrollTop).toBe(0)
  })

  it('nests valid checkouts once and reads only the active checkout on startup', async () => {
    const { container } = sidebar()
    const repository = await screen.findByRole('group', { name: 'repo' })
    await screen.findByText('/copies/feature question')
    expect(repository.querySelectorAll('.sidebar-project-row')).toHaveLength(2)
    expect(container.querySelectorAll('.sidebar-project-row')).toHaveLength(3)
    expect(within(repository).getByText('Main checkout')).toBeTruthy()
    const feature = container.querySelector('[data-workspace="/copies/feature"]')!
    expect(feature.textContent).toContain('/copies/feature question')
    expect(feature.textContent).not.toContain('/repo question')
    expect(mocks.invoke.mock.calls.filter(([method]) => method === 'session.list')).toEqual([
      ['session.list', { workspaceId: '/copies/feature', refresh: true }],
    ])
    expect(mocks.invoke.mock.calls.filter(([method]) => method === 'desktop.gitWorktrees').every(([, req]) => !!req.workspaceId)).toBe(true)
  })

  it('hides archived worktrees but keeps empty discoveries through expansion, refresh and restore', async () => {
    useUIStore.setState({ currentWorkspace: '/repo' })
    const invoke = mocks.invoke.getMockImplementation()!
    let restored = false
    const fresh = { path: '/copies/new', branch: 'new', isMain: false, detached: false }
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'settings.get' && req?.key === 'recentProjects') return {
        settings: { recentProjects: restored ? ['/repo', '/copies/feature'] : ['/repo'] },
        allArchivedWorkspaceKeys: restored ? [] : ['/copies/feature'],
      }
      if (method === 'desktop.gitWorktrees') return { ...repo, trees: [...repo.trees, fresh] }
      if (method === 'session.list' && req.workspaceId === fresh.path) return { sessions: [], allArchived: false }
      return invoke(method, req)
    })
    const { container } = sidebar()
    const checkout = (name: string) => container.querySelector(`[data-workspace="/copies/${name}"]`)
    await screen.findByText('/repo question')
    await waitFor(() => expect(checkout('new')).toBeTruthy())
    expect(checkout('feature')).toBeNull()
    fireEvent.click(checkout('new')!.querySelector('.sidebar-project-hit')!)
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('session.list', { workspaceId: fresh.path, refresh: true }))
    fireEvent(window, new Event('pi-desktop:reload-sidebar'))
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('settings.get', { key: 'recentProjects', refresh: true }))
    expect(checkout('feature')).toBeNull()
    expect(checkout('new')).toBeTruthy()
    expect(mocks.invoke).not.toHaveBeenCalledWith('session.list', expect.objectContaining({ workspaceId: '/copies/feature' }))
    restored = true
    fireEvent(window, new Event('pi-desktop:sidebar-reload'))
    await waitFor(() => expect(checkout('feature')).toBeTruthy())
    restored = false
    fireEvent(window, new Event('pi-desktop:sidebar-reload'))
    await waitFor(() => expect(checkout('feature')).toBeNull())
    expect(checkout('new')).toBeTruthy()
  })

  it.each([true, false])('discards stale checkout rows after restore and reloads on demand (expanded: %s)', async (expanded) => {
    useUIStore.setState({ currentWorkspace: '/repo' })
    const invoke = mocks.invoke.getMockImplementation()!
    const path = '/copies/feature'
    const stale = `${path}/session.jsonl`
    let phase: 'visible' | 'hidden' | 'restored' = 'visible'
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'settings.get' && req?.key === 'recentProjects') return {
        settings: { recentProjects: phase === 'hidden' ? ['/repo'] : ['/repo', path] },
        allArchivedWorkspaceKeys: phase === 'hidden' ? [path] : [],
      }
      if (method === 'settings.get' && req?.key === 'archivedSessions') {
        return { settings: { archivedSessions: phase === 'visible' ? [] : [stale] } }
      }
      if (method === 'session.list' && req?.workspaceId === path && phase === 'restored') {
        return { sessions: [{ sessionId: 'restored', sessionFile: `${path}/restored.jsonl`, title: 'Restored checkout session', updatedAt: 2, modelId: '' }] }
      }
      return invoke(method, req)
    })
    const { container } = sidebar()
    const checkout = () => container.querySelector(`[data-workspace="${path}"]`)
    await screen.findByText('/repo question')
    await waitFor(() => expect(checkout()).toBeTruthy())
    fireEvent.click(checkout()!.querySelector('.sidebar-project-hit')!)
    await screen.findByText('/copies/feature question')
    if (!expanded) fireEvent.click(checkout()!.querySelector('.sidebar-project-hit')!)
    phase = 'hidden'
    fireEvent(window, new Event('pi-desktop:sidebar-reload'))
    await waitFor(() => expect(checkout()).toBeNull())
    if (!expanded) fireEvent(window, new CustomEvent('pi-desktop:workspace-sessions', {
      detail: { workspaceId: path, sessions: [] },
    }))
    phase = 'restored'
    fireEvent(window, new Event('pi-desktop:sidebar-reload'))
    if (!expanded) {
      await waitFor(() => expect(checkout()).toBeTruthy())
      expect(mocks.invoke.mock.calls.filter(([method, req]) => method === 'session.list' && req.workspaceId === path)).toHaveLength(1)
      fireEvent.click(checkout()!.querySelector('.sidebar-project-hit')!)
    }
    await screen.findByText('Restored checkout session')
    expect(checkout()).toBeTruthy()
    expect(mocks.invoke.mock.calls.filter(([method, req]) => method === 'session.list' && req.workspaceId === path)).toHaveLength(2)
  })

  it('keeps the git listener across search renders and still refreshes on a branch switch', async () => {
    const subscribe = vi.spyOn(window, 'addEventListener')
    try {
      sidebar()
      await screen.findByText('/copies/feature question')
      const reads = () => mocks.invoke.mock.calls.filter(([method]) => method === 'desktop.gitWorktrees').length
      const before = reads()
      fireEvent.click(document.querySelector('[data-pi-slot="sidebar-project-search-trigger"]')!)
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lookup' } })
      expect(reads()).toBe(before)
      fireEvent(window, new Event('pi-desktop:git-branch-switched'))
      await waitFor(() => expect(reads()).toBeGreaterThan(before))
      expect(subscribe.mock.calls.filter(([event]) => event === 'pi-desktop:git-branch-switched')).toHaveLength(1)
    } finally {
      subscribe.mockRestore()
    }
  })

  it.each([
    ['project', 'Search projects', 'lookup'],
    ['conversation', 'Search conversations', 'standalone'],
  ])('keeps %s search in the header and closes with a single X or Escape', async (kind, label, query) => {
    const user = userEvent.setup()
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    const header = container.querySelector<HTMLElement>(`.sidebar-${kind}-section > .sidebar-section-head`)!
    const trigger = within(header).getByRole('button', { name: label })
    expect(trigger).toHaveAttribute('data-pi-slot', `sidebar-${kind}-search-trigger`)
    const [toggle, , add] = within(header).getAllByRole('button')
    const searchIcon = trigger.innerHTML
    await user.click(trigger)
    const input = within(header).getByRole('searchbox', { name: label })
    const searchBox = input.parentElement!
    expect(input).toHaveAttribute('placeholder', label)
    expect(input).toHaveClass('app-search-field')
    expect(input).toHaveFocus()
    expect(searchBox).toHaveClass('app-search-box', 'sidebar-section-search-box')
    expect(searchBox.querySelector('.app-search-icon')).toBeTruthy()
    expect([...header.children]).toEqual([toggle, searchBox, trigger, add])
    expect(trigger.innerHTML).not.toBe(searchIcon)
    expect(trigger).toHaveAccessibleName('Clear search')
    await user.keyboard(query)
    expect(input).toHaveFocus()
    expect(input).toHaveValue(query)
    act(() => add.focus())
    expect(input).toHaveValue(query)
    await user.click(trigger)
    expect(trigger).toHaveFocus()
    expect(trigger.innerHTML).toBe(searchIcon)
    expect(trigger).toHaveAccessibleName(label)
    expect(screen.queryByRole('searchbox')).toBeNull()
    await user.click(trigger)
    expect(screen.getByRole('searchbox')).toHaveValue('')
    await user.tab()
    expect(trigger).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('returns focus to the project header after leaving a search with no matches', async () => {
    const uiCustomization = useUIStore.getState().uiCustomization
    useUIStore.setState({ uiCustomization: { ...uiCustomization, shellSidebarShowBrand: false, shellSidebarShowNewChat: false } })
    try {
      sidebar()
      await screen.findByText('/copies/feature question')
      const trigger = document.querySelector('[data-pi-slot="sidebar-project-search-trigger"]') as HTMLButtonElement
      fireEvent.click(trigger)
      const input = screen.getByRole('searchbox')
      input.focus()
      fireEvent.change(input, { target: { value: 'no matching session' } })
      expect(trigger.closest('[hidden]')).toBeNull()
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(trigger.closest('[hidden]')).toBeNull()
      expect(trigger).toHaveFocus()
    } finally {
      act(() => useUIStore.setState({ uiCustomization }))
    }
  })

  it('searches never-opened projects and folded checkouts once, then restores their expansion', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    const repoToggle = within(screen.getByRole('group', { name: 'repo' })).getByRole('button', { name: /repo/ })
    fireEvent.click(repoToggle)
    const reads = () => mocks.invoke.mock.calls.filter(([method]) => method === 'session.list').map(([, req]) => req.workspaceId)
    const trigger = screen.getByRole('button', { name: 'Search projects' })
    fireEvent.click(trigger)
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: '   ' } })
    expect(reads()).toEqual(['/copies/feature'])
    fireEvent.change(input, { target: { value: 'lookup' } })
    await screen.findByText('/notes question')
    expect(screen.getByText('/repo question')).toBeInTheDocument()
    expect(screen.getByText('/copies/feature question')).toBeInTheDocument()
    expect(repoToggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.change(input, { target: { value: '/notes question' } })
    expect(screen.queryByText('/repo question')).toBeNull()
    expect(screen.getByText('/notes question')).toBeInTheDocument()
    fireEvent.click(trigger)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(container.querySelector('[data-workspace="/notes"] .sidebar-collapse')).toHaveAttribute('data-open', 'false')
    expect(screen.getByRole('group', { name: 'repo' }).querySelector('.sidebar-repository-hit')).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(trigger)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lookup' } })
    expect(screen.getByText('/notes question')).toBeInTheDocument()
    expect(reads().sort()).toEqual(['/copies/feature', '/notes', '/repo'])
    const toggle = screen.getByRole('button', { name: 'Projects' })
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('shares pending reads across keystrokes and stops loading new projects when search closes', async () => {
    const invoke = mocks.invoke.getMockImplementation()!
    let resolveList!: (value: { sessions: never[] }) => void
    const pending = new Promise<{ sessions: never[] }>((resolve) => { resolveList = resolve })
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'session.list' && req.workspaceId !== '/copies/feature') return pending
      return invoke(method, req)
    })
    sidebar()
    await screen.findByText('/copies/feature question')
    const trigger = screen.getByRole('button', { name: 'Search projects' })
    fireEvent.click(trigger)
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'absent' } })
    fireEvent.change(input, { target: { value: 'absent item' } })
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('No matching conversations')).toBeNull()
    fireEvent.click(trigger)
    await act(async () => resolveList({ sessions: [] }))
    expect(mocks.invoke.mock.calls.filter(([method]) => method === 'session.list')).toHaveLength(2)
    expect(screen.getByText('/copies/feature question')).toBeInTheDocument()
  })

  it('does not retry failed search reads on each keystroke and allows explicit retry', async () => {
    sidebar()
    await screen.findByText('/copies/feature question')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      failSessions = true
      fireEvent.click(screen.getByRole('button', { name: 'Search projects' }))
      const input = screen.getByRole('searchbox')
      fireEvent.change(input, { target: { value: 'lookup' } })
      await waitFor(() => expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(2))
      fireEvent.change(input, { target: { value: 'lookup this' } })
      expect(mocks.invoke.mock.calls.filter(([method]) => method === 'session.list')).toHaveLength(3)
      failSessions = false
      fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0])
      await screen.findByText('/repo question')
      expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1)
    } finally {
      log.mockRestore()
    }
  })

  it('keeps project and standalone conversation search queries independent', async () => {
    const invoke = mocks.invoke.getMockImplementation()!
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'workspace.sandbox.list') return { sandboxes: [
        { path: '/sandbox/one', label: 'needle standalone', sessionId: 'standalone', sessionFile: '/sandbox/one/s.jsonl' },
      ] }
      return invoke(method, req)
    })
    sidebar()
    await screen.findByText('/copies/feature question')
    fireEvent.click(document.querySelector('[data-pi-slot="sidebar-project-search-trigger"]')!)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lookup' } })
    fireEvent.click(document.querySelector('[data-pi-slot="sidebar-conversation-search-trigger"]')!)
    const project = screen.getByRole('searchbox', { name: 'Search projects' })
    const conversation = screen.getByRole('searchbox', { name: 'Search conversations' })
    fireEvent.change(conversation, { target: { value: 'needle' } })
    await screen.findByText('needle standalone')
    expect(project).toHaveValue('lookup')
    expect(conversation).toHaveValue('needle')
    expect(screen.getByText('/copies/feature question')).toBeInTheDocument()

    fireEvent.change(conversation, { target: { value: 'lookup' } })
    expect(screen.queryByText('needle standalone')).toBeNull()
    expect(screen.getByText('/copies/feature question')).toBeInTheDocument()
    expect(screen.getByText('No matching conversations').closest('.sidebar-conversation-panel')).toBeTruthy()
    fireEvent.change(project, { target: { value: 'needle standalone' } })
    await waitFor(() => expect(screen.getAllByText('No matching conversations')).toHaveLength(2))
    expect(screen.queryByText('/copies/feature question')).toBeNull()
    fireEvent.change(project, { target: { value: 'Main checkout' } })
    expect(screen.getAllByText('No matching conversations')).toHaveLength(2)
    fireEvent.keyDown(conversation, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Search conversations' })).toHaveFocus()
    expect(project).toHaveValue('Main checkout')
    expect(screen.getByText('No matching conversations').closest('.sidebar-project-panel')).toBeTruthy()
  })

  it('keeps project expansion independent and interactive during standalone search', async () => {
    sandboxCount = 1
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    const repository = await screen.findByRole('group', { name: 'repo' })
    const repositoryHit = within(repository).getByRole('button', { name: /repo/ })
    const notesHit = container.querySelector('[data-workspace="/notes"] .sidebar-project-hit')!
    const notesCollapse = container.querySelector('[data-workspace="/notes"] .sidebar-collapse')!
    expect(repositoryHit).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(repositoryHit)
    expect(repositoryHit).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(notesHit)
    expect(notesCollapse).toHaveAttribute('data-open', 'true')

    const before = mocks.invoke.mock.calls.filter(([method]) => method === 'session.list').length
    fireEvent.click(document.querySelector('[data-pi-slot="sidebar-conversation-search-trigger"]')!)
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: 'Standalone 0' } })
    await screen.findByText('Standalone 0')
    expect(repositoryHit).toHaveAttribute('aria-expanded', 'false')
    expect(notesCollapse).toHaveAttribute('data-open', 'true')
    expect(repositoryHit).not.toHaveAttribute('aria-disabled', 'true')
    expect(repositoryHit).toHaveAttribute('draggable', 'true')
    expect(mocks.invoke.mock.calls.filter(([method]) => method === 'session.list')).toHaveLength(before)

    fireEvent.click(notesHit)
    expect(notesCollapse).toHaveAttribute('data-open', 'false')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(document.querySelector('[data-pi-slot="sidebar-conversation-search-trigger"]')!)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(notesCollapse).toHaveAttribute('data-open', 'false')
    expect(repositoryHit).toHaveAttribute('aria-expanded', 'false')
  })

  it('searches a child without stripping its parent from the project tree', async () => {
    const invoke = mocks.invoke.getMockImplementation()!
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'session.list' && req.workspaceId === '/copies/feature') return { sessions: [
        { sessionId: 'root', sessionFile: '/sessions/root.jsonl', title: 'Build sidebar', updatedAt: 1, modelId: '' },
        { sessionId: 'child', sessionFile: '/sessions/child.jsonl', parentSessionFile: '/sessions/root.jsonl', title: 'Review findings', firstMessage: 'needle', updatedAt: 2, modelId: '' },
      ] }
      return invoke(method, req)
    })
    const { container } = sidebar()
    await screen.findByText('Build sidebar')
    expectCollapsedChild('Review findings')
    fireEvent.click(document.querySelector('[data-pi-slot="sidebar-project-search-trigger"]')!)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'needle' } })
    expect(screen.getByText('Build sidebar')).toBeInTheDocument()
    expect(screen.getByText('Review findings')).toBeInTheDocument()
    expect(container.querySelectorAll('.sidebar-session-list > [data-session-file]')).toHaveLength(1)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    expectCollapsedChild('Review findings')
  })

  it('shows a retryable read error instead of claiming an unread directory has no sessions', async () => {
    failSessions = true
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    sidebar()
    await screen.findByText('Sessions could not be loaded. Please try again.')
    failSessions = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByText('/copies/feature question')
    expect(screen.queryByText('Sessions could not be loaded. Please try again.')).toBeNull()
    log.mockRestore()
  })

  it('hides removed recent worktrees instead of restoring them as ordinary projects', async () => {
    const invoke = mocks.invoke.getMockImplementation()!
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'settings.get') return { settings: { recentProjects: ['/repo', '/copies/feature', '/gone'], recentProjectsFixedOrder: true } }
      if (method === 'desktop.gitWorktrees' && req.workspaceId === '/gone') return { ok: true, trees: [], repositoryPath: null, missing: true }
      return invoke(method, req)
    })
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    await waitFor(() => expect(container.querySelector('[data-workspace="/gone"]')).toBeNull())
    expect(container.querySelectorAll('.sidebar-project-row')).toHaveLength(2)
  })

  it('does not resurrect a deleted last session after a workspace switch', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    await act(async () => { useUIStore.getState().setSessions([]) })
    expect(screen.queryByText('/copies/feature question')).toBeNull()
    mocks.invoke.mockImplementation(async (method: string, req?: { key?: string; workspaceId?: string }) => {
      if (method === 'session.list') return { sessions: [] }
      if (method === 'desktop.gitWorktrees') return repo
      if (method === 'settings.get') return { settings: { recentProjects: ['/repo', '/copies/feature'], recentProjectsFixedOrder: true } }
      return { sandboxes: [] }
    })
    await act(async () => { useUIStore.getState().setWorkspace('/repo') })
    await waitFor(() => expect(container.querySelector('[data-workspace="/repo"] [aria-current="location"]')).toBeTruthy())
    expect(screen.queryByText('/copies/feature question')).toBeNull()
  })

  it('renames a checkout or repository group from the project context menu', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    const mainRow = container.querySelector('[data-workspace="/repo"]')!
    fireEvent.contextMenu(mainRow)
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    const dialog = await screen.findByRole('dialog')
    const input = within(dialog).getByRole('textbox')
    expect(input).toHaveValue('Main checkout')
    fireEvent.change(input, { target: { value: 'Primary Workspace' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(within(mainRow as HTMLElement).getByText('Primary Workspace')).toBeTruthy())
    expect(mocks.invoke).toHaveBeenCalledWith('project.rename', {
      path: '/repo',
      name: 'Primary Workspace',
      isRepositoryGroup: undefined,
    })
  })

  it('creates a new worktree and deletes a secondary worktree from the context menu', async () => {
    const invoke = mocks.invoke.getMockImplementation()!
    mocks.invoke.mockImplementation(async (method, req) => {
      if (method === 'desktop.createGitWorktree') {
        return { ok: true, path: '/repo.worktrees/feat-x', branch: 'feat/x' }
      }
      if (method === 'desktop.removeGitWorktree') {
        return { ok: true, repositoryPath: '/repo', currentProject: '/repo', recentProjects: ['/repo'] }
      }
      return invoke(method, req)
    })
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')
    const mainRow = container.querySelector('[data-workspace="/repo"]')!
    fireEvent.contextMenu(mainRow)
    expect(screen.queryByRole('button', { name: 'Delete worktree' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'New worktree…' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'feat/x' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }))
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('desktop.createGitWorktree', {
        workspaceId: '/repo',
        branch: 'feat/x',
      }),
    )
    expect(mocks.activate).toHaveBeenCalledWith('/repo.worktrees/feat-x', { preferHome: true })

    const secondaryRow = container.querySelector('[data-workspace="/copies/feature"]')!
    fireEvent.contextMenu(secondaryRow)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete worktree' }))
    const confirmDialog = await screen.findByRole('dialog')
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'OK' }))
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('desktop.removeGitWorktree', {
        workspaceId: '/repo',
        worktreePath: '/copies/feature',
      }),
    )
  })

  it('should_collapse_expanded_project_when_clicking_project_name', async () => {
    const { container } = sidebar()
    await screen.findByText('/copies/feature question')

    const featureCollapse = () => container.querySelector('[data-workspace="/copies/feature"] .sidebar-collapse')
    const featureHit = container.querySelector('[data-workspace="/copies/feature"] .sidebar-project-hit')!
    expect(featureCollapse()).toHaveAttribute('data-open', 'true')

    fireEvent.click(featureHit)
    expect(featureCollapse()).toHaveAttribute('data-open', 'false')

    fireEvent.click(featureHit)
    expect(featureCollapse()).toHaveAttribute('data-open', 'true')

    const notesCollapse = () => container.querySelector('[data-workspace="/notes"] .sidebar-collapse')
    const notesHit = container.querySelector('[data-workspace="/notes"] .sidebar-project-hit')!
    expect(notesCollapse()).toHaveAttribute('data-open', 'false')

    fireEvent.click(notesHit)
    expect(notesCollapse()).toHaveAttribute('data-open', 'true')
    expect(mocks.activate).not.toHaveBeenCalled()

    mocks.activate.mockClear()
    fireEvent.click(notesHit)
    expect(notesCollapse()).toHaveAttribute('data-open', 'false')
    expect(mocks.activate).not.toHaveBeenCalled()
  })


  it('should_toggle_sidebar_collapsed_without_react_hook_order_error', async () => {
    useUIStore.setState({ pinnedSessions: [], pinnedSessionMeta: {}, sidebarCollapsed: false })
    sidebar()
    await screen.findAllByText('/copies/feature question')
    expect(screen.getByText('Projects')).toBeInTheDocument()

    // Collapse then expand: hooks must remain unconditionally ordered (no React Error #300 / #310).
    expect(() => {
      act(() => {
        useUIStore.setState({ sidebarCollapsed: true })
      })
    }).not.toThrow()

    expect(() => {
      act(() => {
        useUIStore.setState({ sidebarCollapsed: false })
      })
    }).not.toThrow()

    expect(screen.getByText('Projects')).toBeInTheDocument()
  })
})

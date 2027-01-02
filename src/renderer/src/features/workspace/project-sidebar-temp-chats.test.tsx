import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import { __resetRefreshWorkspaceSessionListsForTests } from '@renderer/lib/refresh-workspace-session-lists'
import { ProjectSidebar } from './project-sidebar'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke } }))
vi.mock('@renderer/lib/activate-workspace', () => ({ activateWorkspace: vi.fn(), switchSessionInPlace: vi.fn(), previewSessionInPlace: vi.fn() }))
vi.mock('@renderer/features/timeline/tool-card-registry', () => ({ useToolCardCatalogReady: () => true }))

const SANDBOXES = 'C:/Users/me/AppData/Roaming/pi-desktop/sandbox-workspaces'
const older = { path: `${SANDBOXES}/old1`, label: 'older chat', sessionId: 's-old', sessionFile: `${SANDBOXES}/old1/s.jsonl` }

beforeEach(() => {
  __resetRefreshWorkspaceSessionListsForTests()
  mocks.invoke.mockReset()
  // The user last folded the temp chats away: they only open because the app starts in a temp-chat draft.
  localStorage.setItem('pi-desktop:sidebar-temp-chats-open', '0')
  useUIStore.setState({ currentWorkspace: null, recentProjects: ['/project'], sessions: [], sessionsWorkspace: null,
    currentSessionId: null, historySessionFile: null, timelineItems: [], subagentSessionGroup: null,
    sessionAttention: {}, sidebarCollapsed: false, ephemeralSandboxDraft: true,
  })
  mocks.invoke.mockImplementation(async (method: string) => {
    if (method === 'settings.get') return { settings: { recentProjects: ['/project'], recentProjectsFixedOrder: true } }
    if (method === 'desktop.gitWorktrees') return { ok: true, trees: [], repositoryPath: null }
    // The sandbox just created for the first message is not listed yet: it has no bound session file.
    if (method === 'workspace.sandbox.list') return { sandboxes: [older] }
    if (method === 'session.list') return { sessions: [] }
    return { ok: true }
  })
})

function tempChatsToggle(container: HTMLElement): HTMLElement {
  return container.querySelector('.sidebar-conversation-section .sidebar-section-hit[aria-expanded]') as HTMLElement
}

describe('temp chats section', () => {
  it.each([0, 1])('sizes an auto-open draft to its contents with %i saved chats', async (count) => {
    const invoke = mocks.invoke.getMockImplementation()!
    mocks.invoke.mockImplementation(async (method, req) => method === 'workspace.sandbox.list'
      ? { sandboxes: count ? [older] : [] }
      : invoke(method, req))
    const { container } = render(<ProjectSidebar onOpenProject={() => {}} openProjectLabel="Open folder" />)
    await screen.findByText('project')
    if (count) await screen.findByText('older chat')
    const toggle = tempChatsToggle(container)
    const section = toggle.closest('.sidebar-conversation-section')!
    const panel = section.querySelector<HTMLElement>('.sidebar-conversation-panel')!
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(section).toContainElement(screen.getByRole('button', { name: 'New temp chat' }))
    expect(section).toHaveClass('flex-initial')
    expect(section).not.toHaveClass('flex-1')
    expect(panel.childElementCount).toBe(count)
    expect(panel).toHaveClass('overlay-scroll-pane')
    expect(panel.closest<HTMLElement>('.sidebar-collapse-inner > div')!.style.height).toBe('')
    expect(container.querySelector('.sidebar-project-section')).toHaveClass('flex-1')
  })

  it('shows the effective open state in search without changing the folded preference', async () => {
    useUIStore.setState({ ephemeralSandboxDraft: false, currentWorkspace: '/project' })
    const { container } = render(<ProjectSidebar onOpenProject={() => {}} openProjectLabel="Open folder" />)
    const toggle = tempChatsToggle(container)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(document.querySelector('[data-pi-slot="sidebar-conversation-search-trigger"]')!)
    const search = screen.getByRole('searchbox')
    expect(search).toHaveClass('app-search-field')
    expect(search.closest('.app-search-box')).toBeTruthy()
    fireEvent.change(search, { target: { value: 'older' } })
    await screen.findByText('older chat')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle.querySelector('.chevron-expand')).toHaveAttribute('data-open', 'true')
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Search conversations' }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'older' } })
    fireEvent.click(toggle)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(container.querySelector('.sidebar-conversation-section > .sidebar-collapse')).toHaveAttribute('inert')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(localStorage.getItem('pi-desktop:sidebar-temp-chats-open')).toBe('0')
  })

  it('reopens for a new chat even when a previous draft is active without saving that expansion', async () => {
    const { container } = render(<ProjectSidebar onOpenProject={() => {}} openProjectLabel="Open folder" />)
    const toggle = tempChatsToggle(container)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'New temp chat' }))
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(localStorage.getItem('pi-desktop:sidebar-temp-chats-open')).toBe('0')
    act(() => useUIStore.setState({ ephemeralSandboxDraft: false, currentWorkspace: '/project' }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    // Switching to a project from another drawer must not fold the open conversations section.
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })

  it('should_stay_open_when_the_first_message_moves_a_draft_into_a_sandbox_not_listed_yet', async () => {
    const { container } = render(<ProjectSidebar onOpenProject={() => {}} openProjectLabel="Open folder" />)
    await waitFor(() => expect(tempChatsToggle(container).getAttribute('aria-expanded')).toBe('true'))

    // finalizeEphemeralSandboxOnFirstSend: the draft ends and the view moves into the new sandbox.
    act(() => useUIStore.setState({ ephemeralSandboxDraft: false, currentWorkspace: `${SANDBOXES}/new1` }))

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(tempChatsToggle(container).getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps the conversations section open when the conversation moves to a project', async () => {
    const { container } = render(<ProjectSidebar onOpenProject={() => {}} openProjectLabel="Open folder" />)
    await waitFor(() => expect(tempChatsToggle(container).getAttribute('aria-expanded')).toBe('true'))

    act(() => useUIStore.setState({ ephemeralSandboxDraft: false, currentWorkspace: '/project' }))

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(tempChatsToggle(container).getAttribute('aria-expanded')).toBe('true')
  })
})

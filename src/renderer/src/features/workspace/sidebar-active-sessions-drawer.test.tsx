import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { SidebarActiveSessionsDrawer } from './sidebar-active-sessions-drawer'

const switchSessionInPlaceMock = vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve())
const activateWorkspaceMock = vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve())

vi.mock('@renderer/lib/activate-workspace', () => ({
  switchSessionInPlace: (...args: unknown[]) => switchSessionInPlaceMock(...args),
  activateWorkspace: (...args: unknown[]) => activateWorkspaceMock(...args),
}))

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: {
    invoke: vi.fn((channel: string) => {
      if (channel === 'settings.get') return Promise.resolve({ settings: { sessionDisplayNames: {} } })
      if (channel === 'session.prepare') {
        return Promise.resolve({
          sessionId: 'other-id',
          sessionFile: '/other/s2.jsonl',
          workspaceId: '/workspace/other-proj',
        })
      }
      return Promise.resolve({})
    }),
  },
}))

describe('SidebarActiveSessionsDrawer', () => {
  beforeEach(() => {
    vi.mocked(ipcClient.invoke).mockClear()
    switchSessionInPlaceMock.mockClear()
    activateWorkspaceMock.mockClear()
    const now = Date.now()
    useUIStore.setState({
      archivedSessions: [],
      archivedSessionMeta: {},
      sidebarCollapsed: false,
      sidebarActiveSessionsDrawer: true,
      sidebarActiveSessionsOpen: true,
      currentWorkspace: '/workspace/pi-app',
      historySessionFile: '/workspace/pi-app/s1.jsonl',
      sessions: [
        {
          sessionId: 's1',
          sessionFile: '/workspace/pi-app/s1.jsonl',
          title: 'Current running task',
          workspaceId: '/workspace/pi-app',
          updatedAt: now - 10_000,
          modelId: 'gpt',
        },
        {
          sessionId: 's-unread',
          sessionFile: '/workspace/pi-app/s-unread.jsonl',
          title: 'Finished unread task',
          workspaceId: '/workspace/pi-app',
          updatedAt: now - 60_000,
          modelId: 'gpt',
        },
        {
          sessionId: 's-recent',
          sessionFile: '/workspace/pi-app/s-recent.jsonl',
          title: 'Read 15m ago task',
          workspaceId: '/workspace/pi-app',
          updatedAt: now - 900_000,
          modelId: 'gpt',
        },
      ],
      sessionAttention: {
        '/workspace/pi-app/s1.jsonl': 'working',
        '/workspace/pi-app/s-unread.jsonl': 'done',
      },
      sessionLastActiveAt: {
        '/workspace/pi-app/s1.jsonl': now - 10_000,
        '/workspace/pi-app/s-unread.jsonl': now - 60_000,
        '/workspace/pi-app/s-recent.jsonl': now - 900_000,
      },
    })
  })

  it('keeps the active header outside the height-limited overlay pane', () => {
    const { container } = render(<SidebarActiveSessionsDrawer />)
    const pane = screen.getByText('Current running task').closest<HTMLElement>('.overlay-scroll-pane')!
    expect(pane).toHaveClass('max-h-[min(216px,20vh)]', 'overflow-y-auto', 'pr-3')
    expect(container.querySelector('.scrollbar-overlay')).toBeNull()
    const host = pane.parentElement!
    expect(host).toHaveClass('overlay-scroll-host')
    expect(host).not.toContainElement(screen.getByRole('button', { expanded: true }))
    expect(host.querySelector(':scope > .overlay-scrollbar-rail > .overlay-scrollbar-rail__thumb')).toHaveClass('opacity-0')
  })

  it('appears for recent idle sessions and leaves no section when empty or the sidebar is collapsed', () => {
    useUIStore.setState({ sessionAttention: {}, sessionLastActiveAt: {} })
    const { container } = render(<SidebarActiveSessionsDrawer />)
    expect(container).toBeEmptyDOMElement()

    const file = '/workspace/pi-app/s-recent.jsonl'
    act(() => useUIStore.setState({ sessionLastActiveAt: { [file]: Date.now() - 900_000 } }))
    expect(screen.getByText('Read 15m ago task').closest('[data-attention]')).toHaveAttribute('data-attention', 'idle')
    expect(screen.getByRole('button', { expanded: true }).lastElementChild).toHaveTextContent('1')

    act(() => useUIStore.setState({ sidebarCollapsed: true }))
    expect(container).toBeEmptyDOMElement()
    act(() => useUIStore.setState({ sidebarCollapsed: false }))
    expect(screen.getByText('Read 15m ago task')).toBeInTheDocument()
    act(() => useUIStore.getState().dismissRecentSession(file))
    expect(container).toBeEmptyDOMElement()
  })

  it('removes archived rows and their counts even while attention and recent activity remain', () => {
    const { container } = render(<SidebarActiveSessionsDrawer />)
    const unread = '/workspace/pi-app/s-unread.jsonl'
    const recent = '/workspace/pi-app/s-recent.jsonl'
    act(() => useUIStore.getState().archiveSessionLocal(unread, {
      sessionFile: unread,
      sessionId: 's-unread',
      workspacePath: '/workspace/pi-app',
      title: 'Finished unread task',
      kind: 'project',
      archivedAt: Date.now(),
    }))
    expect(useUIStore.getState().sessionAttention[unread]).toBe('done')
    expect(useUIStore.getState().sessionLastActiveAt[unread]).toBeDefined()
    const toggle = screen.getByRole('button', { expanded: true })
    expect(toggle.querySelector('.session-attention-dot--done')).toBeNull()
    expect(toggle.querySelector('.session-attention-dot--working')?.parentElement).toHaveTextContent('1')
    expect(screen.queryByText('Finished unread task')).toBeNull()
    expect(screen.getByText('Read 15m ago task')).toBeInTheDocument()

    act(() => useUIStore.getState().setArchivedSessions([unread, recent, '/workspace/pi-app/s1.jsonl']))
    expect(container).toBeEmptyDOMElement()
    act(() => useUIStore.getState().restoreSessionLocal(recent))
    expect(screen.getByText('Read 15m ago task')).toBeInTheDocument()
    expect(screen.getByRole('button', { expanded: true }).lastElementChild).toHaveTextContent(/^1$/)
  })

  it('skips metadata requests for archived remote activity using normalized session file keys', () => {
    useUIStore.setState({
      archivedSessions: ['c:\\other\\waiting.jsonl', '/other//recent.jsonl'],
      sessionAttention: { 'C:/other/waiting.jsonl': 'needs-you' },
      sessionLastActiveAt: { '/other/recent.jsonl': Date.now() },
    })
    const { container } = render(<SidebarActiveSessionsDrawer />)
    expect(ipcClient.invoke).not.toHaveBeenCalledWith('session.prepare', expect.anything())
    expect(container).toBeEmptyDOMElement()
  })

  it('starts expanded by default, stays open on outside clicks, and toggles only via header', async () => {
    const user = userEvent.setup()
    render(
      <div>
        <div data-testid="outside-area">Outside</div>
        <SidebarActiveSessionsDrawer />
      </div>,
    )

    const drawer = screen.getByTestId('sidebar-active-sessions-drawer')
    expect(drawer).toBeInTheDocument()
    expect(screen.getByText('Current running task')).toBeInTheDocument()
    expect(screen.getByText('Finished unread task')).toBeInTheDocument()
    expect(screen.getByText('Read 15m ago task')).toBeInTheDocument()

    // Clicking outside does NOT close the drawer
    fireEvent.pointerDown(screen.getByTestId('outside-area'))
    fireEvent.click(screen.getByTestId('outside-area'))
    expect(useUIStore.getState().sidebarActiveSessionsOpen).toBe(true)

    // Clicking the header collapses and re-expands the drawer
    const headerBtn = screen.getByRole('button', { expanded: true })
    const [title, arrow, counts] = headerBtn.children
    expect(title).toHaveClass('sidebar-section-title')
    expect(arrow).toHaveClass('chevron-expand')
    expect(arrow).toHaveAttribute('data-open', 'true')
    expect(arrow).toHaveAttribute('aria-hidden', 'true')
    expect(counts.querySelector('.session-attention-dot--working')?.parentElement).toHaveTextContent('1')
    expect(counts.querySelector('.session-attention-dot--done')?.parentElement).toHaveTextContent('1')
    await user.click(title)
    expect(useUIStore.getState().sidebarActiveSessionsOpen).toBe(false)
    expect(headerBtn).toHaveAttribute('aria-expanded', 'false')
    expect(arrow).toHaveAttribute('data-open', 'false')
    await user.keyboard('{Enter}')
    expect(useUIStore.getState().sidebarActiveSessionsOpen).toBe(true)
    expect(headerBtn).toHaveAttribute('aria-expanded', 'true')
    expect(arrow).toHaveAttribute('data-open', 'true')
  })

  it('uses the same quiet count style for zero-activity totals and per-attention counts', () => {
    const countClass = 'text-[10px] tabular-nums text-foreground-secondary/60'
    const header = () => screen.getByRole('button', { expanded: true })
    const countsHost = () => header().children[2] as HTMLElement

    const active = render(<SidebarActiveSessionsDrawer />)
    const activeOuter = countsHost().firstElementChild as HTMLElement
    expect(activeOuter).not.toHaveClass('text-[11px]')
    const activeNumbers = Array.from(activeOuter.children).map((group) => group.lastElementChild as HTMLElement)
    expect(activeNumbers.map((node) => node.textContent)).toEqual(['1', '1'])
    for (const node of activeNumbers) expect(node.className).toBe(countClass)
    active.unmount()

    useUIStore.setState({
      sessionAttention: {},
      sessionLastActiveAt: { '/workspace/pi-app/s-recent.jsonl': Date.now() - 900_000 },
    })
    render(<SidebarActiveSessionsDrawer />)
    const totalOuter = countsHost().firstElementChild as HTMLElement
    const total = totalOuter.firstElementChild as HTMLElement
    expect(totalOuter).not.toHaveClass('text-[11px]')
    expect(total).toHaveTextContent(/^1$/)
    expect(total.className).toBe(countClass)
    expect(total.className).toBe(activeNumbers[0]?.className)
  })

  it('switches session on click and hides when disabled in settings', () => {
    const { container } = render(<SidebarActiveSessionsDrawer />)

    fireEvent.click(screen.getByText('Finished unread task'))
    expect(switchSessionInPlaceMock).toHaveBeenCalledWith('s-unread', '/workspace/pi-app/s-unread.jsonl')

    act(() => {
      useUIStore.getState().setSidebarActiveSessionsDrawer(false)
    })
    expect(container).toBeEmptyDOMElement()
    act(() => useUIStore.getState().setSidebarActiveSessionsDrawer(true))
    expect(screen.getByText('Finished unread task')).toBeInTheDocument()
  })
})

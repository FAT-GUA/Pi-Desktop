import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { activateWorkspace } from '@renderer/lib/activate-workspace'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { SidebarPinnedSessionsDrawer } from './sidebar-pinned-sessions-drawer'

vi.mock('@renderer/lib/activate-workspace', () => ({ activateWorkspace: vi.fn() }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: vi.fn().mockResolvedValue({}) } }))

const file = '/workspace/pi-app/s1.jsonl'
const archivedFile = '/workspace/pi-app/archived.jsonl'
const openKey = 'pi-desktop:sidebar-pinned-open'

describe('SidebarPinnedSessionsDrawer', () => {
  beforeEach(() => {
    localStorage.removeItem(openKey)
    vi.mocked(activateWorkspace).mockClear()
    vi.mocked(ipcClient.invoke).mockClear()
    useUIStore.setState({
      sidebarCollapsed: false,
      currentWorkspace: '/workspace/pi-app',
      historySessionFile: null,
      pinnedSessions: [],
      pinnedSessionMeta: {},
      archivedSessions: [],
      sessions: [{
        sessionId: 's1',
        sessionFile: file,
        title: 'Pinned task',
        workspaceId: '/workspace/pi-app',
        updatedAt: Date.now(),
        modelId: 'gpt',
      }],
    })
  })

  it('keeps the pinned header outside the height-limited overlay pane', () => {
    useUIStore.setState({ pinnedSessions: [file] })
    const { container } = render(<SidebarPinnedSessionsDrawer />)
    const pane = screen.getByText('Pinned task').closest<HTMLElement>('.overlay-scroll-pane')!
    expect(pane).toHaveClass('max-h-[min(216px,20vh)]', 'overflow-y-auto', 'pr-3')
    expect(container.querySelector('.scrollbar-overlay')).toBeNull()
    const host = pane.parentElement!
    expect(host).toHaveClass('overlay-scroll-host')
    expect(host).not.toContainElement(screen.getByRole('button', { expanded: true }))
    expect(host.querySelector(':scope > .overlay-scrollbar-rail > .overlay-scrollbar-rail__thumb')).toHaveClass('opacity-0')
  })

  it('shows only non-archived pins and removes the entire section when none remain', () => {
    const { container } = render(<SidebarPinnedSessionsDrawer />)
    expect(container).toBeEmptyDOMElement()

    act(() => useUIStore.setState({ pinnedSessions: [file, archivedFile], archivedSessions: [archivedFile] }))
    expect(screen.getByText('Pinned task')).toBeInTheDocument()
    expect(screen.getByRole('button', { expanded: true }).lastElementChild).toHaveTextContent(/^1$/)
    act(() => useUIStore.setState({ archivedSessions: [file, archivedFile] }))
    expect(container).toBeEmptyDOMElement()
    act(() => useUIStore.setState({ archivedSessions: [archivedFile] }))
    expect(screen.getByText('Pinned task')).toBeInTheDocument()
    act(() => useUIStore.setState({ sidebarCollapsed: true }))
    expect(container).toBeEmptyDOMElement()
    act(() => useUIStore.setState({ sidebarCollapsed: false }))
    expect(screen.getByText('Pinned task')).toBeInTheDocument()
    act(() => useUIStore.setState({ pinnedSessions: [] }))
    expect(container).toBeEmptyDOMElement()
  })

  it.each(['click', 'Enter', 'Space'])('unpins with %s without opening or deleting the session', async (action) => {
    const user = userEvent.setup()
    useUIStore.setState({ pinnedSessions: [file] })
    render(<SidebarPinnedSessionsDrawer />)
    const row = screen.getByRole('button', { name: /Pinned task/ })
    const unpin = screen.getByRole('button', { name: 'Unpin session' })
    expect(unpin).toHaveAttribute('title', 'Unpin session')
    expect(row.querySelectorAll('svg')).toHaveLength(1)
    const pin = unpin.querySelector('svg')
    expect(pin).toHaveAttribute('viewBox', '0 0 16 16')
    expect(pin).toHaveAttribute('fill', 'currentColor')
    if (action === 'click') {
      await user.hover(row)
      await user.click(unpin)
    } else {
      row.focus()
      await user.tab()
      expect(unpin).toHaveFocus()
      await user.keyboard(action === 'Space' ? ' ' : '{Enter}')
    }
    expect(useUIStore.getState().pinnedSessions).toEqual([])
    expect(useUIStore.getState().sessions).toMatchObject([{ sessionFile: file }])
    expect(activateWorkspace).not.toHaveBeenCalled()
    expect(ipcClient.invoke).toHaveBeenCalledWith('settings.set', { key: 'pinnedSessions', value: [] })
    expect(vi.mocked(ipcClient.invoke).mock.calls.map(([method]) => method)).not.toContain('session.delete')
  })

  it('keeps the title, arrow and count in order and remembers the toggled state', async () => {
    const user = userEvent.setup()
    useUIStore.setState({ pinnedSessions: [file] })
    const { unmount } = render(<SidebarPinnedSessionsDrawer />)
    const toggle = screen.getByRole('button', { expanded: true })
    const [title, arrow, countHost] = toggle.children
    expect(title).toHaveClass('sidebar-section-title')
    expect(arrow).toHaveClass('chevron-expand')
    expect(arrow).toHaveAttribute('aria-hidden', 'true')
    expect(arrow).toHaveAttribute('data-open', 'true')
    expect(countHost).toHaveTextContent(/^1$/)
    expect(countHost.firstElementChild).toHaveClass('text-[10px]', 'tabular-nums', 'text-foreground-secondary/60')
    await user.click(title)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(arrow).toHaveAttribute('data-open', 'false')
    expect(localStorage.getItem(openKey)).toBe('0')
    unmount()

    render(<SidebarPinnedSessionsDrawer />)
    const restored = screen.getByRole('button', { expanded: false })
    expect(screen.queryByText('Pinned task')).toBeNull()
    restored.focus()
    await user.keyboard(' ')
    expect(restored).toHaveAttribute('aria-expanded', 'true')
    expect(restored.querySelector('.chevron-expand')).toHaveAttribute('data-open', 'true')
    expect(localStorage.getItem(openKey)).toBe('1')
    fireEvent.click(screen.getByText('Pinned task'))
    expect(activateWorkspace).toHaveBeenCalledWith('/workspace/pi-app', { sessionId: 's1', sessionFile: file })
  })

  it('repairs legacy id-prefixed pinned metadata by fetching the real session title', async () => {
    const badId = 'abcd1234-0000-4000-8000-000000000000'
    vi.mocked(ipcClient.invoke).mockImplementation(async (channel: string) => {
      if (channel === 'session.prepare') {
        return {
          sessionId: badId,
          sessionFile: file,
          workspaceId: '/workspace/pi-app',
          title: 'Real pinned title',
        }
      }
      return {}
    })
    useUIStore.setState({
      sessions: [],
      pinnedSessions: [file],
      pinnedSessionMeta: {
        [file]: {
          sessionFile: file,
          sessionId: badId,
          workspacePath: '/workspace/pi-app',
          title: badId.slice(0, 8),
          kind: 'project',
          pinnedAt: 1,
        },
      },
    })
    render(<SidebarPinnedSessionsDrawer />)
    expect(await screen.findByText('Real pinned title')).toBeInTheDocument()
    expect(screen.queryByText('abcd1234')).toBeNull()
    expect(useUIStore.getState().pinnedSessionMeta[file]?.title).toBe('Real pinned title')
  })
})

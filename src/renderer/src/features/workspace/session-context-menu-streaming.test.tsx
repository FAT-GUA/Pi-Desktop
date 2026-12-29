import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import { ProjectSessionTree } from './project-sidebar-rows'
import { SessionContextMenuPortal } from './session-context-menu'
import { useSessionContextMenu } from './use-session-context-menu'
import type { SessionItem } from './project-sidebar-types'

const workspaceMocks = vi.hoisted(() => ({
  activateWorkspace: vi.fn(async () => {}),
  switchSessionInPlace: vi.fn(async () => {}),
}))
const invokeMock = vi.hoisted(() => vi.fn(async (_method: unknown, _req?: unknown): Promise<unknown> => ({ ok: true })))

vi.mock('@renderer/lib/activate-workspace', () => workspaceMocks)
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: (method: unknown, req?: unknown) => invokeMock(method, req) },
}))
vi.mock('@renderer/features/timeline/tool-card-registry', () => ({
  useToolCardCatalogReady: () => true,
}))

const SESSION_FILE = '/proj/a/s1.jsonl'
const OTHER_SESSION_FILE = '/proj/a/s2.jsonl'

const initialSessions: SessionItem[] = [
  { sessionId: 's1', sessionFile: SESSION_FILE, title: 'Streaming conversation', updatedAt: 100, modelId: 'm' },
  { sessionId: 's2', sessionFile: OTHER_SESSION_FILE, title: 'Other conversation', updatedAt: 90, modelId: 'm' },
]

function SidebarMenuHarness({ sessions }: { sessions: SessionItem[] }) {
  const sessionMenu = useSessionContextMenu(() => {})
  return (
    <>
      <div data-testid="timeline-scroller" />
      <ProjectSessionTree
        workspacePath="/proj/a"
        projectSessions={sessions}
        loading={false}
        currentWorkspace="/proj/current"
        currentSessionId={null}
        onSessionContextMenu={sessionMenu.open}
      />
      <SessionContextMenuPortal
        menu={sessionMenu.menu}
        onClose={sessionMenu.close}
        onSessionsChange={() => {}}
      />
    </>
  )
}

async function flushDismissListeners(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  workspaceMocks.activateWorkspace.mockClear()
  workspaceMocks.switchSessionInPlace.mockClear()
  invokeMock.mockClear()
  useUIStore.setState({
    currentWorkspace: '/proj/current',
    currentSessionId: null,
    historySessionFile: null,
    sessions: [],
    timelineItems: [],
    subagentSessionGroup: null,
    sessionAttention: {},
    pinnedSessions: [],
    pinnedSessionMeta: {},
    archivedSessions: [],
    archivedSessionMeta: {},
    sidebarCollapsed: false,
  })
})

describe('SessionContextMenu during live session updates', () => {
  it('stays open through streaming scrolls and session refreshes, then pins the original session', async () => {
    const { rerender } = render(<SidebarMenuHarness sessions={initialSessions} />)
    fireEvent.contextMenu(screen.getByText('Streaming conversation'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await flushDismissListeners()

    // Streaming tokens / tool updates auto-scroll the timeline pane.
    fireEvent.scroll(screen.getByTestId('timeline-scroller'))
    expect(screen.getByRole('menu')).toBeInTheDocument()

    // Streaming tool state changes and the refreshed list re-renders the sidebar rows.
    act(() => {
      useUIStore.setState({
        sessionAttention: { [SESSION_FILE]: 'working' },
        timelineItems: [{ id: 'tool-1', type: 'tool-call', toolCallId: 'tool-1', toolName: 'bash' } as never],
      })
    })
    rerender(
      <SidebarMenuHarness
        sessions={[
          { ...initialSessions[1], updatedAt: 200 },
          { ...initialSessions[0], title: 'Streaming conversation (updated)', updatedAt: 150 },
        ]}
      />,
    )
    expect(screen.getByRole('menu')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Pin session'))
    expect(useUIStore.getState().pinnedSessions).toEqual([SESSION_FILE])
    expect(useUIStore.getState().pinnedSessionMeta[SESSION_FILE]).toMatchObject({
      sessionId: 's1',
      workspacePath: '/proj/a',
      title: 'Streaming conversation',
    })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('reopens on another session right-click and still targets the newly clicked session', async () => {
    render(<SidebarMenuHarness sessions={initialSessions} />)
    fireEvent.contextMenu(screen.getByText('Streaming conversation'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await flushDismissListeners()

    fireEvent.contextMenu(screen.getByText('Other conversation'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Continue'))
    expect(workspaceMocks.activateWorkspace).toHaveBeenCalledWith('/proj/a', {
      sessionId: 's2',
      sessionFile: OTHER_SESSION_FILE,
    })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('closes only on an outside press or Escape', async () => {
    render(<SidebarMenuHarness sessions={initialSessions} />)

    fireEvent.contextMenu(screen.getByText('Streaming conversation'))
    await flushDismissListeners()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    fireEvent.contextMenu(screen.getByText('Streaming conversation'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})

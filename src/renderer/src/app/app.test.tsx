import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) }
})
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn(async () => ({})) },
  onAppEvent: () => () => {},
  onWorkerExit: () => () => {},
  onNotificationOpenSession: () => () => {},
}))
vi.mock('@renderer/lib/theme/background-layer', () => ({ hydrateBackgroundFromSettings: vi.fn(async () => {}) }))
vi.mock('@renderer/components/app/error-boundary', () => ({ ErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('@renderer/components/app/main-layout-shell', () => ({
  MainLayoutShell: ({ left, center, right }: { left: React.ReactNode; center: React.ReactNode; right: React.ReactNode }) => (
    <div data-testid="layout">{left}{center}{right}</div>
  ),
}))
vi.mock('@renderer/components/ui/sidebar', () => ({
  Sidebar: ({ children }: { children: React.ReactNode }) => <div data-testid="sidebar">{children}</div>,
  RightPanel: ({ children }: { children: React.ReactNode }) => <div data-testid="right-panel">{children}</div>,
}))
vi.mock('@renderer/features/workspace/project-sidebar', () => ({ ProjectSidebar: () => null }))
vi.mock('@renderer/features/workspace/sidebar-active-sessions-drawer', () => ({ SidebarActiveSessionsDrawer: () => null }))
vi.mock('@renderer/features/workspace/sidebar-pinned-sessions-drawer', () => ({ SidebarPinnedSessionsDrawer: () => null }))
vi.mock('@renderer/components/app/main-column-with-timeline-scroll', () => ({
  MainColumnWithTimelineScroll: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="main-column">{children}</div>
  ),
}))
vi.mock('@renderer/components/app/composer-dock', () => ({
  ComposerDock: ({ children, heroMode }: { children: React.ReactNode; heroMode?: boolean }) => (
    <div data-testid="composer-dock" data-hero={String(!!heroMode)}>{children}</div>
  ),
}))
vi.mock('@renderer/features/timeline/timeline-scrubber', () => ({
  TimelineScrubber: () => <div data-testid="timeline-scrubber" />,
}))
vi.mock('@renderer/features/split/split-view', () => ({
  SplitView: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@renderer/features/timeline/timeline', () => ({
  Timeline: () => <div data-testid="timeline" />,
}))
vi.mock('@renderer/features/usage/home-usage-overview', () => ({
  HomeUsageOverview: () => <div data-testid="home-usage-overview" />,
}))
vi.mock('@renderer/features/composer/composer', () => ({
  Composer: () => <div data-testid="composer" />,
}))
vi.mock('@renderer/components/app/top-bar', () => ({ TopBar: () => null }))
vi.mock('@renderer/components/app/immersive-chrome', () => ({ ImmersiveChrome: () => null }))
vi.mock('@renderer/components/app/main-chat-header', () => ({ MainChatHeader: () => null }))
vi.mock('@renderer/lib/notification-open-session', () => ({ handleNotificationOpenSession: vi.fn(async () => {}) }))
vi.mock('@renderer/features/timeline/timeline-view-jump', () => ({ requestTimelineViewEntry: vi.fn() }))
vi.mock('@renderer/lib/activate-workspace', () => ({ activateWorkspace: vi.fn(async () => {}) }))
vi.mock('@renderer/lib/ensure-workspace-worker', () => ({ ensureWorkspaceWorkerOnBoot: vi.fn(async () => {}) }))
vi.mock('@renderer/lib/composer-run-display', () => ({ refreshComposerRunDisplay: vi.fn(async () => {}) }))
vi.mock('@renderer/stores/extension-ui-store', () => ({
  useExtensionUIStore: { getState: () => ({ resetForSessionContext: vi.fn() }) },
}))
vi.mock('@renderer/lib/reload-current-session-data', () => ({
  reloadCurrentSessionData: vi.fn(async () => ({ ok: true })),
  SIDEBAR_RELOAD_EVENT: 'pi-desktop:reload-sidebar',
}))
vi.mock('@renderer/lib/right-panel-catalog', () => ({ buildAllRightPanelTabs: () => [] }))
vi.mock('@renderer/lib/use-right-panel-hidden', () => ({ useRightPanelHidden: () => false }))
vi.mock('@renderer/features/shell/right-dock', () => ({ RightDock: () => null }))
vi.mock('@renderer/lib/right-panel-runtime', () => ({
  loadNormalizedRightPanelPrefs: vi.fn(async () => ({ catalog: {}, prefs: {}, order: [] })),
  invalidateRightPanelCatalog: vi.fn(),
}))
vi.mock('@renderer/features/settings/settings-draft', () => ({
  applyUserMessageStyleToDocument: vi.fn(),
  hydrateCustomCssOverrideFromSettings: vi.fn(async () => {}),
  hydrateCustomThemeFromSettings: vi.fn(async () => {}),
  hydrateThemeFromSettings: vi.fn(async () => {}),
  watchSystemTheme: () => () => {},
}))
vi.mock('@renderer/lib/theme/apply-ui-customization', () => ({ applyUiCustomizationToDocument: vi.fn() }))
vi.mock('@renderer/lib/panel-animation-guard', () => ({ usePanelNavigationSuppression: () => false }))
vi.mock('@renderer/features/extension-ui/extension-ui-host', () => ({ ExtensionUIHost: () => null }))
vi.mock('@renderer/components/app/app-toaster', () => ({ AppToaster: () => null }))
vi.mock('@renderer/features/cli/cli-dialogs', () => ({ CliDialogs: () => null }))
vi.mock('@renderer/lib/extension-notify-policy', () => ({ markExtensionNotifyAppReady: vi.fn() }))
vi.mock('@renderer/lib/theme/render-fx-engine', () => ({ hydrateSnippetsFromDisk: vi.fn(async () => {}) }))
vi.mock('@renderer/features/shell/command-palette', () => ({
  CommandPalette: () => null,
  ShortcutsHelpSheet: () => null,
}))
vi.mock('@renderer/components/ui/empty-state', () => ({
  EmptyState: ({ title }: { title: string }) => <div data-testid="empty-state">{title}</div>,
}))
vi.mock('@renderer/components/ui/global-tooltip-host', () => ({ GlobalTooltipHost: () => null }))
vi.mock('@renderer/components/app/ui-zoom-hud', () => ({ UiZoomHud: () => null }))
vi.mock('@renderer/lib/app-update-notify', () => ({ AppUpdateHost: () => null }))
vi.mock('@renderer/components/ui/close-decision-dialog', () => ({ CloseDecisionDialog: () => null }))
vi.mock('@renderer/features/shell/status-bar', () => ({ StatusBar: () => null }))
vi.mock('@renderer/lib/worker-exit-runtime', () => ({ clearExitedSessionRuntime: vi.fn() }))
vi.mock('@renderer/lib/sdk-runtime-changed', () => ({ handleSdkRuntimeChanged: vi.fn(async () => {}) }))
vi.mock('@renderer/lib/available-models-cache', () => ({ prefetchAvailableModels: vi.fn() }))
vi.mock('@renderer/lib/adapter-catalog', () => ({
  activateAdapterWorkspace: vi.fn(),
  invalidateAdapterSnapshots: vi.fn(),
  revalidateActiveAdapterCatalog: vi.fn(async () => {}),
}))
vi.mock('@renderer/hooks/use-double-escape-tree', () => ({
  useDoubleEscapeTree: () => ({
    treeOpen: false,
    setTreeOpen: vi.fn(),
    forkOpen: false,
    setForkOpen: vi.fn(),
  }),
}))
vi.mock('@renderer/features/review/use-review-git-data', () => ({
  useReviewGitData: () => ({ gitData: undefined }),
}))
vi.mock('@renderer/lib/ui-zoom', () => ({
  applyUiZoom: vi.fn(),
  createUiZoomWheelHandler: () => () => {},
  isInsideOwnZoomScope: () => false,
  matchUiZoomShortcut: () => null,
  readUiZoom: () => 1,
  stepUiZoom: vi.fn(),
}))
vi.mock('@renderer/lib/shortcut-bindings', () => ({
  matchShortcut: () => false,
  readShortcutBindings: () => ({ commandPalette: '', shortcuts: '' }),
}))
vi.mock('@renderer/features/terminal/terminal-drawer', () => ({
  TerminalDrawer: () => null,
  useTerminalShortcut: () => {},
}))
vi.mock('@renderer/features/terminal/terminal-store', () => ({
  useTerminalStore: (selector: (state: { open: boolean; height: number }) => unknown) =>
    selector({ open: false, height: 0 }),
}))

import App from './app'
import { useUIStore } from '@renderer/stores/ui-store'

function resetStore(overrides: Record<string, unknown> = {}) {
  useUIStore.setState({
    currentWorkspace: null,
    currentSessionId: null,
    historySessionFile: null,
    timelineItems: [],
    ephemeralSandboxDraft: false,
    pendingNewSessionPlaceholder: false,
    historyLoading: false,
    optimisticPendingUserText: null,
    streamingAssistantId: null,
    runState: { status: 'idle', toolCount: 0, errorCount: 0 },
    agentTurnBootstrapping: false,
    sessions: [],
    sessionsWorkspace: null,
    recentProjects: [],
    projectDisplayNames: {},
    rightPanelOrder: [],
    rightPanelCatalog: [],
    pendingExtensionConfig: null,
    modelPickerOpen: false,
    thinkingPickerOpen: false,
    fileChanges: [],
    ...overrides,
  })
}

describe('App main view home vs Timeline routing', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders ProjectHomeView and the usage overview for a clean ephemeral standalone draft', async () => {
    resetStore({
      ephemeralSandboxDraft: true,
      currentSessionId: '__ephemeral_draft__',
      currentWorkspace: null,
      historySessionFile: null,
      timelineItems: [],
      historyLoading: false,
      runState: { status: 'idle', toolCount: 0, errorCount: 0 },
      optimisticPendingUserText: null,
      streamingAssistantId: null,
      agentTurnBootstrapping: false,
    })
    render(<App />)

    expect(await screen.findByTestId('home-usage-overview')).toBeInTheDocument()
    expect(document.querySelector('.project-home-view')).toBeInTheDocument()
    expect(screen.queryByTestId('timeline')).toBeNull()
    expect(screen.getByTestId('composer-dock')).toHaveAttribute('data-hero', 'true')
    expect(screen.queryByTestId('timeline-scrubber')).toBeNull()
  })

  it.each([
    ['optimistic pending user text', { optimisticPendingUserText: 'hello' }],
    ['streaming assistant', { streamingAssistantId: 'opt-asst-1' }],
    ['non-idle run state', { runState: { status: 'running', toolCount: 0, errorCount: 0 } }],
    ['agent turn bootstrapping', { agentTurnBootstrapping: true }],
    ['history loading', { historyLoading: true }],
  ])('renders Timeline while the first ephemeral message is active (%s)', (_label, overrides) => {
    resetStore({
      ephemeralSandboxDraft: true,
      currentSessionId: '__ephemeral_draft__',
      currentWorkspace: null,
      historySessionFile: null,
      timelineItems: [],
      ...overrides,
    })
    render(<App />)

    expect(screen.getByTestId('timeline')).toBeInTheDocument()
    expect(screen.queryByTestId('home-usage-overview')).toBeNull()
    expect(document.querySelector('.project-home-view')).toBeNull()
    expect(screen.getByTestId('composer-dock')).toHaveAttribute('data-hero', 'false')
    expect(screen.getByTestId('timeline-scrubber')).toBeInTheDocument()
  })

  it('keeps Timeline for an existing non-empty project session', async () => {
    resetStore({
      currentWorkspace: '/proj',
      currentSessionId: 'session-1',
      historySessionFile: '/sessions/session-1.jsonl',
      timelineItems: [{ id: 'm1', type: 'user-message', text: 'hi', timestamp: 1 }],
      historyLoading: false,
    })
    render(<App />)

    expect(screen.getByTestId('timeline')).toBeInTheDocument()
    expect(screen.queryByTestId('home-usage-overview')).toBeNull()
    expect(document.querySelector('.project-home-view')).toBeNull()
    expect(screen.getByTestId('composer-dock')).toHaveAttribute('data-hero', 'false')
  })

  it('renders Timeline for a project new-session draft with the docked composer', async () => {
    resetStore({
      pendingNewSessionPlaceholder: true,
      currentSessionId: '__pending_new__',
      currentWorkspace: '/proj',
      timelineItems: [],
    })
    render(<App />)

    expect(screen.getByTestId('timeline')).toBeInTheDocument()
    expect(screen.queryByTestId('home-usage-overview')).toBeNull()
    expect(document.querySelector('.project-home-view')).toBeNull()
    expect(screen.getByTestId('composer-dock')).toHaveAttribute('data-hero', 'false')
  })

  it('keeps ProjectHomeView with the hero composer on the real no-session home', async () => {
    resetStore({ currentWorkspace: '/proj', currentSessionId: null, timelineItems: [], historyLoading: true })
    const { rerender } = render(<App />)

    act(() => {
      useUIStore.setState({ historyLoading: false })
    })
    rerender(<App />)

    expect(await screen.findByTestId('home-usage-overview')).toBeInTheDocument()
    expect(document.querySelector('.project-home-view')).toBeInTheDocument()
    expect(screen.queryByTestId('timeline')).toBeNull()
    expect(screen.getByTestId('composer-dock')).toHaveAttribute('data-hero', 'true')
    expect(screen.queryByTestId('timeline-scrubber')).toBeNull()
  })
})

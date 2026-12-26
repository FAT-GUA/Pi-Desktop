import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef } from 'react'
import { createSidebarShiftGuard } from '@renderer/lib/sidebar-shift-guard'
import { removePinnedSession } from '@renderer/lib/pinned-sessions'
import { cn } from '@renderer/lib/utils'
import { usePanelIntentStore } from '@renderer/stores/panel-intent-store'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '@renderer/stores/ui-store'
import { Folder, FolderOpen, Plus, Search, X } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { activateWorkspace } from '@renderer/lib/activate-workspace'
import { SidebarAnimatedCollapse } from '@renderer/components/ui/sidebar-animated-collapse'
import { OverlayScrollHost } from '@renderer/components/ui/overlay-scrollbar'
import { SidebarSectionToggle } from './sidebar-section-toggle'
import { SandboxContextMenuPortal } from './sandbox-context-menu'
import { useSandboxContextMenu } from './use-sandbox-context-menu'
import { SessionContextMenuPortal } from './session-context-menu'
import { publishSessionRename, useSessionRename } from './sidebar-session-metadata'
import { useSessionContextMenu } from './use-session-context-menu'
import { ProjectContextMenuPortal } from './project-context-menu'
import { useProjectContextMenu } from './use-project-context-menu'
import { enterBlankSession } from '@renderer/lib/blank-session-transition'
import { invalidateWorkspaceSessionList, refreshWorkspaceSessionLists } from '@renderer/lib/refresh-workspace-session-lists'
import { SIDEBAR_RELOAD_EVENT } from '@renderer/lib/reload-current-session-data'
import { normalizeSessionFileKey, sessionFilesEqual } from '@renderer/lib/session-file-key'
import {
  diskProjectName,
  isSandboxPath,
  type SandboxEntry,
  type SessionItem,
} from './project-sidebar-types'
import { matchesSessionQuery } from './project-session-tree'
import { projectFolderOrder } from './project-folder-order'
import { ProjectDiskRow, ProjectSessionTree, SandboxDialogRow, type SidebarDragProps } from './project-sidebar-rows'
import { loadArchivedState, scanAutoArchive } from '@renderer/lib/session-archive'
import { arrangeRecentProjects, dropEdgeAt, getSidebarDrag, moveItem, setSidebarDrag, type DropEdge } from './sidebar-manual-order'
import { setDragLabel } from '@renderer/features/split/split-dnd'
import { groupSidebarProjects } from './project-worktree-groups'
import { useProjectWorktrees } from './use-project-worktrees'
import { resolveProjectDisplayName, uniqueWorkspacePaths, workspacePathKey, workspacePathsEqual } from '@shared/workspace-path'
import type { GitWorktree } from '@shared/git-worktree'

const TEMP_CHATS_OPEN_KEY = 'pi-desktop:sidebar-temp-chats-open'
const PROJECTS_OPEN_KEY = 'pi-desktop:sidebar-projects-open'

function readSectionOpen(key: string, defaultOpen: boolean): boolean {
  try {
    const value = localStorage.getItem(key)
    return value === null ? defaultOpen : value === '1'
  } catch {
    return defaultOpen
  }
}

function writeSectionOpen(key: string, open: boolean): void {
  try {
    localStorage.setItem(key, open ? '1' : '0')
  } catch {
    /* storage unavailable: session-only state */
  }
}

function SidebarSectionHeader({
  kind, title, open, onToggle, query, onQueryChange, children,
}: {
  kind: 'project' | 'conversation'
  title: string
  open: boolean
  onToggle: () => void
  query: string | null
  onQueryChange: (query: string | null) => void
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  const trigger = useRef<HTMLButtonElement>(null)
  const searching = query !== null
  const label = kind === 'project' ? t('common:sidebar.searchProjects') : t('common:sidebar.searchSessions')
  const action = searching ? t('common:sidebar.clearSearch') : label
  const closeSearch = () => {
    onQueryChange(null)
    trigger.current?.focus()
  }
  return (
    <div
      className="sidebar-section-head mx-3 shrink-0"
      data-sidebar-search-open={searching ? 'true' : undefined}
      onKeyDown={(event) => {
        if (!searching || event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        closeSearch()
      }}
    >
      <SidebarSectionToggle
        title={title}
        open={open}
        onToggle={() => {
          if (searching) onQueryChange(null)
          onToggle()
        }}
        className={searching ? 'flex-initial' : 'flex-1'}
      />
      {searching && (
        <div className="app-search-box sidebar-section-search-box">
          <Search className="app-search-icon" aria-hidden />
          <input
            autoFocus
            type="search"
            className="sidebar-section-search app-search-field"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            aria-label={label}
            placeholder={label}
          />
        </div>
      )}
      <button
        type="button"
        ref={trigger}
        data-pi-slot={`sidebar-${kind}-search-trigger`}
        className="sidebar-section-action"
        title={action}
        aria-label={action}
        aria-pressed={searching}
        onClick={() => searching ? closeSearch() : onQueryChange('')}
      >
        {searching ? <X className="h-3.5 w-3.5" aria-hidden /> : <Search className="h-[15px] w-[15px]" strokeWidth={1.6} aria-hidden />}
      </button>
      {children}
    </div>
  )
}

export function ProjectSidebar({
  onOpenProject,
  openProjectLabel,
}: {
  onOpenProject: () => void
  openProjectLabel: string
}) {
  const { t } = useTranslation()
  const collapsed = useUIStore((s) => s.sidebarCollapsed)
  const showBrand = useUIStore((s) => s.uiCustomization.shellSidebarShowBrand)
  const showNewChat = useUIStore((s) => s.uiCustomization.shellSidebarShowNewChat)
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const ephemeralSandboxDraft = useUIStore((s) => s.ephemeralSandboxDraft)
  const recentProjects = useUIStore((s) => s.recentProjects)
  const projectDisplayNames = useUIStore((s) => s.projectDisplayNames)
  const historySessionFile = useUIStore((s) => s.historySessionFile)
  const timelineEmpty = useUIStore((s) => s.timelineItems.length === 0)
  const historyLoading = useUIStore((s) => s.historyLoading)
  const archivedSessions = useUIStore((s) => s.archivedSessions)
  const archiveMeta = useUIStore((s) => s.archivedSessionMeta)
  const sessions = useUIStore((s) => s.sessions)
  const sessionsWorkspace = useUIStore((s) => s.sessionsWorkspace)
  const currentKey = workspacePathKey(currentWorkspace)
  const currentSessionId = useUIStore((s) => s.currentSessionId)
  const [archivedWorkspaceKeys, setArchivedWorkspaceKeys] = useState<Set<string> | null>(null)
  const recentRequest = useRef(0)
  const [sessionsByWorkspace, setSessionsByWorkspace] = useState<Record<string, SessionItem[]>>({})
  const [loadingSessionPaths, setLoadingSessionPaths] = useState<Set<string>>(() => new Set())
  const [sessionErrors, setSessionErrors] = useState<Record<string, string>>({})
  const [repositoryOpen, setRepositoryOpen] = useState<Record<string, boolean>>({})
  const [sandboxes, setSandboxes] = useState<SandboxEntry[]>([])
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set())
  const [recentProjectsFixedOrder, setRecentProjectsFixedOrder] = useState(false)
  const [projectDrop, setProjectDrop] = useState<{ key: string; edge: DropEdge } | null>(null)
  // Temporary chats start collapsed (remembered); they open by themselves when the active
  // conversation lives there (new temp chat / opened sandbox) so it is never hidden.
  const [conversationsOpen, setConversationsOpen] = useState(() => readSectionOpen(TEMP_CHATS_OPEN_KEY, false))
  const autoOpenedRef = useRef(false)
  const rememberConversationsOpen = useCallback((next: boolean) => {
    autoOpenedRef.current = false
    setConversationsOpen(next)
    writeSectionOpen(TEMP_CHATS_OPEN_KEY, next)
  }, [])
  const [projectsOpen, setProjectsOpen] = useState(() => readSectionOpen(PROJECTS_OPEN_KEY, true))
  // null closes the field; even an empty field temporarily opens just its own section.
  const [projectQuery, setProjectQuery] = useState<string | null>(null)
  const [conversationQuery, setConversationQuery] = useState<string | null>(null)
  const activeProjectQuery = projectQuery?.trim() ?? ''
  const activeConversationQuery = conversationQuery?.trim().toLowerCase() ?? ''
  const projectSearchActive = activeProjectQuery.length > 0
  const projectsExpanded = projectsOpen || projectQuery !== null
  const conversationsExpanded = conversationsOpen || conversationQuery !== null
  const [projectsPresent, setProjectsPresent] = useState(projectsExpanded)
  // Keep exiting rows constrained; their natural height would push the conversations offscreen.
  const reserveProjectSpace = projectsExpanded || projectsPresent

  const projectPaths = useMemo(() => {
    const base = recentProjects.filter((path) => !isSandboxPath(path))
    const current = currentWorkspace && !isSandboxPath(currentWorkspace) ? currentWorkspace : null
    // Main already drops projects whose sessions are all archived. Do not re-add the
    // current workspace when it is not in that list, otherwise an all-archived project
    // would stay visible (and its archived session would stay reachable).
    const currentVisible = current && base.some((path) => workspacePathsEqual(path, current)) ? current : null
    return projectFolderOrder(base, currentVisible, recentProjectsFixedOrder)
  }, [recentProjects, currentWorkspace, recentProjectsFixedOrder])
  const { listings, missingPaths, failed: worktreesFailed, refresh: refreshWorktrees } = useProjectWorktrees(projectPaths)
  const projectGroups = useMemo(() => groupSidebarProjects(
    projectPaths.filter((path) => !missingPaths.has(workspacePathKey(path))),
    archivedWorkspaceKeys ? listings : [], archivedWorkspaceKeys,
  ), [projectPaths, listings, missingPaths, archivedWorkspaceKeys])
  const diskPaths = useMemo(() => projectGroups.flatMap((group) => group.projects.map((project) => project.path)), [projectGroups])
  const activeRepository = projectGroups.find((group) => group.repositoryPath && group.projects.some((project) => workspacePathsEqual(project.path, currentWorkspace)))?.key

  useEffect(() => {
    if (activeRepository) setRepositoryOpen((previous) => ({ ...previous, [activeRepository]: true }))
  }, [activeRepository, currentKey])

  const refreshSandboxes = useCallback(() => {
    ipcClient
      .invoke('workspace.sandbox.list')
      .then((r) => setSandboxes(r?.sandboxes || []))
      .catch(() => setSandboxes([]))
  }, [])

  const sandboxMenu = useSandboxContextMenu(refreshSandboxes)

  const loadWorkspaceSessions = useCallback(async (workspaceId: string) => {
    if (!workspaceId || isSandboxPath(workspaceId)) return
    const key = workspacePathKey(workspaceId)
    setLoadingSessionPaths((previous) => new Set(previous).add(key))
    try {
      await refreshWorkspaceSessionLists({ workspaceIds: [workspaceId] })
    } finally {
      setLoadingSessionPaths((previous) => {
        const next = new Set(previous)
        next.delete(key)
        return next
      })
    }
  }, [])

  const refreshSessionsAfterMutation = useCallback(
    (workspacePath?: string) => {
      const targetPath = workspacePath || useUIStore.getState().currentWorkspace
      if (targetPath && !isSandboxPath(targetPath)) {
        void loadWorkspaceSessions(targetPath)
        return
      }
      void refreshWorkspaceSessionLists()
    },
    [loadWorkspaceSessions],
  )

  /**
   * 重命名只改标题，列表顺序不变：本地原地更新，避免整列表重拉引起的重渲染闪烁。
   * 主进程已把新标题写入 JSONL，后续任意一次刷新都会读到一致的值。
   */
  const applySessionRenamed = useCallback(
    (payload: { sessionFile: string; title: string; workspacePath: string }) => {
      const { sessionFile, title, workspacePath } = payload
      const applyTitle = (items: SessionItem[]) => {
        let changed = false
        const next = items.map((s) => {
          if (s.sessionFile && sessionFilesEqual(s.sessionFile, sessionFile)) {
            changed = true
            return { ...s, title }
          }
          return s
        })
        return changed ? next : items
      }
      setSessionsByWorkspace((previous) => {
        const key = workspacePathKey(workspacePath)
        const current = previous[key]
        if (!current) return previous
        const next = applyTitle(current)
        return next === current ? previous : { ...previous, [key]: next }
      })
      if (workspacePathsEqual(workspacePath, useUIStore.getState().currentWorkspace)) {
        useUIStore.setState((state) => {
          const next = applyTitle(state.sessions)
          return next === state.sessions ? {} : { sessions: next }
        })
      }
    },
    [],
  )

  useSessionRename(applySessionRenamed)

  /**
   * 删除确认后立即从侧栏移除条目：删除 IPC 要等 worker 重建 runtime，先给用户即时反馈，
   * 删除完成或失败后再以整列表刷新校准。
   */
  const applySessionRemoved = useCallback(
    (payload: { sessionFile: string; workspacePath: string }) => {
      const { sessionFile, workspacePath } = payload
      const removeByFile = (items: SessionItem[]) =>
        items.filter((s) => !(s.sessionFile && sessionFilesEqual(s.sessionFile, sessionFile)))
      setSessionsByWorkspace((previous) => {
        const key = workspacePathKey(workspacePath)
        const current = previous[key]
        if (!current) return previous
        const next = removeByFile(current)
        return next.length === current.length ? previous : { ...previous, [key]: next }
      })
      if (workspacePathsEqual(workspacePath, useUIStore.getState().currentWorkspace)) {
        useUIStore.setState((state) => {
          const next = removeByFile(state.sessions)
          return next.length === state.sessions.length ? {} : { sessions: next }
        })
      }
      removePinnedSession(sessionFile)
    },
    [],
  )

  // Judge by the path, not by the loaded list: a temp chat's first message moves the view into a
  // sandbox that is listed only once its session is bound, and in that gap the section folded away.
  const activeInTempChats = !!ephemeralSandboxDraft || (!!currentWorkspace && isSandboxPath(currentWorkspace))
  // Auto-open is not remembered — only the user's own toggles are — and it folds back once the
  // active conversation leaves temp chats (the app starts in a temp-chat draft).
  const conversationsOpenRef = useRef(conversationsOpen)
  conversationsOpenRef.current = conversationsOpen
  useEffect(() => {
    if (activeInTempChats) {
      if (conversationsOpenRef.current) return
      autoOpenedRef.current = true
      setConversationsOpen(true)
    } else if (autoOpenedRef.current) {
      autoOpenedRef.current = false
      setConversationsOpen(false)
    }
  }, [activeInTempChats])

  const sessionMenu = useSessionContextMenu(refreshSessionsAfterMutation)
  useEffect(() => {
    let cancelled = false
    const initialPins = useUIStore.getState().pinnedSessions
    void Promise.all([
      ipcClient.invoke('settings.get', { key: 'pinnedSessions' }).catch(() => null),
      ipcClient.invoke('settings.get', { key: 'pinnedSessionMeta' }).catch(() => null),
    ]).then(([sRes, mRes]) => {
      if (cancelled) return
      const savedList = Array.isArray(sRes?.settings?.pinnedSessions)
        ? (sRes.settings.pinnedSessions as string[])
        : []
      const savedMeta =
        mRes?.settings?.pinnedSessionMeta && typeof mRes.settings.pinnedSessionMeta === 'object'
          ? (mRes.settings.pinnedSessionMeta as Record<string, import('@renderer/stores/ui-store-types').PinnedSessionRecord>)
          : {}
      const cur = useUIStore.getState()
      // Delayed startup reads must not re-pin archived or manually removed files.
      const archived = new Set(cur.archivedSessions.map(normalizeSessionFileKey))
      const pins = cur.pinnedSessions.length || initialPins.length ? cur.pinnedSessions : savedList
      const mergedList = pins.filter((file) => !archived.has(normalizeSessionFileKey(file)))
      if (!mergedList.length) return
      const meta = Object.fromEntries(Object.entries(savedMeta).filter(([key, pin]) =>
        !archived.has(normalizeSessionFileKey(key)) && !archived.has(normalizeSessionFileKey(pin?.sessionFile)),
      ))
      cur.setPinnedSessions(mergedList, { ...meta, ...cur.pinnedSessionMeta })
    })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    void loadArchivedState()
  }, [])

  // Auto-archive inactive sessions on startup and periodically (7 / 14 / 30 days setting).
  useEffect(() => {
    const run = () => { void scanAutoArchive().then((count) => { if (count > 0) window.dispatchEvent(new CustomEvent('pi-desktop:sidebar-reload')) }) }
    run()
    const timer = window.setInterval(run, 10 * 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const onChanged = () => refreshSandboxes()
    window.addEventListener('pi-desktop:sandboxes-changed', onChanged)
    return () => window.removeEventListener('pi-desktop:sandboxes-changed', onChanged)
  }, [refreshSandboxes])

  const reloadSidebarSettings = useCallback((refresh = false) => {
    const request = ++recentRequest.current
    ipcClient
      .invoke('settings.get', { key: 'recentProjects', ...(refresh ? { refresh: true } : {}) })
      .then((res) => {
        if (request !== recentRequest.current) return
        if (workspacePathKey(useUIStore.getState().currentWorkspace) !== workspacePathKey(currentWorkspace)) return
        const list = res?.settings?.recentProjects as string[] | undefined
        if (list) {
          setArchivedWorkspaceKeys(new Set(res.allArchivedWorkspaceKeys || []))
          const diskOnly = list.filter((p) => !isSandboxPath(p))
          // Main filters out projects whose sessions are all archived. Do not re-add the
          // current workspace unconditionally, or an all-archived project would stay visible.
          const next = uniqueWorkspacePaths(diskOnly)
          useUIStore.setState((state) => {
            // 顺序/内容无变化时保持引用稳定，避免固定顺序下每次切换工作区都触发整个侧栏重渲染
            const prev = state.recentProjects
            if (prev.length === next.length && prev.every((p, i) => p === next[i])) return {}
            return { recentProjects: next }
          })
        }
      })
      .catch(() => {})
    ipcClient
      .invoke('settings.get', { key: 'recentProjectsFixedOrder' })
      .then((res) => {
        const v = res?.settings?.recentProjectsFixedOrder === true
        setRecentProjectsFixedOrder(v)
      })
      .catch(() => {})
    ipcClient
      .invoke('settings.get', { key: 'projectDisplayNames' })
      .then((res) => {
        const names = res?.settings?.projectDisplayNames as Record<string, string> | undefined
        if (names && typeof names === 'object') {
          useUIStore.setState({ projectDisplayNames: names })
        }
      })
      .catch(() => {})
  }, [currentWorkspace])

  const handleProjectListChange = useCallback(() => {
    refreshWorktrees()
    reloadSidebarSettings()
    refreshSessionsAfterMutation()
  }, [refreshWorktrees, reloadSidebarSettings, refreshSessionsAfterMutation])
  const projectMenu = useProjectContextMenu(handleProjectListChange)

  useEffect(() => {
    refreshSandboxes()
    reloadSidebarSettings()
  }, [refreshSandboxes, reloadSidebarSettings])

  // Archive / restore / delete mutations dispatch this event; refresh archived state first so
  // archived sessions leave the conversation view and all-archived projects leave the list.
  useEffect(() => {
    const onReload = (event: Event) => {
      const policySaved = (event as CustomEvent).detail?.archivePolicySaved === true
      const workspace = useUIStore.getState().currentWorkspace
      if (workspace) invalidateWorkspaceSessionList(workspace)
      void loadArchivedState().then(() => {
        reloadSidebarSettings(policySaved)
        refreshSessionsAfterMutation()
      })
    }
    window.addEventListener('pi-desktop:sidebar-reload', onReload)
    return () => window.removeEventListener('pi-desktop:sidebar-reload', onReload)
  }, [reloadSidebarSettings, refreshSessionsAfterMutation])

  useEffect(() => {
    const onSettingsChanged = (event: Event) => {
      const detail = (event as CustomEvent).detail as { key?: string } | undefined
      if (
        !detail?.key ||
        detail.key === 'recentProjects' ||
        detail.key === 'recentProjectsFixedOrder' ||
        detail.key === 'projectDisplayNames'
      ) {
        reloadSidebarSettings()
      }
    }
    window.addEventListener('pi-desktop:settings-changed', onSettingsChanged)
    return () => window.removeEventListener('pi-desktop:settings-changed', onSettingsChanged)
  }, [reloadSidebarSettings])

  // The top-right reload button also refreshes projects, worktrees and open session lists.
  const refreshProjects = useRef<() => void>(() => {})
  refreshProjects.current = () => {
    refreshWorktrees()
    reloadSidebarSettings(true)
    refreshSandboxes()
    const visible = diskPaths.filter((path) => expandedPaths.has(workspacePathKey(path)))
    void refreshWorkspaceSessionLists({ workspaceIds: visible })
  }
  useEffect(() => {
    const onReload = () => refreshProjects.current()
    window.addEventListener(SIDEBAR_RELOAD_EVENT, onReload)
    window.addEventListener('pi-desktop:git-branch-switched', refreshWorktrees)
    const offGit =
      typeof window.piDesktop?.onGitWorkspaceChanged === 'function'
        ? window.piDesktop.onGitWorkspaceChanged(refreshWorktrees)
        : () => {}
    return () => {
      window.removeEventListener(SIDEBAR_RELOAD_EVENT, onReload)
      window.removeEventListener('pi-desktop:git-branch-switched', refreshWorktrees)
      if (typeof offGit === 'function') offGit()
    }
  }, [refreshWorktrees])

  // Current project only on startup / workspace switch — never every recent project.
  useEffect(() => {
    if (!currentWorkspace || isSandboxPath(currentWorkspace)) return
    const frame = requestAnimationFrame(() => {
      setExpandedPaths((previous) => {
        if (previous.has(currentKey)) return previous
        return new Set(previous).add(currentKey)
      })
      void loadWorkspaceSessions(currentWorkspace)
    })
    return () => cancelAnimationFrame(frame)
  }, [currentWorkspace, currentKey, loadWorkspaceSessions])

  useEffect(() => {
    const onWorkspaceSessions = (event: Event) => {
      const { workspaceId, sessions: list, error } = (event as CustomEvent).detail as {
        workspaceId: string
        sessions?: SessionItem[]
        error?: string
      }
      const key = workspacePathKey(workspaceId)
      setSessionErrors((previous) => ({ ...previous, [key]: list ? '' : error || t('common:sidebar.sessionReadFailed') }))
      if (list) setSessionsByWorkspace((previous) => ({ ...previous, [key]: list }))
    }
    window.addEventListener('pi-desktop:workspace-sessions', onWorkspaceSessions)
    return () => window.removeEventListener('pi-desktop:workspace-sessions', onWorkspaceSessions)
  }, [t])

  const handleNewSandboxDialog = () => {
    // A second new chat can start while the previous draft is already active.
    if (!conversationsOpen) {
      autoOpenedRef.current = true
      setConversationsOpen(true)
    }
    enterBlankSession('ephemeral-sandbox')
    void import('@renderer/lib/composer-run-display').then((m) => m.refreshComposerRunDisplay())
  }

  const openSandboxDialog = async (box: SandboxEntry) => {
    try {
      let sessionId = box.sessionId
      let sessionFile = box.sessionFile
      if (!sessionId || !sessionFile) {
        const listRes = await ipcClient.invoke('session.list', { workspaceId: box.path })
        const latest = ((listRes?.sessions || []) as SessionItem[]).find((s) => s.sessionId && s.sessionFile)
        if (!latest?.sessionFile) {
          refreshSandboxes()
          return
        }
        sessionId = latest.sessionId
        sessionFile = latest.sessionFile
      }
      if (box.path === currentWorkspace && currentSessionId === sessionId && !ephemeralSandboxDraft) return
      await activateWorkspace(box.path, { sessionId, sessionFile })
    } catch (e) {
      console.error('[ProjectSidebar] open sandbox failed:', e)
    }
  }

  const handleNewSessionInProject = async (workspacePath: string) => {
    if (!workspacePath || isSandboxPath(workspacePath)) return
    try {
      if (!workspacePathsEqual(workspacePath, currentWorkspace)) {
        await activateWorkspace(workspacePath, { preferHome: true })
      } else {
        enterBlankSession('pending-project')
        void import('@renderer/lib/composer-run-display').then((m) => m.refreshComposerRunDisplay())
      }
      setExpandedPaths((prev) => new Set(prev).add(workspacePathKey(workspacePath)))
    } catch (e) {
      console.error('New session (home) failed:', e)
    }
  }

  useEffect(() => {
    if (!currentWorkspace || isSandboxPath(currentWorkspace)) return
    if (!workspacePathsEqual(sessionsWorkspace, currentWorkspace)) return
    setSessionsByWorkspace((previous) => previous[currentKey] === sessions ? previous : { ...previous, [currentKey]: sessions })
  }, [currentWorkspace, currentKey, sessionsWorkspace, sessions])

  const mergedSessionsByWorkspace = useMemo(() => {
    const next = { ...sessionsByWorkspace }
    if (currentWorkspace && !isSandboxPath(currentWorkspace) && workspacePathsEqual(sessionsWorkspace, currentWorkspace)) {
      next[currentKey] = sessions
    }
    return next
  }, [sessionsByWorkspace, currentWorkspace, currentKey, sessionsWorkspace, sessions])

  // Settings applies the new archive list BEFORE sidebar-reload. Keep the old
  // metadata to locate partial restores even after restoreSessionLocal drops it.
  const previousArchive = useRef({ archivedSessions, archiveMeta, archivedWorkspaceKeys })
  useEffect(() => {
    const previous = previousArchive.current
    previousArchive.current = { archivedSessions, archiveMeta, archivedWorkspaceKeys }
    const restored = new Set<string>()
    if (previous.archivedWorkspaceKeys && archivedWorkspaceKeys && previous.archivedWorkspaceKeys !== archivedWorkspaceKeys) {
      for (const key of previous.archivedWorkspaceKeys) {
        if (!archivedWorkspaceKeys.has(key)) restored.add(key)
      }
    }
    if (previous.archivedSessions !== archivedSessions && previous.archivedSessions.length) {
      const remaining = new Set(archivedSessions.map(normalizeSessionFileKey))
      const removed = new Set(previous.archivedSessions.map(normalizeSessionFileKey).filter((key) => !remaining.has(key)))
      for (const [file, meta] of Object.entries(previous.archiveMeta)) {
        if (!removed.has(normalizeSessionFileKey(meta?.sessionFile || file))) continue
        const key = workspacePathKey(meta?.workspacePath)
        // All-archived workspaces reopen via main's visibility result above.
        if (key && !previous.archivedWorkspaceKeys?.has(key)) restored.add(key)
      }
    }
    // sidebar-reload already refreshes the current workspace.
    restored.delete(currentKey)
    if (!restored.size) return
    for (const key of restored) invalidateWorkspaceSessionList(key)
    const discard = <T,>(cache: Record<string, T>) => {
      const next = { ...cache }
      for (const key of restored) delete next[key]
      return next
    }
    setSessionsByWorkspace(discard)
    setSessionErrors(discard)
    const reopened = diskPaths.filter((path) => {
      const key = workspacePathKey(path)
      return restored.has(key) && (expandedPaths.has(key) || projectSearchActive)
    })
    if (reopened.length) void refreshWorkspaceSessionLists({ workspaceIds: reopened })
  }, [archivedSessions, archiveMeta, archivedWorkspaceKeys, diskPaths, expandedPaths, currentKey, projectSearchActive])

  // Read one uncached checkout at a time. A cleared query stops the queue, and failures
  // stay on the explicit Retry path instead of being requested again on every keystroke.
  const nextSearchPath = projectSearchActive ? diskPaths.find((path) => {
    const key = workspacePathKey(path)
    return !(key in mergedSessionsByWorkspace) && !sessionErrors[key]
  }) : undefined
  useEffect(() => {
    if (nextSearchPath) void loadWorkspaceSessions(nextSearchPath)
  }, [nextSearchPath, loadWorkspaceSessions])

  const visiblePaths = useMemo(() => {
    if (!activeProjectQuery) return null
    const archived = new Set(archivedSessions.map(normalizeSessionFileKey).filter(Boolean))
    return new Set(diskPaths.filter((path) => {
      const key = workspacePathKey(path)
      return sessionErrors[key] || mergedSessionsByWorkspace[key]?.some((session) =>
        !archived.has(normalizeSessionFileKey(session.sessionFile)) && matchesSessionQuery(session, activeProjectQuery),
      )
    }))
  }, [activeProjectQuery, diskPaths, sessionErrors, mergedSessionsByWorkspace, archivedSessions])
  const visibleSandboxes = activeConversationQuery
    ? sandboxes.filter((box) => box.label.toLowerCase().includes(activeConversationQuery))
    : sandboxes

  /** Drop a top-level project or repository group next to another and save the stored order. */
  const reorderProjects = async (fromKey: string, targetKey: string, edge: DropEdge) => {
    const items = projectGroups.map((group) => ({ key: group.key, paths: group.projects.map((project) => project.path) }))
    const moved = moveItem(items, items.findIndex((item) => item.key === fromKey), items.findIndex((item) => item.key === targetKey), edge)
    if (moved === items) return
    const order = moved.map((item) => item.paths)
    useUIStore.setState((state) => ({ recentProjects: arrangeRecentProjects(state.recentProjects, order) }))
    try {
      // Rearrange the list as the main process has it now, so a project it just added stays.
      const res = await ipcClient.invoke('settings.get', { key: 'recentProjects' })
      const stored = res?.settings?.recentProjects as string[] | undefined
      if (stored) await ipcClient.invoke('settings.set', { key: 'recentProjects', value: arrangeRecentProjects(stored, order) })
    } catch (e) {
      console.error('[ProjectSidebar] saving project order failed:', e)
    } finally {
      window.dispatchEvent(new CustomEvent('pi-desktop:settings-changed', { detail: { key: 'recentProjects' } }))
    }
  }

  const projectDragProps = (groupKey: string, label: string): SidebarDragProps | undefined => projectSearchActive ? undefined : {
    draggable: true,
    'data-drop-edge': projectDrop?.key === groupKey ? projectDrop.edge : undefined,
    onDragStart: (e) => {
      e.dataTransfer.effectAllowed = 'move'
      setDragLabel(e, label)
      setSidebarDrag({ kind: 'project', key: groupKey })
    },
    onDragEnd: () => {
      setSidebarDrag(null)
      setProjectDrop(null)
    },
    onDragOver: (e) => {
      const drag = getSidebarDrag()
      if (drag?.kind !== 'project' || drag.key === groupKey) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      const edge = dropEdgeAt(e)
      setProjectDrop((previous) => previous?.key === groupKey && previous.edge === edge ? previous : { key: groupKey, edge })
    },
    onDragLeave: (e) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
      setProjectDrop((previous) => previous?.key === groupKey ? null : previous)
    },
    onDrop: (e) => {
      const drag = getSidebarDrag()
      if (drag?.kind !== 'project' || drag.key === groupKey) return
      e.preventDefault()
      setProjectDrop(null)
      setSidebarDrag(null)
      void reorderProjects(drag.key, groupKey, dropEdgeAt(e))
    },
  }

  const toggleProjectExpanded = (key: string, path: string) => {
    if (projectSearchActive) return
    const willExpand = !expandedPaths.has(key)
    setExpandedPaths((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
    if (willExpand && !(key in mergedSessionsByWorkspace)) void loadWorkspaceSessions(path)
  }

  const renderProject = (project: GitWorktree, grouped: boolean, repositoryPath?: string | null, siblingPaths?: string[], headerDragProps?: SidebarDragProps) => {
    const { path } = project
    const key = workspacePathKey(path)
    const open = projectSearchActive || expandedPaths.has(key)
    const rows = mergedSessionsByWorkspace[key] || []
    const fallbackName = grouped && project.isMain ? t('common:sidebar.mainWorktree') : diskProjectName(path)
    const displayName = resolveProjectDisplayName(projectDisplayNames, path, fallbackName, { grouped })
    return <ProjectDiskRow
      key={key}
      path={path}
      name={displayName}
      branch={project.detached ? t('common:sidebar.detachedWorktree') : project.branch}
      worktree={grouped}
      active={workspacePathsEqual(path, currentWorkspace)}
      open={open}
      onOpenProject={() => {
        // Clicking a project only expands/collapses its session list; it never opens a session.
        toggleProjectExpanded(key, path)
      }}
      onToggleOpen={() => {
        toggleProjectExpanded(key, path)
      }}
      onNewSession={() => void handleNewSessionInProject(path)}
      headerDragProps={headerDragProps}
      onProjectContextMenu={(event) =>
        projectMenu.open(event, path, displayName, {
          repositoryPath: repositoryPath || path,
          isSecondaryWorktree: grouped && !project.isMain,
          siblingPaths,
        })
      }
      onBranchSwitched={refreshWorktrees}
      sessionTree={<ProjectSessionTree
        workspacePath={path}
        projectSessions={rows}
        searchQuery={activeProjectQuery}
        loading={loadingSessionPaths.has(key) && rows.length === 0}
        error={sessionErrors[key]}
        onRetry={() => void loadWorkspaceSessions(path)}
        currentWorkspace={currentWorkspace}
        currentSessionId={currentSessionId}
        onSessionContextMenu={(event, payload) => sessionMenu.open(event, payload)}
      />}
    />
  }

  const sidebarContainerRef = useRef<HTMLDivElement>(null)
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null)
  useEffect(() => {
    const el = sidebarContainerRef.current
    if (!el) return
    const guard = createSidebarShiftGuard(el)
    shiftGuardRef.current = guard
    return () => {
      guard.dispose()
      shiftGuardRef.current = null
    }
  }, [collapsed])
  useLayoutEffect(() => {
    shiftGuardRef.current?.update()
  })

  const isNewChatActive = !historySessionFile && timelineEmpty && !historyLoading

  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1 py-1">
        <button
          type="button"
          onClick={() => void handleNewSandboxDialog()}
          title={t('common:nav.new')}
          aria-current={isNewChatActive ? 'page' : undefined}
          className={cn(
            'chrome-icon-btn flex h-8 w-8 items-center justify-center rounded-lg',
            isNewChatActive && 'bg-foreground/[0.08] text-foreground',
          )}
        >
          <Plus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onOpenProject}
          title={openProjectLabel}
          className="chrome-icon-btn flex h-8 w-8 items-center justify-center rounded-lg"
        >
          <FolderOpen className="h-4 w-4" />
        </button>
      </div>
    )
  }

  return (
    <div ref={sidebarContainerRef} className="flex h-full min-h-0 flex-col">
      {/* Fixed 48px column header aligned horizontally with Activity Rail, Main Header & Right Dock */}
      {showBrand ? (
        <div
          data-pi-slot="sidebar-header"
          className="flex h-12 shrink-0 items-center justify-between pl-5 pr-3 select-none"
        >
          {/* Lowercase "pi" sits low in its line box (x-height + descender): lift it so its body
              lines up with the rail's pi mark and the search icon on the same 48px row. */}
          <span className="-translate-y-0.5 text-[16px] font-semibold leading-none tracking-[-0.025em] text-foreground">pi</span>
          <div />
        </div>
      ) : (
        <div data-pi-slot="sidebar-header" className="h-2 shrink-0" aria-hidden />
      )}

      {/* Scrollable sidebar body with a single strong x=20px optical left axis (px-3 outer + px-2 row) */}
      <div className="sidebar-scroll-host flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Primary top navigation matching Claude Code ("+ 新建" & "插件") */}
        {showNewChat ? (
          <div className="space-y-0.5 px-3">
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-pi-slot="sidebar-new-chat"
                aria-current={isNewChatActive ? 'page' : undefined}
                onClick={handleNewSandboxDialog}
                className={cn(
                  // Same 15px icon + gap-2 as project rows, so every label starts on one column.
                  'nav-row flex h-[34px] min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left text-[13px] transition-colors',
                  isNewChatActive
                    ? 'nav-row-active font-medium text-foreground'
                    : 'text-foreground/90 hover:text-foreground',
                )}
              >
                <Plus className="h-[15px] w-[15px] shrink-0 text-foreground-secondary/85" strokeWidth={1.7} />
                <span className="truncate">{t('common:nav.new')}</span>
              </button>

            </div>
          </div>
        ) : null}

        {/* Size to content through the collapse grid and leave room for projects. */}
        <div
          className={cn(
            'sidebar-conversation-section flex min-h-0 flex-initial flex-col',
            showNewChat ? 'mt-5' : 'mt-1',
            reserveProjectSpace && 'max-h-[50%]',
          )}
        >
          <SidebarSectionHeader
            kind="conversation"
            title={t('common:sidebar.conversations')}
            open={conversationsExpanded}
            onToggle={() => rememberConversationsOpen(!conversationsExpanded)}
            query={conversationQuery}
            onQueryChange={setConversationQuery}
          >
            <button
              type="button"
              onClick={handleNewSandboxDialog}
              title={t('sidebar.newTempChat')}
              aria-label={t('sidebar.newTempChat')}
              className="sidebar-section-action"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.65} />
            </button>
          </SidebarSectionHeader>
          <SidebarAnimatedCollapse open={conversationsExpanded} className={cn('min-h-0', conversationsExpanded && 'flex-auto')}>
            <div
              className="min-h-0 flex-auto"
              // Keep the unfiltered row and gap height while filtering, still subject to the section cap.
              style={activeConversationQuery && sandboxes.length ? {
                height: `calc(${sandboxes.length} * 34px + ${sandboxes.length - 1} * 0.125rem)`,
              } : undefined}
            >
              <OverlayScrollHost
                className="sidebar-section-scroll h-full"
                scrollClassName="sidebar-conversation-panel space-y-0.5 overscroll-contain px-3"
              >
                {activeConversationQuery && visibleSandboxes.length === 0 && (
                  <div role="status" className="px-2 py-2 text-center text-xs text-foreground-secondary">{t('common:sidebar.noResults')}</div>
                )}
                {visibleSandboxes.map((box) => (
                  <SandboxDialogRow
                    key={box.path}
                    box={box}
                    active={box.path === currentWorkspace && !ephemeralSandboxDraft}
                    onOpen={() => void openSandboxDialog(box)}
                    onContextMenu={(e) => sandboxMenu.open(e, box)}
                  />
                ))}
              </OverlayScrollHost>
            </div>
          </SidebarAnimatedCollapse>
        </div>

        <div className={cn('sidebar-project-section mt-5 flex min-h-0 flex-col', reserveProjectSpace ? 'flex-1' : 'shrink-0')}>
          <SidebarSectionHeader
            kind="project"
            title={t('common:sidebar.projects')}
            open={projectsExpanded}
            onToggle={() => {
              setProjectsOpen(!projectsExpanded)
              writeSectionOpen(PROJECTS_OPEN_KEY, !projectsExpanded)
            }}
            query={projectQuery}
            onQueryChange={setProjectQuery}
          >
            <button
              type="button"
              data-open-project=""
              className="sidebar-section-action"
              onClick={onOpenProject}
              title={openProjectLabel}
              aria-label={openProjectLabel}
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.65} />
            </button>
          </SidebarSectionHeader>
          <SidebarAnimatedCollapse
            open={projectsExpanded}
            onPresenceChange={setProjectsPresent}
            className={cn('min-h-0', reserveProjectSpace && 'flex-1')}
          >
            <OverlayScrollHost className="sidebar-section-scroll flex-1" scrollClassName="sidebar-project-panel overscroll-contain px-3">
              {worktreesFailed && <div role="status" className="px-2 pb-2 text-xs text-foreground-secondary">{t('common:sidebar.worktreeReadFailed')}</div>}
              {nextSearchPath && <div role="status" className="px-2 py-3 text-center text-xs text-foreground-secondary">{t('common:loading')}</div>}
              {!nextSearchPath && visiblePaths?.size === 0 ? (
                <div role="status" className="px-2 py-3 text-center text-xs text-foreground-secondary">{t('common:sidebar.noResults')}</div>
              ) : diskPaths.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenProject}
                  className="flex w-full items-center gap-2 rounded-lg border border-dashed border-border/60 px-3 py-2.5 text-left text-[12.5px] text-foreground-secondary transition-colors hover:border-border hover:text-foreground"
                >
                  <FolderOpen className="h-4 w-4 shrink-0 opacity-75" strokeWidth={1.6} />
                  <span>{t('common:sidebar.openFolderEmpty')}</span>
                </button>
              ) : (
                <div className="space-y-2">
                  {projectGroups.map((group) => {
                    const projects = visiblePaths ? group.projects.filter((project) => visiblePaths.has(project.path)) : group.projects
                    if (!projects.length) return null
                    if (!group.repositoryPath) {
                      return projects.map((project) =>
                        renderProject(project, false, null, undefined,
                          projectDragProps(group.key, resolveProjectDisplayName(projectDisplayNames, project.path, diskProjectName(project.path), { grouped: false }))),
                      )
                    }
                    const name = resolveProjectDisplayName(
                      projectDisplayNames,
                      group.repositoryPath,
                      diskProjectName(group.repositoryPath),
                      { isRepositoryGroup: true },
                    )
                    const open = projectSearchActive || (repositoryOpen[group.key] ?? group.key === activeRepository)
                    const groupPaths = group.projects.map((p) => p.path)
                    return (
                      <div key={group.key} className="sidebar-repository-group" role="group" aria-label={name} data-repository={group.repositoryPath}>
                        <div className="group/repo-head relative flex items-center">
                          <button
                            type="button"
                            className="sidebar-repository-hit flex h-[34px] w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left hover:bg-[var(--sidebar-row-hover)]"
                            aria-expanded={open}
                            title={group.repositoryPath}
                            {...projectDragProps(group.key, name)}
                            aria-disabled={projectSearchActive}
                            onClick={() => { if (!projectSearchActive) setRepositoryOpen((previous) => ({ ...previous, [group.key]: !open })) }}
                            onContextMenu={(event) =>
                              projectMenu.open(event, group.repositoryPath!, name, {
                                isRepositoryGroup: true,
                                repositoryPath: group.repositoryPath!,
                                groupPaths,
                              })
                            }
                          >
                            {open ? (
                              <FolderOpen className="h-[15px] w-[15px] shrink-0 text-foreground-secondary/75" strokeWidth={1.6} />
                            ) : (
                              <Folder className="h-[15px] w-[15px] shrink-0 text-foreground-secondary/75" strokeWidth={1.6} />
                            )}
                            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground/90">{name}</span>
                            <span
                              className="mr-1 inline-flex shrink-0 items-center justify-center text-[11px] tabular-nums text-foreground-secondary/45 transition-opacity group-hover/repo-head:opacity-0"
                              title={t('common:sidebar.worktreeCount', { count: group.projects.length })}
                            >
                              {group.projects.length}
                            </span>
                          </button>
                          <button
                            type="button"
                            title={t('common:worktrees.newParallel')}
                            aria-label={t('common:worktrees.newParallel')}
                            onClick={(event) => {
                              event.stopPropagation()
                              if (group.repositoryPath && !workspacePathsEqual(currentWorkspace, group.repositoryPath)) {
                                void activateWorkspace(group.repositoryPath).then(() => {
                                  usePanelIntentStore.getState().openWorktreesPanel({ expandCreate: true })
                                })
                              } else {
                                usePanelIntentStore.getState().openWorktreesPanel({ expandCreate: true })
                              }
                            }}
                            className="absolute right-1.5 flex h-6 w-6 items-center justify-center rounded-md text-foreground-secondary opacity-0 transition-opacity hover:bg-foreground/[0.08] hover:text-foreground focus-visible:opacity-100 group-hover/repo-head:opacity-100"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <SidebarAnimatedCollapse open={open}>
                          <div className="pl-3 pt-0.5">
                            {projects.map((project) =>
                              renderProject(
                                project,
                                true,
                                group.repositoryPath,
                                groupPaths.filter((p) => !workspacePathsEqual(p, project.path)),
                              ),
                            )}
                          </div>
                        </SidebarAnimatedCollapse>
                      </div>
                    )
                  })}
                </div>
              )}
            </OverlayScrollHost>
          </SidebarAnimatedCollapse>
        </div>
      </div>

      <SandboxContextMenuPortal menu={sandboxMenu.menu} onClose={sandboxMenu.close} onListChange={refreshSandboxes} />
      <SessionContextMenuPortal
        menu={sessionMenu.menu}
        onClose={sessionMenu.close}
        onSessionsChange={refreshSessionsAfterMutation}
        onSessionRenamed={publishSessionRename}
        onSessionRemoved={applySessionRemoved}
      />
      <ProjectContextMenuPortal
        menu={projectMenu.menu}
        onClose={projectMenu.close}
        onListChange={handleProjectListChange}
      />
    </div>
  )
}

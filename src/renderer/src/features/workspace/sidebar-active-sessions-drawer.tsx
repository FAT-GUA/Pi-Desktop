import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { showChatPage } from '@renderer/lib/show-chat-page'
import { useTranslation } from 'react-i18next'
import { X } from '@renderer/components/icons'
import { SidebarAnimatedCollapse } from '@renderer/components/ui/sidebar-animated-collapse'
import { OverlayScrollHost } from '@renderer/components/ui/overlay-scrollbar'
import { useVisibleInterval } from '@renderer/hooks/use-visible-interval'
import { activateWorkspace, switchSessionInPlace } from '@renderer/lib/activate-workspace'
import { ipcClient } from '@renderer/lib/ipc-client'
import {
  buildActiveDrawerEntries,
  countAttention,
  type ActiveDrawerEntry,
} from '@renderer/lib/session-attention'
import { normalizeSessionFileKey, sessionFilesEqual } from '@renderer/lib/session-file-key'
import { pickSessionTitle } from '@renderer/lib/session-title'
import { useUIStore } from '@renderer/stores/ui-store'
import type { SessionItem } from '@renderer/stores/ui-store-types'
import { resolveProjectDisplayName, workspacePathsEqual } from '@shared/workspace-path'
import { diskProjectName, isSandboxPath } from './project-sidebar-types'
import { SessionAttentionDot } from './session-attention-dot'
import { SessionContextMenuPortal } from './session-context-menu'
import { SidebarSectionToggle } from './sidebar-section-toggle'
import { SIDEBAR_DRAWER_LIST_CLASS, SidebarDrawerRow } from './sidebar-drawer-row'
import { useSessionContextMenu } from './use-session-context-menu'
import { prepareDrawerSession, publishSessionRename, useDrawerSessions, useSessionRename, type PreparedSessionMeta } from './sidebar-session-metadata'
import { loadWorkspaceSessionList } from '@renderer/lib/refresh-workspace-session-lists'

function formatRelativeAge(lastActiveAt: number, now: number, justNowLabel: string): string {
  if (!lastActiveAt || lastActiveAt <= 0) return ''
  const diffMinutes = Math.max(0, Math.floor((now - lastActiveAt) / 60_000))
  if (diffMinutes < 1) return justNowLabel
  return `${diffMinutes}m`
}

export function SidebarActiveSessionsDrawer() {
  const { t } = useTranslation()
  const collapsed = useUIStore((s) => s.sidebarCollapsed)
  const enabled = useUIStore((s) => s.sidebarActiveSessionsDrawer)
  const open = useUIStore((s) => s.sidebarActiveSessionsOpen)
  const setOpen = useUIStore((s) => s.setSidebarActiveSessionsOpen)
  const archivedSessions = useUIStore((s) => s.archivedSessions)
  const attention = useUIStore((s) => s.sessionAttention)
  const recentActiveAt = useUIStore((s) => s.sessionLastActiveAt)
  const dismissRecentSession = useUIStore((s) => s.dismissRecentSession)
  const sessions = useUIStore((s) => s.sessions)
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const historySessionFile = useUIStore((s) => s.historySessionFile)
  const projectDisplayNames = useUIStore((s) => s.projectDisplayNames)

  const [now, setNow] = useState(() => Date.now())
  const listed = useRef(new WeakSet<PreparedSessionMeta>())
  const prepared = useRef(new Map<string, PreparedSessionMeta>())
  const [preparedByFile, setPreparedByFile] = useState(prepared.current)
  const remember = useCallback((file: string, meta: PreparedSessionMeta) => {
    prepared.current = new Map(prepared.current).set(file, meta)
    setPreparedByFile(prepared.current)
  }, [])
  useSessionRename(({ sessionFile, title }) => {
    const key = normalizeSessionFileKey(sessionFile)
    const meta = prepared.current.get(key)
    if (meta) remember(key, { ...meta, title })
  })
  const [sessionDisplayNames, setSessionDisplayNames] = useState<Record<string, string>>({})
  const sessionMenu = useSessionContextMenu(() => {
    window.dispatchEvent(new CustomEvent('pi-desktop:sidebar-reload'))
  })

  useVisibleInterval(() => setNow(Date.now()), 30_000)

  useEffect(() => {
    let cancelled = false
    ipcClient
      .invoke('settings.get', { key: 'sessionDisplayNames' })
      .then((res) => {
        if (!cancelled && res?.settings?.sessionDisplayNames) {
          setSessionDisplayNames(res.settings.sessionDisplayNames)
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [sessions])

  const archivedKeys = useMemo(() => new Set(archivedSessions.map(normalizeSessionFileKey)), [archivedSessions])
  const entries = useMemo(() => {
    // The builder already normalizes sessionFile for both attention and recent activity.
    const active = buildActiveDrawerEntries({ attention, recentActiveAt, now })
    return archivedKeys.size ? active.filter((entry) => !archivedKeys.has(entry.sessionFile)) : active
  }, [attention, recentActiveAt, now, archivedKeys])

  const counts = useMemo(
    () => countAttention(Object.fromEntries(entries.map((entry) => [entry.sessionFile, entry.attention]))),
    [entries],
  )

  const files = useMemo(() => entries.map((entry) => entry.sessionFile), [entries])
  const byFile = useDrawerSessions(files)
  const findSession = useCallback(
    (file: string): SessionItem | undefined => byFile.get(normalizeSessionFileKey(file)),
    [byFile],
  )

  useEffect(() => {
    const visible = new Set(files)
    if ([...prepared.current.keys()].some((file) => !visible.has(file))) {
      prepared.current = new Map([...prepared.current].filter(([file]) => visible.has(file)))
      setPreparedByFile(prepared.current)
    }
    if (collapsed || !enabled || !files.length) return
    let cancelled = false
    for (const file of files) {
      if (findSession(file) || prepared.current.has(file)) continue
      void prepareDrawerSession(file)
        .then((meta) => {
          if (cancelled || !meta?.sessionId || !meta.workspaceId) return
          remember(file, meta)
        })
        .catch(() => {})
    }
    return () => { cancelled = true }
  }, [collapsed, enabled, files, findSession, remember])

  // Only missing names need a fresh list. Do not publish a drawer lookup as a
  // project refresh; a real list publication always supersedes it.
  useEffect(() => {
    if (collapsed || !enabled) return
    let cancelled = false
    for (const file of files) {
      const meta = preparedByFile.get(file)
      if (!meta || meta.title?.trim() || sessionDisplayNames[file]?.trim() || findSession(file) || listed.current.has(meta)) continue
      void loadWorkspaceSessionList(meta.workspaceId, false).then((rows) => {
        if (cancelled || !rows || prepared.current.get(file) !== meta) return
        listed.current.add(meta)
        const row = rows.find((item) => sessionFilesEqual(item.sessionFile, file))
        if (!row) return
        const title = pickSessionTitle([row.title, row.firstMessage], {
          sessionId: row.sessionId, sessionFile: file, fallback: '',
        })
        if (title) remember(file, { ...meta, title })
      })
    }
    return () => { cancelled = true }
  }, [collapsed, enabled, files, findSession, preparedByFile, sessionDisplayNames, remember])

  const handleSelectSession = useCallback(
    async (entry: ActiveDrawerEntry) => {
      const file = entry.sessionFile
      showChatPage()
      if (sessionFilesEqual(file, historySessionFile)) {
        // Let the shell decide: a loaded current session is a no-op, while a failed/empty
        // current session retries its hydrate on this click.
        const current = findSession(file)
        if (current?.sessionId) await switchSessionInPlace(current.sessionId, current.sessionFile || file)
        return
      }

      const match = findSession(file)
      const key = normalizeSessionFileKey(file) || file
      const cached = preparedByFile.get(key)
      try {
        if (match && (workspacePathsEqual(match.workspaceId, currentWorkspace) || !match.workspaceId)) {
          await switchSessionInPlace(match.sessionId, match.sessionFile || file)
          return
        }
        const prepared = match ?? cached ?? (await prepareDrawerSession(file))
        if (!prepared?.sessionId) return
        const workspace = prepared.workspaceId || currentWorkspace
        if (!workspace) return
        const targetFile = prepared.sessionFile || file
        if (workspacePathsEqual(workspace, currentWorkspace)) {
          await switchSessionInPlace(prepared.sessionId, targetFile)
        } else {
          await activateWorkspace(workspace, {
            sessionId: prepared.sessionId,
            sessionFile: targetFile,
          })
        }
      } catch {
        /* ignore failed switch */
      }
    },
    [historySessionFile, findSession, preparedByFile, currentWorkspace],
  )

  if (collapsed || !enabled || entries.length === 0) return null

  const liveCount = counts.needsYou + counts.working + counts.done

  return (
    <section
      data-testid="sidebar-active-sessions-drawer"
      aria-label={t('common:sidebar.activeDrawer.title')}
      className="ui-enter shrink-0 bg-[var(--surface-sidebar)]"
      style={{ borderTop: '1px solid var(--shell-hairline)' }}
    >
      <div className="px-3 pt-1.5">
        <div className="sidebar-section-head shrink-0">
          <SidebarSectionToggle
            title={t('common:sidebar.activeDrawer.title')}
            open={open}
            onToggle={() => setOpen(!open)}
            className="flex-1"
          >
            <span className="flex items-center gap-1.5">
              {counts.needsYou > 0 ? (
                <span className="inline-flex items-center gap-1" title={t('common:attention.needsYou')}>
                  <SessionAttentionDot attention="needs-you" />
                  <span className="text-[10px] tabular-nums text-foreground-secondary/60">{counts.needsYou}</span>
                </span>
              ) : null}
              {counts.working > 0 ? (
                <span className="inline-flex items-center gap-1" title={t('common:app.status.running')}>
                  <SessionAttentionDot attention="working" />
                  <span className="text-[10px] tabular-nums text-foreground-secondary/60">{counts.working}</span>
                </span>
              ) : null}
              {counts.done > 0 ? (
                <span className="inline-flex items-center gap-1" title={t('common:attention.done')}>
                  <SessionAttentionDot attention="done" />
                  <span className="text-[10px] tabular-nums text-foreground-secondary/60">{counts.done}</span>
                </span>
              ) : null}
              {liveCount === 0 ? (
                <span className="text-[10px] tabular-nums text-foreground-secondary/60">{entries.length}</span>
              ) : null}
            </span>
          </SidebarSectionToggle>
        </div>
      </div>

      <SidebarAnimatedCollapse open={open}>
        <OverlayScrollHost className="sidebar-section-scroll" scrollClassName={SIDEBAR_DRAWER_LIST_CLASS}>
          {entries.map((entry) => {
            const match = findSession(entry.sessionFile)
            const key = normalizeSessionFileKey(entry.sessionFile) || entry.sessionFile
            const prepared = preparedByFile.get(key)
            const workspacePath =
              match?.workspaceId || prepared?.workspaceId || (match ? currentWorkspace : null)
            const projectName = workspacePath
              ? isSandboxPath(workspacePath)
                ? t('common:sidebar.tempChat')
                : resolveProjectDisplayName(
                    projectDisplayNames,
                    workspacePath,
                    diskProjectName(workspacePath),
                  )
              : ''
            const customTitle = sessionDisplayNames[key] || sessionDisplayNames[entry.sessionFile]
            const rawTitle = pickSessionTitle(
              [match?.title, !match && prepared?.title || '', customTitle, match?.firstMessage],
              {
                sessionId: match?.sessionId || prepared?.sessionId,
                sessionFile: entry.sessionFile,
                fallback: t('common:sidebar.untitledChat'),
              },
            )
            const isCurrent = sessionFilesEqual(entry.sessionFile, historySessionFile)
            const canDismiss = entry.attention === 'idle' || entry.attention === 'done'
            const statusText =
              entry.attention === 'needs-you'
                ? t('common:attention.needsYou')
                : entry.attention === 'working'
                  ? t('common:app.status.running')
                  : formatRelativeAge(
                      entry.lastActiveAt || match?.updatedAt || 0,
                      now,
                      t('common:sidebar.activeDrawer.justNow'),
                    )

            return (
              <SidebarDrawerRow
                key={entry.sessionFile}
                dataAttributes={{
                  'data-drawer-session': entry.sessionFile,
                  'data-attention': entry.attention,
                }}
                attention={entry.attention}
                active={isCurrent}
                title={rawTitle}
                titleAttr={projectName ? `${rawTitle} · ${projectName}` : rawTitle}
                metaLabel={projectName || undefined}
                statusText={statusText || undefined}
                statusFadesOnHover={canDismiss}
                action={
                  canDismiss
                    ? {
                        label: t('common:sidebar.activeDrawer.dismiss'),
                        icon: <X className="h-3 w-3" />,
                        onActivate: () => dismissRecentSession(entry.sessionFile),
                      }
                    : undefined
                }
                onClick={() => void handleSelectSession(entry)}
                onContextMenu={(e) => {
                  if (!workspacePath) return
                  sessionMenu.open(e, {
                    sessionId: match?.sessionId || prepared?.sessionId || '',
                    sessionFile: entry.sessionFile,
                    title: rawTitle,
                    workspacePath,
                  })
                }}
              />
            )
          })}
        </OverlayScrollHost>
      </SidebarAnimatedCollapse>
      <SessionContextMenuPortal
        menu={sessionMenu.menu}
        onClose={sessionMenu.close}
        onSessionRenamed={publishSessionRename}
        onSessionsChange={() => window.dispatchEvent(new CustomEvent('pi-desktop:sidebar-reload'))}
      />
    </section>
  )
}

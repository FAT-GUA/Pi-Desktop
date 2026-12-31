import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SidebarAnimatedCollapse } from '@renderer/components/ui/sidebar-animated-collapse'
import { OverlayScrollHost } from '@renderer/components/ui/overlay-scrollbar'
import { SessionPinGlyph, pinnedSessionKey, toggleSessionPinned, updatePinnedSessionSnapshot, type PinnedSessionRecord } from '@renderer/lib/pinned-sessions'
import { selectSessionAttention } from '@renderer/lib/session-attention'
import { isPlaceholderSessionTitle, pickSessionTitle } from '@renderer/lib/session-title'
import { activateWorkspace } from '@renderer/lib/activate-workspace'
import { showChatPage } from '@renderer/lib/show-chat-page'
import { prepareDrawerSession, publishSessionRename, useDrawerSessions } from './sidebar-session-metadata'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { useUIStore } from '@renderer/stores/ui-store'
import { resolveProjectDisplayName, workspacePathKey } from '@shared/workspace-path'
import { diskProjectName, isSandboxPath } from './project-sidebar-types'
import { SessionContextMenuPortal } from './session-context-menu'
import { SidebarSectionToggle } from './sidebar-section-toggle'
import { SIDEBAR_DRAWER_LIST_CLASS, SidebarDrawerRow } from './sidebar-drawer-row'
import { useSessionContextMenu } from './use-session-context-menu'

const PINNED_OPEN_KEY = 'pi-desktop:sidebar-pinned-open'

function readPinnedOpen(): boolean {
  try {
    return localStorage.getItem(PINNED_OPEN_KEY) !== '0'
  } catch {
    return true
  }
}

function writePinnedOpen(open: boolean): void {
  try {
    localStorage.setItem(PINNED_OPEN_KEY, open ? '1' : '0')
  } catch {
    /* storage unavailable: session-only state */
  }
}

export function SidebarPinnedSessionsDrawer() {
  const { t } = useTranslation()
  const collapsed = useUIStore((s) => s.sidebarCollapsed)
  const pinnedSessions = useUIStore((s) => s.pinnedSessions)
  const pinnedSessionMeta = useUIStore((s) => s.pinnedSessionMeta)
  const archivedSessions = useUIStore((s) => s.archivedSessions)
  const byFile = useDrawerSessions(pinnedSessions)
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const historySessionFile = useUIStore((s) => s.historySessionFile)
  const projectDisplayNames = useUIStore((s) => s.projectDisplayNames)
  const sessionAttention = useUIStore((s) => s.sessionAttention)
  // A real name may coincide with a legacy filename fallback. Trust only the
  // particular snapshot verified by a live row or prepare, not later replacements.
  const [verified, setVerified] = useState(() => new Set<PinnedSessionRecord>())
  const [open, setOpenState] = useState(readPinnedOpen)
  const setOpen = (next: boolean) => {
    setOpenState(next)
    writePinnedOpen(next)
  }
  const sessionMenu = useSessionContextMenu(() => {
    window.dispatchEvent(new CustomEvent('pi-desktop:sidebar-reload'))
  })

  const archivedKeys = useMemo(() => new Set(archivedSessions.map((f) => workspacePathKey(f))), [archivedSessions])

  const entries = useMemo(() => {
    if (!pinnedSessions.length) return []
    return pinnedSessions
      .filter((file) => !archivedKeys.has(workspacePathKey(file)))
      .map((pinnedFile) => {
        const k = pinnedSessionKey(pinnedFile)
        const snap = pinnedSessionMeta[k] ?? pinnedSessionMeta[k.toLowerCase()]
        const live = byFile.get(k)
        const workspacePath = live?.workspaceId || snap?.workspacePath || (live && currentWorkspace) || ''
        const sessionId = live?.sessionId || snap?.sessionId || ''
        const snapshotTitle = verified.has(snap) || !isPlaceholderSessionTitle(snap?.title, snap?.sessionId || sessionId, pinnedFile)
          ? snap?.title : ''
        const title = pickSessionTitle(
          [live?.title, snapshotTitle, live?.firstMessage],
          { sessionId, sessionFile: pinnedFile, fallback: t('common:sidebar.untitledChat') },
        )
        const sourceLabel = workspacePath
          ? isSandboxPath(workspacePath)
            ? t('common:sidebar.tempChat')
            : resolveProjectDisplayName(projectDisplayNames, workspacePath, diskProjectName(workspacePath))
          : ''
        return {
          sessionFile: live?.sessionFile || snap?.sessionFile || pinnedFile,
          sessionId,
          workspacePath,
          title,
          sourceLabel,
        }
      })
  }, [pinnedSessions, pinnedSessionMeta, archivedKeys, byFile, currentWorkspace, projectDisplayNames, verified, t])

  // Resolve metadata for pinned sessions that aren't loaded yet.
  useEffect(() => {
    if (collapsed || !pinnedSessions.length) return
    let cancelled = false
    for (const pinnedFile of pinnedSessions) {
      if (archivedKeys.has(workspacePathKey(pinnedFile))) continue
      const key = pinnedSessionKey(pinnedFile)
      const snap = pinnedSessionMeta[key] ?? pinnedSessionMeta[key.toLowerCase()]
      const live = byFile.get(key)
      const badTitle = isPlaceholderSessionTitle(snap?.title, snap?.sessionId || live?.sessionId, pinnedFile)
      if (snap?.sessionId && snap.workspacePath && (!badTitle || verified.has(snap))) continue
      const liveTitle = pickSessionTitle([live?.title, live?.firstMessage], {
        sessionId: live?.sessionId, sessionFile: pinnedFile, fallback: '',
      })
      const metadata = live?.sessionId && live.workspaceId && liveTitle
        ? Promise.resolve({ ...live, title: liveTitle })
        : prepareDrawerSession(pinnedFile)
      void metadata.then((prepared) => {
        if (cancelled || !prepared?.sessionId) return
        const workspacePath = prepared.workspaceId || snap?.workspacePath
        if (!workspacePath) return
        const state = useUIStore.getState()
        if ((state.pinnedSessionMeta[key] ?? state.pinnedSessionMeta[key.toLowerCase()]) !== snap) return
        if (state.archivedSessions.some((file) => sessionFilesEqual(file, pinnedFile))) return
        // A prepare can be an old first-message preview. Fill missing fields,
        // but never overwrite a real name, even if the pin initially lacked an ID.
        const keepName = !badTitle && !isPlaceholderSessionTitle(snap?.title, prepared.sessionId, pinnedFile)
        const title = keepName ? snap.title : prepared.title?.trim() || ''
        if (snap?.sessionId !== prepared.sessionId || snap.workspacePath !== workspacePath || snap.title !== title) {
          updatePinnedSessionSnapshot(pinnedFile, {
            sessionId: prepared.sessionId,
            workspacePath,
            title,
            kind: snap?.kind || (isSandboxPath(workspacePath) ? 'sandbox' : 'project'),
          })
        }
        const saved = useUIStore.getState().pinnedSessionMeta[key]
        if (saved && isPlaceholderSessionTitle(title, prepared.sessionId, pinnedFile)) {
          setVerified((previous) => new Set(previous).add(saved))
        }
      }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [collapsed, pinnedSessions, archivedKeys, pinnedSessionMeta, byFile, verified])

  const openPinned = useCallback(
    async (entry: { sessionFile: string; sessionId: string; workspacePath: string }) => {
      showChatPage()
      if (sessionFilesEqual(entry.sessionFile, historySessionFile)) return
      let targetWs = entry.workspacePath
      let targetId = entry.sessionId
      if (!targetWs || !targetId) {
        const prepared = await prepareDrawerSession(entry.sessionFile)
          .catch(() => null)
        if (prepared?.workspaceId) targetWs = prepared.workspaceId
        if (prepared?.sessionId) targetId = prepared.sessionId
      }
      if (!targetWs) return
      await activateWorkspace(targetWs, { sessionId: targetId || undefined, sessionFile: entry.sessionFile })
    },
    [historySessionFile],
  )

  if (collapsed || entries.length === 0) return null

  return (
    <section
      data-testid="sidebar-pinned-sessions-drawer"
      data-pi-slot="sidebar-pinned-section"
      aria-label={t('common:sidebar.pinnedSection')}
      className="ui-enter shrink-0 bg-[var(--surface-sidebar)]"
      style={{ borderTop: '1px solid var(--shell-hairline)' }}
    >
      <div className="px-3 pt-1.5">
        <div className="sidebar-section-head shrink-0">
          <SidebarSectionToggle
            title={t('common:sidebar.pinnedSection')}
            open={open}
            onToggle={() => setOpen(!open)}
            className="flex-1"
          >
            <span className="text-[10px] tabular-nums text-foreground-secondary/60">{entries.length}</span>
          </SidebarSectionToggle>
        </div>
      </div>

      <SidebarAnimatedCollapse open={open}>
        <OverlayScrollHost className="sidebar-section-scroll" scrollClassName={SIDEBAR_DRAWER_LIST_CLASS}>
          {entries.map((entry) => {
            const attention = selectSessionAttention(entry.sessionFile, sessionAttention)
            const active = sessionFilesEqual(historySessionFile, entry.sessionFile)
            return (
              <SidebarDrawerRow
                key={entry.sessionFile}
                attention={attention}
                active={active}
                title={entry.title}
                titleAttr={entry.sourceLabel ? `${entry.title} · ${entry.sourceLabel}` : entry.title}
                metaLabel={entry.sourceLabel || undefined}
                onClick={() => void openPinned(entry)}
                onContextMenu={(e) => {
                  if (!entry.workspacePath) return
                  sessionMenu.open(e, {
                    sessionId: entry.sessionId,
                    sessionFile: entry.sessionFile,
                    title: entry.title,
                    workspacePath: entry.workspacePath,
                  })
                }}
                action={{
                  label: t('common:sidebar.unpinSession'),
                  icon: <SessionPinGlyph className="h-3 w-3" filled />,
                  onActivate: () => toggleSessionPinned(entry.sessionFile),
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

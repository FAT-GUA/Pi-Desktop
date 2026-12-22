import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, X } from '@renderer/components/icons'
import { SidebarAnimatedCollapse } from '@renderer/components/ui/sidebar-animated-collapse'
import { SessionPinGlyph, isSessionPinned, pinnedSessionKey, toggleSessionPinned, updatePinnedSessionSnapshot } from '@renderer/lib/pinned-sessions'
import { selectSessionAttention } from '@renderer/lib/session-attention'
import { activateWorkspace } from '@renderer/lib/activate-workspace'
import { showChatPage } from '@renderer/lib/show-chat-page'
import { ipcClient } from '@renderer/lib/ipc-client'
import { normalizeSessionFileKey, sessionFilesEqual } from '@renderer/lib/session-file-key'
import { cn } from '@renderer/lib/utils'
import { useUIStore } from '@renderer/stores/ui-store'
import { resolveProjectDisplayName, workspacePathKey, workspacePathsEqual } from '@shared/workspace-path'
import { diskProjectName } from './project-sidebar-types'
import { SessionAttentionDot } from './session-attention-dot'
import { SessionContextMenuPortal } from './session-context-menu'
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

type PreparedSessionMeta = {
  sessionId: string
  sessionFile: string
  workspaceId: string
}

export function SidebarPinnedSessionsDrawer() {
  const { t } = useTranslation()
  const collapsed = useUIStore((s) => s.sidebarCollapsed)
  const pinnedSessions = useUIStore((s) => s.pinnedSessions)
  const pinnedSessionMeta = useUIStore((s) => s.pinnedSessionMeta)
  const archivedSessions = useUIStore((s) => s.archivedSessions)
  const sessions = useUIStore((s) => s.sessions)
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const historySessionFile = useUIStore((s) => s.historySessionFile)
  const projectDisplayNames = useUIStore((s) => s.projectDisplayNames)
  const sessionAttention = useUIStore((s) => s.sessionAttention)
  const [open, setOpenState] = useState(readPinnedOpen)
  const [preparedByFile, setPreparedByFile] = useState<Record<string, PreparedSessionMeta>>({})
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
        const live = sessions.find((s) => sessionFilesEqual(s.sessionFile, pinnedFile))
        const prepared = preparedByFile[normalizeSessionFileKey(pinnedFile) || pinnedFile]
        const workspacePath = live?.workspaceId || snap?.workspacePath || prepared?.workspaceId || currentWorkspace || ''
        const sessionId = live?.sessionId || snap?.sessionId || prepared?.sessionId || ''
        const title =
          live?.title ||
          snap?.title ||
          (sessionId ? sessionId.slice(0, 8) : pinnedFile.split(/[\\/]/).pop()?.replace(/\.jsonl$/i, '') || t('common:sidebar.tempChat'))
        const sourceLabel = workspacePath
          ? resolveProjectDisplayName(projectDisplayNames, workspacePath, diskProjectName(workspacePath))
          : ''
        return {
          sessionFile: live?.sessionFile || snap?.sessionFile || pinnedFile,
          sessionId,
          workspacePath,
          title,
          sourceLabel,
        }
      })
  }, [pinnedSessions, pinnedSessionMeta, archivedKeys, sessions, currentWorkspace, projectDisplayNames, preparedByFile, t])

  // Resolve metadata for pinned sessions that aren't loaded yet.
  useEffect(() => {
    if (collapsed || !pinnedSessions.length) return
    let cancelled = false
    for (const pinnedFile of pinnedSessions) {
      if (archivedKeys.has(workspacePathKey(pinnedFile))) continue
      const key = normalizeSessionFileKey(pinnedFile) || pinnedFile
      const snap = pinnedSessionMeta[pinnedSessionKey(pinnedFile)] ?? pinnedSessionMeta[pinnedSessionKey(pinnedFile).toLowerCase()]
      const live = sessions.find((s) => sessionFilesEqual(s.sessionFile, pinnedFile))
      if (live?.sessionId && live?.workspaceId) continue
      if (snap?.sessionId && snap?.workspacePath) continue
      if (preparedByFile[key]) continue
      void ipcClient
        .invoke('session.prepare', { sessionFile: pinnedFile, bind: false })
        .then((prepared) => {
          if (cancelled || !prepared?.sessionId || !prepared?.workspaceId) return
          const meta = {
            sessionId: prepared.sessionId,
            sessionFile: prepared.sessionFile || pinnedFile,
            workspaceId: prepared.workspaceId,
          }
          setPreparedByFile((prev) => ({ ...prev, [key]: meta }))
          updatePinnedSessionSnapshot(pinnedFile, {
            sessionId: meta.sessionId,
            workspacePath: meta.workspaceId,
            title: snap?.title || meta.sessionId.slice(0, 8),
            kind: snap?.kind || 'project',
            pinnedAt: snap?.pinnedAt || Date.now(),
          })
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [collapsed, pinnedSessions, archivedKeys, pinnedSessionMeta, sessions, preparedByFile])

  const openPinned = useCallback(
    async (entry: { sessionFile: string; sessionId: string; workspacePath: string }) => {
      showChatPage()
      if (sessionFilesEqual(entry.sessionFile, historySessionFile)) return
      let targetWs = entry.workspacePath
      let targetId = entry.sessionId
      if (!targetWs || !targetId) {
        const prepared = await ipcClient
          .invoke('session.prepare', { sessionFile: entry.sessionFile, bind: false })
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
      className="shrink-0 bg-[var(--surface-sidebar)]"
    >
      <SidebarAnimatedCollapse open={open}>
        <div className="scrollbar-overlay max-h-[216px] space-y-0.5 overflow-y-auto px-1.5 pb-0.5 pt-1.5">
          {entries.map((entry) => {
            const attention = selectSessionAttention(entry.sessionFile, sessionAttention)
            const active = sessionFilesEqual(historySessionFile, entry.sessionFile)
            const pinned = isSessionPinned(pinnedSessions, entry.sessionFile)
            return (
              <div
                key={entry.sessionFile}
                role="button"
                tabIndex={0}
                title={entry.sourceLabel ? `${entry.title} · ${entry.sourceLabel}` : entry.title}
                onClick={() => void openPinned(entry)}
                onKeyDown={(e) => e.key === 'Enter' && void openPinned(entry)}
                onContextMenu={(e) => {
                  if (!entry.workspacePath) return
                  sessionMenu.open(e, {
                    sessionId: entry.sessionId,
                    sessionFile: entry.sessionFile,
                    title: entry.title,
                    workspacePath: entry.workspacePath,
                  })
                }}
                className={cn(
                  'nav-row group flex h-[32px] items-center gap-2 rounded-lg px-2 text-[12.5px]',
                  active ? 'nav-row-active text-foreground' : 'text-foreground-secondary/90 hover:bg-[var(--bg-hover)] hover:text-foreground',
                )}
              >
                <SessionPinGlyph className="h-3 w-3 shrink-0 text-foreground-secondary/70" filled={pinned} />
                <span className={cn('min-w-0 flex-1 truncate', active && 'font-medium text-foreground')}>{entry.title}</span>
                {entry.sourceLabel ? (
                  <span className="max-w-[72px] shrink-0 truncate text-[10.5px] text-foreground-secondary/50 group-hover:hidden">{entry.sourceLabel}</span>
                ) : null}
                <SessionAttentionDot attention={attention} className="shrink-0 group-hover:hidden" />
                <button
                  type="button"
                  title={t('common:sidebar.unpinSession')}
                  aria-label={t('common:sidebar.unpinSession')}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    toggleSessionPinned(entry.sessionFile)
                  }}
                  className="hidden h-5 w-5 shrink-0 items-center justify-center rounded text-foreground-secondary/75 hover:bg-foreground/[0.08] hover:text-foreground group-hover:inline-flex"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )
          })}
        </div>
      </SidebarAnimatedCollapse>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex h-8 w-full cursor-pointer items-center gap-1.5 px-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
        style={{ borderTop: '1px solid var(--shell-hairline)' }}
      >
        <ChevronRight
          className={cn(
            'chevron-expand h-3 w-3 shrink-0 text-foreground-secondary/80',
            open ? '-rotate-90' : 'rotate-90',
          )}
        />
        <span className="sidebar-section-title min-w-0 flex-1 truncate">{t('common:sidebar.pinnedSection')}</span>
        <div className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-foreground-secondary">
          <span className="inline-flex items-center gap-1">
            <span>{entries.length}</span>
          </span>
        </div>
      </button>
      <SessionContextMenuPortal
        menu={sessionMenu.menu}
        onClose={sessionMenu.close}
        onSessionsChange={() => window.dispatchEvent(new CustomEvent('pi-desktop:sidebar-reload'))}
      />
    </section>
  )
}

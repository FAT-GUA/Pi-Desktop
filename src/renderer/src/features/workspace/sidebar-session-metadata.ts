import { useEffect, useMemo, useState } from 'react'
import { ipcClient } from '@renderer/lib/ipc-client'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'
import { pickSessionTitle } from '@renderer/lib/session-title'
import { updatePinnedSessionSnapshot } from '@renderer/lib/pinned-sessions'
import { useUIStore } from '@renderer/stores/ui-store'
import type { SessionItem } from '@renderer/stores/ui-store-types'

export type SessionRename = { sessionFile: string; title: string; workspacePath: string }
const renamed = 'pi-desktop:sidebar-session-renamed'

export function publishSessionRename(detail: SessionRename) {
  const flight = preparing.get(normalizeSessionFileKey(detail.sessionFile))
  if (flight) flight.renamedTitle = detail.title
  updatePinnedSessionSnapshot(detail.sessionFile, { title: detail.title, workspacePath: detail.workspacePath })
  window.dispatchEvent(new CustomEvent(renamed, { detail }))
}

export function useSessionRename(apply: (detail: SessionRename) => void) {
  useEffect(() => {
    const onRename = (event: Event) => apply((event as CustomEvent<SessionRename>).detail)
    window.addEventListener(renamed, onRename)
    return () => window.removeEventListener(renamed, onRename)
  }, [apply])
}

export type PreparedSessionMeta = {
  sessionId: string
  sessionFile: string
  workspaceId: string
  title: string
}

// Only concurrent, non-binding reads are interchangeable. Never retain a settled title.
type Preparation = { promise: Promise<PreparedSessionMeta | null>; renamedTitle?: string }
const preparing = new Map<string, Preparation>()

export function prepareDrawerSession(sessionFile: string): Promise<PreparedSessionMeta | null> {
  const key = normalizeSessionFileKey(sessionFile)
  const pending = preparing.get(key)
  if (pending) return pending.promise
  const flight: Preparation = {
    promise: ipcClient.invoke('session.prepare', { sessionFile, bind: false })
      .then((meta) => {
        if (!meta?.sessionId) return null
        // Only derived child locators may resolve to a different JSONL file.
        if (meta.sessionFile && normalizeSessionFileKey(meta.sessionFile) !== key && !/\/run-\d+\/session\.jsonl$/.test(key)) return null
        const title = flight.renamedTitle ?? pickSessionTitle([meta.title], { sessionId: meta.sessionId, sessionFile, fallback: '' })
        return { ...meta, title }
      })
      .finally(() => preparing.delete(key)),
  }
  preparing.set(key, flight)
  return flight.promise
}

/** Keep just the drawer's rows from non-current workspace publications. */
export function useDrawerSessions(files: string[]) {
  const sessions = useUIStore((s) => s.sessions)
  const [published, setPublished] = useState<Map<string, SessionItem>>(() => new Map())
  useSessionRename(({ sessionFile, title }) => {
    const key = normalizeSessionFileKey(sessionFile)
    setPublished((previous) => {
      const row = previous.get(key)
      return row ? new Map(previous).set(key, { ...row, title }) : previous
    })
  })
  useEffect(() => {
    const keys = new Set(files.map(normalizeSessionFileKey))
    setPublished((previous) => {
      if ([...previous.keys()].every((key) => keys.has(key))) return previous
      return new Map([...previous].filter(([key]) => keys.has(key)))
    })
    if (!keys.size) return
    const onSessions = (event: Event) => {
      const { sessions: rows, workspaceId } = (event as CustomEvent).detail
      if (!Array.isArray(rows)) return
      const matches = rows.filter((row) => keys.has(normalizeSessionFileKey(row.sessionFile)))
      if (!matches.length) return
      setPublished((previous) => {
        const next = new Map(previous)
        for (const row of matches) {
          next.set(normalizeSessionFileKey(row.sessionFile), { ...row, workspaceId: row.workspaceId || workspaceId })
        }
        return next
      })
    }
    window.addEventListener('pi-desktop:workspace-sessions', onSessions)
    return () => window.removeEventListener('pi-desktop:workspace-sessions', onSessions)
  }, [files])
  return useMemo(() => {
    const byFile = new Map(published)
    for (const row of sessions) {
      if (row.sessionFile) byFile.set(normalizeSessionFileKey(row.sessionFile), row)
    }
    return byFile
  }, [published, sessions])
}

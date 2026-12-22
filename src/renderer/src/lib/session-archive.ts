import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'
import type { ArchivedSessionMeta } from '@shared/session-archive'

export function isSessionArchived(sessionFile: string | null | undefined): boolean {
  const key = normalizeSessionFileKey(sessionFile)
  if (!key) return false
  return useUIStore.getState().archivedSessions.some((item) => normalizeSessionFileKey(item) === key)
}

export async function loadArchivedState(): Promise<void> {
  const [listRes, metaRes] = await Promise.all([
    ipcClient.invoke('settings.get', { key: 'archivedSessions' }).catch(() => null),
    ipcClient.invoke('settings.get', { key: 'archivedSessionMeta' }).catch(() => null),
  ])
  const list = Array.isArray(listRes?.settings?.archivedSessions)
    ? (listRes.settings.archivedSessions as string[])
    : []
  const meta = metaRes?.settings?.archivedSessionMeta && typeof metaRes.settings.archivedSessionMeta === 'object'
    ? (metaRes.settings.archivedSessionMeta as Record<string, ArchivedSessionMeta>)
    : {}
  useUIStore.getState().setArchivedSessions(list, meta)
}

export async function archiveSession(sessionFile: string, meta: Omit<ArchivedSessionMeta, 'archivedAt'> & { archivedAt?: number }): Promise<boolean> {
  const res = await ipcClient.invoke('session.archive', {
    sessionFile,
    sessionId: meta.sessionId,
    workspacePath: meta.workspacePath,
    title: meta.title,
    kind: meta.kind,
  }).catch(() => null)
  if (!res?.ok) return false
  const archivedMeta = (res.meta as ArchivedSessionMeta | undefined) || { ...meta, archivedAt: Date.now() }
  useUIStore.getState().archiveSessionLocal(sessionFile, archivedMeta)
  return true
}

export async function restoreSession(sessionFile: string): Promise<boolean> {
  const res = await ipcClient.invoke('session.restore', { sessionFile }).catch(() => null)
  if (!res?.ok) return false
  useUIStore.getState().restoreSessionLocal(sessionFile)
  return true
}

export async function scanAutoArchive(): Promise<number> {
  const st = useUIStore.getState()
  const running = Object.entries(st.sessionRuntimeRunning || {})
    .filter(([, running]) => running)
    .map(([file]) => file)
  const res = await ipcClient.invoke('session.archived.scan', {
    ...(st.historySessionFile ? { activeSessionFile: st.historySessionFile } : {}),
    runningSessionFiles: running,
  }).catch(() => null)
  const count = Array.isArray(res?.entries) ? res.entries.length : 0
  if (count > 0) await loadArchivedState()
  return count
}

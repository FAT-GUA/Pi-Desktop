import { rm, stat } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { basename } from 'node:path'
import { configStore } from './config-store'
import { normalizeSessionFileKey } from '@shared/session-file-key'
import { uniqueWorkspacePaths } from '@shared/workspace-path'
import { sessionPreviewText } from '@shared/session-preview-text'
import { resolveSessionListTitle } from './session-display-names'
import { sessionPreviewProcess } from './session-preview-process'
import { isSandboxWorkspacePath } from './sandbox-workspaces'
import type {
  ArchivedSessionEntry,
  ArchivedSessionMeta,
  SessionAutoArchiveDays,
} from '@shared/session-archive'
import { normalizeSessionAutoArchiveDays } from '@shared/session-archive'
import type { SessionOnDiskRow } from './ipc/sdk-session'
import { discoverSessionProjects } from './session-project-discovery'
import { clearSessionProjectDiscoveryCache } from './session-project-discovery'
import { filterProjectsWithVisibleSessions } from './session-project-visibility'
import { workspacePathsEqual } from '@shared/workspace-path'

export interface ArchiveSessionInput {
  sessionFile: string
  sessionId?: string
  workspacePath?: string
  title?: string
  kind?: 'project' | 'sandbox'
  autoArchived?: boolean
  updatedAt?: number
  messageCount?: number
}

export interface ArchiveScanOptions {
  activeSessionFile?: string
  runningSessionFiles?: string[]
}

function keyOf(file: string | null | undefined): string {
  return normalizeSessionFileKey(file)
}

function archivedKeySet(): Set<string> {
  return new Set((configStore.get('archivedSessions') || []).map(keyOf).filter(Boolean))
}

function isArchivedKey(keys: Set<string>, file: string): boolean {
  const key = keyOf(file)
  return !!key && keys.has(key)
}

export function isSessionArchived(sessionFile: string): boolean {
  return isArchivedKey(archivedKeySet(), sessionFile)
}

function sandboxKind(workspacePath: string): 'project' | 'sandbox' {
  if (!workspacePath) return 'project'
  try {
    return isSandboxWorkspacePath(workspacePath) ? 'sandbox' : 'project'
  } catch {
    return workspacePath.replace(/\\/g, '/').includes('sandbox-workspaces/') ? 'sandbox' : 'project'
  }
}

function removePinnedSession(sessionFile: string): void {
  const key = keyOf(sessionFile)
  if (!key) return
  const pinned = configStore.get('pinnedSessions') || []
  const nextPinned = pinned.filter((item) => keyOf(item) !== key)
  if (nextPinned.length !== pinned.length) configStore.set('pinnedSessions', nextPinned)
  const meta = { ...(configStore.get('pinnedSessionMeta') || {}) }
  let changed = false
  for (const k of Object.keys(meta)) {
    if (keyOf(k) === key || keyOf(meta[k]?.sessionFile) === key) {
      delete meta[k]
      changed = true
    }
  }
  if (changed) configStore.set('pinnedSessionMeta', meta)
}

export function archiveSession(input: ArchiveSessionInput): ArchivedSessionMeta {
  const sessionFile = String(input.sessionFile || '').trim()
  const key = keyOf(sessionFile)
  if (!sessionFile || !key) throw new Error('missing_session_file')
  const metaMap = { ...(configStore.get('archivedSessionMeta') || {}) }
  const existing = metaMap[key] || metaMap[key.toLowerCase()]
  const archivedAt = existing?.archivedAt || Date.now()
  const meta: ArchivedSessionMeta = {
    sessionFile: existing?.sessionFile || sessionFile,
    sessionId: input.sessionId || existing?.sessionId || '',
    workspacePath: input.workspacePath || existing?.workspacePath || '',
    title: input.title || existing?.title || basename(sessionFile).replace(/\.jsonl$/i, ''),
    kind: input.kind || existing?.kind || sandboxKind(input.workspacePath || existing?.workspacePath || ''),
    archivedAt,
    ...(input.updatedAt ?? existing?.updatedAt ? { updatedAt: input.updatedAt ?? existing?.updatedAt } : {}),
    ...(input.messageCount ?? existing?.messageCount ? { messageCount: input.messageCount ?? existing?.messageCount } : {}),
    ...(input.autoArchived || existing?.autoArchived ? { autoArchived: true } : {}),
  }
  metaMap[key] = meta
  const archived = configStore.get('archivedSessions') || []
  if (!archived.some((item) => keyOf(item) === key)) {
    configStore.set('archivedSessions', [...archived, meta.sessionFile])
  }
  configStore.set('archivedSessionMeta', metaMap)
  removePinnedSession(meta.sessionFile)
  clearSessionProjectDiscoveryCache()
  // When the archived session was the project's last visible session, delete the
  // project from the sidebar list as well.
  if (meta.workspacePath && filterProjectsWithVisibleSessions([meta.workspacePath]).length === 0) {
    const recent = configStore.get('recentProjects') || []
    const nextRecent = recent.filter((project) => !workspacePathsEqual(project, meta.workspacePath))
    if (nextRecent.length !== recent.length) configStore.set('recentProjects', nextRecent)
    if (workspacePathsEqual(configStore.get('currentProject') || '', meta.workspacePath)) {
      configStore.set('currentProject', null)
    }
  }
  return meta
}

export function restoreSession(sessionFile: string): boolean {
  const key = keyOf(sessionFile)
  if (!key) return false
  const archived = configStore.get('archivedSessions') || []
  const nextArchived = archived.filter((item) => keyOf(item) !== key)
  const metaMap = { ...(configStore.get('archivedSessionMeta') || {}) }
  let changed = nextArchived.length !== archived.length
  for (const k of Object.keys(metaMap)) {
    if (keyOf(k) === key || keyOf(metaMap[k]?.sessionFile) === key) {
      delete metaMap[k]
      changed = true
    }
  }
  const restoredMeta = metaMap[key] || metaMap[key.toLowerCase()]
  if (changed) {
    configStore.set('archivedSessions', nextArchived)
    configStore.set('archivedSessionMeta', metaMap)
    clearSessionProjectDiscoveryCache()
    // Bring the project back into the sidebar when one of its sessions is restored.
    const projectPath = restoredMeta?.workspacePath || ''
    if (projectPath) {
      try {
        if (statSync(projectPath).isDirectory()) configStore.addRecentProject(projectPath)
      } catch {
        /* project folder no longer exists */
      }
    }
  }
  return changed
}

export async function listArchivedSessions(query?: string): Promise<ArchivedSessionEntry[]> {
  const archived = configStore.get('archivedSessions') || []
  const metaMap = configStore.get('archivedSessionMeta') || {}
  const byKey = new Map<string, ArchivedSessionMeta>()
  for (const file of archived) {
    const key = keyOf(file)
    if (!key) continue
    const meta = metaMap[key] || metaMap[key.toLowerCase()]
    byKey.set(key, {
      sessionFile: meta?.sessionFile || file,
      sessionId: meta?.sessionId || '',
      workspacePath: meta?.workspacePath || '',
      title: meta?.title || basename(file).replace(/\.jsonl$/i, ''),
      kind: meta?.kind || 'project',
      archivedAt: meta?.archivedAt || 0,
      ...(meta?.updatedAt ? { updatedAt: meta.updatedAt } : {}),
      ...(meta?.messageCount ? { messageCount: meta.messageCount } : {}),
      ...(meta?.autoArchived ? { autoArchived: true } : {}),
    })
  }
  for (const [key, meta] of Object.entries(metaMap)) {
    if (!byKey.has(key) && meta?.sessionFile) byKey.set(key, meta)
  }
  const needle = String(query || '').trim().toLowerCase()
  const out: ArchivedSessionEntry[] = []
  for (const meta of byKey.values()) {
    if (needle) {
      const haystack = `${meta.title} ${meta.sessionFile} ${meta.workspacePath} ${meta.sessionId}`.toLowerCase()
      if (!haystack.includes(needle)) continue
    }
    let exists = false
    let size: number | undefined
    let modifiedAt: number | undefined
    try {
      const st = await stat(meta.sessionFile)
      if (st.isFile()) {
        exists = true
        size = st.size
        modifiedAt = st.mtimeMs
      }
    } catch {
      exists = false
    }
    out.push({
      ...meta,
      exists,
      ...(size !== undefined ? { size } : {}),
      ...(modifiedAt !== undefined ? { modifiedAt } : {}),
      ...(modifiedAt !== undefined && !meta.updatedAt ? { updatedAt: modifiedAt } : {}),
    })
  }
  out.sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0))
  return out
}

export async function deleteArchivedSessions(sessionFiles: string[]): Promise<{
  deleted: string[]
  failed: Array<{ sessionFile: string; error: string }>
}> {
  const deleted: string[] = []
  const failed: Array<{ sessionFile: string; error: string }> = []
  const archived = configStore.get('archivedSessions') || []
  const metaMap = { ...(configStore.get('archivedSessionMeta') || {}) }
  const removeKeys = new Set<string>()
  for (const raw of sessionFiles) {
    const file = String(raw || '').trim()
    const key = keyOf(file)
    if (!file || !key) continue
    try {
      await rm(file, { force: true })
      deleted.push(file)
      removeKeys.add(key)
    } catch (error) {
      failed.push({ sessionFile: file, error: error instanceof Error ? error.message : String(error) })
    }
  }
  if (removeKeys.size > 0) {
    configStore.set('archivedSessions', archived.filter((item) => !removeKeys.has(keyOf(item))))
    for (const k of Object.keys(metaMap)) {
      if (removeKeys.has(keyOf(k)) || removeKeys.has(keyOf(metaMap[k]?.sessionFile))) delete metaMap[k]
    }
    configStore.set('archivedSessionMeta', metaMap)
    const pins = configStore.get('pinnedSessions') || []
    const nextPins = pins.filter((item) => !removeKeys.has(keyOf(item)))
    if (nextPins.length !== pins.length) configStore.set('pinnedSessions', nextPins)
    const pinMeta = { ...(configStore.get('pinnedSessionMeta') || {}) }
    let pinMetaChanged = false
    for (const k of Object.keys(pinMeta)) {
      if (removeKeys.has(keyOf(k)) || removeKeys.has(keyOf(pinMeta[k]?.sessionFile))) {
        delete pinMeta[k]
        pinMetaChanged = true
      }
    }
    if (pinMetaChanged) configStore.set('pinnedSessionMeta', pinMeta)
    clearSessionProjectDiscoveryCache()
  }
  return { deleted, failed }
}

function rowTime(row: SessionOnDiskRow): number {
  const value = row.modified
  if (value instanceof Date) return value.getTime() || 0
  if (typeof value === 'number') return value
  if (typeof value === 'string') return Date.parse(value) || 0
  return 0
}

function rowTitle(row: SessionOnDiskRow): string {
  const preview = sessionPreviewText(row.firstMessage || '')
  return resolveSessionListTitle(
    row.path,
    preview.slice(0, 60) || row.id.slice(0, 8),
    row.name,
  )
}

let scanning = false

export async function scanAutoArchive(options: ArchiveScanOptions = {}): Promise<ArchivedSessionEntry[]> {
  const days: SessionAutoArchiveDays = normalizeSessionAutoArchiveDays(configStore.get('sessionAutoArchiveDays'))
  if (!days || scanning) return []
  scanning = true
  try {
    // Scan every project the sidebar can show: registered recents, the current project,
    // and projects discovered from ~/.pi/agent/sessions (auto-loaded, never manually added).
    const discovered = await discoverSessionProjects(true).catch(() => [] as string[])
    const projects = uniqueWorkspacePaths(
      [configStore.get('currentProject'), ...(configStore.get('recentProjects') || []), ...discovered].filter(
        (p): p is string => typeof p === 'string' && p.trim().length > 0,
      ),
    )
    const pinned = new Set((configStore.get('pinnedSessions') || []).map(keyOf).filter(Boolean))
    const archived = archivedKeySet()
    const skip = new Set(
      [options.activeSessionFile, ...(options.runningSessionFiles || [])]
        .map(keyOf)
        .filter(Boolean),
    )
    const cutoff = Date.now() - days * 86_400_000
    const archivedNow: string[] = []
    for (const project of projects) {
      const rows = await sessionPreviewProcess.listSessions(project).catch(() => [] as SessionOnDiskRow[])
      for (const row of rows) {
        if (!row.path || !row.id) continue
        const key = keyOf(row.path)
        if (!key || pinned.has(key) || archived.has(key) || skip.has(key)) continue
        if (!Number.isFinite(row.messageCount ?? NaN) || (row.messageCount ?? 0) <= 0) continue
        const modified = rowTime(row)
        if (!modified || modified >= cutoff) continue
        archiveSession({
          sessionFile: row.path,
          sessionId: row.id,
          workspacePath: row.cwd || project,
          title: rowTitle(row),
          kind: sandboxKind(row.cwd || project),
          autoArchived: true,
          updatedAt: modified,
          messageCount: row.messageCount,
        })
        archived.add(key)
        archivedNow.push(key)
      }
    }
    if (archivedNow.length === 0) return []
    return listArchivedSessions()
  } finally {
    scanning = false
  }
}

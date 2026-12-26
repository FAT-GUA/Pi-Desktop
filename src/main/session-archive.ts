import { rm, stat } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { basename } from 'node:path'
import { configStore } from './config-store'
import { currentVisibleSessionFile } from './completion-notification-events'
import { workerManager } from './worker-manager'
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
import { clearSessionProjectDiscoveryCache, discoverSessionProjects } from './session-project-discovery'
import { filterProjectsWithVisibleSessions } from './session-project-visibility'
import { workspacePathsEqual } from '@shared/workspace-path'
import { nextRecentProjects } from './recent-projects'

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
  refresh?: boolean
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

function buildArchiveMeta(input: ArchiveSessionInput, existing: ArchivedSessionMeta | undefined): ArchivedSessionMeta {
  const sessionFile = String(input.sessionFile || '').trim()
  return {
    sessionFile: existing?.sessionFile || sessionFile,
    sessionId: input.sessionId || existing?.sessionId || '',
    workspacePath: input.workspacePath || existing?.workspacePath || '',
    title: input.title || existing?.title || basename(sessionFile).replace(/\.jsonl$/i, ''),
    kind: input.kind || existing?.kind || sandboxKind(input.workspacePath || existing?.workspacePath || ''),
    archivedAt: existing?.archivedAt || Date.now(),
    ...(input.updatedAt ?? existing?.updatedAt ? { updatedAt: input.updatedAt ?? existing?.updatedAt } : {}),
    ...(input.messageCount ?? existing?.messageCount ? { messageCount: input.messageCount ?? existing?.messageCount } : {}),
    ...(input.autoArchived || existing?.autoArchived ? { autoArchived: true } : {}),
  }
}

/**
 * Archive many sessions with a single config write pass. Scanning hundreds of sessions
 * one-by-one used to rewrite the whole config store and rescan the sessions directory per
 * session, freezing the main process for seconds.
 */
export function archiveSessionsBatch(inputs: ArchiveSessionInput[]): ArchivedSessionMeta[] {
  if (inputs.length === 0) return []
  const archivedCurrent = configStore.get('archivedSessions') || []
  const archivedSet = new Set(archivedCurrent.map(keyOf).filter(Boolean))
  const metaMap = { ...(configStore.get('archivedSessionMeta') || {}) }
  const addedFiles: string[] = []
  const out: ArchivedSessionMeta[] = []
  const archivedKeys = new Set<string>()
  const touchedProjects = new Set<string>()

  for (const input of inputs) {
    const sessionFile = String(input.sessionFile || '').trim()
    const key = keyOf(sessionFile)
    if (!sessionFile || !key) continue
    const existing = metaMap[key] || metaMap[key.toLowerCase()]
    const meta = buildArchiveMeta(input, existing)
    metaMap[key] = meta
    archivedKeys.add(key)
    if (meta.workspacePath) touchedProjects.add(meta.workspacePath)
    if (!archivedSet.has(key)) {
      archivedSet.add(key)
      addedFiles.push(meta.sessionFile)
    }
    out.push(meta)
  }
  if (out.length === 0) return []

  if (addedFiles.length > 0) configStore.set('archivedSessions', [...archivedCurrent, ...addedFiles])
  configStore.set('archivedSessionMeta', metaMap)
  const restoredAtCurrent = configStore.get('sessionArchiveRestoredAt') || {}
  if (Object.keys(restoredAtCurrent).some((k) => archivedKeys.has(k))) {
    const nextRestoredAt = { ...restoredAtCurrent }
    for (const k of Object.keys(nextRestoredAt)) {
      if (archivedKeys.has(k)) delete nextRestoredAt[k]
    }
    configStore.set('sessionArchiveRestoredAt', nextRestoredAt)
  }

  // Drop pins pointing at archived sessions in one pass.
  const pinned = configStore.get('pinnedSessions') || []
  const nextPinned = pinned.filter((item) => !archivedKeys.has(keyOf(item)))
  if (nextPinned.length !== pinned.length) configStore.set('pinnedSessions', nextPinned)
  const pinMeta = { ...(configStore.get('pinnedSessionMeta') || {}) }
  let pinMetaChanged = false
  for (const k of Object.keys(pinMeta)) {
    if (archivedKeys.has(keyOf(k)) || archivedKeys.has(keyOf(pinMeta[k]?.sessionFile))) {
      delete pinMeta[k]
      pinMetaChanged = true
    }
  }
  if (pinMetaChanged) configStore.set('pinnedSessionMeta', pinMeta)

  // One visibility pass for every touched project: remove all-archived projects from the list.
  if (touchedProjects.size > 0) {
    const all = [...touchedProjects]
    const stillVisible = new Set(filterProjectsWithVisibleSessions(all))
    const hidden = all.filter((p) => !stillVisible.has(p))
    if (hidden.length > 0) {
      const recent = configStore.get('recentProjects') || []
      const nextRecent = recent.filter((project) => !hidden.some((h) => workspacePathsEqual(project, h)))
      if (nextRecent.length !== recent.length) configStore.set('recentProjects', nextRecent)
      const cur = configStore.get('currentProject') || ''
      if (cur && hidden.some((h) => workspacePathsEqual(cur, h))) configStore.set('currentProject', null)
    }
  }
  return out
}

export function archiveSession(input: ArchiveSessionInput): ArchivedSessionMeta {
  const sessionFile = String(input.sessionFile || '').trim()
  if (!sessionFile || !keyOf(sessionFile)) throw new Error('missing_session_file')
  const metas = archiveSessionsBatch([input])
  if (!metas[0]) throw new Error('missing_session_file')
  return metas[0]
}

export interface RestoreSessionsResult {
  restored: string[]
  changed: boolean
}

/**
 * Restore many archived sessions with a single pass of config writes. Also records a
 * restore timestamp per session so auto-archive gives a full grace period (N days)
 * before it can archive the session again.
 */
export function restoreSessionsBatch(sessionFiles: string[]): RestoreSessionsResult {
  const keys = new Set(sessionFiles.map(keyOf).filter(Boolean))
  if (keys.size === 0) return { restored: [], changed: false }
  const archived = configStore.get('archivedSessions') || []
  const metaMap = { ...(configStore.get('archivedSessionMeta') || {}) }
  const restoredAtMap = { ...(configStore.get('sessionArchiveRestoredAt') || {}) }
  const archivedByKey = new Map<string, string>()
  const nextArchived = archived.filter((file) => {
    const key = keyOf(file)
    if (!keys.has(key)) return true
    if (!archivedByKey.has(key)) archivedByKey.set(key, file)
    return false
  })
  const metaByKey = new Map<string, ArchivedSessionMeta>()
  for (const [k, meta] of Object.entries(metaMap)) {
    // Metadata-only entries also appear in listArchivedSessions. Prefer the actual
    // filename to a legacy lowercased index key on case-sensitive filesystems.
    const key = keyOf(meta?.sessionFile || k)
    if (!keys.has(key)) continue
    metaByKey.set(key, meta)
    delete metaMap[k]
  }
  const restoredFiles: string[] = []
  const workspacePaths = new Set<string>()
  const now = Date.now()
  for (const key of keys) {
    const meta = metaByKey.get(key)
    const file = meta?.sessionFile || archivedByKey.get(key)
    if (!file) continue
    restoredFiles.push(file)
    if (meta?.workspacePath) workspacePaths.add(meta.workspacePath)
    restoredAtMap[key] = now
  }
  if (!restoredFiles.length) return { restored: [], changed: false }
  if (archivedByKey.size) configStore.set('archivedSessions', nextArchived)
  if (metaByKey.size) configStore.set('archivedSessionMeta', metaMap)
  configStore.set('sessionArchiveRestoredAt', restoredAtMap)

  // Bring projects back into the sidebar (single write) when any restored session belongs to them.
  if (workspacePaths.size > 0) {
    const fixed = configStore.get('recentProjectsFixedOrder') === true
    let recent = configStore.get('recentProjects') || []
    let hidden = configStore.get('hiddenWorktrees') || []
    for (const projectPath of workspacePaths) {
      try {
        if (!statSync(projectPath).isDirectory()) continue
      } catch {
        continue
      }
      recent = nextRecentProjects(recent, projectPath, fixed)
      hidden = hidden.filter((p: string) => !workspacePathsEqual(p, projectPath))
    }
    const prevRecent = configStore.get('recentProjects') || []
    if (recent.length !== prevRecent.length || recent.some((p, i) => p !== prevRecent[i])) {
      configStore.set('recentProjects', recent)
    }
    const prevHidden = configStore.get('hiddenWorktrees') || []
    if (hidden.length !== prevHidden.length) configStore.set('hiddenWorktrees', hidden)
  }
  return { restored: restoredFiles, changed: true }
}

export function restoreSession(sessionFile: string): boolean {
  return restoreSessionsBatch([sessionFile]).changed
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
  const matched: ArchivedSessionMeta[] = []
  for (const meta of byKey.values()) {
    if (needle) {
      const haystack = `${meta.title} ${meta.sessionFile} ${meta.workspacePath} ${meta.sessionId}`.toLowerCase()
      if (!haystack.includes(needle)) continue
    }
    matched.push(meta)
  }
  const out: ArchivedSessionEntry[] = await Promise.all(
    matched.map(async (meta) => {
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
      return {
        ...meta,
        exists,
        ...(size !== undefined ? { size } : {}),
        ...(modifiedAt !== undefined ? { modifiedAt } : {}),
        ...(modifiedAt !== undefined && !meta.updatedAt ? { updatedAt: modifiedAt } : {}),
      }
    }),
  )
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
    const restoredAtCurrent = configStore.get('sessionArchiveRestoredAt') || {}
    if (Object.keys(restoredAtCurrent).some((k) => removeKeys.has(k))) {
      const nextRestoredAt = { ...restoredAtCurrent }
      for (const k of Object.keys(nextRestoredAt)) {
        if (removeKeys.has(k)) delete nextRestoredAt[k]
      }
      configStore.set('sessionArchiveRestoredAt', nextRestoredAt)
    }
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

function autoArchiveDays(): SessionAutoArchiveDays {
  return normalizeSessionAutoArchiveDays(configStore.get('sessionAutoArchiveDays'))
}

function autoArchivePinned(): boolean {
  return configStore.get('sessionAutoArchivePinned') === true
}

type ScanRequest = { skip: Set<string>; refresh: boolean }
let scanning: { request: ScanRequest; result: Promise<ArchivedSessionEntry[]> } | null = null

export async function scanAutoArchive(options: ArchiveScanOptions = {}): Promise<ArchivedSessionEntry[]> {
  const days = autoArchiveDays()
  if (!days) return []
  const request = scanning?.request ?? { skip: new Set<string>(), refresh: false }
  for (const file of [options.activeSessionFile, ...(options.runningSessionFiles || [])]) {
    if (file) request.skip.add(keyOf(file))
  }
  request.refresh ||= options.refresh === true
  if (scanning) return scanning.result
  // Only share the enumeration and commit. A new threshold may arrive while
  // listArchivedSessions is still checking files for the previous response.
  const result = runAutoArchiveScan(request, days)
    .finally(() => { scanning = null })
    .then((changed) => changed ? listArchivedSessions() : [])
  scanning = { request, result }
  return result
}

async function runAutoArchiveScan(request: ScanRequest, days: SessionAutoArchiveDays): Promise<boolean> {
  while (days) {
    const refresh = request.refresh
    // Scan every project the sidebar can show: registered recents, the current project,
    // and projects discovered from ~/.pi/agent/sessions (auto-loaded, never manually added).
    const discovered = await discoverSessionProjects(refresh).catch(() => [] as string[])
    const projects = uniqueWorkspacePaths(
      [configStore.get('currentProject'), ...(configStore.get('recentProjects') || []), ...discovered].filter(
        (p): p is string => typeof p === 'string' && p.trim().length > 0,
      ),
    )
    // Reuse only the folder names, never cached activity timestamps for archive decisions.
    if (projects.length) await sessionPreviewProcess.invalidateListSessions()
    // Fetch project session lists with bounded concurrency (each is a round trip to the
    // session-preview process); sequential fetching over ~50 projects took ~700ms.
    const rowsByProject: SessionOnDiskRow[][] = projects.map(() => [])
    let nextProject = 0
    const fetchWorker = async () => {
      for (;;) {
        const index = nextProject++
        if (index >= projects.length) return
        rowsByProject[index] = await sessionPreviewProcess
          .listSessions(projects[index])
          .catch(() => [] as SessionOnDiskRow[])
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, projects.length) }, () => fetchWorker()))
    // A settings change or a manual refresh can supersede the in-flight enumeration.
    const latestDays = autoArchiveDays()
    if (days !== latestDays || refresh !== request.refresh) {
      days = latestDays
      continue
    }
    const cutoff = Date.now() - days * 86_400_000
    const pending: ArchiveSessionInput[] = []
    const skip = new Set(request.skip)
    skip.add(keyOf(currentVisibleSessionFile()))
    for (const slot of workerManager.listSessionRuntime()) {
      if (slot.running) skip.add(keyOf(slot.sessionFile))
    }
    const pinned = new Set((configStore.get('pinnedSessions') || []).map(keyOf).filter(Boolean))
    const archived = archivedKeySet()
    const restoredAt = configStore.get('sessionArchiveRestoredAt') || {}
    for (let projectIndex = 0; projectIndex < projects.length; projectIndex++) {
      const project = projects[projectIndex]
      const rows = rowsByProject[projectIndex]
      for (const row of rows) {
        if (!row.path || !row.id) continue
        const key = keyOf(row.path)
        if (!key || (!autoArchivePinned() && pinned.has(key)) || archived.has(key) || skip.has(key)) continue
        if (!Number.isFinite(row.messageCount ?? NaN) || (row.messageCount ?? 0) <= 0) continue
        const modified = rowTime(row)
        if (!modified) continue
        // Restored sessions get a full grace period: count inactivity from the restore time.
        const restoredTime = restoredAt[key] || 0
        const lastActivity = Math.max(modified, restoredTime)
        if (lastActivity >= cutoff) continue
        pending.push({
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
      }
    }
    if (!pending.length) return false
    // Re-read pin state immediately before the config write. A pin added while the
    // session lists were loading must still protect the session unless the opt-in is on.
    if (!autoArchivePinned()) {
      const latestPinned = new Set((configStore.get('pinnedSessions') || []).map(keyOf).filter(Boolean))
      for (let i = pending.length - 1; i >= 0; i--) {
        if (latestPinned.has(keyOf(pending[i].sessionFile))) pending.splice(i, 1)
      }
    }
    if (!pending.length) return false
    archiveSessionsBatch(pending)
    return true
  }
  return false
}

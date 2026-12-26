import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { configStore } from './config-store'
import { normalizeSessionFileKey } from '@shared/session-file-key'
import { workspacePathKey } from '@shared/workspace-path'
import { resolveActiveAgentDir } from './agent-dir'

function readFirstLine(file: string): string {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const buf = Buffer.alloc(16384)
    const bytes = readSync(fd, buf, 0, buf.length, 0)
    const text = buf.toString('utf8', 0, bytes)
    const nl = text.indexOf('\n')
    return nl >= 0 ? text.slice(0, nl) : text
  } catch {
    return ''
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        /* ignore */
      }
    }
  }
}

function cwdFromSessionFile(file: string): string | null {
  const line = readFirstLine(file)
  if (!line) return null
  try {
    const parsed = JSON.parse(line) as { type?: string; cwd?: unknown }
    if (parsed?.type === 'session' && typeof parsed.cwd === 'string' && parsed.cwd.trim()) {
      return parsed.cwd
    }
  } catch {
    /* corrupted header */
  }
  return null
}

/** Per-file header cache: (mtime,size) → cwd, so repeated visibility checks don't re-read files. */
let fileCwdCache: { sessionsDir: string; entries: Map<string, { mtimeMs: number; size: number; cwd: string | null }> } | null = null

export function clearSessionProjectVisibilityCache(): void {
  fileCwdCache = null
}

function loadSessionCwds(sessionsDir: string): Map<string, string | null> {
  const previous = fileCwdCache && fileCwdCache.sessionsDir === sessionsDir ? fileCwdCache.entries : null
  const nextEntries = new Map<string, { mtimeMs: number; size: number; cwd: string | null }>()
  let dirs: string[]
  try {
    dirs = readdirSync(sessionsDir)
  } catch {
    fileCwdCache = { sessionsDir, entries: nextEntries }
    return new Map()
  }
  const out = new Map<string, string | null>()
  for (const name of dirs) {
    const dir = join(sessionsDir, name)
    let entries: string[]
    try {
      entries = readdirSync(dir).filter((file) => file.endsWith('.jsonl') && !file.endsWith('.progress.jsonl'))
    } catch {
      continue
    }
    for (const entry of entries) {
      const file = join(dir, entry)
      let st
      try {
        st = statSync(file)
      } catch {
        continue
      }
      if (!st.isFile()) continue
      const known = previous?.get(file)
      let cwd: string | null
      if (known && known.mtimeMs === st.mtimeMs && known.size === st.size) {
        cwd = known.cwd
      } else {
        cwd = cwdFromSessionFile(file)
      }
      nextEntries.set(file, { mtimeMs: st.mtimeMs, size: st.size, cwd })
      out.set(file, cwd)
    }
  }
  fileCwdCache = { sessionsDir, entries: nextEntries }
  return out
}

/**
 * Hide projects whose session files all live in the archive. Projects with no session
 * files yet (newly added empty folders) stay visible. Restoring an archived session
 * makes the project visible again because the session file remains on disk.
 */
export function sessionProjectVisibility(projects: string[]): {
  visible: string[]
  allArchivedWorkspaceKeys: Set<string>
} {
  const allArchivedWorkspaceKeys = new Set<string>()
  const unfiltered = { visible: projects, allArchivedWorkspaceKeys }
  const archivedRaw = configStore.get('archivedSessions') || []
  const archived = new Set(archivedRaw.map((file) => normalizeSessionFileKey(file)).filter(Boolean))
  if (archived.size === 0) return unfiltered

  let sessionsDir: string
  try {
    sessionsDir = join(resolveActiveAgentDir(), 'sessions')
  } catch {
    return unfiltered
  }
  if (!statSyncSafeDir(sessionsDir)) return unfiltered

  // Git can discover worktrees absent from recents. Report only positively known
  // all-archived workspaces, not the complement of the visible project list.
  const visibleKeys = new Set<string>()
  for (const [file, cwd] of loadSessionCwds(sessionsDir)) {
    if (!cwd) continue
    const key = workspacePathKey(cwd)
    if (archived.has(normalizeSessionFileKey(file))) allArchivedWorkspaceKeys.add(key)
    else visibleKeys.add(key)
  }
  for (const key of visibleKeys) allArchivedWorkspaceKeys.delete(key)
  const visible = projects.filter((project) =>
    !allArchivedWorkspaceKeys.has(workspacePathKey(project)) && statSyncSafeDir(project),
  )
  return { visible, allArchivedWorkspaceKeys }
}

export function filterProjectsWithVisibleSessions(projects: string[]): string[] {
  return projects.length ? sessionProjectVisibility(projects).visible : projects
}

function statSyncSafeDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

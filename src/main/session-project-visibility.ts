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

/**
 * Hide projects whose session files all live in the archive. Projects with no session
 * files yet (newly added empty folders) stay visible. Restoring an archived session
 * makes the project visible again because the session file remains on disk.
 */
export function filterProjectsWithVisibleSessions(projects: string[]): string[] {
  if (projects.length === 0) return projects
  const archivedRaw = configStore.get('archivedSessions') || []
  const archived = new Set(archivedRaw.map((file) => normalizeSessionFileKey(file)).filter(Boolean))
  if (archived.size === 0) return projects

  let sessionsDir: string
  try {
    sessionsDir = join(resolveActiveAgentDir(), 'sessions')
  } catch {
    return projects
  }
  let dirs: string[]
  try {
    dirs = readdirSync(sessionsDir)
  } catch {
    return projects
  }

  // cwdKey -> { total, visible }
  const stats = new Map<string, { total: number; visible: number }>()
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
      let isFile = false
      try {
        isFile = statSync(file).isFile()
      } catch {
        isFile = false
      }
      if (!isFile) continue
      const cwd = cwdFromSessionFile(file)
      if (!cwd) continue
      const key = workspacePathKey(cwd)
      const stat = stats.get(key) ?? { total: 0, visible: 0 }
      stat.total += 1
      const norm = normalizeSessionFileKey(file)
      if (!norm || !archived.has(norm)) stat.visible += 1
      stats.set(key, stat)
    }
  }

  return projects.filter((project) => {
    // Project folder no longer exists: drop it from the sidebar.
    try {
      if (!statSync(project).isDirectory()) return false
    } catch {
      return false
    }
    const stat = stats.get(workspacePathKey(project))
    // No session files yet (new empty project): keep visible.
    if (!stat) return true
    return stat.visible > 0
  })
}

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { workspacePathsEqual } from '@shared/workspace-path'

/** Cache of discovered project folders, refreshed at most every few seconds. */
const DISCOVERY_TTL_MS = 5000
let cached: { at: number; dir: string; paths: string[] } | null = null

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function cwdFromSessionDir(dir: string): string | null {
  let entries: string[]
  try {
    entries = readdirSync(dir).filter((name) => name.endsWith('.jsonl') && !name.endsWith('.progress.jsonl'))
  } catch {
    return null
  }
  // Newest session first so a renamed/moved project resolves to its latest cwd.
  const newestFirst = entries
    .map((name) => {
      try {
        return { name, mtime: statSync(join(dir, name)).mtimeMs }
      } catch {
        return { name, mtime: 0 }
      }
    })
    .sort((a, b) => b.mtime - a.mtime)
  for (const entry of newestFirst) {
    try {
      const fd = readFileSync(join(dir, entry.name), { encoding: 'utf8', flag: 'r' })
      const newline = fd.indexOf('\n')
      const firstLine = newline >= 0 ? fd.slice(0, newline) : fd.slice(0, 8192)
      const parsed = JSON.parse(firstLine) as { type?: string; cwd?: unknown }
      if (parsed?.type === 'session' && typeof parsed.cwd === 'string' && parsed.cwd.trim()) {
        return parsed.cwd
      }
    } catch {
      /* try older session file */
    }
  }
  return null
}

/** Project folders that have sessions under the given pi agent directory. */
export function discoverProjectsInAgentDir(agentDir: string, force = false): string[] {
  const sessionsDir = join(agentDir, 'sessions')
  const now = Date.now()
  if (!force && cached && cached.dir === sessionsDir && now - cached.at < DISCOVERY_TTL_MS) return cached.paths
  const found: string[] = []
  const seen = new Set<string>()
  let dirs: string[]
  try {
    dirs = readdirSync(sessionsDir)
  } catch {
    cached = { at: now, dir: sessionsDir, paths: [] }
    return []
  }
  for (const name of dirs) {
    const dir = join(sessionsDir, name)
    const cwd = cwdFromSessionDir(dir)
    if (!cwd) continue
    const normCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
    if (/(^|\/)sandbox-workspaces\//.test(normCwd) || /\/sandbox-workspaces$/.test(normCwd)) continue
    if (!isDirectory(cwd)) continue
    if (seen.has(cwd)) continue
    if (found.some((p) => workspacePathsEqual(p, cwd))) continue
    seen.add(cwd)
    found.push(cwd)
  }
  cached = { at: now, dir: sessionsDir, paths: found }
  return found
}

export function clearSessionProjectDiscoveryCache(): void {
  cached = null
}

/** Project folders that have sessions under the active pi agent `sessions/` directory. */
export async function discoverSessionProjects(force = false): Promise<string[]> {
  const { resolveActiveAgentDir } = await import('./agent-dir')
  return discoverProjectsInAgentDir(resolveActiveAgentDir(), force)
}

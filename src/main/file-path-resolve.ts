import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Build a matcher for a path segment where `...` / `…` stand for any text. */
function segmentPattern(segment: string): RegExp | null {
  const hasEllipsis = /\.\.\.|…/.test(segment)
  if (!hasEllipsis) return null
  const source = segment
    .split(/(?:\.\.\.|…)/)
    .map(escapeRegex)
    .join('.*')
  return new RegExp(`^${source}$`, 'i')
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function findMatchingFiles(
  root: string,
  segments: string[],
  index: number,
  depth: number,
  out: Array<{ path: string; mtime: number }>,
): Promise<void> {
  if (out.length > 20 || depth > 6) return
  const segment = segments[index]
  const pattern = segmentPattern(segment)
  if (!pattern) {
    const next = join(root, segment)
    if (index === segments.length - 1) {
      if (await isFile(next)) {
        const st = await stat(next)
        out.push({ path: next, mtime: st.mtimeMs })
      }
      return
    }
    if (await isDir(next)) await findMatchingFiles(next, segments, index + 1, depth + 1, out)
    return
  }
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return
  }
  for (const name of entries) {
    if (!pattern.test(name)) continue
    const next = join(root, name)
    if (index === segments.length - 1) {
      if (await isFile(next)) {
        const st = await stat(next)
        out.push({ path: next, mtime: st.mtimeMs })
      }
    } else if (await isDir(next)) {
      await findMatchingFiles(next, segments, index + 1, depth + 1, out)
    }
  }
}

async function searchByName(root: string, namePattern: RegExp, maxDepth: number): Promise<Array<{ path: string; mtime: number }>> {
  const out: Array<{ path: string; mtime: number }> = []
  const walk = async (dir: string, depth: number) => {
    if (depth > maxDepth || out.length >= 20) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const full = join(dir, entry.name)
      if (entry.isFile() && namePattern.test(entry.name)) {
        try {
          const st = await stat(full)
          out.push({ path: full, mtime: st.mtimeMs })
        } catch { /* ignore */ }
      } else if (entry.isDirectory()) {
        await walk(full, depth + 1)
      }
    }
  }
  await walk(root, 0)
  return out
}

export interface ResolveFileResult {
  exists: boolean
  path: string | null
  exact: boolean
  fuzzy: boolean
}

/**
 * Resolve a file path that may have been shortened with `...` / `…` anywhere in its path
 * (models often abbreviate long file names or directories). Exact existing paths return as-is.
 */
export async function resolveExistingFilePath(
  input: string,
  workspaceRoot?: string,
): Promise<ResolveFileResult> {
  const raw = String(input || '').trim()
  if (!raw || /[\u0000-\u001f]/.test(raw)) return { exists: false, path: null, exact: false, fuzzy: false }
  const normalized = normalize(raw)
  if (await isFile(normalized)) return { exists: true, path: normalized, exact: true, fuzzy: false }

  // Ellipsis segments: walk from the deepest existing literal prefix.
  const hasEllipsis = /\.\.\.|…/.test(normalized)
  if (hasEllipsis) {
    const parts = normalized.split(/[/\\]/).filter(Boolean)
    const rootPrefix = normalized.startsWith('/') ? '/' : ''
    let existingPrefix = rootPrefix
    let firstPatternIndex = 0
    for (let i = 0; i < parts.length; i++) {
      if (segmentPattern(parts[i])) {
        firstPatternIndex = i
        break
      }
      const candidate = rootPrefix === '/'
        ? '/' + [...parts.slice(0, i), parts[i]].join('/')
        : [...parts.slice(0, i + 1)].join('/')
      if (await isDir(candidate)) {
        existingPrefix = candidate
        firstPatternIndex = i + 1
      } else break
    }
    const roots: string[] = [existingPrefix]
    if (workspaceRoot && isAbsolute(workspaceRoot) && workspaceRoot !== existingPrefix) roots.push(workspaceRoot)
    for (const root of roots) {
      const out: Array<{ path: string; mtime: number }> = []
      if (root === existingPrefix) {
        await findMatchingFiles(existingPrefix, parts.slice(firstPatternIndex), 0, 0, out)
      } else {
        // Search from workspace for any suffix starting at the first pattern segment.
        await findMatchingFiles(root, parts.slice(firstPatternIndex), 0, 0, out)
      }
      if (out.length) {
        out.sort((a, b) => b.mtime - a.mtime)
        return { exists: true, path: out[0].path, exact: false, fuzzy: true }
      }
    }
  }

  // No ellipsis (or no match): look for a matching base name next to the path or in workspace.
  const name = basename(raw)
  if (name) {
    const parent = dirname(normalized)
    if (await isDir(parent)) {
      try {
        const entries = await readdir(parent)
        const lower = name.toLowerCase()
        const exactCi = entries.find((e) => e.toLowerCase() === lower)
        if (exactCi) {
          const full = join(parent, exactCi)
          if (await isFile(full)) return { exists: true, path: full, exact: false, fuzzy: true }
        }
        const prefix = name.replace(/\.\.\.|…/g, '').slice(0, 4)
        if (prefix.length >= 3) {
          const candidates = entries.filter((e) => e.toLowerCase().startsWith(prefix.toLowerCase()))
          if (candidates.length === 1) {
            const full = join(parent, candidates[0])
            if (await isFile(full)) return { exists: true, path: full, exact: false, fuzzy: true }
          }
        }
      } catch { /* ignore */ }
    }
    if (workspaceRoot && isAbsolute(workspaceRoot) && await isDir(workspaceRoot)) {
      const pattern = new RegExp(`^${escapeRegex(name.replace(/\.\.\.|…/g, '.*'))}$`, 'i')
      const found = await searchByName(workspaceRoot, pattern, 4)
      if (found.length) {
        found.sort((a, b) => b.mtime - a.mtime)
        return { exists: true, path: found[0].path, exact: false, fuzzy: true }
      }
    }
  }

  return { exists: false, path: null, exact: false, fuzzy: false }
}

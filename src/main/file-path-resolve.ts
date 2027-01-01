import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { homedir } from 'node:os'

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

const CONTROL_RE = /[\u0000-\u001f]/

function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (/^~[/\\]/.test(value)) {
    const rest = value.slice(1).replace(/^[/\\]+/, '')
    return rest ? join(homedir(), rest) : homedir()
  }
  return value
}

function looksAbsolute(path: string): boolean {
  return isAbsolute(path) || /^[a-zA-Z]:[/\\]/.test(path) || /^\\\\/.test(path)
}

function decodePercent(value: string): string {
  if (!/%[0-9a-fA-F]{2}/.test(value)) return value
  try {
    const decoded = decodeURIComponent(value)
    return decoded && !CONTROL_RE.test(decoded) ? decoded : value
  } catch {
    return value
  }
}

/** Priority: explicit tool/session roots, then the current workspace. Ignore invalid roots. */
function collectRoots(workspaceRoot?: string, extraRoots?: string | string[]): string[] {
  const roots: string[] = []
  const add = (value: unknown) => {
    if (typeof value !== 'string') return
    const trimmed = expandHome(value.trim())
    if (!trimmed || CONTROL_RE.test(trimmed) || !looksAbsolute(trimmed)) return
    const normalized = normalize(trimmed)
    if (!roots.includes(normalized)) roots.push(normalized)
  }
  if (Array.isArray(extraRoots)) {
    for (const root of extraRoots.slice(0, 8)) add(root)
  } else if (extraRoots) add(extraRoots)
  add(workspaceRoot)
  return roots
}

function candidatePaths(normalized: string, roots: string[]): string[] {
  const out: string[] = []
  const add = (path: string) => {
    if (path && !out.includes(path)) out.push(path)
  }
  const variants = [normalized]
  const decoded = decodePercent(normalized)
  if (decoded !== normalized) variants.push(decoded)
  if (looksAbsolute(normalized)) {
    for (const variant of variants) add(variant)
    return out
  }
  if (roots.length === 0) {
    for (const variant of variants) add(variant)
    return out
  }
  for (const root of roots) {
    for (const variant of variants) {
      try { add(normalize(join(root, variant))) } catch { /* ignore malformed candidate */ }
    }
  }
  return out
}

async function matchInDirectory(parent: string, name: string): Promise<string | null> {
  if (!(await isDir(parent))) return null
  try {
    const entries = await readdir(parent)
    const lower = name.toLowerCase()
    const exactCi = entries.find((e) => e.toLowerCase() === lower)
    if (exactCi) {
      const full = join(parent, exactCi)
      if (await isFile(full)) return full
    }
    // Prefix abbreviation is only an ellipsis feature (`report...pdf`); applying the first four
    // chars to ordinary names made `node.exe`/`node` resolve to any single `node-*` file.
    if (!/\.\.\.|…/.test(name)) return null
    const prefix = name.replace(/\.\.\.|…/g, '').slice(0, 4)
    if (prefix.length >= 3) {
      const candidates = entries.filter((e) => e.toLowerCase().startsWith(prefix.toLowerCase()))
      if (candidates.length === 1) {
        const full = join(parent, candidates[0])
        if (await isFile(full)) return full
      }
    }
  } catch { /* ignore unreadable directory */ }
  return null
}

async function findEllipsisMatch(candidate: string): Promise<string | null> {
  const parts = candidate.split(/[/\\]/).filter(Boolean)
  const rootPrefix = candidate.startsWith('/') ? '/' : ''
  let existingPrefix = rootPrefix
  let firstPatternIndex = 0
  for (let i = 0; i < parts.length; i++) {
    if (segmentPattern(parts[i])) {
      firstPatternIndex = i
      break
    }
    const next = rootPrefix === '/'
      ? '/' + parts.slice(0, i + 1).join('/')
      : parts.slice(0, i + 1).join('/')
    if (await isDir(next)) {
      existingPrefix = next
      firstPatternIndex = i + 1
    } else break
  }
  const out: Array<{ path: string; mtime: number }> = []
  await findMatchingFiles(existingPrefix, parts.slice(firstPatternIndex), 0, 0, out)
  if (!out.length) return null
  out.sort((a, b) => b.mtime - a.mtime)
  return out[0].path
}

/**
 * Resolve a file path that may have been shortened with `...` / `…` anywhere in its path
 * (models often abbreviate long file names or directories). Exact existing paths return as-is.
 * Relative paths are resolved against explicit tool/session roots first, then the workspace.
 */
export async function resolveExistingFilePath(
  input: string,
  workspaceRoot?: string,
  extraRoots?: string | string[],
): Promise<ResolveFileResult> {
  const raw = expandHome(String(input || '').trim())
  if (!raw || CONTROL_RE.test(raw)) return { exists: false, path: null, exact: false, fuzzy: false }
  const normalized = normalize(raw)
  const roots = collectRoots(workspaceRoot, extraRoots)
  const candidates = candidatePaths(normalized, roots)

  // Exact raw paths (absolute or resolved relative) win before any abbreviation search.
  for (const candidate of candidates) {
    if (await isFile(candidate)) return { exists: true, path: candidate, exact: true, fuzzy: false }
  }

  // Ellipsis segments: walk from the deepest existing literal prefix.
  if (candidates.some((candidate) => /\.\.\.|…/.test(candidate))) {
    for (const candidate of candidates) {
      if (!/\.\.\.|…/.test(candidate)) continue
      const matched = await findEllipsisMatch(candidate)
      if (matched) return { exists: true, path: matched, exact: false, fuzzy: true }
    }
    if (workspaceRoot && isAbsolute(workspaceRoot) && looksAbsolute(normalized)) {
      const parts = normalized.split(/[/\\]/).filter(Boolean)
      const firstPatternIndex = parts.findIndex((part) => segmentPattern(part) !== null)
      if (firstPatternIndex >= 0) {
        const out: Array<{ path: string; mtime: number }> = []
        await findMatchingFiles(workspaceRoot, parts.slice(firstPatternIndex), 0, 0, out)
        if (out.length) {
          out.sort((a, b) => b.mtime - a.mtime)
          return { exists: true, path: out[0].path, exact: false, fuzzy: true }
        }
      }
    }
  }

  // No ellipsis (or no match): look for a matching base name next to a candidate or in candidate roots.
  const name = basename(decodePercent(normalized))
  if (name) {
    for (const candidate of candidates) {
      if (!looksAbsolute(candidate)) continue
      const matched = await matchInDirectory(dirname(candidate), name)
      if (matched) return { exists: true, path: matched, exact: false, fuzzy: true }
    }
    // Absolute paths must not be reinterpreted by name search in a project root they do not belong to.
    // Recursive basename lookup is reserved for abbreviated (ellipsis) names; ordinary bare names
    // like `node-shim.test.ts` in prose must not match an unrelated file in a subdirectory.
    if (!looksAbsolute(normalized) && /\.\.\.|…/.test(name)) {
      for (const root of roots) {
        if (!(await isDir(root))) continue
        const pattern = new RegExp(`^${escapeRegex(name.replace(/\.\.\.|…/g, '.*'))}$`, 'i')
        const found = await searchByName(root, pattern, 4)
        if (found.length) {
          found.sort((a, b) => b.mtime - a.mtime)
          return { exists: true, path: found[0].path, exact: false, fuzzy: true }
        }
      }
    }
  }

  return { exists: false, path: null, exact: false, fuzzy: false }
}

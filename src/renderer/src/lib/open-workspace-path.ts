import { useUIStore } from '@renderer/stores/ui-store'
import { normalizeWslWindowsPath, windowsPathToWsl, wslWindowsPathDistro } from '@shared/wsl-path'
import { isAbsoluteFsPath, normalizeFsPath } from '@renderer/features/workspace-files/path-utils'
import { openLocalFileInSystem } from '@renderer/lib/open-in-system'

const SOURCE_LOCATION_SUFFIX = /(\.[^/\\:?#]+):(\d+)(?::\d+)?(?=[?#]|$)/

export function localFileLineFromHref(href: string): number | undefined {
  const value = href.trim()
  const line = Number(value.match(SOURCE_LOCATION_SUFFIX)?.[2] ?? value.match(/#L(\d+)(?:-L?\d+)?$/i)?.[1])
  return Number.isSafeInteger(line) && line > 0 ? line : undefined
}

/** UNC links can initiate network access. Only reuse an already open share. */
export function outsideWorkspaceShare(path: string, workspaceRoot: string | null) {
  const normalized = path.replace(/\\/g, '/').toLowerCase()
  if (!normalized.startsWith('//')) return false
  const share = normalized.match(/^\/\/[^/]+\/[^/]+(?=\/|$)/)?.[0]
  const root = (workspaceRoot ?? '').replace(/\\/g, '/').toLowerCase()
  return !share || (root !== share && !root.startsWith(share + '/'))
}

/** Decode local Markdown destinations without treating web or executable URLs as files. */
export function localFilePathFromHref(href: string, baseDirectory?: string | null): string | null {
  // micromark percent-encodes the backslash after a Windows drive letter.
  let raw = href.trim().replace(/^([a-z]:)%5c/i, '$1\\')
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw) || raw.startsWith('#') || raw.startsWith('?')) return null
  // Source citations append :line[:column]; encoded colons still belong to the filename.
  raw = raw.replace(SOURCE_LOCATION_SUFFIX, '$1')
  if (raw.startsWith('//') && !wslWindowsPathDistro(raw)) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^file:/i.test(raw) && !/^[a-zA-Z]:[/\\]/.test(raw)) return null
  if (baseDirectory && !/^file:/i.test(raw) && !/^[/\\]|^[a-zA-Z]:[/\\]/.test(raw)) {
    const directory = baseDirectory.replace(/\\/g, '/')
    // A UNC share (including a WSL distro) is a filesystem root, not a parent directory.
    const uncRoot = directory.match(/^\/\/[^/]+\/[^/]+(?=\/|$)/)?.[0] ?? ''
    const base = encodeURI(directory.slice(uncRoot.length).replace(/\/+$/, '') + '/').replace(/[?#]/g, encodeURIComponent)
    try {
      const resolved = new URL(raw.replace(/\\/g, '/'), `${base.startsWith('/') ? 'file://' : 'file:///'}${base}`)
      raw = uncRoot ? `file:${encodeURI(uncRoot).replace(/[?#]/g, encodeURIComponent)}${resolved.pathname}${resolved.search}${resolved.hash}` : resolved.href
    } catch {
      return null
    }
  }
  if (/^file:/i.test(raw)) {
    try {
      const url = new URL(raw)
      raw = url.hostname && url.hostname !== 'localhost' ? `//${url.hostname}${url.pathname}` : url.pathname
      if (/^\/[a-zA-Z]:\//.test(raw)) raw = raw.slice(1)
    } catch {
      return null
    }
  }
  try {
    const decoded = decodeURIComponent(raw.split(/[?#]/, 1)[0])
    return decoded && !/[\u0000-\u001f\u007f]/.test(decoded) ? decoded : null
  } catch {
    return null
  }
}

/** Resolve a workspace-relative path (or workspace-absolute path) to absolute. */
export function resolveWorkspaceFilePath(input: string, workspaceRoot?: string | null): string | null {
  let raw = input.replace(/\\/g, '/').replace(/^\.\//, '').trim()
  if (!raw || raw.split('/').includes('..')) return null
  if (!workspaceRoot) return isAbsoluteFsPath(raw) ? normalizeFsPath(raw) : null
  let root = workspaceRoot.replace(/\\/g, '/')
  const rootDistro = wslWindowsPathDistro(root)
  const pathDistro = wslWindowsPathDistro(raw)
  if (pathDistro && pathDistro.toLowerCase() !== rootDistro?.toLowerCase()) return null
  if (rootDistro || /^[a-zA-Z]:\//.test(root)) {
    raw = windowsPathToWsl(null, normalizeWslWindowsPath(raw))
    root = windowsPathToWsl(null, normalizeWslWindowsPath(root))
  }
  root = root.replace(/\/$/, '')
  const caseInsensitive = /^[a-zA-Z]:[/\\]/.test(workspaceRoot) || (root.startsWith('//') && !rootDistro)
  const comparedPath = caseInsensitive ? raw.toLowerCase() : raw
  const comparedRoot = caseInsensitive ? root.toLowerCase() : root
  if (comparedPath.startsWith(comparedRoot + '/')) {
    return normalizeFsPath(`${root}/${input.replace(/\\/g, '/').slice(root.length + 1)}`)
  }
  if (comparedPath === comparedRoot) return null
  if (isAbsoluteFsPath(raw)) return normalizeFsPath(raw)
  return normalizeFsPath(`${root}/${raw}`)
}

/** Open a workspace file with the system default application. */
export function openWorkspaceRelativePath(relPath: string, _line?: number): boolean {
  const store = useUIStore.getState()
  const abs = resolveWorkspaceFilePath(relPath, store.currentWorkspace)
  if (!abs) return false
  void openLocalFileInSystem(abs)
  return true
}

/** Open a workspace file in the system default application. */
export function openReviewGitForPath(relPath: string): void {
  const store = useUIStore.getState()
  const raw = relPath.replace(/\\/g, '/').trim()
  if (!raw) return
  const abs = resolveWorkspaceFilePath(raw, store.currentWorkspace) ?? (isAbsoluteFsPath(raw) ? normalizeFsPath(raw) : null)
  if (abs) void openLocalFileInSystem(abs)
}

/** Open a session file (from the turn activity list) in the system default application. */
export function openReviewSessionForPath(relPath: string): void {
  openReviewGitForPath(relPath)
}

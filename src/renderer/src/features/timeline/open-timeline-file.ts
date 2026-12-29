import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { localFilePathFromHref, outsideWorkspaceShare } from '@renderer/lib/open-workspace-path'
import { openLocalFileInSystem } from '@renderer/lib/open-in-system'
import { wslWindowsPathDistro } from '@shared/wsl-path'
import { useUIStore } from '@renderer/stores/ui-store'
import { resolveFsPathAgainstRoot } from '@renderer/features/workspace-files/path-utils'

export const ABSOLUTE_FILE_RE = /^[/\\]|^[a-zA-Z]:[/\\]/

export interface TimelineFileOptions {
  /** Tool/session working directory used to resolve relative outputs first. */
  cwd?: string
  baseDir?: string
  /** Additional roots, in priority order, before the current workspace. */
  candidateRoots?: string[]
}

interface TimelineFileRequest {
  /** Path handed to fs.resolvePath: absolute, or the original relative path when roots are supplied. */
  path: string
  /** Absolute path used when resolution fails, so shell.openPath never receives a bare relative path. */
  fallback: string
  extraRoots?: string[]
}

function validRoot(value: string | undefined, workspaceRoot: string | null): string | null {
  if (!value) return null
  let resolved = value.trim()
  if (!resolved || /[\u0000-\u001f]/.test(resolved)) return null
  if (!ABSOLUTE_FILE_RE.test(resolved)) {
    // Relative directory mentions such as `.image-gen/` resolve against the current workspace.
    if (!workspaceRoot || resolved.includes(':') || /^file:/i.test(resolved)) return null
    const combined = resolveFsPathAgainstRoot(resolved.replace(/[\\/]+$/, ''), workspaceRoot)
    if (!combined) return null
    resolved = combined
  }
  if (outsideWorkspaceShare(resolved, workspaceRoot) && !wslWindowsPathDistro(resolved)) return null
  return resolved
}

/** Attachments are raw paths; tool cards may hand over `file://` URLs or paths relative to a tool cwd. */
function buildRequest(path: string, options?: TimelineFileOptions): TimelineFileRequest | null {
  if (!path || /[\u0000-\u001f]/.test(path)) return null
  const decoded = /^file:/i.test(path) ? localFilePathFromHref(path) ?? path : path
  const root = useUIStore.getState().currentWorkspace
  if (outsideWorkspaceShare(decoded, root) && !wslWindowsPathDistro(decoded)) return null
  if (ABSOLUTE_FILE_RE.test(decoded)) return { path: decoded, fallback: decoded }
  if (decoded.includes(':')) return null
  const relative = decoded.replace(/^\.[/\\]/, '')
  const extraRoots: string[] = []
  for (const candidate of [options?.cwd, options?.baseDir, ...(options?.candidateRoots ?? [])]) {
    const valid = validRoot(candidate, root)
    if (valid && !extraRoots.includes(valid)) extraRoots.push(valid)
  }
  if (extraRoots.length > 0) {
    const fallback = resolveFsPathAgainstRoot(relative, extraRoots[0])
    return fallback
      ? { path: decoded, fallback, extraRoots }
      : null
  }
  if (!root) return null
  const combined = resolveFsPathAgainstRoot(relative, root)
  return combined ? { path: combined, fallback: combined } : null
}

export async function revealTimelineFile(path: string, options?: TimelineFileOptions) {
  const request = buildRequest(path, options)
  if (request) {
    const resolved = await resolveTimelinePath(request)
    const result = await ipcClient.invoke('shell.showItemInFolder', { path: resolved }).catch(() => null)
    if (result?.ok) return
  }
  toast.error(i18n.t('common:sidebar.revealFailed'))
}

async function resolveTimelinePath(request: TimelineFileRequest): Promise<string> {
  const workspaceRoot = useUIStore.getState().currentWorkspace ?? undefined
  const payload = request.extraRoots?.length
    ? { path: request.path, workspaceRoot, candidateRoots: request.extraRoots }
    : { path: request.path, workspaceRoot }
  const resolved = await ipcClient
    .invoke('fs.resolvePath', payload)
    .catch(() => null)
  if (resolved?.exists && typeof resolved.path === 'string' && resolved.path && ABSOLUTE_FILE_RE.test(resolved.path)) {
    return resolved.path
  }
  return request.fallback
}

export async function openTimelineFile(path: string, _line?: number, _external = false, options?: TimelineFileOptions) {
  const request = buildRequest(path, options)
  if (!request) {
    toast.error(i18n.t('common:sidebar.revealFailed'))
    return
  }
  // Abbreviated names (ellipsis) in generated links are resolved to the real file first.
  const resolved = await resolveTimelinePath(request)
  // A generated link may point at an executable. Reveal it rather than launching it.
  if (/\.(exe|msi|com|scr|lnk|url|cmd|bat|ps1|vbs|js|hta|reg|sh|app|command|desktop)[. ]*$/i.test(resolved)) {
    return revealTimelineFile(resolved)
  }
  await openLocalFileInSystem(resolved)
}

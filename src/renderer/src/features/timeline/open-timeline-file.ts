import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { outsideWorkspaceShare } from '@renderer/lib/open-workspace-path'
import { openLocalFileInSystem } from '@renderer/lib/open-in-system'
import { wslWindowsPathDistro } from '@shared/wsl-path'
import { useUIStore } from '@renderer/stores/ui-store'
import { resolveFsPathAgainstRoot } from '@renderer/features/workspace-files/path-utils'

export const ABSOLUTE_FILE_RE = /^[/\\]|^[a-zA-Z]:[/\\]/

/** Attachments are raw paths, unlike already decoded Markdown destinations. */
function absolutePath(path: string) {
  if (!path || /[\u0000-\u001f]/.test(path)) return null
  const root = useUIStore.getState().currentWorkspace
  if (outsideWorkspaceShare(path, root) && !wslWindowsPathDistro(path)) return null
  if (ABSOLUTE_FILE_RE.test(path)) return path
  if (!root || path.includes(':')) return null
  return resolveFsPathAgainstRoot(path.replace(/^\.[/\\]/, ''), root)
}

export async function revealTimelineFile(path: string) {
  const abs = absolutePath(path)
  if (abs) {
    const resolved = await resolveTimelinePath(abs)
    const result = await ipcClient.invoke('shell.showItemInFolder', { path: resolved }).catch(() => null)
    if (result?.ok) return
  }
  toast.error(i18n.t('common:sidebar.revealFailed'))
}

async function resolveTimelinePath(abs: string): Promise<string> {
  const workspaceRoot = useUIStore.getState().currentWorkspace ?? undefined
  const resolved = await ipcClient
    .invoke('fs.resolvePath', { path: abs, workspaceRoot })
    .catch(() => null)
  if (resolved?.exists && typeof resolved.path === 'string' && resolved.path) return resolved.path
  return abs
}

export async function openTimelineFile(path: string, _line?: number, _external = false) {
  const abs = absolutePath(path)
  if (!abs) {
    toast.error(i18n.t('common:sidebar.revealFailed'))
    return
  }
  // Abbreviated names (ellipsis) in generated links are resolved to the real file first.
  const resolved = await resolveTimelinePath(abs)
  // A generated link may point at an executable. Reveal it rather than launching it.
  if (/\.(exe|msi|com|scr|lnk|url|cmd|bat|ps1|vbs|js|hta|reg|sh|app|command|desktop)[. ]*$/i.test(resolved)) {
    return revealTimelineFile(resolved)
  }
  await openLocalFileInSystem(resolved)
}

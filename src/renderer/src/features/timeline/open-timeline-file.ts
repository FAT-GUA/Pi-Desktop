import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { openExternalFilePath, openWorkspaceRelativePath, outsideWorkspaceShare } from '@renderer/lib/open-workspace-path'
import { wslWindowsPathDistro } from '@shared/wsl-path'
import { useUIStore } from '@renderer/stores/ui-store'
import { normalizeFsPath, resolveFsPathAgainstRoot } from '@renderer/features/workspace-files/path-utils'

import { opensWithDefaultApp } from './file-kind'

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
    const result = await ipcClient.invoke('shell.showItemInFolder', { path: abs }).catch(() => null)
    if (result?.ok) return
  }
  toast.error(i18n.t('common:sidebar.revealFailed'))
}

export async function openTimelineFile(path: string, line?: number, external = false) {
  const abs = absolutePath(path)
  if (!abs) {
    toast.error(i18n.t('common:sidebar.revealFailed'))
    return
  }
  if (!external && !opensWithDefaultApp(abs) && openWorkspaceRelativePath(abs, line)) return
  // Outside the project folder, text/markdown/code/image files preview directly in the Files panel;
  // this never depends on a system file association and never shows a red error toast.
  if (!opensWithDefaultApp(abs) && openExternalFilePath(abs, line)) return
  // A generated link may point at an executable. Reveal it rather than launching it.
  if (/\.(exe|msi|com|scr|lnk|url|cmd|bat|ps1|vbs|js|hta|reg|sh|app|command|desktop)[. ]*$/i.test(abs)) {
    return revealTimelineFile(abs)
  }
  const result = await ipcClient.invoke('shell.openPath', { path: abs }).catch(() => null)
  if (!result?.ok) {
    if (result?.error === 'not_found') {
      toast.error(i18n.t('timeline:link.fileMissing', { path: abs }))
      return
    }
    // Last resort: show the file (or a binary placeholder) in the Files panel instead of failing.
    if (openWorkspaceRelativePath(abs, line)) return
    if (openExternalFilePath(abs, line)) return
    const revealed = await ipcClient.invoke('shell.showItemInFolder', { path: abs }).catch(() => null)
    if (revealed?.ok) {
      toast.message(i18n.t('common:sidebar.revealFailed'), {
        description: abs,
      })
      return
    }
    toast.error(i18n.t('common:sidebar.revealFailed'), {
      description: abs,
      action: { label: i18n.t('files:menu.reveal'), onClick: () => void revealTimelineFile(abs) },
    })
  }
}

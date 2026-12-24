import { toast } from 'sonner'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'

export type SystemOpenResult = { ok: boolean; error?: string }

/** Open a local file with the OS default application. */
export async function openLocalFileInSystem(absPath: string): Promise<SystemOpenResult> {
  const result = await ipcClient.invoke('shell.openPath', { path: absPath }).catch(() => null)
  if (result?.ok) return { ok: true }
  if (result?.error === 'not_found') {
    toast.error(i18n.t('timeline:link.fileMissing', { path: absPath }))
    return { ok: false, error: 'not_found' }
  }
  toast.error(i18n.t('common:sidebar.revealFailed'), { description: absPath })
  return { ok: false, error: result?.error }
}

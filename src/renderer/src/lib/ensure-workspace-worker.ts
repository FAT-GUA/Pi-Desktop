import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { refreshComposerRunDisplay } from '@renderer/lib/composer-run-display'
import { resolveBootWorkspaceState } from '@renderer/lib/boot-workspace-state'
import { enterBlankSession } from '@renderer/lib/blank-session-transition'
import { getSessionNavigationToken, isSessionNavigationCurrent } from '@renderer/lib/session-navigation'

let bootstrapping: Promise<void> | null = null

/** Restore project-home metadata only. Never start a Worker or reopen a conversation on boot. */
export function ensureWorkspaceWorkerOnBoot(): Promise<void> {
  if (bootstrapping) return bootstrapping
  bootstrapping = (async () => {
    const initial = useUIStore.getState()
    if (initial.currentSessionId || initial.historySessionFile || initial.ephemeralSandboxDraft || initial.pendingNewSessionPlaceholder) return
    let project = initial.currentWorkspace
    if (!project) {
      const token = getSessionNavigationToken()
      try {
        const { settings } = await ipcClient.invoke('settings.get', { key: 'autoOpenLastProject' })
        if (settings?.autoOpenLastProject === true && isSessionNavigationCurrent(token)) {
          const result = await ipcClient.invoke('settings.get', { key: 'currentProject', refresh: true })
          project = result?.settings?.currentProject
        }
      } catch {
        // A failed settings read must not leave the composer disabled.
      }
      const current = useUIStore.getState()
      if (!isSessionNavigationCurrent(token) || current.currentWorkspace || current.currentSessionId ||
          current.historySessionFile || current.ephemeralSandboxDraft || current.pendingNewSessionPlaceholder) return
    }
    const boot = resolveBootWorkspaceState(project)
    if (boot.ephemeralDraft) {
      void ipcClient.invoke('settings.set', { key: 'currentProject', value: null }).catch(() => {})
      enterBlankSession('ephemeral-sandbox')
      queueMicrotask(() => void refreshComposerRunDisplay())
      return
    }
    const path = boot.workspace
    if (!path) return
    useUIStore.getState().setWorkspace(path)
    if (initial.currentWorkspace) {
      void ipcClient.invoke('settings.set', { key: 'currentProject', value: path }).catch(() => {})
    }
    try {
      await refreshComposerRunDisplay()
    } catch (error) {
      console.error('[ensureWorkspaceWorkerOnBoot]', error)
    }
  })()
  return bootstrapping
}

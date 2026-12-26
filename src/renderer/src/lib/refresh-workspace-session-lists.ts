import { ipcClient } from '@renderer/lib/ipc-client'
import { uniqueWorkspacePaths, workspacePathKey, workspacePathsEqual } from '@shared/workspace-path'
import type { SessionItem } from '@renderer/features/workspace/project-sidebar-types'
import { useUIStore } from '@renderer/stores/ui-store'

function isSandboxPath(path: string) {
  return path.replace(/\\/g, '/').includes('sandbox-workspaces/')
}

export type RefreshWorkspaceSessionListsOptions = {
  /**
   * Explicit workspaces to enumerate. When omitted, only the current disk
   * workspace is listed (never every recent project).
   */
  workspaceIds?: string[]
}

/** In-flight session.list promises, one per workspace (single-flight). */
const inFlightByWorkspace = new Map<string, {
  promise: Promise<SessionItem[] | null>
  publish: boolean
}>()

function resolveWorkspaceIds(options?: RefreshWorkspaceSessionListsOptions): string[] {
  if (options?.workspaceIds) {
    return uniqueWorkspacePaths(options.workspaceIds.filter((path) => path && !isSandboxPath(path)))
  }
  const currentWorkspace = useUIStore.getState().currentWorkspace
  if (currentWorkspace && !isSandboxPath(currentWorkspace)) {
    return [currentWorkspace]
  }
  return []
}

/** A read started before restore must neither publish nor satisfy the next search. */
export function invalidateWorkspaceSessionList(workspaceId: string): void {
  inFlightByWorkspace.delete(workspacePathKey(workspaceId))
}

export async function loadWorkspaceSessionList(workspaceId: string, publish = true): Promise<SessionItem[] | null> {
  const key = workspacePathKey(workspaceId)
  const existingInFlight = inFlightByWorkspace.get(key)
  if (existingInFlight) {
    existingInFlight.publish ||= publish
    return existingInFlight.promise
  }

  // Drawer-only fallbacks must not replace the current project or its cached rows.
  const isCurrent = (): boolean => inFlightByWorkspace.get(key)?.promise === listPromise
  const listPromise: Promise<SessionItem[] | null> = (async () => {
    try {
      const listRes = await ipcClient.invoke('session.list', { workspaceId, refresh: true })
      if (!isCurrent()) return null
      const list: SessionItem[] = listRes?.sessions || []
      if (!inFlightByWorkspace.get(key)?.publish) return list
      useUIStore.getState().setSessions(list, workspaceId)
      if (listRes?.allArchived === true) {
        // Every session in this project is archived: drop the project from the sidebar list
        // right away so it can never be clicked into a blank or archived conversation.
        useUIStore.setState((state) => ({
          recentProjects: state.recentProjects.filter((p) => !workspacePathsEqual(p, workspaceId)),
        }))
      }
      // Result publication only — never a refresh trigger.
      window.dispatchEvent(
        new CustomEvent('pi-desktop:workspace-sessions', {
          detail: { workspaceId, sessions: list },
        }),
      )
      return list
    } catch (error) {
      if (!isCurrent() || !inFlightByWorkspace.get(key)?.publish) return null
      console.error('[refreshWorkspaceSessionLists]', workspaceId, error)
      window.dispatchEvent(new CustomEvent('pi-desktop:workspace-sessions', {
        detail: { workspaceId, error: error instanceof Error ? error.message : String(error) },
      }))
      return null
    }
  })().finally(() => {
    if (isCurrent()) {
      inFlightByWorkspace.delete(key)
    }
  })

  inFlightByWorkspace.set(key, { promise: listPromise, publish })
  return listPromise
}

/**
 * Bounded session-list refresh. Does not emit a self-triggering "sessions-changed"
 * event; callers that need a refresh after mutations must invoke this directly.
 */
export async function refreshWorkspaceSessionLists(
  options?: RefreshWorkspaceSessionListsOptions,
): Promise<void> {
  const workspaceIds = resolveWorkspaceIds(options)
  if (workspaceIds.length === 0) return
  for (const workspaceId of workspaceIds) await loadWorkspaceSessionList(workspaceId)
}

/** Test-only: clear single-flight bookkeeping between cases. */
export function __resetRefreshWorkspaceSessionListsForTests(): void {
  inFlightByWorkspace.clear()
}

import { useCallback } from 'react'
import { ipcClient } from '@renderer/lib/ipc-client'
import type { FsEntry } from './workspace-files-types'
import { LIST_DIR_MAX_ENTRIES } from './file-tree-limits'

export function useWorkspaceFs(workspaceRoot: string | null, includeDotfiles = false) {
  const listDir = useCallback(
    async (relativePath: string) => {
      if (!workspaceRoot) return { ok: false as const, entries: [] as FsEntry[], error: 'missing_root' as const }
      const res = await ipcClient.invoke('workspace.fs.listDir', {
        workspaceRoot,
        path: relativePath || '.',
        maxEntries: LIST_DIR_MAX_ENTRIES,
        includeDotfiles,
      })
      return res as { ok: boolean; entries?: FsEntry[]; error?: string }
    },
    [workspaceRoot, includeDotfiles],
  )


  return { listDir }
}
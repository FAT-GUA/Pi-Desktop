import { useCallback } from 'react'
import { ipcClient } from '@renderer/lib/ipc-client'
import type { FsEntry } from './workspace-files-types'
import { PREVIEW_READ_MAX_BYTES } from './file-preview-limits'
import { LIST_DIR_MAX_ENTRIES } from './file-tree-limits'
import { isAbsoluteFsPath } from './path-utils'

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

  const readText = useCallback(
    async (relativePath: string, opts?: { maxBytes?: number }) => {
      const maxBytes = opts?.maxBytes ?? PREVIEW_READ_MAX_BYTES
      if (isAbsoluteFsPath(relativePath)) {
        const res = await ipcClient.invoke('workspace.fs.readExternalText', { path: relativePath, maxBytes })
        return res as { ok: boolean; content?: string; error?: string; size?: number; truncated?: boolean }
      }
      if (!workspaceRoot) return { ok: false as const, error: 'missing_root' as const }
      const res = await ipcClient.invoke('workspace.fs.readText', {
        workspaceRoot,
        path: relativePath,
        maxBytes,
      })
      return res as { ok: boolean; content?: string; error?: string; size?: number; truncated?: boolean }
    },
    [workspaceRoot],
  )

  return { listDir, readText }
}
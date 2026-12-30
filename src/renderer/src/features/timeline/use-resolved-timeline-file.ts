import { useEffect, useRef, useState } from 'react'
import { useUIStore } from '@renderer/stores/ui-store'
import { resolveTimelineFileForDisplay, type TimelineFileOptions } from './open-timeline-file'

export interface ResolvedTimelineFile {
  /** undefined while checking, null when the file does not exist, string when it exists. */
  resolvedPath: string | null | undefined
  pending: boolean
}

/** Resolve a conversation file link against the filesystem before rendering it as clickable. */
export function useResolvedTimelineFile(
  path: string | null | undefined,
  options?: TimelineFileOptions,
  enabled = true,
): ResolvedTimelineFile {
  const workspaceRoot = useUIStore((state) => state.currentWorkspace)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const key = path && enabled
    ? JSON.stringify([workspaceRoot ?? null, path, options?.cwd ?? null, options?.baseDir ?? null, options?.candidateRoots ?? null])
    : ''
  const [state, setState] = useState<{ key: string; path: string | null } | null>(null)

  useEffect(() => {
    if (!path || !enabled) return
    let active = true
    void resolveTimelineFileForDisplay(path, optionsRef.current).then((resolvedPath) => {
      if (active) setState({ key, path: resolvedPath })
    })
    return () => { active = false }
  }, [key, enabled, path])

  if (!path || !enabled) return { resolvedPath: null, pending: false }
  if (state?.key !== key) return { resolvedPath: undefined, pending: true }
  return { resolvedPath: state.path, pending: false }
}

import type { TimelineUserAnchor } from '@shared/timeline-user-anchors'
import { ipcClient } from '@renderer/lib/ipc-client'
import { normalizeSessionFileKey } from '@renderer/lib/session-file-key'
import { clearTimelineHistoryPageCache } from '@renderer/lib/session-timeline-sync'
import { useUIStore } from '@renderer/stores/ui-store'

export interface GetMessagesResult {
  items: unknown[]
  sourceCount: number
  totalCount: number
  olderUserAnchors?: TimelineUserAnchor[]
  sessionMeta?: { model?: string; thinkingLevel?: string }
  touchedFiles?: Array<{ path: string; source: 'edit' | 'write'; changeType: 'created' | 'modified' }>
  error?: string
  /** Main process refused the read because the session is archived. */
  archived?: boolean
}

const sliceCache = new Map<
  string,
  {
    at: number
    page: GetMessagesResult
  }
>()
const SLICE_TTL_MS = 120_000
const INITIAL_TAIL = 80
const PAGE = 80
const inflightOlderPrefetches = new Map<string, Promise<GetMessagesResult>>()
/** Bumped on invalidation so an in-flight page cannot refill the cache with pre-rewind data. */
const cacheGenerations = new Map<string, number>()

function activeWorkspace(): string | undefined {
  return useUIStore.getState().currentWorkspace || undefined
}

/** Normalized so raw Windows paths and renderer keys hit (and invalidate) the same entries. */
function sessionCacheKey(sessionFile: string): string {
  return normalizeSessionFileKey(sessionFile) || sessionFile
}

function cacheKey(sessionFile: string, offset: number, limit: number, leafId?: string | null) {
  const leafSuffix = leafId === undefined ? '' : `|leaf:${leafId ?? 'null'}`
  return `${sessionCacheKey(sessionFile)}|${offset}|${limit}${leafSuffix}`
}

/** Drop pages that outlived the TTL so a long-lived renderer never grows the cache unbounded. */
function sweepExpiredHistoryCache(now = Date.now()): void {
  for (const [key, entry] of sliceCache) {
    if (now - entry.at >= SLICE_TTL_MS) sliceCache.delete(key)
  }
}

export async function fetchSessionHistoryTail(
  sessionFile: string,
  limit = INITIAL_TAIL,
  opts?: { bypassCache?: boolean; leafId?: string | null },
): Promise<GetMessagesResult> {
  sweepExpiredHistoryCache()
  const key = cacheKey(sessionFile, 0, limit, opts?.leafId)
  if (!opts?.bypassCache) {
    const hit = sliceCache.get(key)
    if (hit) return hit.page
  }
  const res = await ipcClient.invoke('session.getMessages', {
    sessionFile,
    workspaceId: activeWorkspace(),
    offset: 0,
    limit,
    ...(opts?.leafId !== undefined ? { leafId: opts.leafId } : {}),
  })
  const items = res?.items || []
  const sourceCount =
    typeof (res as { sourceCount?: number })?.sourceCount === 'number'
      ? (res as { sourceCount: number }).sourceCount
      : items.length
  const totalCount = typeof res?.totalCount === 'number' ? res.totalCount : sourceCount
  const sessionMeta = res?.sessionMeta
  const touchedFiles = (res as { touchedFiles?: GetMessagesResult['touchedFiles'] })?.touchedFiles
  const err = (res as { error?: string })?.error
  if (err) {
    return { items: [], sourceCount: 0, totalCount: 0, sessionMeta, error: err }
  }
  const archived = (res as { archived?: boolean })?.archived === true
  if (archived) {
    invalidateSessionHistoryCache(sessionFile)
    return { items: [], sourceCount: 0, totalCount: 0, sessionMeta, archived: true } as GetMessagesResult
  }
  const page: GetMessagesResult = { items, sourceCount, totalCount, sessionMeta, touchedFiles, olderUserAnchors: res?.olderUserAnchors }
  if (sourceCount > 0 || totalCount > 0) {
    sliceCache.set(key, { page, at: Date.now() })
  }
  return page
}

/** Drop every cached history page for one session (used when it becomes archived). */
export function invalidateSessionHistoryCache(sessionFile: string): void {
  const prefix = `${sessionCacheKey(sessionFile)}|`
  cacheGenerations.set(sessionCacheKey(sessionFile), (cacheGenerations.get(sessionCacheKey(sessionFile)) ?? 0) + 1)
  for (const key of [...sliceCache.keys()]) {
    if (key.startsWith(prefix)) sliceCache.delete(key)
  }
  for (const key of [...inflightOlderPrefetches.keys()]) {
    if (key.startsWith(prefix)) inflightOlderPrefetches.delete(key)
  }
}

export async function fetchSessionHistoryOlder(
  sessionFile: string,
  offset: number,
  limit = PAGE,
): Promise<GetMessagesResult> {
  sweepExpiredHistoryCache()
  const key = cacheKey(sessionFile, offset, limit)
  const hit = sliceCache.get(key)
  if (hit) {
    return hit.page
  }
  const existing = inflightOlderPrefetches.get(key)
  if (existing) return existing
  const generation = cacheGenerations.get(sessionCacheKey(sessionFile)) ?? 0
  const req = ipcClient
    .invoke('session.getMessages', {
      sessionFile,
      workspaceId: activeWorkspace(),
      offset,
      limit,
    })
    .then((res) => {
      if (generation !== (cacheGenerations.get(sessionCacheKey(sessionFile)) ?? 0)) {
        // The branch changed while this request was in flight; return it without caching.
        return { items: res?.items || [], sourceCount: res?.sourceCount, totalCount: res?.totalCount, sessionMeta: res?.sessionMeta } as GetMessagesResult
      }
      const items = res?.items || []
      const sourceCount =
        typeof (res as { sourceCount?: number })?.sourceCount === 'number'
          ? (res as { sourceCount: number }).sourceCount
          : items.length
      const totalCount = typeof res?.totalCount === 'number' ? res.totalCount : sourceCount
      const sessionMeta = res?.sessionMeta
      const page = { items, sourceCount, totalCount, sessionMeta }
      sliceCache.set(key, { page, at: Date.now() })
      return page
    })
    .finally(() => {
      if (inflightOlderPrefetches.get(key) === req) inflightOlderPrefetches.delete(key)
    })
  inflightOlderPrefetches.set(key, req)
  return req
}

/** Silently warm the next older disk page into `sliceCache` without mutating UI state or DOM. */
export function prefetchSessionHistoryOlder(
  sessionFile: string,
  offset: number,
  limit = PAGE,
): void {
  sweepExpiredHistoryCache()
  const key = cacheKey(sessionFile, offset, limit)
  if (sliceCache.has(key) || inflightOlderPrefetches.has(key)) return
  void fetchSessionHistoryOlder(sessionFile, offset, limit).catch(() => {})
}

export function clearSessionHistoryCache(sessionFile?: string): void {
  clearTimelineHistoryPageCache(sessionFile)
  if (!sessionFile) {
    sliceCache.clear()
    inflightOlderPrefetches.clear()
    for (const key of [...cacheGenerations.keys()]) cacheGenerations.set(key, (cacheGenerations.get(key) ?? 0) + 1)
    return
  }
  cacheGenerations.set(sessionCacheKey(sessionFile), (cacheGenerations.get(sessionCacheKey(sessionFile)) ?? 0) + 1)
  const prefix = sessionCacheKey(sessionFile) + '|'
  for (const k of sliceCache.keys()) {
    if (k.startsWith(prefix)) sliceCache.delete(k)
  }
}

/** Direct getMessages with leaf tip (used after rewind when cache is cleared). */
export async function getSessionMessagesFromDiskViaIpc(
  sessionFile: string,
  leafId?: string | null,
): Promise<GetMessagesResult> {
  const res = await ipcClient.invoke('session.getMessages', {
    sessionFile,
    workspaceId: activeWorkspace(),
    offset: 0,
    limit: 80,
    ...(leafId !== undefined ? { leafId } : {}),
  })
  const items = res?.items || []
  const sourceCount =
    typeof (res as { sourceCount?: number })?.sourceCount === 'number'
      ? (res as { sourceCount: number }).sourceCount
      : items.length
  const totalCount = typeof res?.totalCount === 'number' ? res.totalCount : sourceCount
  const sessionMeta = res?.sessionMeta
  const err = (res as { error?: string })?.error
  if (err) return { items: [], sourceCount: 0, totalCount: 0, sessionMeta, error: err }
  return { items, sourceCount, totalCount, sessionMeta, olderUserAnchors: res?.olderUserAnchors }
}

export const SESSION_HISTORY_PAGE = PAGE
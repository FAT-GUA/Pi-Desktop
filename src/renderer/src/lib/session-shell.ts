/**
 * Conversation Session Shell — focus switch + disk hydrate over the per-session store.
 *
 * Each conversation's rows, run state and turn markers live in `sessionStates[key]` (see
 * doc/dev/per-session-state-design.md). Background events keep that entry current with the same
 * handlers as the visible session, so a switch only re-points the view; nothing is copied between
 * sessions or caches. The shell keeps only view bookkeeping (phase, focus time, disk meta).
 *
 * Product rules (locked):
 * - Cache hit: zero full-screen skeleton; the session's own rows paint immediately.
 * - Max 12 sessions keep rows in memory; running sessions are never evicted.
 * - Run UI authority: sessionRuntimeRunning / the session's own turn markers — never another
 *   session's run state.
 *
 * @see docs/dev/conversation-session-shell.md
 */
import { ipcClient } from '@renderer/lib/ipc-client'
import { normalizeSessionFileKey, sessionFilesEqual } from '@renderer/lib/session-file-key'
import { assertSessionNavigation } from '@renderer/lib/session-navigation'
import { fetchSessionHistoryTail, invalidateSessionHistoryCache } from '@renderer/lib/session-history'
import {
  clearSessionDiskAuthoritative,
  isSessionDiskAuthoritative,
} from '@renderer/lib/session-disk-authority'
import { sanitizeHistoryTimeline } from '@renderer/lib/timeline-dedupe'
import { projectTimelineItems } from '@shared/timeline-projection'
import {
  mergeLiveTimelineWithHistoryTail,
  spliceFreshDiskTail,
} from '@renderer/lib/merge-live-history-timeline'
import {
  applyLiveStreamingTextToMergedTimeline,
  resolveMergedStreamingAssistantId,
} from '@renderer/lib/streaming-timeline-preserve'
import { applyComposerDisplayMeta } from '@renderer/lib/session-display-meta'
import { reportVisibleSession } from '@renderer/lib/visible-session-report'
import { getSessionComposerWidget } from '@renderer/lib/extension-widget-cache'
import { useUIStore } from '@renderer/stores/ui-store'
import { patchSessionState } from '@renderer/stores/session-scope'
import type { SessionState } from '@renderer/stores/session-state'
import type { RunState, TimelineItem } from '@renderer/stores/ui-store-types'
import { flushAllStreamPendingSync } from '@renderer/stores/ui-store-stream'

/** Product default: max sessions holding rows in memory (running pinned separately). */
export const MAX_SESSION_VIEWS = 12

export type SessionRunUI = 'idle' | 'running' | 'failed'

export type SessionViewPhase = 'empty' | 'cached' | 'hydrating' | 'ready' | 'error'

/** Read model of one session for callers: its keyed state plus the shell's view bookkeeping. */
export type SessionView = {
  sessionKey: string
  sessionId: string | null
  items: TimelineItem[]
  historyTotal: number
  historyLoaded: number
  runUI: SessionRunUI
  streamingAssistantId: string | null
  optimisticPendingUserText: string | null
  agentTurnBootstrapping: boolean
  pendingSteering: string[]
  pendingFollowUp: string[]
  phase: SessionViewPhase
  lastFocusedAt: number
  sessionMeta?: { model?: string; thinkingLevel?: string }
}

type ViewMeta = {
  sessionId: string | null
  phase: SessionViewPhase
  lastFocusedAt: number
  sessionMeta?: { model?: string; thinkingLevel?: string }
}

const meta = new Map<string, ViewMeta>()
let focusKey: string | null = null
const hydrateSeqByKey = new Map<string, number>()
const hydrateEpochByKey = new Map<string, number>()
const activeHydrateByKey = new Map<string, Promise<void>>()

export function getSessionHydrateEpoch(sessionFile: string | null | undefined): number {
  const key = sessionKeyFromFile(sessionFile)
  return key ? (hydrateEpochByKey.get(key) ?? 0) : 0
}

export function bumpSessionHydrateEpoch(sessionFile: string | null | undefined): number {
  const key = sessionKeyFromFile(sessionFile)
  if (!key) return 0
  const next = (hydrateEpochByKey.get(key) ?? 0) + 1
  hydrateEpochByKey.set(key, next)
  // Also invalidate any in-flight hydrateSessionView result for this session.
  hydrateSeqByKey.set(key, (hydrateSeqByKey.get(key) ?? 0) + 1)
  return next
}

export function isSessionHydrating(sessionFile: string | null | undefined): boolean {
  const key = sessionKeyFromFile(sessionFile)
  return !!key && activeHydrateByKey.has(key)
}

export async function waitForSessionHydrate(sessionFile: string | null | undefined): Promise<void> {
  const key = sessionKeyFromFile(sessionFile)
  if (!key) return
  const pending = activeHydrateByKey.get(key)
  if (pending) await pending.catch(() => {})
}

export function sessionKeyFromFile(sessionFile: string | null | undefined): string {
  return normalizeSessionFileKey(sessionFile) || String(sessionFile || '').trim()
}

function entryOf(sessionKey: string): SessionState | undefined {
  return useUIStore.getState().sessionStates[sessionKey]
}

function runtimeSaysRunning(sessionKey: string, runtime = useUIStore.getState().sessionRuntimeRunning ?? {}): boolean {
  if (runtime[sessionKey] === true) return true
  return Object.entries(runtime).some(([key, running]) => running && sessionFilesEqual(key, sessionKey))
}

/** The session's own turn is in flight (its markers, not the view's). */
function entryTurnActive(entry: SessionState | undefined): boolean {
  return (
    !!entry &&
    (entry.runState.status === 'running' ||
      entry.streamingAssistantId != null ||
      entry.optimisticPendingUserText != null ||
      entry.agentTurnBootstrapping)
  )
}

function sessionTurnActive(sessionKey: string): boolean {
  return runtimeSaysRunning(sessionKey) || entryTurnActive(entryOf(sessionKey))
}

function runUIOf(sessionKey: string, entry: SessionState | undefined): SessionRunUI {
  if (runtimeSaysRunning(sessionKey) || entryTurnActive(entry)) return 'running'
  return entry?.runState.status === 'failed' ? 'failed' : 'idle'
}

export function getFocusSessionKey(): string | null {
  return focusKey
}

export function clearSessionFocus(): void {
  focusKey = null
}

export function getSessionView(sessionFile: string | null | undefined): SessionView | null {
  const key = sessionKeyFromFile(sessionFile)
  if (!key) return null
  const entry = entryOf(key)
  const m = meta.get(key)
  if (!entry && !m) return null
  return {
    sessionKey: key,
    sessionId: m?.sessionId ?? entry?.workerLiveSnapshot.sessionId ?? null,
    items: entry?.timelineItems ?? [],
    historyTotal: entry?.historyTotalCount ?? 0,
    historyLoaded: entry?.historyLoadedCount ?? 0,
    runUI: runUIOf(key, entry),
    streamingAssistantId: entry?.streamingAssistantId ?? null,
    optimisticPendingUserText: entry?.optimisticPendingUserText ?? null,
    agentTurnBootstrapping: entry?.agentTurnBootstrapping ?? false,
    pendingSteering: entry?.pendingSteering ?? [],
    pendingFollowUp: entry?.pendingFollowUp ?? [],
    phase: m?.phase ?? ((entry?.timelineItems.length ?? 0) > 0 ? 'cached' : 'empty'),
    lastFocusedAt: m?.lastFocusedAt ?? 0,
    sessionMeta: m?.sessionMeta,
  }
}

/** Write into one session's state through the view read model's field names. */
export function patchSessionView(
  sessionFile: string,
  patch: Partial<Omit<SessionView, 'sessionKey'>>,
): void {
  const key = sessionKeyFromFile(sessionFile)
  if (!key) return
  const { items, historyTotal, historyLoaded, runUI, phase, lastFocusedAt, sessionId, sessionMeta, ...rest } = patch
  const state: Partial<SessionState> = { ...rest }
  if (items) state.timelineItems = items
  if (historyTotal != null) state.historyTotalCount = historyTotal
  if (historyLoaded != null) state.historyLoadedCount = historyLoaded
  if (runUI) {
    const runState = entryOf(key)?.runState
    if (runState && runState.status !== runUI) state.runState = { ...runState, status: runUI }
  }
  if (Object.keys(state).length > 0) patchSessionState(key, state)
  if (phase || lastFocusedAt != null || sessionId !== undefined || sessionMeta) {
    const m = meta.get(key) ?? { sessionId: null, phase: 'empty', lastFocusedAt: Date.now() }
    meta.set(key, {
      ...m,
      ...(phase ? { phase } : {}),
      ...(lastFocusedAt != null ? { lastFocusedAt } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(sessionMeta ? { sessionMeta } : {}),
    })
  }
}

export function listSessionViewKeys(): string[] {
  const states = useUIStore.getState().sessionStates
  return Object.keys(states).filter((key) => !key.startsWith('draft:') && states[key].timelineItems.length > 0)
}

/**
 * LRU eviction of rows held in memory; never drops a running or focused session. An evicted
 * session re-hydrates from disk the next time it is opened.
 */
export function evictSessionViewsIfNeeded(runtime?: Record<string, boolean>): void {
  const runtimeMap = runtime ?? useUIStore.getState().sessionRuntimeRunning ?? {}
  const keys = listSessionViewKeys()
  if (keys.length <= MAX_SESSION_VIEWS) return

  const candidates = keys
    .filter((key) => key !== focusKey && !runtimeSaysRunning(key, runtimeMap) && !entryTurnActive(entryOf(key)))
    .sort((a, b) => (meta.get(a)?.lastFocusedAt ?? 0) - (meta.get(b)?.lastFocusedAt ?? 0))

  let overflow = keys.length - MAX_SESSION_VIEWS
  for (const key of candidates) {
    if (overflow <= 0) break
    patchSessionState(key, { timelineItems: [], olderUserAnchors: undefined, streamingAssistantId: null, historyTotalCount: 0, historyLoadedCount: 0, historyLoadError: null })
    meta.delete(key)
    overflow--
  }
}

/**
 * Before the view leaves a session: land its batched stream text and remember focus time. The
 * session's rows already live in its own entry, so there is nothing to copy.
 */
export function captureFocusFromUiStore(): void {
  const state = useUIStore.getState()
  const viewFile = state.historySessionFile
  if (!viewFile) return
  flushAllStreamPendingSync()
  const sessionKey = sessionKeyFromFile(viewFile)
  if (!sessionKey) return
  const m = meta.get(sessionKey)
  meta.set(sessionKey, {
    sessionId: state.currentSessionId ?? m?.sessionId ?? null,
    phase: m?.phase ?? (state.timelineItems.length > 0 ? 'cached' : 'empty'),
    lastFocusedAt: Date.now(),
    sessionMeta: m?.sessionMeta,
  })
  // Keep the runtime map honest while leaving a still-active turn.
  if (entryTurnActive(entryOf(sessionKey))) state.setSessionRuntimeRunning(sessionKey, true)
}

/**
 * Point the view at a session. Its rows, queue and turn markers come from its own entry; only the
 * run status is reconciled with the runtime map (a background turn may have started or ended
 * without a run event reaching this renderer, e.g. after a reload).
 */
export function bindViewToUiStore(view: SessionView): void {
  const initial = useUIStore.getState()
  if (
    initial.currentSessionId !== view.sessionId ||
    initial.historySessionFile !== view.sessionKey
  ) {
    useUIStore.setState({ currentSessionId: view.sessionId, historySessionFile: view.sessionKey })
  }
  const target = useUIStore.getState()
  const runUI = runUIOf(view.sessionKey, entryOf(view.sessionKey))
  const status: RunState['status'] = runUI
  if (runUI === 'running') target.setSessionRuntimeRunning(view.sessionKey, true)
  if (target.runState.status !== status) {
    target.setRunState(
      status === 'running'
        ? { status }
        : { status, activeTool: undefined, activeToolStatus: undefined, activeRunId: undefined },
    )
  }
  const snapshot = {
    sessionId: view.sessionId ?? target.workerLiveSnapshot.sessionId,
    sessionFile: view.sessionKey,
    status: runUI,
  }
  const current = target.workerLiveSnapshot
  if (
    current.sessionId !== snapshot.sessionId ||
    current.sessionFile !== snapshot.sessionFile ||
    current.status !== snapshot.status
  ) {
    useUIStore.getState().setWorkerLiveSnapshot(snapshot)
  }
}

/**
 * Sync focus pointer and paint the session's own rows immediately. Returns whether it had rows
 * (instant path).
 */
export function focusSessionSync(sessionId: string, sessionFile: string): {
  sessionKey: string
  instant: boolean
  view: SessionView
} {
  captureFocusFromUiStore()
  // Background sessions batch their stream text too; land it before painting the target.
  flushAllStreamPendingSync()

  const sessionKey = sessionKeyFromFile(sessionFile)
  focusKey = sessionKey

  const instant = (entryOf(sessionKey)?.timelineItems.length ?? 0) > 0
  const prior = meta.get(sessionKey)
  // Any non-empty session paints immediately — even if a previous hydrate left phase='hydrating'
  // (user switched away mid-fetch). Streaming switch-back must never stick on skeleton.
  const phase: SessionViewPhase =
    instant && prior?.phase !== 'ready' ? 'cached' : (prior?.phase ?? (instant ? 'cached' : 'empty'))
  meta.set(sessionKey, {
    sessionId: sessionId ?? prior?.sessionId ?? null,
    phase,
    lastFocusedAt: Date.now(),
    sessionMeta: prior?.sessionMeta,
  })

  // Set loading BEFORE bind so empty cold targets never paint one frame of "empty chat".
  if (useUIStore.getState().historyLoading !== !instant) {
    useUIStore.getState().setHistoryLoading(!instant)
  }
  const view = getSessionView(sessionKey)!
  bindViewToUiStore(view)
  useUIStore.getState().markSessionViewed(sessionFile)
  useUIStore.getState().setComposerWidget(getSessionComposerWidget(sessionFile))
  evictSessionViewsIfNeeded()
  reportVisibleSession(sessionFile)

  return { sessionKey, instant, view: getSessionView(sessionKey)! }
}

/** Disk tail merged with the session's own in-memory rows (live tail, optimistic rows). */
function mergeDiskWithSessionRows(diskProjected: TimelineItem[], entry: SessionState | undefined): TimelineItem[] {
  const rows = entry?.timelineItems ?? []
  if (rows.length === 0) return diskProjected
  let merged = mergeLiveTimelineWithHistoryTail(diskProjected, rows)
  merged = applyLiveStreamingTextToMergedTimeline(merged, rows, entry?.streamingAssistantId ?? null)
  return projectTimelineItems(merged) as TimelineItem[]
}

const STRUCTURED_COMPARE_MAX_DEPTH = 8
const STRUCTURED_COMPARE_MAX_NODES = 2000

type StructuredCompareState = {
  nodes: number
  maxNodes: number
  maxDepth: number
  ancestors: Array<[object, object]>
}

function isPlainStructuredObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasAncestorPair(state: StructuredCompareState, left: object, right: object): boolean {
  return state.ancestors.some(([a, b]) => a === left && b === right)
}

function compareBounded(
  left: unknown,
  right: unknown,
  state: StructuredCompareState,
  depth: number,
): boolean {
  if (state.nodes >= state.maxNodes || depth > state.maxDepth) return false
  state.nodes += 1
  if (left === right) return true
  if (typeof left === 'number' && typeof right === 'number' && Number.isNaN(left) && Number.isNaN(right)) {
    return true
  }
  if (left === null || right === null) return false
  if (typeof left !== 'object' || typeof right !== 'object') return false

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false
    if (left.length !== right.length) return false
    if (hasAncestorPair(state, left, right)) return false
    state.ancestors.push([left, right])
    try {
      for (let index = 0; index < left.length; index++) {
        if (!compareBounded(left[index], right[index], state, depth + 1)) return false
      }
      return true
    } finally {
      state.ancestors.pop()
    }
  }

  if (!isPlainStructuredObject(left) || !isPlainStructuredObject(right)) return false
  if (hasAncestorPair(state, left, right)) return false
  state.ancestors.push([left, right])
  try {
    const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined)
    const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined)
    if (leftKeys.length !== rightKeys.length) return false
    for (const key of leftKeys) {
      if (!Object.prototype.hasOwnProperty.call(right, key)) return false
      const rightValue = right[key]
      if (rightValue === undefined) return false
      if (!compareBounded(left[key], rightValue, state, depth + 1)) return false
    }
    return true
  } finally {
    state.ancestors.pop()
  }
}

/**
 * Bounded structural equality for timeline row payloads. Handles primitives, arrays and plain
 * objects (own enumerable keys, undefined keys ignored, key order irrelevant), refuses to walk
 * functions/non-plain objects and fails closed when the node/depth budget or a cycle is hit.
 */
export function boundedStructuredEqual(left: unknown, right: unknown): boolean {
  return compareBounded(left, right, {
    nodes: 0,
    maxNodes: STRUCTURED_COMPARE_MAX_NODES,
    maxDepth: STRUCTURED_COMPARE_MAX_DEPTH,
    ancestors: [],
  }, 0)
}

/**
 * Render-equality for timeline rows so an unchanged disk hydrate does not replace the in-memory
 * array (which would re-render identical rows and re-run scroll anchoring). Primitive fields fail
 * fast; the whole row (including toolDetails/toolArgs/toolDetail/segments/attachments and any
 * future render fields) is compared structurally with a bounded budget.
 */
export function timelineRowsEqual(left: readonly TimelineItem[], right: readonly TimelineItem[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index++) {
    const a = left[index]
    const b = right[index]
    if (a === b) continue
    if (!a || !b) return false
    if (
      a.id !== b.id ||
      a.type !== b.type ||
      a.sessionEntryId !== b.sessionEntryId ||
      a.turnId !== b.turnId ||
      a.runId !== b.runId ||
      a.text !== b.text ||
      a.thinkingText !== b.thinkingText ||
      a.thinkingDuration !== b.thinkingDuration ||
      a.toolName !== b.toolName ||
      a.toolCallId !== b.toolCallId ||
      a.toolPhase !== b.toolPhase ||
      a.toolOutput !== b.toolOutput ||
      a.toolStatusLine !== b.toolStatusLine ||
      a.extensionUiSuspended !== b.extensionUiSuspended ||
      a.extensionUiRequestId !== b.extensionUiRequestId ||
      a.toolResultEntryId !== b.toolResultEntryId ||
      a.isError !== b.isError ||
      a.slashCommand !== b.slashCommand ||
      a.slashStatus !== b.slashStatus ||
      a.shellExitCode !== b.shellExitCode ||
      a.shellCancelled !== b.shellCancelled ||
      a.shellExcluded !== b.shellExcluded ||
      a.errorKind !== b.errorKind ||
      a.payloadText !== b.payloadText ||
      a.incomplete !== b.incomplete ||
      a.stopReason !== b.stopReason ||
      a.timestamp !== b.timestamp
    ) {
      return false
    }
    if (!boundedStructuredEqual(a, b)) return false
  }
  return true
}

function timelineAnchorsEqual(
  left: SessionState['olderUserAnchors'],
  right: SessionState['olderUserAnchors'],
): boolean {
  if (left === right) return true
  const a = left ?? []
  const b = right ?? []
  if (a.length !== b.length) return false
  return a.every((anchor, index) =>
    anchor.entryId === b[index].entryId &&
    anchor.sourceIndex === b[index].sourceIndex &&
    anchor.preview === b[index].preview,
  )
}

function fileChangesEqual(
  left: SessionState['fileChanges'],
  right: SessionState['fileChanges'],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return left.every((change, index) =>
    change.path === right[index].path &&
    change.source === right[index].source &&
    change.changeType === right[index].changeType &&
    change.turnId === right[index].turnId &&
    change.runId === right[index].runId,
  )
}

/**
 * Background / cold hydrate: read the disk tail and merge it into the session's own entry.
 * Cancelled via navToken. Works the same whether or not the session is visible.
 */
export async function hydrateSessionView(
  sessionFileOrKey: string,
  sessionId: string | null,
  navToken?: number,
  options?: { bindWorker?: boolean },
): Promise<void> {
  if (navToken != null && !assertSessionNavigation(navToken)) return
  const sessionKey = sessionKeyFromFile(sessionFileOrKey)
  const hydrateSeq = (hydrateSeqByKey.get(sessionKey) ?? 0) + 1
  hydrateSeqByKey.set(sessionKey, hydrateSeq)
  let settled = false
  let tokenPromise: Promise<void> | undefined = undefined
  const runHydrate = (async () => {
    const before = entryOf(sessionKey)
    const priorMeta = meta.get(sessionKey)
    const hadError = priorMeta?.phase === 'error' || !!before?.historyLoadError
    const hadRows = (before?.timelineItems.length ?? 0) > 0
    meta.set(sessionKey, {
      sessionId: sessionId ?? priorMeta?.sessionId ?? null,
      phase: hadRows ? (priorMeta?.phase ?? 'cached') : 'hydrating',
      lastFocusedAt: priorMeta?.lastFocusedAt ?? Date.now(),
      sessionMeta: priorMeta?.sessionMeta,
    })
    patchSessionState(sessionKey, { historyLoadError: null })

    const focused = (): boolean => sessionFilesEqual(focusKey, sessionKey)
    const stillValid = (): boolean =>
      hydrateSeqByKey.get(sessionKey) === hydrateSeq &&
      (navToken == null || assertSessionNavigation(navToken))
    const restorePhaseIfUnfinished = (): void => {
      // Only the latest request may settle the phase; a stale request must never overwrite
      // the newer hydrate's 'hydrating' state.
      if (!stillValid()) return
      const current = meta.get(sessionKey)
      if (!current || current.phase !== 'hydrating') return
      const rows = entryOf(sessionKey)?.timelineItems.length ?? 0
      meta.set(sessionKey, { ...current, phase: rows > 0 ? 'cached' : priorMeta?.phase === 'ready' ? 'ready' : 'empty' })
    }

    try {
      // A running turn can persist a fuller reply before its terminal event reaches us.
      // Disk-first IPC — never spawns a worker.
      // Authoritative fresh check: an archived session must never be hydrated into the view
      // (cached rows included), regardless of any stale renderer state.
      const archivedCheck = await ipcClient
        .invoke('session.isArchived', { sessionFile: sessionKey })
        .catch(() => null)
      if (!stillValid()) return
      if (archivedCheck?.archived) {
        invalidateSessionHistoryCache(sessionKey)
        patchSessionState(sessionKey, {
          timelineItems: [],
          streamingAssistantId: null,
          historyTotalCount: 0,
          historyLoadedCount: 0,
          historyLoadError: null,
        })
        const m = meta.get(sessionKey)
        if (m) meta.set(sessionKey, { ...m, phase: 'empty' })
        if (focused()) {
          bindViewToUiStore(getSessionView(sessionKey)!)
          useUIStore.getState().setHistoryLoading(false)
        }
        return
      }

      const diskAuthoritative = isSessionDiskAuthoritative(sessionKey)
      const hist = await fetchSessionHistoryTail(sessionKey, 80, {
        bypassCache: !hadRows || diskAuthoritative || sessionTurnActive(sessionKey),
      })
      if (!stillValid()) return

      if (hist.archived) {
        invalidateSessionHistoryCache(sessionKey)
        patchSessionState(sessionKey, {
          timelineItems: [],
          streamingAssistantId: null,
          historyTotalCount: 0,
          historyLoadedCount: 0,
          historyLoadError: null,
        })
        if (focused()) {
          bindViewToUiStore(getSessionView(sessionKey)!)
          useUIStore.getState().setHistoryLoading(false)
        }
        return
      }

      if (hist.error) {
        const rows = entryOf(sessionKey)?.timelineItems.length ?? 0
        const m = meta.get(sessionKey)
        if (m) meta.set(sessionKey, { ...m, phase: rows > 0 ? 'cached' : 'error' })
        patchSessionState(sessionKey, { historyLoadError: hist.error || 'session history load failed' })
        if (focused()) useUIStore.getState().setHistoryLoading(false)
        return
      }

      // Land batched stream text, then read the session's entry as it is *now* (events may have
      // appended rows during the fetch).
      flushAllStreamPendingSync()
      const entry = entryOf(sessionKey)
      const rows = entry?.timelineItems ?? []
      const diskItems = sanitizeHistoryTimeline(hist.items as TimelineItem[])
      const projected = projectTimelineItems(diskItems) as TimelineItem[]

      // Finished background turn: disk is authoritative for the tail (#99) — splice it in place of
      // whatever the session held, keeping its earlier loaded prefix. A turn that restarted
      // meanwhile (queued follow-up) keeps its live rows.
      const turnActive = sessionTurnActive(sessionKey)
      const reconciled = diskAuthoritative && !turnActive ? spliceFreshDiskTail(rows, projected) : null
      const merged = reconciled ? reconciled.items : mergeDiskWithSessionRows(projected, entry)

      const loadedFromDisk = reconciled
        ? reconciled.prefixCount > 0
          ? Math.min(
              hist.totalCount,
              Math.max(
                hist.sourceCount,
                (entry?.historyLoadedCount ?? 0) +
                  Math.max(0, hist.totalCount - (entry?.historyTotalCount ?? hist.totalCount)),
              ),
            )
          : Math.min(hist.totalCount, hist.sourceCount)
        : Math.min(hist.totalCount, hist.sourceCount)
      // A view-jump reveal may have loaded far more history than this tail; never shrink the counter.
      const historyLoadedCount = reconciled
        ? loadedFromDisk
        : Math.max(loadedFromDisk, entry?.historyLoadedCount ?? 0)

      const streamingAssistantId = reconciled
        ? null
        : resolveMergedStreamingAssistantId(merged, rows, entry?.streamingAssistantId ?? null)

      let mergedFileChanges = entry?.fileChanges
      if (Array.isArray(hist.touchedFiles) && hist.touchedFiles.length > 0) {
        const byPath = new Map<string, SessionState['fileChanges'][number]>()
        for (const df of hist.touchedFiles) {
          byPath.set(df.path.replace(/\\/g, '/').toLowerCase(), df)
        }
        for (const lf of entry?.fileChanges ?? []) {
          byPath.set(lf.path.replace(/\\/g, '/').toLowerCase(), lf)
        }
        mergedFileChanges = [...byPath.values()]
      }

      const rowsEqual = timelineRowsEqual(rows, merged)
      const phaseNow = meta.get(sessionKey)?.phase
      // A cache-hit reopen whose disk tail is semantically identical to what is already painted
      // must not replace the rows array, bump the hydrate epoch or re-bind the view: those cause a
      // second visible commit (and scroll/bottom-anchor effects) for unchanged content.
      const sameContent =
        rowsEqual && (phaseNow === 'cached' || phaseNow === 'ready') && !hadError
      const countsChanged =
        hist.totalCount !== (entry?.historyTotalCount ?? 0) ||
        historyLoadedCount !== (entry?.historyLoadedCount ?? 0)
      const streamingChanged = streamingAssistantId !== (entry?.streamingAssistantId ?? null)
      const anchorsChanged = !timelineAnchorsEqual(entry?.olderUserAnchors, hist.olderUserAnchors)
      const fileChangesChanged =
        !!mergedFileChanges && !fileChangesEqual(entry?.fileChanges ?? [], mergedFileChanges)
      const metadataChanged = countsChanged || streamingChanged || anchorsChanged || fileChangesChanged

      const statePatch: Partial<Omit<SessionState, 'key'>> = {}
      if (!sameContent) statePatch.timelineItems = merged
      if (!sameContent || streamingChanged) statePatch.streamingAssistantId = streamingAssistantId
      if (!sameContent || countsChanged) {
        statePatch.historyTotalCount = hist.totalCount
        statePatch.historyLoadedCount = historyLoadedCount
      }
      if (!sameContent || anchorsChanged) statePatch.olderUserAnchors = hist.olderUserAnchors
      if (mergedFileChanges && (!sameContent || fileChangesChanged)) {
        statePatch.fileChanges = mergedFileChanges
      }
      if (!sameContent || entry?.historyLoadError != null) statePatch.historyLoadError = null
      if (Object.keys(statePatch).length > 0) patchSessionState(sessionKey, statePatch)
      if (!sameContent || metadataChanged) {
        hydrateEpochByKey.set(sessionKey, (hydrateEpochByKey.get(sessionKey) ?? 0) + 1)
      }
      if (turnActive) useUIStore.getState().setSessionRuntimeRunning(sessionKey, true)
      if (reconciled) clearSessionDiskAuthoritative(sessionKey)

      const m = meta.get(sessionKey)
      meta.set(sessionKey, {
        sessionId: sessionId ?? m?.sessionId ?? null,
        phase: focused() ? 'ready' : merged.length > 0 ? 'cached' : 'empty',
        lastFocusedAt: m?.lastFocusedAt ?? Date.now(),
        sessionMeta: hist.sessionMeta ?? m?.sessionMeta,
      })

      if (focused()) {
        if (!sameContent) bindViewToUiStore(getSessionView(sessionKey)!)
        // Bind rows and clear the loading flag in the same task so the initial transcript does
        // not flash "正在加载更早消息…" before the real "更早 N" button appears.
        if ((getSessionView(sessionKey)?.items.length ?? 0) > 0 && useUIStore.getState().historyLoading) {
          useUIStore.getState().setHistoryLoading(false)
        }
        if (options?.bindWorker !== false) {
          // Normal conversations bind before showing composer meta/context.
          await ipcClient.invoke('session.setPendingBind', { sessionFile: sessionKey }).catch(() => {})
          if (!stillValid() || !focused()) return
        }
        if (useUIStore.getState().historyLoading) useUIStore.getState().setHistoryLoading(false)
        void applyComposerDisplayMeta(hist.sessionMeta)
      }
    } catch (error) {
      console.error('[session-shell] hydrate failed:', error)
      if (!stillValid()) return
      restorePhaseIfUnfinished()
      const rows = entryOf(sessionKey)?.timelineItems.length ?? 0
      const current = meta.get(sessionKey)
      if (current) meta.set(sessionKey, { ...current, phase: rows > 0 ? 'cached' : 'error' })
      const message = error instanceof Error ? error.message : String(error ?? '')
      patchSessionState(sessionKey, { historyLoadError: message.trim() || 'session history load failed' })
      if (focused()) useUIStore.getState().setHistoryLoading(false)
    } finally {
      settled = true
      if (tokenPromise && activeHydrateByKey.get(sessionKey) === tokenPromise) {
        activeHydrateByKey.delete(sessionKey)
      }
    }
  })()
  tokenPromise = runHydrate
  if (!settled) activeHydrateByKey.set(sessionKey, runHydrate)
  await runHydrate
}

/**
 * Full focus switch: sync bind + async hydrate (cancellable).
 * @returns true if instant cache path was used
 */
export async function focusSession(
  sessionId: string,
  sessionFile: string,
  navToken?: number,
): Promise<{ instant: boolean }> {
  const { sessionKey, instant } = focusSessionSync(sessionId, sessionFile)

  // Always revalidate in background; instant path stays interactive without skeleton
  await hydrateSessionView(sessionKey, sessionId, navToken)
  return { instant }
}

/** Test helper: forget every session's rows and the view bookkeeping */
export function clearSessionShellForTests(): void {
  meta.clear()
  focusKey = null
  hydrateSeqByKey.clear()
  hydrateEpochByKey.clear()
  activeHydrateByKey.clear()
  clearSessionDiskAuthoritative()
  useUIStore.setState({ sessionStates: {}, viewSessionKey: null })
}

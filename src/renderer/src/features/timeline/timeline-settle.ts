/** Settle detection for a freshly mounted long transcript. */

export const TIMELINE_SETTLE_STABLE_FRAMES = 3
export const TIMELINE_SETTLE_MAX_MS = 600
export const TIMELINE_VEIL_FADE_MS = 160

export type TimelineSettleSample = {
  scrollHeight: number
  clientHeight: number
}

export type TimelineSettleState = {
  last: TimelineSettleSample | null
  stableFrames: number
  startedAt: number
}

export type TimelineSettleStep = {
  state: TimelineSettleState
  settled: boolean
  reason: 'stable' | 'timeout' | null
}

export function createTimelineSettleState(now: number): TimelineSettleState {
  return { last: null, stableFrames: 0, startedAt: now }
}

export function reduceTimelineSettle(
  state: TimelineSettleState,
  sample: TimelineSettleSample,
  now: number,
): TimelineSettleStep {
  const unchanged = state.last !== null &&
    state.last.scrollHeight === sample.scrollHeight &&
    state.last.clientHeight === sample.clientHeight
  const stableFrames = unchanged ? state.stableFrames + 1 : 0
  const next: TimelineSettleState = {
    last: sample,
    stableFrames,
    startedAt: state.startedAt,
  }
  if (stableFrames >= TIMELINE_SETTLE_STABLE_FRAMES) {
    return { state: next, settled: true, reason: 'stable' }
  }
  if (now - state.startedAt >= TIMELINE_SETTLE_MAX_MS) {
    return { state: next, settled: true, reason: 'timeout' }
  }
  return { state: next, settled: false, reason: null }
}

export const TIMELINE_SKELETON_ROWS: ReadonlyArray<{
  role: 'user' | 'assistant'
  lines: readonly string[]
}> = [
  { role: 'user', lines: ['46%'] },
  { role: 'assistant', lines: ['92%', '84%', '61%'] },
  { role: 'user', lines: ['38%', '24%'] },
  { role: 'assistant', lines: ['88%', '95%', '72%', '43%'] },
  { role: 'user', lines: ['52%'] },
  { role: 'assistant', lines: ['90%', '66%'] },
]

import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react'

/**
 * Distance from the true bottom at which we re-enable live follow.
 * Larger than a few tokens so stream growth doesn't immediately re-lock the user
 * after a tiny upward nudge — but still easy to re-engage by scrolling near end.
 */
export const TIMELINE_NEAR_BOTTOM_PX = 140

/**
 * Extra blank space under the last message while the agent is streaming.
 * Keep modest — only enough for a few lines of tokens to grow into.
 * (Composer dock already adds large scroll padding via CSS.)
 */
export const TIMELINE_STREAM_TAIL_PAD_PX = 72

/** Near top of the scrollport: auto-load / reveal older history early before hitting top ceiling */
export const TIMELINE_LOAD_OLDER_SCROLL_TOP_PX = 560
/** Movement under this many pixels is not a user scroll (fractional DPR noise). */
export const TIMELINE_SCROLL_ROUNDING_TOLERANCE_PX = 1
/** Content height must exceed its last baseline by this much to count as real growth. */
export const TIMELINE_CONTENT_GROWTH_TOLERANCE_PX = 2
/** CSS variable on the timeline content column holding the live shrink-compensation spacer height. */
export const TIMELINE_LIVE_SHRINK_SPACER_VAR = '--timeline-live-shrink-spacer'
/**
 * Upper bound for live shrink compensation. A larger shrink is a window/layout
 * replacement, not a stream reflow; compensating it would pin the viewport onto
 * a giant blank spacer and hide the transcript.
 */
export const TIMELINE_LIVE_SHRINK_SPACER_MAX_PX = 320
/** A real user gesture precedes its scroll events by at most this long. */
export const TIMELINE_SCROLL_GESTURE_WINDOW_MS = 200

export function isTimelineNearBottom(el: HTMLElement, thresholdPx = TIMELINE_NEAR_BOTTOM_PX): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= thresholdPx
}

export function distanceFromBottom(el: HTMLElement): number {
  return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
}

export function scrollTimelineToBottom(el: HTMLElement): void {
  el.scrollTop = el.scrollHeight
}

/**
 * Coalesce pin-to-bottom work to one rAF per element.
 * Streaming + ResizeObserver used to schedule nested double-rAF storms every token.
 * Keep a single follow-up frame only when height still changes after the first pin.
 */
interface PendingBottomScroll {
  frameId: number
  settleFrameId: number | null
}
const pendingBottomScroll = new WeakMap<HTMLElement, PendingBottomScroll>()

export function cancelScheduledTimelineScrollToBottom(el: HTMLElement): boolean {
  const pending = pendingBottomScroll.get(el)
  if (!pending) return false
  pendingBottomScroll.delete(el)
  cancelAnimationFrame(pending.frameId)
  if (pending.settleFrameId != null) cancelAnimationFrame(pending.settleFrameId)
  return true
}

export function scheduleTimelineScrollToBottom(el: HTMLElement): void {
  if (pendingBottomScroll.has(el)) return
  const pending: PendingBottomScroll = { frameId: 0, settleFrameId: null }
  pending.frameId = requestAnimationFrame(() => {
    if (pendingBottomScroll.get(el) !== pending) return
    const heightBefore = el.scrollHeight
    scrollTimelineToBottom(el)
    // One optional settle pass if layout grew after the first write (markdown/code expand).
    if (el.scrollHeight !== heightBefore || el.scrollTop + el.clientHeight < el.scrollHeight - 1) {
      pending.settleFrameId = requestAnimationFrame(() => {
        if (pendingBottomScroll.get(el) !== pending) return
        pendingBottomScroll.delete(el)
        scrollTimelineToBottom(el)
      })
    } else {
      pendingBottomScroll.delete(el)
    }
  })
  pendingBottomScroll.set(el, pending)
}

function measureContentHeight(el: HTMLElement): number {
  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null
  const rectHeight = rect?.height ?? 0
  return rectHeight > 0 ? rectHeight : el.scrollHeight
}

/**
 * Real content height: the measured column height **minus** the live compensation spacer
 * (the spacer lives inside the column, so a raw measurement includes it). Subtracting it
 * keeps the ResizeObserver feed stable across spacer writes — no recursion, no double count.
 */
function measureRealContentHeight(el: HTMLElement, spacerPx: number): number {
  return Math.max(0, measureContentHeight(el) - Math.max(0, spacerPx))
}

function setLiveShrinkSpacer(el: HTMLElement, px: number): void {
  const clamped = px > 0 ? Math.min(TIMELINE_LIVE_SHRINK_SPACER_MAX_PX, px) : 0
  const next = clamped > 0 ? Number(clamped.toFixed(2)) : 0
  el.style.setProperty(TIMELINE_LIVE_SHRINK_SPACER_VAR, `${next}px`)
}

/**
 * Sticky-bottom follow for live stream / new messages.
 *
 * Rules (chat-app style):
 * - User scroll **up** → detach immediately (no resistance / no forced re-pin).
 * - User scroll within {@link TIMELINE_NEAR_BOTTOM_PX} of bottom → re-attach follow.
 * - While following: new tail / content **growth** → pin to bottom.
 * - Content shrink / auto-collapse never schedules a pin (avoids settle jumps).
 * - During a live turn while following, shrinking content is compensated by a
 *   **recyclable** spacer at the end of the content column: the hook tracks the peak
 *   real content height seen in this live round and keeps `spacer = peak - real`, so
 *   total height never drops below that peak (the browser cannot clamp scrollTop
 *   upward). Later real growth immediately *consumes* the spacer, and a new peak zeroes
 *   it — the spacer can never accumulate into a permanent blank that pushes the
 *   conversation away from the composer.
 * - Detaching (manual upward scroll) clears the spacer; a settled live turn resets it.
 * - **Never** force-follow merely because agent is running or streaming id is set
 *   (that was the bug: made upward scroll impossible during a turn).
 */
export function useTimelineLiveFollow(
  scrollRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
  opts: {
    lastTailId?: string
    streamingAssistantId: string | null
    streamingTailLen: number
    contentEpoch: string | number
    agentRunning?: boolean
    /** True while a turn is running/streaming/waiting (including wait placeholder). */
    liveTurnActive?: boolean
    /** Suppress automatic pins while an intentional scroll (completion jump) owns the viewport. */
    autoPinPausedRef?: MutableRefObject<boolean>
    /** Session identity for the viewport; resets per-session scroll bookkeeping on switch. */
    sessionKey?: string | null
    /**
     * True while a session-entry bottom anchor owns the viewport. Passive layout/clamp
     * scrolls during this window must not detach live follow; real user gestures still do.
     */
    suppressSessionDetachRef?: MutableRefObject<boolean>
  },
): {
  followLiveRef: MutableRefObject<boolean>
  syncFollowFromScroll: () => void
  onUserScrollIntent: (deltaY: number) => void
  noteUserScroll: () => void
} {
  const followLiveRef = useRef(true)
  const lastTopRef = useRef(0)
  const lastGestureAtRef = useRef(-Infinity)
  const lastContentHeightRef = useRef<number | null>(null)
  const lastScrollHeightRef = useRef<number | null>(null)
  const layoutDrivenScrollRef = useRef(false)
  const observedContentRef = useRef<HTMLElement | null>(null)
  const prevStreamingRef = useRef<string | null>(opts.streamingAssistantId)
  const prevAgentRunningRef = useRef(!!opts.agentRunning)
  const hasMountedRef = useRef(false)
  const autoPinPausedRef = opts.autoPinPausedRef
  const suppressSessionDetachRef = opts.suppressSessionDetachRef
  const liveTurnActive = !!opts.liveTurnActive
  const liveTurnActiveRef = useRef(liveTurnActive)
  liveTurnActiveRef.current = liveTurnActive
  const liveShrinkSpacerRef = useRef(0)
  /** Peak *real* content height seen in the current live follow round (excludes the spacer). */
  const livePeakHeightRef = useRef<number | null>(null)
  /** True while the previous observer sample was live+follow (peaks only live inside one such run). */
  const compensationActiveRef = useRef(false)

  /** Write the spacer (clamped) and keep the ref in sync; returns the applied height. */
  const applyLiveCompensation = useCallback((el: HTMLElement, px: number): number => {
    const clamped = px > 0 ? Math.min(TIMELINE_LIVE_SHRINK_SPACER_MAX_PX, px) : 0
    if (Math.abs(clamped - liveShrinkSpacerRef.current) < 0.01) return liveShrinkSpacerRef.current
    liveShrinkSpacerRef.current = clamped
    setLiveShrinkSpacer(el, clamped)
    return liveShrinkSpacerRef.current
  }, [])

  /** Drop compensation + peak: used on detach (manual scroll up), settle and remount. */
  const releaseLiveCompensation = useCallback(
    (el: HTMLElement | null) => {
      livePeakHeightRef.current = null
      compensationActiveRef.current = false
      if (!el || liveShrinkSpacerRef.current <= 0) return
      liveShrinkSpacerRef.current = 0
      setLiveShrinkSpacer(el, 0)
      // Releasing the spacer lowers scrollHeight; the browser may clamp scrollTop.
      layoutDrivenScrollRef.current = true
    },
    [],
  )

  const noteUserScroll = useCallback(() => {
    lastGestureAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now()
  }, [])

  /**
   * Single writer for follow state: any transition (detach, or re-attaching near the
   * bottom) drops the compensation spacer and peak, so no blank tail gap and no stale
   * peak survives across follow runs.
   */
  const assignFollow = useCallback(
    (next: boolean) => {
      if (next === followLiveRef.current) return
      releaseLiveCompensation(observedContentRef.current)
      followLiveRef.current = next
    },
    [followLiveRef, releaseLiveCompensation],
  )

  // Per-session bookkeeping: a switch replaces the DOM column under the same scroll pane.
  // Reset the baseline in a layout effect (before paint / clamp scroll events) so stale
  // positions or heights from the previous session cannot detach follow on the new one.
  useLayoutEffect(() => {
    const el = scrollRef.current
    lastTopRef.current = el?.scrollTop ?? 0
    lastScrollHeightRef.current = el && el.scrollHeight > 0 ? el.scrollHeight : null
    layoutDrivenScrollRef.current = false
    lastGestureAtRef.current = -Infinity
    releaseLiveCompensation(contentRef.current)
    layoutDrivenScrollRef.current = false
    if (el) cancelScheduledTimelineScrollToBottom(el)
  }, [opts.sessionKey, scrollRef, contentRef, releaseLiveCompensation])

  const syncFollowFromScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const top = el.scrollTop
    const height = el.scrollHeight
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const gestureRecent = now - lastGestureAtRef.current <= TIMELINE_SCROLL_GESTURE_WINDOW_MS
    const movedUp = top < lastTopRef.current - TIMELINE_SCROLL_ROUNDING_TOLERANCE_PX
    const previousHeight = lastScrollHeightRef.current
    const heightChanged =
      previousHeight != null && previousHeight > 0 && height > 0 && height !== previousHeight
    lastTopRef.current = top
    if (height > 0) lastScrollHeightRef.current = height
    if (heightChanged) layoutDrivenScrollRef.current = true
    // A real user gesture owns follow state: up leaves follow even inside the
    // near-bottom band, down re-evaluates near-bottom.
    if (gestureRecent) {
      layoutDrivenScrollRef.current = false
      if (movedUp && distanceFromBottom(el) > 0) {
        assignFollow(false)
        if (suppressSessionDetachRef) suppressSessionDetachRef.current = false
        cancelScheduledTimelineScrollToBottom(el)
        // Detached reader: drop the compensatory blank so the transcript has no stale tail gap.
        releaseLiveCompensation(observedContentRef.current)
        return
      }
      assignFollow(isTimelineNearBottom(el))
      return
    }
    // Layout/programmatic scroll events (content shrink clamp, growth reflow, queued
    // pin) never flip follow on — a shrink clamp must not drop follow on the clamp
    // itself nor re-pin a detached reader. A sustained upward drag over stable geometry
    // (e.g. a slow scrollbar drag past the gesture window) still detaches follow.
    // During a session-entry bottom anchor, a passive height-change scroll from the
    // previous session's layout must not detach follow before the anchor lands.
    if (suppressSessionDetachRef?.current && movedUp && heightChanged && distanceFromBottom(el) > 0) {
      return
    }
    if (layoutDrivenScrollRef.current) {
      if (movedUp && distanceFromBottom(el) > 0) {
        assignFollow(false)
        cancelScheduledTimelineScrollToBottom(el)
        releaseLiveCompensation(observedContentRef.current)
      }
      return
    }
    assignFollow(isTimelineNearBottom(el))
  }, [scrollRef, suppressSessionDetachRef, releaseLiveCompensation, assignFollow])

  /** Immediate detach on upward gesture; downward re-evaluates near-bottom. */
  const onUserScrollIntent = useCallback(
    (deltaY: number) => {
      noteUserScroll()
      if (deltaY < 0) {
        assignFollow(false)
        const el = scrollRef.current
        if (el) cancelScheduledTimelineScrollToBottom(el)
        // A manual upward scroll owns the viewport: drop compensation + peak so the reader's
        // position is anchored to real content, not to a blank tail spacer.
        releaseLiveCompensation(observedContentRef.current)
        return
      }
      if (deltaY > 0) {
        const el = scrollRef.current
        if (el) assignFollow(isTimelineNearBottom(el))
      }
    },
    [noteUserScroll, scrollRef, releaseLiveCompensation, assignFollow],
  )

  const pinIfFollowing = useCallback(() => {
    if (autoPinPausedRef?.current) return
    if (!followLiveRef.current) return
    const el = scrollRef.current
    if (!el) return
    scheduleTimelineScrollToBottom(el)
  }, [scrollRef, autoPinPausedRef])

  // A live turn starts with no inherited compensation, and settling clears the
  // spacer so the completion jump measures the real (uncompensated) content.
  useLayoutEffect(() => {
    const el = contentRef.current
    const hadSpacer = liveShrinkSpacerRef.current > 0
    liveShrinkSpacerRef.current = 0
    livePeakHeightRef.current = null
    compensationActiveRef.current = false
    if (hadSpacer) layoutDrivenScrollRef.current = true
    if (!el) return
    setLiveShrinkSpacer(el, 0)
    if (observedContentRef.current === el) {
      const measured = measureRealContentHeight(el, 0)
      if (measured > 0) lastContentHeightRef.current = measured
    }
  }, [liveTurnActive, contentRef])

  // Reset the spacer variable when the timeline unmounts (session switch/route change).
  useEffect(() => {
    return () => {
      const el = observedContentRef.current
      liveShrinkSpacerRef.current = 0
      livePeakHeightRef.current = null
      if (el) setLiveShrinkSpacer(el, 0)
    }
  }, [])

  // Stream round starts / ends — pin only when a round actually starts and we are
  // still following. Tail-id, content-epoch and agentRunning churn during a stream
  // must NOT force a pin; ResizeObserver growth detection handles height changes.
  useEffect(() => {
    const prevStreaming = prevStreamingRef.current
    const prevAgentRunning = prevAgentRunningRef.current
    const firstRun = !hasMountedRef.current
    hasMountedRef.current = true
    prevStreamingRef.current = opts.streamingAssistantId
    prevAgentRunningRef.current = !!opts.agentRunning
    const streaming = opts.streamingAssistantId
    if (streaming != null) {
      // Mount already streaming, null→id, or a genuinely new assistant stream id.
      const started = firstRun || prevStreaming == null || prevStreaming !== streaming
      if (started) {
        // A new stream round supersedes any pending completion jump guard.
        if (autoPinPausedRef) autoPinPausedRef.current = false
        pinIfFollowing()
      }
      return
    }
    // Stream ended (or the run went idle): if the viewport is still at the bottom,
    // re-engage follow so subsequent *growth* pins to the leaf. Do not schedule a
    // pin here — settles often shrink content (tail pad, auto-folded code/tools)
    // and a queued pin would fight the turn-completion jump.
    const ended = prevStreaming != null || (prevAgentRunning && !opts.agentRunning)
    if (!ended) return
    if (autoPinPausedRef?.current) return
    const el = scrollRef.current
    if (el && isTimelineNearBottom(el)) {
      assignFollow(true)
    }
  }, [opts.streamingAssistantId, opts.agentRunning, pinIfFollowing, scrollRef, autoPinPausedRef, assignFollow])

  // Content height changes (tool expand, markdown layout, stream reflow) while following.
  // Observe the content root (re-armed per content epoch so a remounted column or
  // session switch is observed again) — do NOT recreate ResizeObserver on every token.
  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    // Keep the baseline across re-arms of the SAME node: an epoch change (new tool /
    // assistant row) can land together with real growth that the observer must pin.
    if (observedContentRef.current !== content) {
      const previousContent = observedContentRef.current
      if (previousContent) setLiveShrinkSpacer(previousContent, 0)
      observedContentRef.current = content
      liveShrinkSpacerRef.current = 0
      livePeakHeightRef.current = null
      compensationActiveRef.current = false
      setLiveShrinkSpacer(content, 0)
      lastContentHeightRef.current = measureRealContentHeight(content, 0)
    } else if (lastContentHeightRef.current == null || lastContentHeightRef.current <= 0) {
      lastContentHeightRef.current = measureRealContentHeight(content, liveShrinkSpacerRef.current)
    }
    if (lastScrollHeightRef.current == null) {
      const initialHeight = scrollRef.current?.scrollHeight ?? 0
      if (initialHeight > 0) lastScrollHeightRef.current = initialHeight
    }
    const ro = new ResizeObserver(() => {
      // Measure REAL content: the spacer lives inside this column, so subtract it to keep
      // the observer feed independent of our own spacer writes (no recursion / double count).
      const height = measureRealContentHeight(content, liveShrinkSpacerRef.current)
      const previous = lastContentHeightRef.current
      if (previous == null) {
        lastContentHeightRef.current = height
        return
      }
      const compensating = liveTurnActiveRef.current && followLiveRef.current
      if (!compensating) compensationActiveRef.current = false
      // (Re)engaging live+follow seeds the peak from the height we see now, so a peak left
      // behind by an earlier follow run (or an external follow flip) can never restore a
      // stale blank tail gap.
      if (compensating && !compensationActiveRef.current) {
        compensationActiveRef.current = true
        livePeakHeightRef.current = previous
      }
      // Growth (stream tokens, expanded content): a new real peak consumes the spacer and
      // pins to the bottom. `spacer = max(0, peak - real)` so the blank shrinks as content grows.
      if (height > previous + TIMELINE_CONTENT_GROWTH_TOLERANCE_PX) {
        lastContentHeightRef.current = height
        const spacerBefore = liveShrinkSpacerRef.current
        let totalGrew = true
        if (compensating) {
          const peak = Math.max(livePeakHeightRef.current ?? height, height)
          livePeakHeightRef.current = peak
          // Recycle: growth eats the spacer first; only a brand-new peak zeroes it.
          const spacerAfter = applyLiveCompensation(content, peak - height)
          // Growth that is fully absorbed by the spacer does not move the total height —
          // nothing to pin (and never a scroll write that could fight the reader).
          totalGrew =
            height + spacerAfter > previous + spacerBefore + TIMELINE_CONTENT_GROWTH_TOLERANCE_PX
        } else {
          livePeakHeightRef.current = null
          applyLiveCompensation(content, 0)
        }
        if (!totalGrew) return
        if (autoPinPausedRef?.current) return
        if (!followLiveRef.current) return
        const el = scrollRef.current
        if (!el) return
        scheduleTimelineScrollToBottom(el)
        return
      }
      // Shrink / auto-collapse: keep scroll position and follow state untouched.
      // The browser naturally clamps at the bottom; pinning here caused the jump.
      if (height < previous - TIMELINE_CONTENT_GROWTH_TOLERANCE_PX) {
        const delta = previous - height
        if (compensating && delta <= TIMELINE_LIVE_SHRINK_SPACER_MAX_PX) {
          // Transient compensation: hold the column at the round's peak real height so
          // total scrollHeight never drops and scrollTop cannot clamp upward. The spacer
          // equals peak - real, so later growth eats it back down to 0. Never pin here.
          const peak = Math.max(livePeakHeightRef.current ?? previous, previous, height)
          livePeakHeightRef.current = peak
          applyLiveCompensation(content, peak - height)
          lastContentHeightRef.current = height
          layoutDrivenScrollRef.current = true
          return
        }
        livePeakHeightRef.current = null
        lastContentHeightRef.current = height
        applyLiveCompensation(content, 0)
        layoutDrivenScrollRef.current = true
        return
      }
      // Subpixel / DPR jitter inside tolerance: keep the old baseline so slow
      // accumulated growth still registers once it crosses the threshold.
    })
    ro.observe(content)
    return () => ro.disconnect()
  }, [scrollRef, contentRef, opts.contentEpoch, autoPinPausedRef, applyLiveCompensation])

  // Keep opts.streamingTailLen in the type for call-site compat; intentionally unused for effects.
  void opts.streamingTailLen

  return { followLiveRef, syncFollowFromScroll, onUserScrollIntent, noteUserScroll }
}

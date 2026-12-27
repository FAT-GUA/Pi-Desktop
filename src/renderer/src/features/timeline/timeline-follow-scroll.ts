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

function setLiveShrinkSpacer(el: HTMLElement, px: number): void {
  const next = px > 0 ? Number(px.toFixed(2)) : 0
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
 * - During a live turn while following, any content shrink is compensated by a
 *   spacer at the end of the content column so total scroll height never drops;
 *   the browser cannot clamp scrollTop upward. The spacer is cleared when the
 *   live turn settles, letting the completion jump run against real height.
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
  const liveTurnActive = !!opts.liveTurnActive
  const liveTurnActiveRef = useRef(liveTurnActive)
  liveTurnActiveRef.current = liveTurnActive
  const liveShrinkSpacerRef = useRef(0)

  const noteUserScroll = useCallback(() => {
    lastGestureAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now()
  }, [])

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
        followLiveRef.current = false
        cancelScheduledTimelineScrollToBottom(el)
        return
      }
      followLiveRef.current = isTimelineNearBottom(el)
      return
    }
    // Layout/programmatic scroll events (content shrink clamp, growth reflow, queued
    // pin) never flip follow on — a shrink clamp must not drop follow on the clamp
    // itself nor re-pin a detached reader. A sustained upward drag over stable geometry
    // (e.g. a slow scrollbar drag past the gesture window) still detaches follow.
    if (layoutDrivenScrollRef.current) {
      if (movedUp && distanceFromBottom(el) > 0) {
        followLiveRef.current = false
        cancelScheduledTimelineScrollToBottom(el)
      }
      return
    }
    followLiveRef.current = isTimelineNearBottom(el)
  }, [scrollRef])

  /** Immediate detach on upward gesture; downward re-evaluates near-bottom. */
  const onUserScrollIntent = useCallback(
    (deltaY: number) => {
      noteUserScroll()
      if (deltaY < 0) {
        followLiveRef.current = false
        const el = scrollRef.current
        if (el) cancelScheduledTimelineScrollToBottom(el)
        return
      }
      if (deltaY > 0) {
        const el = scrollRef.current
        if (el) followLiveRef.current = isTimelineNearBottom(el)
      }
    },
    [noteUserScroll, scrollRef],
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
    if (hadSpacer) layoutDrivenScrollRef.current = true
    if (!el) return
    setLiveShrinkSpacer(el, 0)
    if (observedContentRef.current === el) {
      const measured = measureContentHeight(el)
      if (measured > 0) lastContentHeightRef.current = measured
    }
  }, [liveTurnActive, contentRef])

  // Reset the spacer variable when the timeline unmounts (session switch/route change).
  useEffect(() => {
    return () => {
      const el = observedContentRef.current
      liveShrinkSpacerRef.current = 0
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
      followLiveRef.current = true
    }
  }, [opts.streamingAssistantId, opts.agentRunning, pinIfFollowing, scrollRef, autoPinPausedRef])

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
      setLiveShrinkSpacer(content, 0)
      lastContentHeightRef.current = measureContentHeight(content)
    } else if (lastContentHeightRef.current == null || lastContentHeightRef.current <= 0) {
      lastContentHeightRef.current = measureContentHeight(content)
    }
    if (lastScrollHeightRef.current == null) {
      const initialHeight = scrollRef.current?.scrollHeight ?? 0
      if (initialHeight > 0) lastScrollHeightRef.current = initialHeight
    }
    const ro = new ResizeObserver(() => {
      const height = measureContentHeight(content)
      const previous = lastContentHeightRef.current
      if (previous == null) {
        lastContentHeightRef.current = height
        return
      }
      // Growth (stream tokens, expanded content) pins only while following.
      if (height > previous + TIMELINE_CONTENT_GROWTH_TOLERANCE_PX) {
        lastContentHeightRef.current = height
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
        if (
          liveTurnActiveRef.current &&
          followLiveRef.current &&
          delta <= TIMELINE_LIVE_SHRINK_SPACER_MAX_PX
        ) {
          // Compensate with the trailing spacer so total content height stays flat:
          // scrollHeight never decreases and scrollTop cannot clamp upward. Do NOT
          // pin here; pinning would write scrollTop, not needed for a shrink.
          const previousSpacer = liveShrinkSpacerRef.current
          const nextSpacer = Math.min(TIMELINE_LIVE_SHRINK_SPACER_MAX_PX, previousSpacer + delta)
          liveShrinkSpacerRef.current = nextSpacer
          setLiveShrinkSpacer(content, nextSpacer)
          // The spacer restores the measured height (clamped to the max); sync the
          // baseline so the spacer-triggered re-observe is a no-op and never double-counts.
          lastContentHeightRef.current = height + nextSpacer - previousSpacer
          layoutDrivenScrollRef.current = true
          return
        }
        lastContentHeightRef.current = height
        layoutDrivenScrollRef.current = true
        return
      }
      // Subpixel / DPR jitter inside tolerance: keep the old baseline so slow
      // accumulated growth still registers once it crosses the threshold.
    })
    ro.observe(content)
    return () => ro.disconnect()
  }, [scrollRef, contentRef, opts.contentEpoch, autoPinPausedRef])

  // Keep opts.streamingTailLen in the type for call-site compat; intentionally unused for effects.
  void opts.streamingTailLen

  return { followLiveRef, syncFollowFromScroll, onUserScrollIntent, noteUserScroll }
}

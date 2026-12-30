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

/**
 * Sticky-bottom follow for live stream / new messages.
 *
 * Rules (chat-app style):
 * - User scroll **up** → detach immediately (no resistance / no forced re-pin).
 * - User scroll within {@link TIMELINE_NEAR_BOTTOM_PX} of bottom → re-attach follow.
 * - While following: new tail / stream growth / content resize → pin to bottom.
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
  const lastScrollHeightRef = useRef<number | null>(null)
  const autoPinPausedRef = opts.autoPinPausedRef
  const suppressSessionDetachRef = opts.suppressSessionDetachRef

  const noteUserScroll = useCallback(() => {
    lastGestureAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now()
  }, [])

  // Per-session bookkeeping: a switch replaces the DOM column under the same scroll pane.
  // Reset the baseline in a layout effect (before paint / clamp scroll events) so stale
  // positions or heights from the previous session cannot detach follow on the new one.
  useLayoutEffect(() => {
    const el = scrollRef.current
    lastTopRef.current = el?.scrollTop ?? 0
    lastScrollHeightRef.current = el && el.scrollHeight > 0 ? el.scrollHeight : null
    lastGestureAtRef.current = -Infinity
    if (el) cancelScheduledTimelineScrollToBottom(el)
  }, [opts.sessionKey, scrollRef])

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
    // A real user scroll-up always leaves follow, even inside the near-bottom band.
    // Layout-driven scroll events (no recent input) keep the near-bottom rule so a
    // collapsing composer or reflow clamp never drags the reader out of follow.
    if (gestureRecent && movedUp && distanceFromBottom(el) > 0) {
      followLiveRef.current = false
      if (suppressSessionDetachRef) suppressSessionDetachRef.current = false
      cancelScheduledTimelineScrollToBottom(el)
      return
    }
    // During a session-entry bottom anchor, a passive height-change scroll from the
    // previous session's layout must not detach follow before the anchor lands.
    if (suppressSessionDetachRef?.current && movedUp && heightChanged && distanceFromBottom(el) > 0) {
      return
    }
    followLiveRef.current = isTimelineNearBottom(el)
  }, [scrollRef, suppressSessionDetachRef])

  /** Immediate detach on upward gesture; downward re-evaluates near-bottom. */
  const onUserScrollIntent = useCallback(
    (deltaY: number) => {
      noteUserScroll()
      if (deltaY < 0) {
        followLiveRef.current = false
        if (suppressSessionDetachRef) suppressSessionDetachRef.current = false
        const el = scrollRef.current
        if (el) cancelScheduledTimelineScrollToBottom(el)
        return
      }
      if (deltaY > 0) {
        const el = scrollRef.current
        if (el) followLiveRef.current = isTimelineNearBottom(el)
      }
    },
    [noteUserScroll, scrollRef, suppressSessionDetachRef],
  )

  const pinIfFollowing = useCallback(() => {
    if (autoPinPausedRef?.current) return
    if (!followLiveRef.current) return
    const el = scrollRef.current
    if (!el) return
    scheduleTimelineScrollToBottom(el)
  }, [scrollRef, autoPinPausedRef])

  // New message / turn identity / viewport window — pin only if still following.
  // Token growth must NOT schedule scroll here; ResizeObserver handles height changes.
  useEffect(() => {
    if (opts.streamingAssistantId != null) {
      pinIfFollowing()
      return
    }
    if (autoPinPausedRef?.current) return
    // Stream ended: a turn finalizes right after (stopReason, activity card, pad
    // shrink) and the content height changes. If the user is still at the bottom,
    // re-engage follow so the finalized turn pins the viewport to the leaf. This
    // heals a follow detached earlier by a view jump or a near-bottom scroll race
    // (a detached follow would otherwise leave the viewport stranded mid-history).
    const el = scrollRef.current
    if (el && isTimelineNearBottom(el)) {
      followLiveRef.current = true
      scheduleTimelineScrollToBottom(el)
    }
  }, [
    opts.lastTailId,
    opts.streamingAssistantId,
    opts.agentRunning,
    opts.contentEpoch,
    pinIfFollowing,
    scrollRef,
    autoPinPausedRef,
  ])

  // Content height changes (tool expand, markdown layout, stream reflow) while following.
  // Observe the stable content root once — do NOT recreate ResizeObserver on every token.
  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    const ro = new ResizeObserver(() => {
      if (autoPinPausedRef?.current) return
      if (!followLiveRef.current) return
      const el = scrollRef.current
      if (!el) return
      scheduleTimelineScrollToBottom(el)
    })
    ro.observe(content)
    return () => ro.disconnect()
  }, [scrollRef, contentRef, autoPinPausedRef])

  // Keep opts.streamingTailLen in the type for call-site compat; intentionally unused for effects.
  void opts.streamingTailLen

  return { followLiveRef, syncFollowFromScroll, onUserScrollIntent, noteUserScroll }
}

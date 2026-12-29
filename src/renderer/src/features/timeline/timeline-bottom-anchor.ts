import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import {
  cancelScheduledTimelineScrollToBottom,
  isTimelineNearBottom,
  scrollTimelineToBottom,
} from './timeline-follow-scroll'

export type TimelineAnchorReason =
  | 'session-enter'
  | 'message-sent'
  | 'jump-to-bottom'
  | 'resume-stream'
  | 'session-reloaded'

const ANCHOR_EVENT = 'pi-desktop:timeline-anchor'
const CANCEL_REASON = 'cancel'
/** How long a session-enter anchor keeps retrying while the scroll pane is still mounting. */
const SESSION_ANCHOR_RETRY_MS = 1200
const SESSION_ANCHOR_MAX_FRAMES = 90
const STANDARD_ANCHOR_FRAMES = 3

let nextAnchorRequestId = 0

export function requestTimelineBottomAnchor(reason: TimelineAnchorReason): number {
  const requestId = ++nextAnchorRequestId
  window.dispatchEvent(new CustomEvent(ANCHOR_EVENT, { detail: { reason, requestId } }))
  return requestId
}

/** Cancel any in-flight bottom-anchor verification (user took over / explicit view jump). */
export function cancelTimelineBottomAnchor(): void {
  window.dispatchEvent(new CustomEvent(ANCHOR_EVENT, { detail: { reason: CANCEL_REASON } }))
}

/**
 * Sticky-bottom controller for intentional anchors only:
 * - session enter / message sent / jump button → force follow + scroll
 * - resume-stream → only pin if user is already following (near bottom)
 * Never used to re-lock follow during passive stream growth.
 *
 * A session-enter request survives the loading skeleton (scroll pane not mounted yet),
 * keeps verifying on later layout/content changes, and aborts immediately on any real
 * user scroll intent (followLiveRef became false) or an explicit view jump (block ref).
 */
export function useTimelineBottomAnchorController(
  scrollRef: RefObject<HTMLDivElement | null>,
  followLiveRef: MutableRefObject<boolean>,
  sessionKey: string | null,
  opts?: {
    contentRef?: RefObject<HTMLDivElement | null>
    /** Changes when the session's content/loading readiness changes; re-arms session-enter. */
    sessionReadyKey?: string | number
    /** True while an explicit message jump owns the viewport; default bottom must not override it. */
    blockSessionAnchorRef?: MutableRefObject<boolean>
    /** Pause automatic pins while an intentional jump (turn completion) owns the viewport. */
    autoPinPausedRef?: MutableRefObject<boolean>
  },
) {
  const pendingTokenRef = useRef(0)
  const frameRef = useRef<number | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)
  const timerRef = useRef<number | null>(null)
  const contentRef = opts?.contentRef
  const blockSessionAnchorRef = opts?.blockSessionAnchorRef
  const autoPinPausedRef = opts?.autoPinPausedRef

  const cancelWork = useCallback(() => {
    pendingTokenRef.current += 1
    if (frameRef.current != null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
    observerRef.current?.disconnect()
    observerRef.current = null
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const runAnchor = useCallback(
    (reason: TimelineAnchorReason) => {
      const sessionEnter = reason === 'session-enter'
      if (sessionEnter && (!sessionKey || blockSessionAnchorRef?.current)) return

      const forceFollow =
        reason === 'session-enter' ||
        reason === 'message-sent' ||
        reason === 'jump-to-bottom' ||
        reason === 'session-reloaded'
      if (reason === 'resume-stream') {
        // Only re-engage if user is already near bottom
        const el = scrollRef.current
        if (!el || !isTimelineNearBottom(el)) return
        followLiveRef.current = true
      } else if (forceFollow) {
        followLiveRef.current = true
      }
      if (!followLiveRef.current && !forceFollow) return

      cancelWork()
      const elAtStart = scrollRef.current
      if (elAtStart) cancelScheduledTimelineScrollToBottom(elAtStart)
      const token = ++pendingTokenRef.current
      const deadline = Date.now() + (sessionEnter ? SESSION_ANCHOR_RETRY_MS : 300)
      const maxFrames = sessionEnter ? SESSION_ANCHOR_MAX_FRAMES : STANDARD_ANCHOR_FRAMES
      let frames = 0
      let stableFrames = 0
      let lastHeight: number | null = null

      const abortIfCanceled = (): boolean => {
        if (pendingTokenRef.current !== token) return true
        if (!followLiveRef.current) {
          cancelWork()
          return true
        }
        if (sessionEnter && blockSessionAnchorRef?.current) {
          cancelWork()
          return true
        }
        return false
      }

      const pin = (el: HTMLDivElement) => {
        if (autoPinPausedRef?.current) return
        const height = el.scrollHeight
        if (isTimelineNearBottom(el) && lastHeight === height) {
          stableFrames += 1
        } else {
          stableFrames = 0
        }
        lastHeight = height
        scrollTimelineToBottom(el)
      }

      const attempt = () => {
        frameRef.current = null
        if (abortIfCanceled()) return
        const el = scrollRef.current
        if (el) {
          pin(el)
          frames += 1
          // A mounted pane settles quickly; keep retrying only while the pane is missing
          // (skeleton) or its content height is still changing.
          if (stableFrames >= 2 && !sessionEnter) {
            cancelWork()
            return
          }
          if (stableFrames >= 3 && sessionEnter) {
            // Content is stable at the bottom; async image/markdown growth is still
            // verified by the ResizeObserver below until the window expires.
            return
          }
        } else {
          frames += 1
        }
        if (frames < maxFrames && Date.now() < deadline) {
          frameRef.current = requestAnimationFrame(attempt)
        } else if (!el) {
          cancelWork()
        }
      }

      frameRef.current = requestAnimationFrame(attempt)

      if (sessionEnter) {
        const content = contentRef?.current
        if (content && typeof ResizeObserver !== 'undefined') {
          const observer = new ResizeObserver(() => {
            if (abortIfCanceled()) return
            if (autoPinPausedRef?.current) return
            const el = scrollRef.current
            if (!el) return
            stableFrames = 0
            lastHeight = el.scrollHeight
            scrollTimelineToBottom(el)
          })
          observer.observe(content)
          observerRef.current = observer
        }
        timerRef.current = window.setTimeout(() => {
          if (pendingTokenRef.current === token) {
            observerRef.current?.disconnect()
            observerRef.current = null
            timerRef.current = null
          }
        }, SESSION_ANCHOR_RETRY_MS)
      }
    },
    [scrollRef, followLiveRef, sessionKey, cancelWork, contentRef, blockSessionAnchorRef, autoPinPausedRef],
  )

  useEffect(() => {
    const onAnchor = (e: Event) => {
      const detail = (e as CustomEvent<{ reason?: TimelineAnchorReason | typeof CANCEL_REASON }>).detail
      const reason = detail?.reason
      if (!reason) return
      if (reason === CANCEL_REASON) {
        cancelWork()
        return
      }
      runAnchor(reason)
    }
    window.addEventListener(ANCHOR_EVENT, onAnchor)
    return () => window.removeEventListener(ANCHOR_EVENT, onAnchor)
  }, [runAnchor, cancelWork])

  useEffect(() => {
    if (!sessionKey) return
    runAnchor('session-enter')
  }, [sessionKey, runAnchor])

  // Re-arm when a cold session's content finishes loading (or items/total go 0→N)
  // even if no historyLoading transition was observed.
  const readyKey = opts?.sessionReadyKey
  useEffect(() => {
    if (!sessionKey || !readyKey) return
    if (blockSessionAnchorRef?.current) return
    runAnchor('session-enter')
  }, [sessionKey, readyKey, runAnchor, blockSessionAnchorRef])

  useEffect(
    () => () => {
      cancelWork()
    },
    [cancelWork],
  )
}

export function shouldDetachFromBottom(scrollEl: HTMLElement): boolean {
  return !isTimelineNearBottom(scrollEl)
}

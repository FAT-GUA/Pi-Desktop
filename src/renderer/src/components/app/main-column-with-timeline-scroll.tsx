import type { ReactNode } from 'react'
import { useEffect, useRef } from 'react'
import { scrollTimelineByDelta } from '@renderer/features/timeline/timeline-scroll-bridge'
import { cn } from '@renderer/lib/utils'

/** 中间列全宽：侧边留白处滚轮也能滚动 Timeline */
export function MainColumnWithTimelineScroll({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      const t = e.target as HTMLElement
      if (
        t.closest(
          'textarea, input, [data-composer-root], [data-slash-popover], [data-independent-scroll]',
        )
      ) {
        return
      }
      // Wheel events inside the timeline scroller must stay native: intercepting
      // them here and writing scrollTop per rAF bypasses Chromium's smooth wheel
      // animation and makes ordinary scrolling feel choppy. Only blank column
      // margins (outside the scroller) use the rAF bridge.
      if (t.closest('.timeline-scroll-with-dock-pane, .timeline-scroll-viewport, .overlay-scroll-pane, [data-overlay-scroll-pane]')) {
        return
      }
      if (scrollTimelineByDelta(e.deltaY)) {
        e.preventDefault()
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  return (
    <div
      ref={ref}
      className={cn(
        'main-chat-column relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden',
        className,
      )}
    >
      {children}
    </div>
  )
}
import { memo, useEffect, useState, type MutableRefObject, type RefObject } from 'react'
import { ChevronDown } from '@renderer/components/icons'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import { isTimelineNearBottom } from './timeline-follow-scroll'
import { requestTimelineBottomAnchor } from './timeline-bottom-anchor'

export const TimelineBottomAnchorButton = memo(function TimelineBottomAnchorButton({
  scrollRef,
  followLiveRef,
  contentRef,
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  followLiveRef: MutableRefObject<boolean>
  contentRef: RefObject<HTMLDivElement | null>
}) {
  const { t } = useTranslation()
  const [show, setShow] = useState(false)

  useEffect(() => {
    // Timeline bridges native scroll, programmatic jumps and viewport resize.
    // Content can grow without any of those (e.g. streaming while detached).
    let frame: number | null = null
    let confirming = false
    const schedule = () => {
      if (frame != null) return
      frame = requestAnimationFrame(() => {
        frame = null
        const el = scrollRef.current
        const away = !!el && !isTimelineNearBottom(el)
        // Session entry and jump-to-bottom pin on the next frame. Don't flash
        // the button before that write, but still handle a genuine resize.
        if (away && followLiveRef.current && !confirming) {
          confirming = true
          schedule()
          return
        }
        confirming = false
        setShow(away)
      })
    }
    const observer = new ResizeObserver(schedule)
    if (contentRef.current) observer.observe(contentRef.current)
    window.addEventListener('timeline-scroll', schedule)
    return () => {
      window.removeEventListener('timeline-scroll', schedule)
      observer.disconnect()
      if (frame != null) cancelAnimationFrame(frame)
    }
  }, [scrollRef, contentRef, followLiveRef])

  if (!show) return null

  return (
    <button
      type="button"
      title={t('timeline:jumpToBottom')}
      aria-label={t('timeline:jumpToBottom')}
      className={cn(
        // Sit just above the floating composer dock (not under it).
        'pointer-events-auto absolute left-1/2 z-[60] -translate-x-1/2',
        'flex h-8 w-8 items-center justify-center rounded-full border border-border',
        'bg-[var(--bg-1)] text-foreground shadow-sm',
        'hover:bg-[var(--bg-hover)]',
        'transition-colors duration-150',
        'timeline-bottom-anchor-in',
      )}
      style={{
        bottom: 'calc(var(--composer-dock-h, 11rem) + 0.75rem)',
      }}
      onClick={() => {
        followLiveRef.current = true
        requestTimelineBottomAnchor('jump-to-bottom')
        setShow(false)
      }}
    >
      <ChevronDown className="h-4 w-4" />
    </button>
  )
})

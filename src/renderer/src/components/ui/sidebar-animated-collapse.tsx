import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@renderer/lib/utils'

/** Keep the grid mounted for the first expansion; release expensive session rows after exit. */
export function SidebarAnimatedCollapse({
  open,
  children,
  className,
  onPresenceChange,
}: {
  open: boolean
  children: React.ReactNode
  className?: string
  onPresenceChange?: (present: boolean) => void
}) {
  const [mounted, setMounted] = useState(open)
  const present = open || mounted
  const gridRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    onPresenceChange?.(present)
  }, [present, onPresenceChange])

  useLayoutEffect(() => {
    const grid = gridRef.current!
    // Only mark real grid transitions: mounting open and reduced motion may not start one.
    const markResize = (event: TransitionEvent) => {
      if (event.target !== grid || event.propertyName !== 'grid-template-rows') return
      grid.toggleAttribute('data-resizing', event.type === 'transitionrun')
    }
    grid.addEventListener('transitionrun', markResize)
    grid.addEventListener('transitionend', markResize)
    grid.addEventListener('transitioncancel', markResize)
    return () => {
      grid.removeEventListener('transitionrun', markResize)
      grid.removeEventListener('transitionend', markResize)
      grid.removeEventListener('transitioncancel', markResize)
    }
  }, [])

  useLayoutEffect(() => {
    if (open) {
      setMounted(true)
      return
    }
    if (!mounted) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setMounted(false)
      return
    }
    // An ancestor may become hidden or a rapid reversal may skip transitionend.
    const fallback = window.setTimeout(() => setMounted(false), 300)
    return () => window.clearTimeout(fallback)
  }, [open, mounted])

  return (
    <div
      ref={gridRef}
      className={cn('sidebar-collapse', open && 'sidebar-collapse-open', className)}
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open}
      {...(open ? {} : { inert: '' })}
      onTransitionEnd={(e) => {
        if (!open && e.target === e.currentTarget && e.propertyName === 'grid-template-rows') setMounted(false)
      }}
    >
      <div className="sidebar-collapse-inner">{present ? children : null}</div>
    </div>
  )
}

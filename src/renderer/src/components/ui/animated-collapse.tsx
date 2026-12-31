import { useLayoutEffect, useState, type ReactNode } from 'react'
import { cn } from '@renderer/lib/utils'

/** Extra time after the CSS grid transition (200ms) before forcibly unmounting closed content. */
const EXIT_FALLBACK_MS = 260

/**
 * Height-animated presence wrapper (grid-template-rows 0fr <-> 1fr + opacity).
 * Children stay mounted until the exit transition finishes so collapsing animates instead of
 * snapping; initial closed state renders nothing and reduced-motion unmounts immediately.
 */
export function AnimatedCollapse({
  open,
  children,
  className,
  innerClassName,
  animateEnter = true,
}: {
  open: boolean
  children: ReactNode
  className?: string
  innerClassName?: string
  /** Set false for wrappers that start open on first mount (header/statusbar/shell output). */
  animateEnter?: boolean
}) {
  const [mounted, setMounted] = useState(open)
  const present = open || mounted

  useLayoutEffect(() => {
    if (open) setMounted(true)
  }, [open])

  useLayoutEffect(() => {
    if (open || !mounted) return
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      setMounted(false)
      return
    }
    const fallback = window.setTimeout(() => setMounted(false), EXIT_FALLBACK_MS)
    return () => window.clearTimeout(fallback)
  }, [open, mounted])

  // Avoid rendering empty wrappers for the hundreds of collapsed rows in a long transcript.
  if (!open && !mounted) return null

  return (
    <div
      className={cn('ui-collapse', animateEnter && 'ui-collapse-enter-motion', className)}
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open}
      {...(open ? {} : { inert: '' })}
      onTransitionEnd={(e) => {
        if (!open && e.target === e.currentTarget && e.propertyName === 'grid-template-rows') {
          setMounted(false)
        }
      }}
    >
      <div className={cn('ui-collapse-inner', innerClassName)}>{present ? children : null}</div>
    </div>
  )
}

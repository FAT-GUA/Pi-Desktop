import type { ReactNode } from 'react'
import { ChevronRight } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'

export function SidebarSectionToggle({ title, open, onToggle, className, children }: {
  title: string
  open: boolean
  onToggle: () => void
  className?: string
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      className={cn('sidebar-section-hit flex h-[22px] min-w-0 items-center gap-1 text-left', className)}
      aria-expanded={open}
      onClick={onToggle}
    >
      <span className="sidebar-section-title truncate">{title}</span>
      <ChevronRight
        className="chevron-expand h-3 w-3 shrink-0 text-foreground-secondary/50"
        data-open={open ? 'true' : 'false'}
        aria-hidden
      />
      {children != null && <span className="ml-auto flex shrink-0 items-center">{children}</span>}
    </button>
  )
}

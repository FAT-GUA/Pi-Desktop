import type { ReactNode } from 'react'
import { cn } from '@renderer/lib/utils'
import type { SessionAttention } from '@renderer/lib/session-attention'
import { SessionAttentionDot } from './session-attention-dot'

/** Shared geometry for pinned and active drawer rows so both line up exactly. */
export const SIDEBAR_DRAWER_LIST_CLASS =
  'max-h-[min(216px,20vh)] min-w-0 space-y-0.5 pb-1.5 pl-3 pr-3 pt-1'
export const SIDEBAR_DRAWER_ROW_CLASS =
  'list-row-in nav-row group relative flex h-[34px] w-full min-w-0 items-center gap-2 rounded-lg pl-2 pr-7 text-[13px]'
export const SIDEBAR_DRAWER_META_CLASS =
  'max-w-[72px] shrink-0 truncate text-[10.5px] text-foreground-secondary/50 group-hover:hidden group-focus-within:hidden'
export const SIDEBAR_DRAWER_ACTION_CLASS =
  'absolute right-1.5 flex h-5 w-5 items-center justify-center rounded text-foreground-secondary/75 opacity-0 pointer-events-none transition-opacity hover:bg-[var(--bg-hover)] hover:text-foreground group-hover:pointer-events-auto group-hover:opacity-80 group-focus-within:pointer-events-auto group-focus-within:opacity-80 focus-visible:pointer-events-auto focus-visible:opacity-100'

export type SidebarDrawerRowAction = {
  label: string
  icon: ReactNode
  onActivate: () => void
}

export function SidebarDrawerRow({
  attention,
  active,
  title,
  titleAttr,
  metaLabel,
  statusText,
  statusFadesOnHover = false,
  action,
  onClick,
  onContextMenu,
  dataAttributes,
}: {
  attention: SessionAttention
  active: boolean
  title: string
  titleAttr: string
  metaLabel?: string
  statusText?: string
  statusFadesOnHover?: boolean
  action?: SidebarDrawerRowAction
  onClick: () => void
  onContextMenu?: (event: React.MouseEvent) => void
  dataAttributes?: Record<string, string>
}) {
  return (
    <div
      {...dataAttributes}
      role="button"
      tabIndex={0}
      title={titleAttr}
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick()}
      onContextMenu={onContextMenu}
      className={cn(
        SIDEBAR_DRAWER_ROW_CLASS,
        active
          ? 'nav-row-active text-foreground'
          : 'text-foreground-secondary/90 hover:bg-[var(--bg-hover)] hover:text-foreground',
      )}
    >
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        {attention !== 'idle' ? (
          <SessionAttentionDot attention={attention} />
        ) : (
          <span className="h-1.5 w-1.5 rounded-full bg-foreground-secondary/35" aria-hidden />
        )}
      </span>
      <span
        className={cn(
          'min-w-0 flex-1 truncate',
          attention === 'done' && 'font-semibold text-foreground',
          active && 'font-medium text-foreground',
        )}
      >
        {title}
      </span>
      {metaLabel ? <span className={SIDEBAR_DRAWER_META_CLASS}>{metaLabel}</span> : null}
      {statusText ? (
        <span
          className={cn(
            'shrink-0 text-[10.5px] tabular-nums text-foreground-secondary/65 transition-opacity',
            statusFadesOnHover && 'group-hover:opacity-0 group-focus-within:opacity-0',
          )}
        >
          {statusText}
        </span>
      ) : null}
      {action ? (
        <button
          type="button"
          title={action.label}
          aria-label={action.label}
          onClick={(event) => {
            event.stopPropagation()
            action.onActivate()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
          }}
          className={SIDEBAR_DRAWER_ACTION_CLASS}
        >
          {action.icon}
        </button>
      ) : null}
    </div>
  )
}

import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from '@renderer/components/icons'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import { anchorViewportBeforeCollapse } from './collapse-scroll-anchor'

const THINKING_BODY_THROTTLE_MS = 120

/** Throttle heavy reasoning text updates while streaming; always sync immediately when idle. */
function useThrottledThinkingText(text: string, active: boolean): string {
  const [shown, setShown] = useState(text)
  const latestRef = useRef(text)
  const lastUpdateRef = useRef(0)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    latestRef.current = text
    if (!active) {
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      return
    }
    const now = performance.now()
    const remaining = THINKING_BODY_THROTTLE_MS - (now - lastUpdateRef.current)
    const update = () => {
      timerRef.current = null
      lastUpdateRef.current = performance.now()
      setShown(latestRef.current)
    }
    if (remaining <= 0) {
      update()
    } else if (timerRef.current == null) {
      timerRef.current = window.setTimeout(update, remaining)
    }
  }, [text, active])

  useEffect(() => () => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current)
  }, [])

  return active ? shown : text
}

const ThinkingBody = memo(function ThinkingBody({
  text,
  nested,
}: {
  text: string
  nested: boolean
}) {
  return (
    <div
      data-independent-scroll
      className="thinking-chain-body max-h-96 overflow-y-auto overscroll-contain border-l border-border/35 pl-2.5 text-[13px] leading-[1.62] whitespace-pre-wrap break-words"
    >
      {text}
    </div>
  )
})

function formatThoughtDuration(ms: number): { seconds: number; labelKey: string } {
  const seconds = Math.max(1, Math.round(ms / 1000))
  return { seconds, labelKey: 'timeline:thoughtForSeconds' }
}

/**
 * Thinking: quiet 12px activity line.
 * Live: shimmer only (no stacked pulse).
 * Done: "Thought for Xs".
 */
export function ThinkingChainBlock({
  text,
  streaming,
  nested = false,
  startedAt,
  duration,
  placeholder = false,
  liveLabel,
  showElapsed = false,
  leadingGlyph,
}: {
  text: string
  streaming?: boolean
  nested?: boolean
  startedAt?: number
  duration?: number
  /** @deprecated The live label no longer rotates; kept so existing callers still type-check. */
  labelSeed?: string
  placeholder?: boolean
  /** Overrides the rotating live label (e.g. reply placeholder stages). */
  liveLabel?: string
  /** Append the running wait time once it passes 2s, so a long wait still reads as progress. */
  showElapsed?: boolean
  /** Replaces the empty 12px leading slot of a placeholder (e.g. the pixel wave). */
  leadingGlyph?: ReactNode
}) {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLDivElement>(null)
  const [userOpen, setUserOpen] = useState(false)
  const open = userOpen && !placeholder
  const startedAtRef = useRef<number | null>(startedAt ?? null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const body = useMemo(() => text.trim(), [text])
  const isLive = !!streaming || placeholder
  const shownBody = useThrottledThinkingText(body, isLive && open)
  const lineCount = useMemo(() => {
    if (!body || !open) return 0
    let count = 1
    for (let i = 0; i < body.length; i++) {
      if (body.charCodeAt(i) === 10) count++
    }
    return count
  }, [body, open])
  // Thinking content stays collapsed; do not stream its preview into the row header.
  const livePreview = ''

  useEffect(() => {
    if (startedAt != null && startedAtRef.current == null) {
      startedAtRef.current = startedAt
    }
    if (isLive && startedAtRef.current == null) {
      startedAtRef.current = Date.now()
    }
  }, [startedAt, isLive])

  useEffect(() => {
    if (!isLive) {
      if (duration != null) {
        setElapsedMs(duration)
      } else {
        setElapsedMs(0)
      }
      return
    }
    const tick = () => {
      const start = startedAtRef.current ?? Date.now()
      setElapsedMs(Math.max(0, Date.now() - start))
    }
    tick()
    const timer = window.setInterval(tick, 500)
    return () => window.clearInterval(timer)
  }, [isLive, duration])

  const label = useMemo(() => {
    if (isLive) {
      // Live thinking always reads "Thinking" and counts up once it passes 2s: a rotating label
      // ("Briefly thinking") read as already finished while the model was still going.
      const base = liveLabel ?? t('timeline:thinkingLive.thinking')
      const counting = placeholder ? showElapsed : true
      return counting && elapsedMs >= 2000
        ? t('timeline:pendingStage.elapsed', { label: base, seconds: Math.floor(elapsedMs / 1000) })
        : base
    }
    if (elapsedMs > 0) {
      const d = formatThoughtDuration(elapsedMs)
      return t(d.labelKey, { seconds: d.seconds })
    }
    return t('timeline:thoughtDone')
  }, [isLive, liveLabel, placeholder, showElapsed, elapsedMs, t])

  if (!placeholder && !body) return null

  const handleCollapse = () => {
    anchorViewportBeforeCollapse(rootRef.current)
    setUserOpen(false)
  }

  return (
    <div ref={rootRef} data-pi-slot="timeline-thinking" className="mb-0">
      <button
        type="button"
        onClick={() => {
          if (placeholder || !body) return
          if (open) handleCollapse()
          else setUserOpen(true)
        }}
        className={cn(
          'timeline-activity-row',
          (placeholder || !body) && 'cursor-default hover:bg-transparent',
        )}
      >
        {placeholder && leadingGlyph ? (
          leadingGlyph
        ) : placeholder || !body ? (
          <span className="w-3 shrink-0" aria-hidden />
        ) : (
          <ChevronRight
            className={cn(
              'chevron-expand h-3 w-3 timeline-text-placeholder',
              open && 'rotate-90',
            )}
          />
        )}
        <span
          className={cn(
            'timeline-activity-label shrink-0',
            // With a preview the label hugs its text so the preview follows it instead of the far edge.
            !open && livePreview && 'timeline-activity-label--hug',
            isLive ? 'thinking-shimmer-ltr' : 'thinking-chain-label',
          )}
        >
          {label}
        </span>
        {!open && livePreview ? (
          <span className="min-w-0 flex-1 truncate pl-1.5 text-[12px] timeline-text-quiet">
            {livePreview}
          </span>
        ) : null}
      </button>
      {!placeholder && body && open ? (
        <div className={cn(nested ? 'ml-3' : 'ml-3.5')}>
          <ThinkingBody text={shownBody} nested={nested} />
          {lineCount >= 8 && (
            <button
              type="button"
              onClick={handleCollapse}
              className="mt-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-foreground-secondary/70 transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
            >
              <ChevronDown className="h-3 w-3 rotate-180" />
              <span>{t('timeline:collapse')}</span>
            </button>
          )}
        </div>
      ) : null}
    </div>
  )
}

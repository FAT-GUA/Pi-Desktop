import { memo } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { formatModelChip, formatThinkingChip } from '@renderer/lib/format-run-display'

/** Bottom-right of the composer: one chip showing model and thinking level, opening a single menu. */
function ComposerModelStripImpl({
  model,
  thinkingLevel,
  open,
  onClick,
}: {
  model?: string
  thinkingLevel?: string
  open?: boolean
  onClick: () => void
}) {
  const { t } = useTranslation()
  const modelLabel = formatModelChip(model)
  const thinkLabel = formatThinkingChip(thinkingLevel)

  return (
    <div data-pi-slot="composer-model-strip" className="flex min-w-0 items-center overflow-hidden">
      <button
        type="button"
        data-pi-slot="composer-model-chip"
        data-composer-model-chip=""
        onClick={onClick}
        aria-haspopup="dialog"
        aria-expanded={!!open}
        aria-label={`${modelLabel === t('composer:selectModel') ? t('composer:selectModelHint') : t('composer:modelLabel', { name: model ?? modelLabel })} · ${t('composer:thinkingChip', { level: thinkLabel })}`}
        className={cn(
          'composer-chip flex h-7 min-w-0 max-w-[min(260px,44vw)] items-center gap-1 rounded-md px-1.5 text-[11.5px] tabular-nums',
          'text-foreground-secondary/80 hover:bg-[var(--bg-hover)] hover:text-foreground transition-colors duration-150',
          'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/45',
          open && 'bg-[var(--bg-active)] text-foreground',
        )}
      >
        <span className="truncate">{modelLabel}</span>
        <span className="shrink-0 opacity-40">·</span>
        <span data-pi-slot="composer-thinking-chip" data-composer-thinking-chip="" className="shrink-0">
          {thinkLabel}
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-50" />
      </button>
    </div>
  )
}

export const ComposerModelStrip = memo(ComposerModelStripImpl)

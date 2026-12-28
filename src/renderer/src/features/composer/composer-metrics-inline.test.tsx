import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_UI_CUSTOMIZATION } from '@shared/ui-customization'
import { formatTokens } from '@renderer/lib/format-tokens'
import { useUIStore } from '@renderer/stores/ui-store'
import { ComposerMetricsInline } from './composer-metrics-inline'
import type { useComposerMetrics } from './use-composer-metrics'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}))

type Metrics = ReturnType<typeof useComposerMetrics>

function makeMetrics(overrides: Partial<Metrics> = {}): Metrics {
  return {
    contextPreview: null,
    estContextTokens: 4000,
    contextWindow: 100000,
    ctxPct: 4,
    cacheHitPct: null,
    cacheRead: 0,
    cacheWrite: 0,
    tps: 42.4,
    formatTokens,
    ...overrides,
  }
}

function setUiCustomization(overrides: Partial<typeof DEFAULT_UI_CUSTOMIZATION>) {
  useUIStore.setState({
    uiCustomization: { ...DEFAULT_UI_CUSTOMIZATION, ...overrides },
  })
}

beforeEach(() => {
  setUiCustomization({})
})

afterEach(() => {
  cleanup()
})

describe('ComposerMetricsInline split parts', () => {
  it('renders only tokens/s for part="tps"', () => {
    render(<ComposerMetricsInline metrics={makeMetrics()} isRunning part="tps" />)

    expect(screen.getByText('42 tps')).toBeInTheDocument()
    expect(document.querySelector('[data-pi-slot="composer-tps"]')).toBeInTheDocument()
    expect(document.querySelector('[data-pi-slot="composer-metrics"]')).toHaveClass(
      'composer-metrics-inline',
      'flex',
      'shrink-0',
      'items-center',
      'gap-1.5',
    )
    expect(document.querySelector('[data-pi-slot="composer-context-ring"]')).not.toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('hides tokens/s when not running, disabled, or zero rate', () => {
    const { rerender } = render(
      <ComposerMetricsInline metrics={makeMetrics()} isRunning={false} part="tps" />,
    )
    expect(document.querySelector('[data-pi-slot="composer-tps"]')).not.toBeInTheDocument()

    rerender(<ComposerMetricsInline metrics={makeMetrics({ tps: null })} isRunning part="tps" />)
    expect(document.querySelector('[data-pi-slot="composer-tps"]')).not.toBeInTheDocument()

    setUiCustomization({ composerShowTps: false })
    rerender(<ComposerMetricsInline metrics={makeMetrics()} isRunning part="tps" />)
    expect(document.querySelector('[data-pi-slot="composer-tps"]')).not.toBeInTheDocument()
  })

  it('renders only the context indicator for part="context"', () => {
    render(<ComposerMetricsInline metrics={makeMetrics()} isRunning part="context" />)

    expect(screen.getByRole('img')).toBeInTheDocument()
    expect(document.querySelector('[data-pi-slot="composer-context-ring"]')).toBeInTheDocument()
    expect(document.querySelector('[data-pi-slot="composer-metrics"]')).toHaveClass(
      'composer-metrics-inline',
      'flex',
      'shrink-0',
      'items-center',
      'gap-1.5',
    )
    expect(document.querySelector('[data-pi-slot="composer-tps"]')).not.toBeInTheDocument()
    expect(screen.getByRole('img').getAttribute('title')).toContain('composer:contextRing')
  })

  it('hides the context indicator for hidden metrics mode or missing context data', () => {
    const { rerender } = render(
      <ComposerMetricsInline metrics={makeMetrics()} isRunning part="context" />,
    )
    setUiCustomization({ composerMetricsMode: 'hidden' })
    rerender(<ComposerMetricsInline metrics={makeMetrics()} isRunning part="context" />)
    expect(document.querySelector('[data-pi-slot="composer-metrics"]')).not.toBeInTheDocument()

    setUiCustomization({ composerMetricsMode: 'ring' })
    rerender(
      <ComposerMetricsInline
        metrics={makeMetrics({ estContextTokens: null, contextWindow: null, ctxPct: null })}
        isRunning
        part="context"
      />,
    )
    expect(document.querySelector('[data-pi-slot="composer-metrics"]')).not.toBeInTheDocument()
  })

  it('keeps the default "all" part rendering tokens/s before the context indicator', () => {
    render(<ComposerMetricsInline metrics={makeMetrics()} isRunning />)

    const tps = document.querySelector('[data-pi-slot="composer-tps"]')
    const ring = document.querySelector('[data-pi-slot="composer-context-ring"]')
    const wrapper = document.querySelector('[data-pi-slot="composer-metrics"]')
    expect(wrapper).toHaveClass('composer-metrics-inline')
    expect(tps).toBeInTheDocument()
    expect(ring).toBeInTheDocument()
    expect(tps!.compareDocumentPosition(ring!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

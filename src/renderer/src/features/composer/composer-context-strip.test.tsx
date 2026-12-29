import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_UI_CUSTOMIZATION } from '@shared/ui-customization'
import { formatTokens } from '@renderer/lib/format-tokens'
import { useUIStore } from '@renderer/stores/ui-store'
import { ComposerMetricsInline } from './composer-metrics-inline'
import { ComposerContextStrip } from './composer-context-strip'
import type { useComposerMetrics } from './use-composer-metrics'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}))

vi.mock('./composer-project-picker', () => ({
  ComposerProjectPicker: () => (
    <div data-pi-slot="composer-project-picker" data-testid="project-picker">
      project picker
    </div>
  ),
}))

vi.mock('@renderer/features/git/branch-status', () => ({
  BranchStatusTrigger: () => (
    <div data-pi-slot="composer-branch-btn" data-testid="branch-trigger">
      branch
    </div>
  ),
}))

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: {
    invoke: vi.fn(async (channel: string) => {
      if (channel === 'git.branchStatus') return { isRepo: true, branch: 'main' }
      if (channel === 'desktop.gitWorktrees') return { ok: true, trees: [] }
      if (channel === 'github.branchPr') return { ok: false }
      return {}
    }),
  },
  onGitWorkspaceChanged: () => () => {},
}))

function setUiCustomization(overrides: Partial<typeof DEFAULT_UI_CUSTOMIZATION>) {
  useUIStore.setState({
    uiCustomization: { ...DEFAULT_UI_CUSTOMIZATION, ...overrides },
  })
}

function stripContainer() {
  return document.querySelector('[data-pi-slot="composer-context-strip"]') as HTMLElement
}

beforeEach(() => {
  useUIStore.setState({
    currentWorkspace: '/workspace',
    ephemeralSandboxDraft: false,
    historySessionFile: '/sessions/a.jsonl',
    currentSessionId: 'session-a',
    timelineItems: [],
  })
  setUiCustomization({
    composerContextPosition: 'below',
    composerContextSwapped: false,
    composerWorktreeMode: 'full',
    composerBranchMode: 'branch-only',
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function makeMetrics(): ReturnType<typeof useComposerMetrics> {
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
  }
}

function renderBelow(swapped = false, overrides: Partial<typeof DEFAULT_UI_CUSTOMIZATION> = {}) {
  setUiCustomization({ composerContextSwapped: swapped, ...overrides })
  const metrics = makeMetrics()
  render(
    <ComposerContextStrip
      placement="below"
      extraLeft={<ComposerMetricsInline metrics={metrics} isRunning part="tps" />}
      extraCenter={<ComposerMetricsInline metrics={metrics} isRunning part="context" />}
      extraRight={<span data-testid="model-slot" data-pi-slot="composer-model-strip">model strip</span>}
    />,
  )
}

describe('ComposerContextStrip below right-aligned group layout', () => {
  it('keeps tokens/s, context and model adjacent on the right while project controls stay left', async () => {
    renderBelow()

    const strip = stripContainer()
    expect(strip).toHaveClass('flex', 'min-w-0', 'w-full', 'items-center', 'justify-between', 'gap-2')
    expect(strip).not.toHaveClass('composer-context-strip-grid')
    const [left, right] = Array.from(strip.children) as HTMLElement[]
    expect(strip.children).toHaveLength(2)

    expect(left).toHaveClass(
      'composer-context-strip-left',
      'flex',
      'min-w-0',
      'max-w-full',
      'items-center',
      'gap-1.5',
      'overflow-visible',
    )
    expect(left).not.toHaveClass('overflow-hidden')
    expect(right).toHaveClass(
      'composer-context-strip-right',
      'flex',
      'min-w-0',
      'max-w-full',
      'items-center',
      'justify-end',
      'gap-1.5',
      'overflow-visible',
    )
    expect(right).not.toHaveClass('overflow-hidden')

    const tps = document.querySelector('[data-pi-slot="composer-tps"]') as HTMLElement
    const ring = document.querySelector('[data-pi-slot="composer-context-ring"]') as HTMLElement
    const model = screen.getByTestId('model-slot')
    const picker = screen.getByTestId('project-picker')
    expect(left).toContainElement(picker)
    expect(left).not.toContainElement(tps)
    expect(right).toContainElement(tps)
    expect(right).toContainElement(ring)
    expect(right).toContainElement(model)
    expect(tps.compareDocumentPosition(ring) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(ring.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const branch = await screen.findByTestId('branch-trigger')
    expect(right).toContainElement(branch)
    expect(branch.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await waitFor(() => {
      expect(document.querySelector('[data-pi-slot="composer-worktree-btn"]')).toBeInTheDocument()
    })
    const worktree = document.querySelector('[data-pi-slot="composer-worktree-btn"]') as HTMLElement
    expect(left).toContainElement(worktree)
    expect(picker.compareDocumentPosition(worktree) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps below-layout ancestors of the project picker free of overflow clipping', () => {
    renderBelow(false)

    const picker = screen.getByTestId('project-picker')
    const strip = stripContainer()
    for (let el = picker.parentElement; el && el !== strip.parentElement; el = el.parentElement) {
      expect(el).not.toHaveClass('overflow-hidden')
    }
    expect(strip).not.toHaveClass('overflow-hidden')
  })

  it('swaps left and right groups while keeping tokens/s, context and model adjacent', async () => {
    renderBelow(true)

    const [metricsGroup, projectGroup] = Array.from(stripContainer().children) as HTMLElement[]
    expect(metricsGroup).toHaveClass('composer-context-strip-right', 'justify-end', 'gap-1.5')
    expect(projectGroup).toHaveClass('composer-context-strip-left', 'gap-1.5')

    const branch = await screen.findByTestId('branch-trigger')
    const tps = document.querySelector('[data-pi-slot="composer-tps"]') as HTMLElement
    const ring = document.querySelector('[data-pi-slot="composer-context-ring"]') as HTMLElement
    const model = screen.getByTestId('model-slot')
    expect(metricsGroup).toContainElement(branch)
    expect(metricsGroup).toContainElement(tps)
    expect(metricsGroup).toContainElement(ring)
    expect(metricsGroup).toContainElement(model)
    expect(projectGroup).toContainElement(screen.getByTestId('project-picker'))
    expect(tps.compareDocumentPosition(ring) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(ring.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps tray styling on the below layout and placement="above" on the legacy two-sided flex layout', async () => {
    renderBelow(false, { composerContextStyle: 'tray' })
    expect(stripContainer()).toHaveClass('rounded-lg', 'border', 'border-border/60', 'px-2.5', 'py-1')
    cleanup()

    setUiCustomization({ composerContextPosition: 'above' })
    render(
      <ComposerContextStrip
        placement="above"
        extraLeft={<span data-testid="tps-slot">42 tps</span>}
        extraCenter={<span data-testid="context-slot">context ring</span>}
        extraRight={<span data-testid="model-slot">model strip</span>}
      />,
    )

    const strip = stripContainer()
    expect(strip).not.toHaveClass('composer-context-strip-grid')
    expect(strip).toHaveClass('justify-between', 'mb-1.5')
    expect(strip).toContainElement(screen.getByTestId('project-picker'))
    expect(strip).toContainElement(screen.getByTestId('model-slot'))
    expect(screen.queryByTestId('context-slot')).not.toBeInTheDocument()
    await screen.findByTestId('branch-trigger')
  })
})

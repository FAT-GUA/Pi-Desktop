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

function renderBelow(swapped = false) {
  setUiCustomization({ composerContextSwapped: swapped })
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

describe('ComposerContextStrip below three-column layout', () => {
  it('places tokens/s and project controls in the left zone, context center, model right', async () => {
    renderBelow()

    const strip = stripContainer()
    expect(strip).toHaveClass('composer-context-strip-grid')
    const [left, center, right] = Array.from(strip.children) as HTMLElement[]

    expect(left).toHaveClass('composer-context-strip-left', 'justify-self-start', 'min-w-0', 'overflow-hidden')
    expect(center).toHaveClass('composer-context-strip-center', 'justify-self-center', 'min-w-0')
    expect(right).toHaveClass('composer-context-strip-right', 'justify-self-end', 'min-w-0', 'overflow-hidden')

    const tps = document.querySelector('[data-pi-slot="composer-tps"]') as HTMLElement
    const picker = screen.getByTestId('project-picker')
    expect(left.contains(tps)).toBe(true)
    expect(left.contains(picker)).toBe(true)
    expect(tps.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    expect(center.contains(document.querySelector('[data-pi-slot="composer-context-ring"]'))).toBe(true)
    expect(right.contains(screen.getByTestId('model-slot'))).toBe(true)

    const branch = await screen.findByTestId('branch-trigger')
    expect(right.contains(branch)).toBe(true)
    expect(branch.compareDocumentPosition(screen.getByTestId('model-slot')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await waitFor(() => {
      expect(document.querySelector('[data-pi-slot="composer-worktree-btn"]')).toBeInTheDocument()
    })
    const worktree = document.querySelector('[data-pi-slot="composer-worktree-btn"]') as HTMLElement
    expect(left.contains(worktree)).toBe(true)
    expect(picker.compareDocumentPosition(worktree) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('swaps left and right content while keeping the context ring centered', async () => {
    renderBelow(true)

    const [left, center, right] = Array.from(stripContainer().children) as HTMLElement[]
    const branch = await screen.findByTestId('branch-trigger')
    expect(left).toContainElement(branch)
    expect(left).toContainElement(screen.getByTestId('model-slot'))
    expect(center).toContainElement(document.querySelector('[data-pi-slot="composer-context-ring"]'))
    expect(right).toContainElement(document.querySelector('[data-pi-slot="composer-tps"]'))
    expect(right).toContainElement(screen.getByTestId('project-picker'))
  })

  it('keeps placement="above" on the legacy two-sided flex layout', async () => {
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
    expect(strip).toHaveClass('justify-between')
    expect(strip).toContainElement(screen.getByTestId('project-picker'))
    expect(strip).toContainElement(screen.getByTestId('model-slot'))
    expect(screen.queryByTestId('context-slot')).not.toBeInTheDocument()
    await screen.findByTestId('branch-trigger')
  })
})

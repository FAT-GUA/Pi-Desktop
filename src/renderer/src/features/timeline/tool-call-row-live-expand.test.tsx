import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import type { ToolTimelineItem } from '@renderer/stores/ui-store-types'
import { ToolCallRow } from './tool-call-row'

const liveTool = {
  id: 't-live',
  type: 'tool-call',
  toolName: 'read',
  toolArgs: { path: '/repo/src/a.ts' },
  toolOutput: 'export const a = 1',
  toolPhase: 'end',
  runId: 'run-1',
  toolCallId: 'call-live',
  timestamp: 1,
} as unknown as ToolTimelineItem

beforeEach(() => {
  useUIStore.setState({
    historySessionFile: '/workspace/session.jsonl',
    runState: { status: 'running', activeRunId: 'run-1', toolCount: 1, errorCount: 0 } as never,
    toolExpandBySession: {},
  })
})

afterEach(() => cleanup())

describe('ToolCallRow live auto-expand', () => {
  it('keeps a budget-expanded row open mid-run when it drops out of the budget, then collapses on settle', () => {
    const view = render(<ToolCallRow item={liveTool} autoExpandedInBudget />)
    const button = screen.getByRole('button', { name: /Read \/repo\/src\/a\.ts/i })
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('export const a = 1')).toBeTruthy()

    // Newer tools push this row out of the auto-expand budget while the run is live.
    view.rerender(<ToolCallRow item={liveTool} autoExpandedInBudget={false} />)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('export const a = 1')).toBeTruthy()

    // Settlement releases the deferred collapse.
    useUIStore.setState({
      runState: { status: 'idle', toolCount: 1, errorCount: 0 } as never,
    })
    view.rerender(<ToolCallRow item={liveTool} autoExpandedInBudget={false} />)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('export const a = 1')).toBeNull()
  })

  it('still lets the user collapse a live auto-expanded row manually', () => {
    render(<ToolCallRow item={liveTool} autoExpandedInBudget />)
    const button = screen.getByRole('button', { name: /Read \/repo\/src\/a\.ts/i })
    expect(button).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('export const a = 1')).toBeNull()

    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
  })
})

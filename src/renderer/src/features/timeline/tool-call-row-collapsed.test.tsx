import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

describe('ToolCallRow default-collapsed output', () => {
  it('starts collapsed to one summary line even for the active live run', () => {
    render(<ToolCallRow item={liveTool} />)
    const button = screen.getByRole('button', { name: /Read \/repo\/src\/a\.ts/i })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('export const a = 1')).toBeNull()
    expect(document.querySelector('.tool-call-body')).toBeNull()
  })

  it('ignores previously persisted expansion so untouched rows stay collapsed', () => {
    useUIStore.setState({ toolExpandBySession: { '/workspace/session.jsonl': { 'call-live': true } } })
    render(<ToolCallRow item={liveTool} />)
    const button = screen.getByRole('button', { name: /Read \/repo\/src\/a\.ts/i })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('export const a = 1')).toBeNull()
  })

  it('auto-collapses a command expanded while running once the tool ends', async () => {
    const running = { ...liveTool, toolPhase: 'start' } as unknown as ToolTimelineItem
    const { rerender } = render(<ToolCallRow item={running} />)
    const button = screen.getByRole('button')
    fireEvent.click(button)
    expect(screen.getByText('export const a = 1')).toBeTruthy()

    rerender(<ToolCallRow item={liveTool} />)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(screen.queryByText('export const a = 1')).toBeNull())
  })

  it('still lets the user expand and collapse the row manually', async () => {
    render(<ToolCallRow item={liveTool} />)
    const button = screen.getByRole('button', { name: /Read \/repo\/src\/a\.ts/i })
    expect(button).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('export const a = 1')).toBeTruthy()

    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(screen.queryByText('export const a = 1')).toBeNull())
  })
})

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, beforeEach } from 'vitest'
import '@renderer/lib/i18n'
import { useUIStore } from '@renderer/stores/ui-store'
import type { TimelineDisplayItem } from './timeline-display-items'
import { TurnActivityBlock } from './turn-activity-block'

const blocks = [
  {
    kind: 'tool-group',
    groupId: 'tg-1',
    tools: [{ id: 't-1', type: 'tool-call', toolName: 'edit', runId: 'run-1', timestamp: 1 }],
    children: [],
  },
] as unknown as TimelineDisplayItem[]

beforeEach(() => {
  useUIStore.setState({
    currentWorkspace: '/tmp/proj',
    fileChanges: [
      { path: '/tmp/proj/src/a.ts', source: 'tool', changeType: 'modified', runId: 'run-1' },
      { path: '/tmp/proj/src/b.ts', source: 'tool', changeType: 'modified', runId: 'run-1' },
    ],
  })
})

describe('TurnActivityBlock default-collapsed summary', () => {
  it('shows one summary line and reveals the file list only after click', async () => {
    render(<TurnActivityBlock blocks={blocks} />)
    const toggle = screen.getByRole('button', { name: /Files Changed|filesChangedTitle|2/i })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('a.ts')).toBeNull()
    expect(screen.queryByText('b.ts')).toBeNull()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('a.ts')).toBeTruthy()
    expect(screen.getByText('b.ts')).toBeTruthy()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(screen.queryByText('a.ts')).toBeNull())
  })
})

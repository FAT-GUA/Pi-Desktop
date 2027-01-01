import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { collectTurnOutputFiles, TurnOutputFilesBlock } from './output-files-panel'

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn().mockResolvedValue({ ok: true, exists: true, path: '/ws/out/report.md' }) },
}))

const baseItem = (overrides: Record<string, unknown>) => ({
  id: 'tool-1',
  type: 'tool-call',
  toolCallId: 'c1',
  toolName: 'present',
  toolPhase: 'end',
  toolArgs: { files: [{ path: 'out/report.md' }] },
  toolDetails: { files: [{ path: 'out/report.md' }] },
  toolOutput: '',
  ...overrides,
})

describe('collectTurnOutputFiles', () => {
  it('collects only files explicitly delivered by present tool calls in that turn', () => {
    const blocks = [
      { kind: 'single', item: baseItem({}) },
      // Intermediate scripts, downloaded images, writes and reads are not deliverables.
      { kind: 'single', item: baseItem({ id: 'py-1', toolName: 'write', toolArgs: { path: 'make_report.py' }, toolDetails: { path: 'make_report.py' } }) },
      { kind: 'single', item: baseItem({ id: 'img-1', toolName: 'image_gen', toolArgs: {}, toolDetails: { path: '/tmp/downloaded.png' } }) },
      { kind: 'single', item: baseItem({ id: 'read-1', toolName: 'read', toolDetails: { path: 'out/input.ts' } }) },
      { kind: 'single', item: baseItem({ id: 'err-1', toolName: 'present', isError: true, toolDetails: { files: [{ path: 'out/error.docx' }] } }) },
      { kind: 'single', item: baseItem({ id: 'present-2', toolName: 'present', toolArgs: {}, toolDetails: { files: [{ path: '/tmp/final.pdf' }, { path: 'out/report.md' }] } }) },
    ] as never
    const files = collectTurnOutputFiles(blocks)
    expect(files.map((file) => file.path)).toEqual(['out/report.md', '/tmp/final.pdf'])
  })

  it('returns nothing for a turn without an explicit present call', () => {
    const blocks = [
      { kind: 'single', item: baseItem({ id: 'write-1', toolName: 'write', toolArgs: { path: 'out/report.md' }, toolDetails: { path: 'out/report.md' } }) },
      { kind: 'single', item: baseItem({ id: 'bash-1', toolName: 'bash', toolArgs: { command: 'python make.py' }, toolOutput: 'out/report.md' }) },
    ] as never
    expect(collectTurnOutputFiles(blocks)).toEqual([])
  })
})

describe('TurnOutputFilesBlock', () => {
  beforeEach(() => {
    vi.mocked(ipcClient.invoke).mockReset().mockResolvedValue({ ok: true, exists: true, path: '/ws/out/report.md' })
    useUIStore.setState({ currentWorkspace: '/ws' })
  })
  afterEach(() => cleanup())

  it('lists produced files per turn with open/reveal/copy actions', () => {
    const blocks = [{ kind: 'single', item: baseItem({}) }] as never
    render(<TurnOutputFilesBlock blocks={blocks} />)
    expect(screen.getByText(/Output files|输出文件/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'report.md' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Open|打开/i }))
    expect(ipcClient.invoke).toHaveBeenCalled()
  })

  it('renders nothing when a turn has no output files', () => {
    const blocks = [{ kind: 'single', item: baseItem({ toolName: 'read', toolDetails: { path: 'out/input.ts' } }) }] as never
    const { container } = render(<TurnOutputFilesBlock blocks={blocks} />)
    expect(container.textContent).toBe('')
  })
})

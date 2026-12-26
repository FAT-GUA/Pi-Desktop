import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useDoubleEscapeTree } from './use-double-escape-tree'

vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: vi.fn().mockResolvedValue({ settings: {} }) } }))
afterEach(() => vi.restoreAllMocks())

describe('Double Escape routing', () => {
  it('should_not_open_the_tree_when_Escape_is_used_inside_a_dialog', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const { result } = renderHook(() => useDoubleEscapeTree(true))
    render(<div role="dialog"><button>Close panel</button></div>)
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Escape' })
    clock.mockReturnValue(1100)
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Escape' })
    expect(result.current.treeOpen).toBe(false)
  })

  it('does not count the Escape that closes an open menu', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const { result } = renderHook(() => useDoubleEscapeTree(true))
    render(<button aria-haspopup="menu" aria-expanded="true">More</button>)
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Escape' })
    clock.mockReturnValue(1100)
    fireEvent.keyDown(screen.getByRole('button'), { key: 'Escape' })
    expect(result.current.treeOpen).toBe(false)
  })

  it('does not open the session tree while leaving canvas layers or a cleanup confirmation', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const { result } = renderHook(() => useDoubleEscapeTree(true))
    render(<>
      <section data-pi-slot="ai-canvas-panel"><button>Canvas</button></section>
      <div role="alertdialog"><button>Cancel cleanup</button></div>
    </>)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    clock.mockReturnValue(1100)
    fireEvent.keyDown(screen.getByText('Cancel cleanup'), { key: 'Escape' })
    clock.mockReturnValue(1200)
    fireEvent.keyDown(screen.getByText('Canvas'), { key: 'Escape' })
    clock.mockReturnValue(1300)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(result.current.treeOpen).toBe(false)
  })

  it.each(['tree', 'fork'] as const)('leaves consecutive sidebar search Escapes to their headers, not %s', async (action) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    vi.mocked(ipcClient.invoke).mockResolvedValueOnce({ settings: { doubleEscapeAction: action } })
    const { result } = renderHook(() => useDoubleEscapeTree(true))
    await Promise.resolve()
    render(<>
      <div data-sidebar-search-open="true"><input type="search" /></div>
      <div data-sidebar-search-open="true"><button aria-pressed="true">Close search</button></div>
    </>)

    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' })
    clock.mockReturnValue(1100)
    const unhandled = fireEvent.keyDown(screen.getByRole('button'), { key: 'Escape' })
    expect(result.current).toMatchObject({ treeOpen: false, forkOpen: false })
    expect(unhandled).toBe(true)

    clock.mockReturnValue(1200)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(result.current).toMatchObject({ treeOpen: false, forkOpen: false })
    clock.mockReturnValue(1300)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(result.current).toMatchObject({ treeOpen: action === 'tree', forkOpen: action === 'fork' })
  })

  it.each(['searchbox', 'button'])('resets a pending chat Escape on the open search header %s', (role) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const { result } = renderHook(() => useDoubleEscapeTree(true))
    render(<div data-sidebar-search-open="true"><input type="search" /><button>New chat</button></div>)

    fireEvent.keyDown(document.body, { key: 'Escape' })
    clock.mockReturnValue(1100)
    fireEvent.keyDown(screen.getByRole(role), { key: 'Escape' })
    expect(result.current.treeOpen).toBe(false)
    clock.mockReturnValue(1200)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(result.current.treeOpen).toBe(false)
  })

  it('keeps double Escape available outside dialogs', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const { result } = renderHook(() => useDoubleEscapeTree(true))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    clock.mockReturnValue(1100)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(result.current.treeOpen).toBe(true)
  })
})

import { act, fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SidebarAnimatedCollapse } from './sidebar-animated-collapse'

function transition(element: Element, type: 'transitionrun' | 'transitionend' | 'transitioncancel', propertyName = 'grid-template-rows') {
  const event = new Event(type, { bubbles: true })
  fireEvent(element, Object.assign(event, { propertyName }))
}

function finish(element: Element, propertyName = 'grid-template-rows') {
  transition(element, 'transitionend', propertyName)
}

function tree(open: boolean) {
  return (
    <SidebarAnimatedCollapse open={open}>
      <SidebarAnimatedCollapse open>
        <button>Session</button>
      </SidebarAnimatedCollapse>
    </SidebarAnimatedCollapse>
  )
}

describe('SidebarAnimatedCollapse', () => {
  it('opens on demand and excludes closing rows until its own layout transition ends', () => {
    const { container, rerender, queryByText } = render(tree(false))
    const outer = container.firstElementChild!
    expect(queryByText('Session')).toBeNull()
    rerender(tree(true))
    expect(outer).not.toHaveAttribute('inert')
    const inner = outer.querySelector('.sidebar-collapse')!
    rerender(tree(false))
    expect(outer).toHaveAttribute('inert')
    expect(outer).toHaveAttribute('aria-hidden', 'true')
    finish(inner)
    finish(outer, 'opacity')
    expect(queryByText('Session')).toBeInTheDocument()
    finish(outer)
    expect(queryByText('Session')).toBeNull()
  })

  it('marks only its own active grid resize and clears it on cancellation or completion', () => {
    const { container, rerender } = render(tree(true))
    const grid = container.firstElementChild!
    const nested = grid.querySelector('.sidebar-collapse')!
    transition(nested, 'transitionrun')
    transition(grid, 'transitionrun', 'opacity')
    expect(grid).not.toHaveAttribute('data-resizing')

    rerender(tree(false))
    transition(grid, 'transitionrun')
    finish(nested)
    finish(grid, 'opacity')
    expect(grid).toHaveAttribute('data-resizing')
    rerender(tree(true))
    transition(grid, 'transitioncancel')
    expect(grid).not.toHaveAttribute('data-resizing')
    transition(grid, 'transitionrun')
    expect(grid).toHaveAttribute('data-resizing')
    finish(grid)
    expect(grid).not.toHaveAttribute('data-resizing')
  })

  it('preserves row identity through reversals and still unloads without transition events', () => {
    vi.useFakeTimers()
    try {
      const { container, rerender, getByText, queryByText } = render(tree(true))
      const button = getByText('Session')
      for (let i = 0; i < 6; i++) {
        rerender(tree(false))
        act(() => vi.advanceTimersByTime(40))
        rerender(tree(true))
      }
      finish(container.firstElementChild!)
      act(() => vi.advanceTimersByTime(500))
      expect(getByText('Session')).toBe(button)
      expect(container.firstElementChild).not.toHaveAttribute('inert')
      rerender(tree(false))
      act(() => vi.advanceTimersByTime(500))
      expect(queryByText('Session')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

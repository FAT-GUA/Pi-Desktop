import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnimatedCollapse } from './animated-collapse'

describe('AnimatedCollapse', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders nothing for a closed wrapper in long transcripts', () => {
    const { container } = render(
      <AnimatedCollapse open={false}>
        <div>closed body</div>
      </AnimatedCollapse>,
    )
    expect(container.textContent).toBe('')
  })

  it('keeps content during the exit transition and unmounts it afterwards', () => {
    vi.useFakeTimers()
    const { container, rerender } = render(
      <AnimatedCollapse open>
        <div>body</div>
      </AnimatedCollapse>,
    )
    expect(container.textContent).toBe('body')

    rerender(
      <AnimatedCollapse open={false}>
        <div>body</div>
      </AnimatedCollapse>,
    )
    expect(container.textContent).toBe('body')

    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(container.textContent).toBe('')
  })
})

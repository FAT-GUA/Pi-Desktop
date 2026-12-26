import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TimelineBottomAnchorButton } from './timeline-bottom-anchor-button'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function frame() {
  act(() => { vi.advanceTimersByTime(16) })
}

it('coalesces scroll bursts without rebinding as the stream grows', () => {
  const pane = document.createElement('div')
  const scrollRef = { current: pane }
  const followLiveRef = { current: false }
  const contentRef = { current: document.createElement('div') }
  const read = vi.fn(() => 1000)
  Object.defineProperty(pane, 'scrollHeight', { get: read })
  const listen = vi.spyOn(window, 'addEventListener')
  const native = vi.spyOn(pane, 'addEventListener')
  const button = () => (
    <TimelineBottomAnchorButton scrollRef={scrollRef} followLiveRef={followLiveRef} contentRef={contentRef} />
  )
  const view = render(button())
  frame()
  frame()
  read.mockClear()
  for (let i = 1; i <= 30; i++) {
    contentRef.current.textContent = 'x'.repeat(i * 64)
    view.rerender(button())
    act(() => {
      for (let j = 0; j < 4; j++) pane.dispatchEvent(new Event('scroll'))
      window.dispatchEvent(new Event('timeline-scroll'))
    })
    frame()
  }
  expect(read).toHaveBeenCalledTimes(30)
  expect(native).not.toHaveBeenCalled()
  expect(listen.mock.calls.filter(([type]) => type === 'timeline-scroll')).toHaveLength(1)
})

it('tracks detached content growth, programmatic jumps and cancels work on switch', () => {
  let resize!: () => void
  const disconnect = vi.fn()
  const observe = vi.fn()
  vi.spyOn(window, 'ResizeObserver').mockImplementation(class {
    constructor(callback: ResizeObserverCallback) { resize = () => callback([], this) }
    observe = observe
    unobserve = vi.fn()
    disconnect = disconnect
  })
  const pane = document.createElement('div')
  const read = vi.fn(() => 1000)
  Object.defineProperty(pane, 'scrollHeight', { get: read })
  pane.scrollTop = 860
  const scrollRef = { current: pane }
  const contentRef = { current: document.createElement('div') }
  const followLiveRef = { current: false }
  const props = { scrollRef, contentRef, followLiveRef }
  const view = render(<TimelineBottomAnchorButton key="a" {...props} />)
  expect(observe).toHaveBeenCalledWith(contentRef.current)
  resize()
  frame()
  expect(view.queryByRole('button')).toBeNull()
  read.mockReturnValue(1001)
  resize()
  resize()
  frame()
  expect(view.getByRole('button')).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(2)
  pane.scrollTop = 1001
  window.dispatchEvent(new Event('timeline-scroll'))
  frame()
  expect(view.queryByRole('button')).toBeNull()
  pane.scrollTop = 0
  window.dispatchEvent(new Event('timeline-scroll'))
  frame()
  fireEvent.click(view.getByRole('button'))
  expect(followLiveRef.current).toBe(true)
  expect(view.queryByRole('button')).toBeNull()
  resize()
  frame()
  expect(view.queryByRole('button')).toBeNull()
  pane.scrollTop = 1001
  frame()
  expect(view.queryByRole('button')).toBeNull()
  resize()
  read.mockClear()
  contentRef.current = document.createElement('div')
  view.rerender(<TimelineBottomAnchorButton key="b" {...props} />)
  expect(disconnect).toHaveBeenCalledOnce()
  expect(observe).toHaveBeenLastCalledWith(contentRef.current)
  frame()
  expect(read).not.toHaveBeenCalled()
  resize()
  view.unmount()
  window.dispatchEvent(new Event('timeline-scroll'))
  frame()
  expect(read).not.toHaveBeenCalled()
})

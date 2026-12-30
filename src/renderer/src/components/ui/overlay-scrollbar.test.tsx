// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OverlayScrollHost } from './overlay-scrollbar'

function defineScrollMetrics(pane: HTMLElement, clientHeight = 200, initialScrollHeight = 1000) {
  let scrollHeight = initialScrollHeight
  Object.defineProperties(pane, {
    clientHeight: { configurable: true, get: () => clientHeight },
    scrollHeight: { configurable: true, get: () => scrollHeight },
  })
  return {
    setScrollHeight: (next: number) => {
      scrollHeight = next
    },
  }
}

function installTrackedResizeObserver(): { triggerAll: (target: Element) => void; restore: () => void } {
  const original = globalThis.ResizeObserver
  const tracked: { target: Element; trigger: () => void }[] = []
  class FakeResizeObserver {
    private active = true
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element): void {
      tracked.push({
        target,
        trigger: () => {
          if (this.active) this.callback([], this as unknown as ResizeObserver)
        },
      })
    }
    unobserve(): void {}
    disconnect(): void {
      this.active = false
    }
  }
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  return {
    triggerAll: (target) => {
      for (const entry of tracked) {
        if (entry.target === target) entry.trigger()
      }
    },
    restore: () => {
      globalThis.ResizeObserver = original
    },
  }
}

function getThumb(container: HTMLElement): HTMLElement {
  return container.querySelector('[data-thumb="1"]') as HTMLElement
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('OverlayScrollbarRail passive scroll behavior', () => {
  it('keeps the legacy reveal-on-scroll behavior by default', () => {
    const { container } = render(
      <OverlayScrollHost>
        <div>content</div>
      </OverlayScrollHost>,
    )
    const pane = container.querySelector('.overlay-scroll-pane') as HTMLElement
    defineScrollMetrics(pane)
    const thumb = getThumb(container)

    expect(thumb).toHaveClass('opacity-0')
    fireEvent.scroll(pane, { target: { scrollTop: 400 } })
    expect(thumb).toHaveClass('opacity-100')
    fireEvent.scroll(pane, { target: { scrollTop: 500 } })
    expect(thumb).toHaveClass('opacity-100')

    act(() => vi.advanceTimersByTime(301))
    expect(thumb).toHaveClass('opacity-0')
  })

  it('keeps the thumb hidden for programmatic scrolls and content growth when showOnPassiveScroll is false', () => {
    const { container } = render(
      <OverlayScrollHost showOnPassiveScroll={false}>
        <div>content</div>
      </OverlayScrollHost>,
    )
    const pane = container.querySelector('.overlay-scroll-pane') as HTMLElement
    const { setScrollHeight } = defineScrollMetrics(pane)
    const thumb = getThumb(container)

    // Streaming pin / old-session bottom jump writes scrollTop directly.
    act(() => {
      pane.scrollTop = 400
    })
    fireEvent.scroll(pane)
    expect(thumb).toHaveClass('opacity-0')
    expect(thumb).toHaveStyle({ top: '40%', height: '20%' })

    // Content grows and the follow logic pins to the new bottom.
    setScrollHeight(2000)
    act(() => {
      pane.scrollTop = 1800
    })
    fireEvent.scroll(pane)
    expect(thumb).toHaveClass('opacity-0')
    expect(thumb).toHaveStyle({ top: '90%', height: '10%' })

    act(() => vi.advanceTimersByTime(301))
    expect(thumb).toHaveClass('opacity-0')
  })

  it('keeps ResizeObserver-driven geometry updates hidden until user interaction', () => {
    const ro = installTrackedResizeObserver()
    try {
      const { container } = render(
        <OverlayScrollHost showOnPassiveScroll={false}>
          <div>content</div>
        </OverlayScrollHost>,
      )
      const pane = container.querySelector('.overlay-scroll-pane') as HTMLElement
      const { setScrollHeight } = defineScrollMetrics(pane)
      const thumb = getThumb(container)

      setScrollHeight(2000)
      act(() => ro.triggerAll(pane))
      expect(thumb).toHaveClass('opacity-0')
      expect(thumb).toHaveStyle({ height: '10%' })
    } finally {
      ro.restore()
    }
  })

  it('reveals on wheel and fades after the hold window', () => {
    const { container } = render(
      <OverlayScrollHost showOnPassiveScroll={false}>
        <div>content</div>
      </OverlayScrollHost>,
    )
    const pane = container.querySelector('.overlay-scroll-pane') as HTMLElement
    defineScrollMetrics(pane)
    const thumb = getThumb(container)

    fireEvent.wheel(pane, { deltaY: 120 })
    expect(thumb).toHaveClass('opacity-100')
    fireEvent.wheel(pane, { deltaY: 120 })
    act(() => vi.advanceTimersByTime(200))
    expect(thumb).toHaveClass('opacity-100')
    act(() => vi.advanceTimersByTime(101))
    expect(thumb).toHaveClass('opacity-0')
  })

  it('reveals on pointerdown and touchstart and fades afterwards', () => {
    const { container } = render(
      <OverlayScrollHost showOnPassiveScroll={false}>
        <div>content</div>
      </OverlayScrollHost>,
    )
    const pane = container.querySelector('.overlay-scroll-pane') as HTMLElement
    defineScrollMetrics(pane)
    const thumb = getThumb(container)

    fireEvent.pointerDown(pane)
    expect(thumb).toHaveClass('opacity-100')
    act(() => vi.advanceTimersByTime(301))
    expect(thumb).toHaveClass('opacity-0')

    fireEvent.touchStart(pane)
    expect(thumb).toHaveClass('opacity-100')
    act(() => vi.advanceTimersByTime(301))
    expect(thumb).toHaveClass('opacity-0')
  })

  it.each(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '])(
    'reveals on keyboard scroll key %j',
    (key) => {
      const { container } = render(
        <OverlayScrollHost showOnPassiveScroll={false}>
          <div>content</div>
        </OverlayScrollHost>,
      )
      const pane = container.querySelector('.overlay-scroll-pane') as HTMLElement
      defineScrollMetrics(pane)
      const thumb = getThumb(container)

      fireEvent.keyDown(pane, { key })
      expect(thumb).toHaveClass('opacity-100')
      act(() => vi.advanceTimersByTime(301))
      expect(thumb).toHaveClass('opacity-0')
    },
  )

  it('reveals while dragging the thumb and fades after release', () => {
    const { container } = render(
      <OverlayScrollHost showOnPassiveScroll={false}>
        <div>content</div>
      </OverlayScrollHost>,
    )
    const pane = container.querySelector('.overlay-scroll-pane') as HTMLElement
    defineScrollMetrics(pane)
    const thumb = getThumb(container)

    fireEvent.mouseDown(thumb)
    expect(thumb).toHaveClass('opacity-100')
    fireEvent.mouseUp(window)
    expect(thumb).toHaveClass('opacity-100')
    act(() => vi.advanceTimersByTime(301))
    expect(thumb).toHaveClass('opacity-0')
  })

  it.each([
    { label: 'omitted', prop: undefined },
    { label: 'false', prop: false },
  ])('keeps host hover hidden for the timeline configuration ($label) but reveals on rail hover', ({ prop }) => {
    const { container } = render(
      <OverlayScrollHost showOnPassiveScroll={false} showRailOnHostHover={prop}>
        <div>content</div>
      </OverlayScrollHost>,
    )
    const pane = container.querySelector('.overlay-scroll-pane') as HTMLElement
    defineScrollMetrics(pane)
    const host = container.querySelector('.overlay-scroll-host') as HTMLElement
    const rail = container.querySelector('.overlay-scrollbar-rail') as HTMLElement
    const thumb = getThumb(container)

    fireEvent.mouseEnter(host)
    fireEvent.mouseMove(host)
    expect(thumb).toHaveClass('opacity-0')

    fireEvent.mouseEnter(rail)
    expect(thumb).toHaveClass('opacity-100')
    fireEvent.mouseLeave(rail)
    expect(thumb).toHaveClass('opacity-0')
    fireEvent.mouseLeave(host)
    expect(thumb).toHaveClass('opacity-0')

    fireEvent.wheel(pane, { deltaY: 120 })
    expect(thumb).toHaveClass('opacity-100')
    act(() => vi.advanceTimersByTime(301))
    expect(thumb).toHaveClass('opacity-0')
  })

  it('still reveals on rail hover and host hover', () => {
    const { container } = render(
      <OverlayScrollHost showOnPassiveScroll={false} showRailOnHostHover>
        <div>content</div>
      </OverlayScrollHost>,
    )
    const pane = container.querySelector('.overlay-scroll-pane') as HTMLElement
    defineScrollMetrics(pane)
    const host = container.querySelector('.overlay-scroll-host') as HTMLElement
    const rail = container.querySelector('.overlay-scrollbar-rail') as HTMLElement
    const thumb = getThumb(container)

    fireEvent.mouseEnter(rail)
    expect(thumb).toHaveClass('opacity-100')
    fireEvent.mouseLeave(rail)
    expect(thumb).toHaveClass('opacity-0')

    fireEvent.mouseEnter(host)
    expect(thumb).toHaveClass('opacity-100')
    fireEvent.mouseLeave(host)
    expect(thumb).toHaveClass('opacity-0')
  })
})

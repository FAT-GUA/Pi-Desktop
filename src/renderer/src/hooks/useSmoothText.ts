import { useEffect, useRef, useState } from 'react'

/** Do not run the adaptive reveal loop on very large outputs. */
export const MAX_SMOOTH_TEXT_CODE_UNITS = 32 * 1024

/**
 * Progressively reveals `source` text at an adaptive rate.
 * When disabled or not streaming, the full source is returned immediately.
 * The release speed adapts to backlog so the display never falls far behind,
 * and flushes remaining text when streaming ends or the component unmounts.
 */
export function useSmoothText(source: string, streaming: boolean, enabled: boolean): string {
  const shouldSmooth = enabled && streaming && source.length <= MAX_SMOOTH_TEXT_CODE_UNITS
  const [revealed, setRevealed] = useState(source.length)
  const revealedRef = useRef(source.length)
  const rafRef = useRef<number | null>(null)
  const lastFrameRef = useRef(0)
  const fractionalAdvanceRef = useRef(0)

  useEffect(() => {
    if (!shouldSmooth) {
      revealedRef.current = source.length
      lastFrameRef.current = 0
      fractionalAdvanceRef.current = 0
      setRevealed(source.length)
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [shouldSmooth, source.length])

  useEffect(() => {
    if (!shouldSmooth) return
    const tick = (now: number) => {
      const backlog = source.length - revealedRef.current
      if (backlog <= 0) {
        rafRef.current = null
        lastFrameRef.current = 0
        fractionalAdvanceRef.current = 0
        return
      }
      const elapsed = now - lastFrameRef.current
      if (elapsed < 1000 / 60) {
        rafRef.current = requestAnimationFrame(tick)
        return
      }
      lastFrameRef.current = now
      const baseCharsPerSec = 60
      const maxLagChars = 30
      const speed = backlog > maxLagChars ? backlog / 0.5 : baseCharsPerSec
      const dt = Math.min(elapsed, 100) / 1000
      const exactAdvance = fractionalAdvanceRef.current + speed * dt
      const advance = Math.floor(exactAdvance)
      fractionalAdvanceRef.current = exactAdvance - advance
      if (advance === 0) {
        rafRef.current = requestAnimationFrame(tick)
        return
      }
      const next = Math.min(revealedRef.current + advance, source.length)
      revealedRef.current = next
      setRevealed(next)
      rafRef.current = requestAnimationFrame(tick)
    }
    if (lastFrameRef.current === 0) lastFrameRef.current = performance.now()
    rafRef.current = requestAnimationFrame(tick)
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [shouldSmooth, source])

  useEffect(() => () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  if (!shouldSmooth) return source
  let end = revealed
  if (end < source.length && end > 0) {
    const code = source.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end = Math.min(end + 1, source.length)
  }
  return source.slice(0, end)
}

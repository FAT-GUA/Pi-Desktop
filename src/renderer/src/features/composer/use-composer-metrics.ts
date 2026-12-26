import { useEffect, useState } from 'react'
import { lookupContextWindow } from '@renderer/lib/model-context-window'
import { useUIStore } from '@renderer/stores/ui-store'
import { formatTokens, estTokensFromChars } from '@renderer/lib/format-tokens'
import type { ContextRoleSlice } from '@renderer/features/run/context-donut'
import { useSessionContextPreview } from '@renderer/features/context/use-session-context-preview'

// CJK chars ~1 token each; other chars ~4 chars/token (same estimator as abcwyc/pi-agent-desktop).
const CJK_PATTERN = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\uac00-\ud7af]/u
function estimateTokens(text: string): number {
  let cjk = 0
  let rest = 0
  for (const ch of text) {
    if (CJK_PATTERN.test(ch)) cjk++
    else rest++
  }
  return cjk + rest / 4
}

interface TokenEstimateCacheEntry {
  text: string
  tokens: number
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff
}
function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff
}

function estimateUpdatedTokens(previous: TokenEstimateCacheEntry | undefined, text: string): number {
  if (!previous || !text.startsWith(previous.text)) return estimateTokens(text)
  let baseTokens = previous.tokens
  let suffixStart = previous.text.length
  if (
    suffixStart > 0 &&
    suffixStart < text.length &&
    isHighSurrogate(previous.text.charCodeAt(suffixStart - 1)) &&
    isLowSurrogate(text.charCodeAt(suffixStart))
  ) {
    baseTokens -= 1 / 4
    suffixStart--
  }
  return baseTokens + estimateTokens(text.slice(suffixStart))
}

function estimateBlock(previous: TokenEstimateCacheEntry | undefined, text = '') {
  if (previous?.text === text) return previous
  return { text, tokens: estimateUpdatedTokens(previous, text) }
}

function useStreamRate(enabled: boolean) {
  const [tps, setTps] = useState<number | null>(null)

  useEffect(() => {
    if (!enabled) {
      setTps(null)
      return
    }
    let timer: number | undefined
    const reset = () => {
      window.clearInterval(timer)
      setTps(null)
      const { streamingAssistantId: id } = useUIStore.getState()
      if (!id) return

      // The first nonempty sample starts the clock. Count both blocks cumulatively,
      // even when many deltas (or just one short reply) arrived between samples.
      let start: number | undefined
      let text: TokenEstimateCacheEntry | undefined
      let thinking: TokenEstimateCacheEntry | undefined
      timer = window.setInterval(() => {
        const { timelineItems } = useUIStore.getState()
        let index = timelineItems.length - 1
        while (index >= 0 && timelineItems[index].id !== id) index--
        const item = timelineItems[index]
        text = estimateBlock(text, item?.text)
        thinking = estimateBlock(thinking, item?.thinkingText)
        const tokens = text.tokens + thinking.tokens
        if (!tokens) {
          start = undefined
          setTps(null)
          return
        }
        const now = Date.now()
        start ??= now
        const elapsed = (now - start) / 1000
        if (elapsed > 0.5) setTps(tokens / elapsed)
      }, 300)
    }

    // Watch identity only. React may batch a stop and restart with the same id.
    const unsubscribe = useUIStore.subscribe((next, prev) => {
      if (next.streamingAssistantId !== prev.streamingAssistantId || next.viewSessionKey !== prev.viewSessionKey) {
        reset()
      }
    })
    reset()
    return () => {
      unsubscribe()
      window.clearInterval(timer)
    }
  }, [enabled])

  return enabled ? tps : null
}

export function useComposerMetrics(options?: { enabled?: boolean }) {
  const metricsEnabled = options?.enabled !== false
  const workspace = useUIStore((s) => s.currentWorkspace)
  const model = useUIStore((s) => s.runState.model)
  const usage = useUIStore((s) => s.runState.usage)
  const tps = useStreamRate(metricsEnabled)

  const { preview: rawContextPreview } = useSessionContextPreview({ enabled: metricsEnabled })
  const contextPreview = rawContextPreview
    ? {
        messageCount: rawContextPreview.messageCount,
        estimatedChars: rawContextPreview.estimatedChars,
        roleBreakdown: rawContextPreview.roleBreakdown as ContextRoleSlice[],
        contextUsage: rawContextPreview.contextUsage,
      }
    : null
  const [catalogContextWindow, setContextWindow] = useState<number | null>(null)

  useEffect(() => {
    if (!metricsEnabled || !workspace || !model) {
      setContextWindow(null)
      return
    }
    // Shared model caches: no full catalog round-trip per model change / per consumer.
    let cancelled = false
    void lookupContextWindow(model)
      .then((window) => {
        if (!cancelled) setContextWindow(window)
      })
      .catch(() => {
        if (!cancelled) setContextWindow(null)
      })
    return () => {
      cancelled = true
    }
  }, [metricsEnabled, workspace, model])

  const contextUsage = contextPreview?.contextUsage
  const contextWindow = contextUsage?.contextWindow ?? catalogContextWindow
  const estimatedContextTokens = contextUsage
    ? contextUsage.tokens
    : contextPreview ? estTokensFromChars(contextPreview.estimatedChars) : null
  const contextPercent = contextUsage
    ? contextUsage.percent
    : estimatedContextTokens != null && contextWindow != null && contextWindow > 0
      ? Math.min(100, (estimatedContextTokens / contextWindow) * 100)
      : null

  const cacheHitPercent = (() => {
    if (!usage) return null
    const denominator = usage.input + usage.cacheRead + usage.cacheWrite
    if (denominator <= 0 || (usage.cacheRead <= 0 && usage.cacheWrite <= 0)) return null
    return (usage.cacheRead / denominator) * 100
  })()

  return {
    contextPreview,
    estContextTokens: estimatedContextTokens,
    contextWindow,
    ctxPct: contextPercent,
    cacheHitPct: cacheHitPercent,
    cacheRead: usage?.cacheRead ?? 0,
    cacheWrite: usage?.cacheWrite ?? 0,
    tps,
    formatTokens,
  }
}

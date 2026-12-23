import { useEffect, useRef, useState } from 'react'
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

// Per-block incremental cache for the streaming assistant message (text / thinking).
const streamTokenCache: {
  id: string | null
  blocks: Map<string, TokenEstimateCacheEntry>
} = { id: null, blocks: new Map() }

function streamingMessageTokenEstimate(id: string, item: { text?: string; thinkingText?: string } | undefined): number {
  if (streamTokenCache.id !== id) {
    streamTokenCache.id = id
    streamTokenCache.blocks = new Map()
  }
  if (!item) return 0
  const next = new Map<string, TokenEstimateCacheEntry>()
  let total = 0
  for (const [key, value] of [['text', item.text], ['thinking', item.thinkingText]] as const) {
    const text = typeof value === 'string' ? value : ''
    if (!text) continue
    const tokens = estimateUpdatedTokens(streamTokenCache.blocks.get(key), text)
    next.set(key, { text, tokens })
    total += tokens
  }
  streamTokenCache.blocks = next
  return total
}

export function useComposerMetrics(options?: { enabled?: boolean }) {
  const metricsEnabled = options?.enabled !== false
  const workspace = useUIStore((s) => s.currentWorkspace)
  const model = useUIStore((s) => s.runState.model)
  const usage = useUIStore((s) => s.runState.usage)
  const isRunning = useUIStore((s) => s.runState.status === 'running')
  const streamingId = useUIStore((s) => s.streamingAssistantId)
  // Estimated tokens streamed so far (CJK-aware), so tps is tokens per second, not characters.
  const streamTokens = useUIStore((s) => {
    if (!s.streamingAssistantId) return 0
    // Runs on every store update while streaming; the streaming row sits at the tail.
    for (let index = s.timelineItems.length - 1; index >= 0; index--) {
      const item = s.timelineItems[index]
      if (item.id === s.streamingAssistantId) {
        return streamingMessageTokenEstimate(item.id, item)
      }
    }
    return 0
  })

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
  const [tps, setTps] = useState<number | null>(null)
  const streamStartRef = useRef<number | null>(null)
  const streamIdRef = useRef<string | null>(null)
  const tokensRef = useRef(0)
  tokensRef.current = streamTokens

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

  useEffect(() => {
    if (!metricsEnabled) {
      streamStartRef.current = null
      streamIdRef.current = null
      setTps(null)
      return
    }
    if (!streamingId) {
      streamStartRef.current = null
      streamIdRef.current = null
      // No text streaming (a tool is running, or the turn ended): a stale rate would mislead.
      setTps(null)
      return
    }
    if (streamIdRef.current !== streamingId) {
      streamIdRef.current = streamingId
      streamStartRef.current = null
      setTps(null)
    }
    // Average output speed from the start of this streaming message, sampled every 300ms
    // (abcwyc/pi-agent-desktop). Stable and does not jump with individual token bursts.
    const tick = () => {
      const tokens = tokensRef.current
      if (tokens === 0) return
      const now = Date.now()
      if (streamStartRef.current === null) streamStartRef.current = now
      const elapsed = (now - streamStartRef.current) / 1000
      if (elapsed > 0.5) setTps(tokens / elapsed)
    }
    const timer = window.setInterval(tick, 300)
    return () => window.clearInterval(timer)
  }, [metricsEnabled, streamingId])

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

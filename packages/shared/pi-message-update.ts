import type { PiSessionMessage } from './worker-message.ts'
import { extractTextFromPiMessage, extractThinkingFromPiMessage } from './worker-message.ts'
import type { StreamUpdateSource } from './stream-merge.ts'

export type PiAssistantMessageEventLike = {
  type?: string
  delta?: string
  content?: string
  text?: string
}

export type AssistantStreamDelta = {
  text?: string
  thinking?: string
  textSource?: StreamUpdateSource
  thinkingSource?: StreamUpdateSource
}

/**
 * Map pi `message_update` to cumulative assistant snapshots (pi-tui uses event.message partial).
 * Prefer partial message text/thinking; fall back to text_delta / text_end protocol events.
 */
export function assistantStreamDeltaFromMessageUpdate(
  message: PiSessionMessage | undefined,
  assistantMessageEvent: PiAssistantMessageEventLike | undefined,
): AssistantStreamDelta {
  const out: AssistantStreamDelta = {}
  const ame = assistantMessageEvent

  // Prefer the cumulative partial message snapshot (same model as vastsa):
  // takeStreamUpdate compares it with the previous snapshot, emits only the
  // suffix, and marks resets when a provider rewrites the stream. This avoids
  // both cumulative-as-delta duplication and snapshot replacement corruption.
  if (message?.role === 'assistant') {
    const text = extractTextFromPiMessage(message)
    if (text) {
      out.text = text
      out.textSource = 'snapshot'
    }
    const thinking = extractThinkingFromPiMessage(message)
    if (thinking) {
      out.thinking = thinking
      out.thinkingSource = 'snapshot'
    }
  }

  if (!out.text) {
    if (ame?.type === 'text_delta' && typeof ame.delta === 'string' && ame.delta) {
      out.text = ame.delta
      out.textSource = 'delta'
    } else if (ame?.type === 'text_end' && typeof ame.content === 'string' && ame.content) {
      out.text = ame.content
      out.textSource = 'snapshot'
    }
  }
  if (!out.thinking) {
    if (ame?.type === 'thinking_delta' && typeof ame.delta === 'string' && ame.delta) {
      out.thinking = ame.delta
      out.thinkingSource = 'delta'
    } else if (ame?.type === 'thinking_end' && typeof ame.content === 'string' && ame.content) {
      out.thinking = ame.content
      out.thinkingSource = 'snapshot'
    }
  }

  return out
}

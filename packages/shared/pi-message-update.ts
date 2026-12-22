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

  // Delta events are the provider's exact new text and are always append-only.
  // Prefer them over partial-message snapshots, which some providers reformat
  // mid-stream and would otherwise be appended as duplicate full snapshots.
  if (ame?.type === 'text_delta' && typeof ame.delta === 'string' && ame.delta) {
    out.text = ame.delta
    out.textSource = 'delta'
  } else if (ame?.type === 'text_end' && typeof ame.content === 'string' && ame.content) {
    out.text = ame.content
    out.textSource = 'snapshot'
  } else if (message?.role === 'assistant') {
    const text = extractTextFromPiMessage(message)
    if (text) {
      out.text = text
      out.textSource = 'snapshot'
    }
  }

  if (ame?.type === 'thinking_delta' && typeof ame.delta === 'string' && ame.delta) {
    out.thinking = ame.delta
    out.thinkingSource = 'delta'
  } else if (ame?.type === 'thinking_end' && typeof ame.content === 'string' && ame.content) {
    out.thinking = ame.content
    out.thinkingSource = 'snapshot'
  } else if (message?.role === 'assistant') {
    const thinking = extractThinkingFromPiMessage(message)
    if (thinking) {
      out.thinking = thinking
      out.thinkingSource = 'snapshot'
    }
  }

  return out
}
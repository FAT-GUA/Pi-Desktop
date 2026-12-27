import type { TimelineItem } from '@renderer/stores/ui-store-types'
import { cancelScheduledTimelineScrollToBottom } from './timeline-follow-scroll'

const TIMELINE_TURN_COMPLETION_TOP_INSET_PX = 16

/** The prompt that started the last completed reply, or null when the turn failed/aborted. */
export function findSettledTurnPromptId(items: readonly TimelineItem[]): string | null {
  let userIndex = -1
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.type === 'user-message') {
      userIndex = i
      break
    }
  }
  if (userIndex < 0) return null
  let reply: TimelineItem | undefined
  for (let i = items.length - 1; i > userIndex; i--) {
    if (items[i]?.type === 'assistant-message') {
      reply = items[i]
      break
    }
  }
  if (!reply) return null
  if (reply.errorKind === 'aborted' || reply.isError || reply.incomplete || reply.stopReason === 'aborted') return null
  if (!String(reply.text ?? '').trim()) return null
  return items[userIndex].id
}

/** Put the prompt row at the top of the viewport so the answer can be read from its start. */
export function scrollTimelinePromptIntoView(
  scroller: HTMLElement,
  content: HTMLElement,
  itemId: string,
  behavior: ScrollBehavior,
): boolean {
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(itemId) : itemId
  const row = content.querySelector<HTMLElement>(`[data-item-id="${escaped}"]`)
  if (!row) return false
  const reserve = Number.parseFloat(getComputedStyle(content).paddingTop) || 0
  const inset = reserve + TIMELINE_TURN_COMPLETION_TOP_INSET_PX
  const rowTop = row.getBoundingClientRect().top
  const viewportTop = scroller.getBoundingClientRect().top
  const offset = rowTop - viewportTop
  if (!Number.isFinite(offset)) return false
  if (offset >= inset) return false
  const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  const target = Math.min(maxScrollTop, Math.max(0, scroller.scrollTop + offset - inset))
  if (target >= scroller.scrollTop) return false
  // A queued pin-to-bottom (ResizeObserver/stream settle) would fight the smooth
  // prompt jump once follow is released, so cancel it right before scrolling.
  cancelScheduledTimelineScrollToBottom(scroller)
  if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: target, behavior })
  else scroller.scrollTop = target
  return true
}

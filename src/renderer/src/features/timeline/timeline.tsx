import { useUIStore } from '@renderer/stores/ui-store'
import type { TimelineItem, ToolTimelineItem } from '@renderer/stores/ui-store-types'
import { cn } from '@renderer/lib/utils'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  CheckCircle2, XCircle,
  CornerDownLeft, AlertCircle,
  Copy, Pencil, Undo2, GitFork,
} from '@renderer/components/icons'
import { useState, memo, useRef, useEffect, useLayoutEffect, useCallback, useMemo, Fragment, type MouseEvent as ReactMouseEvent } from 'react'
import { SessionOpenLoadingView } from './session-open-loading'
import { ThinkingChainBlock } from './thinking-chain-block'
import { ReplyPlaceholder } from './reply-placeholder'
import { useSmoothText } from '@renderer/hooks/useSmoothText'
import { ToolCallRow } from './tool-call-row'
import { ToolGroupSummary } from './tool-group-summary'
import { TimelineShellRow } from './timeline-shell-row'
import type { TimelineDisplayItem, TimelineRawItem } from './timeline-display-items'
import { MessageHoverActions, MessageHoverShell } from './message-hover-actions'
import { MessageInlineEditor } from './message-inline-editor'
import { registerTimelineScrollEl } from './timeline-scroll-bridge'
import { attachTimelineScrollHoverGuard } from './timeline-hover-guard'
import {
  TimelineContextMenuHost,
  closeTimelineContextMenu,
  getActiveTextSelection,
  openTimelineContextMenu,
  shouldBypassTimelineContextMenu,
  type TimelineContextMenuItem,
} from './timeline-context-menu'
import { prependOlderTimelinePage } from '@renderer/lib/timeline-history-prepend'
import { sessionFilesEqual } from '@renderer/lib/session-file-key'
import { getSessionNavigationToken, isSessionNavigationCurrent } from '@renderer/lib/session-navigation'
import { SESSION_HISTORY_PAGE } from '@renderer/lib/session-history'
import { prefetchTimelineHistoryPage } from '@renderer/lib/session-timeline-sync'
import { navigateSessionToEntry } from '@renderer/lib/session-rewind'
import { forkSessionFromEntry } from '@renderer/lib/session-fork'
import { editSessionMessageInPlace } from '@renderer/lib/session-edit-message'
import { isSubagentSessionPreview } from '@renderer/lib/subagent-session-preview'
import { resolveRewindTargetEntryId, isInterruptedAssistantRow } from '@shared/timeline-incomplete'
import { OverlayScrollHost } from '@renderer/components/ui/overlay-scrollbar'
import { TIMELINE_VIEW_ENTRY_EVENT, planViewReveal, type TimelineViewEntryDetail } from './timeline-view-jump'
import { loadViewRevealChunk } from './timeline-view-jump-load'
import {
  TIMELINE_LOAD_OLDER_SCROLL_TOP_PX,
  TIMELINE_STREAM_TAIL_PAD_PX,
  cancelScheduledTimelineScrollToBottom,
  scheduleTimelineScrollToBottom,
  scrollTimelineToBottom,
  useTimelineLiveFollow,
} from './timeline-follow-scroll'
import { useSessionChrome } from '@renderer/lib/session-chrome'
import { useExtensionUIStore } from '@renderer/stores/extension-ui-store'
import {
  cancelTimelineBottomAnchor,
  requestTimelineBottomAnchor,
  useTimelineBottomAnchorController,
} from './timeline-bottom-anchor'
import { TimelineBottomAnchorButton } from './timeline-bottom-anchor-button'
import {
  buildTimelineRenderWindow,
  nextTurnWindowStep,
  rowsForTurns,
  splitTimelineRenderSegments,
  STEADY_TIMELINE_BLOCKS,
  turnsForRows,
} from './timeline-render-segments'
import {
  captureViewportAnchor,
  restoreViewportAnchor,
  startAnchorSettleGuard,
  type ViewportScrollAnchor,
} from './timeline-scroll-anchor'
import { groupDisplayBlocksByTurn } from './timeline-turn-groups'
import { TurnActivityBlock } from './turn-activity-block'
import { TurnOutputFilesBlock } from './output-files-panel'
import { findSettledTurnPromptId, scrollTimelinePromptIntoView } from './timeline-turn-completion'
import { shouldShowTimelineHonestyBanner } from '@renderer/lib/timeline-honesty'
import { reloadCurrentSessionData } from '@renderer/lib/reload-current-session-data'
import { EmptyState } from '@renderer/components/ui/empty-state'
import { type Segment } from '@renderer/features/composer/attachments'
import { isSessionPreviewComposeLocked } from '@renderer/lib/session-worker-sync'
import { UserMessageBubble } from './user-message-content'
import { TimelineSelectionToolbar } from './timeline-selection-toolbar'
import { copyUserMessageToClipboard, parseUserMessageSegments } from '@renderer/lib/user-message-clipboard'

import MarkdownView from './markdown-view'

/** Opacity-only entry fade applied on the content column's first rendered frame. */
export const TIMELINE_CONTENT_ENTER_MS = 160

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  )
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setReduced(media.matches)
    media.addEventListener?.('change', onChange)
    return () => media.removeEventListener?.('change', onChange)
  }, [])
  return reduced
}

/** Streaming assistant prose: adaptive frame-based reveal, then immediate full text. */
const SmoothAssistantMarkdown = memo(function SmoothAssistantMarkdown({
  text,
  streaming,
}: {
  text: string
  streaming: boolean
}) {
  const reduced = usePrefersReducedMotion()
  const displayText = useSmoothText(text, streaming, !reduced)
  return <MarkdownView streaming={streaming} allowLocalFileLinks={false}>{displayText}</MarkdownView>
})

// Scrolling every ancestor also shifts the entire app frame by a pixel at fractional zoom.
const VIEW_JUMP_SCROLL = { block: 'center', container: 'nearest' } as const

const TimelineItemBase = memo(function TimelineItem({
  item,
  streaming,
  agentBoot,
  rewindEntryId,
  /** Show hover action chrome (copy/edit/rewind). */
  showMessageActions = true,
  /** Mid-turn prose blocks float actions over the bottom edge without adding vertical gap. */
  floatingMessageActions = false,
  midTurnProse = false,
  isEditing = false,
  editDisabled = false,
  onStartEdit,
  onCancelEdit,
}: {
  item: TimelineRawItem
  streaming: boolean
  agentBoot: boolean
  /** Pre-resolved incomplete-assistant / user rewind target for this row */
  rewindEntryId?: string
  showMessageActions?: boolean
  floatingMessageActions?: boolean
  midTurnProse?: boolean
  isEditing?: boolean
  editDisabled?: boolean
  onStartEdit?: (itemId: string) => void
  onCancelEdit?: () => void
}) {
  const { t } = useTranslation()
  const userMessageStyle = useUIStore((s) => s.timelineUserMessageStyle)
  const userActionAlign: 'left' | 'right' = userMessageStyle === 'prompt-card' ? 'left' : 'right'
  const rewindTargetFor = (row: TimelineRawItem): string | undefined =>
    rewindEntryId ?? (row.sessionEntryId as string | undefined)
  const ownEntryId = item.sessionEntryId as string | undefined

  const openMessageContextMenu = (
    e: ReactMouseEvent,
    opts: {
      role: 'user' | 'assistant'
      text: string
      copySegments?: Segment[]
      editTargetId?: string
      rewindTarget?: string
      allowFork?: boolean
    },
  ) => {
    if (shouldBypassTimelineContextMenu(e.target)) return
    const selection = getActiveTextSelection()
    const menuItems: TimelineContextMenuItem[] = []
    if (selection) {
      menuItems.push({
        id: 'copy-selection',
        label: t('timeline:contextMenu.copySelection'),
        icon: <Copy className="h-3.5 w-3.5" />,
        onSelect: () => void navigator.clipboard.writeText(selection),
      })
    }
    if (onStartEdit && opts.editTargetId) {
      menuItems.push({
        id: 'edit-message',
        label: t('timeline:editMessage'),
        icon: <Pencil className="h-3.5 w-3.5" />,
        disabled: editDisabled,
        onSelect: () => onStartEdit(String(item.id)),
      })
    }
    if (opts.text || opts.copySegments?.length) {
      menuItems.push({
        id: 'copy-message',
        label: t('timeline:contextMenu.copyMessage'),
        icon: <Copy className="h-3.5 w-3.5" />,
        onSelect: () => void copyUserMessageToClipboard(opts.text, opts.copySegments),
      })
    }
    if (opts.rewindTarget) {
      if (menuItems.length > 0) menuItems.push({ type: 'separator', id: 'sep-nav' })
      menuItems.push({
        id: 'rewind-message',
        label: t('timeline:contextMenu.rewindToMessage'),
        icon: <Undo2 className="h-3.5 w-3.5" />,
        onSelect: () => void navigateSessionToEntry(opts.rewindTarget!),
      })
      if (opts.allowFork && opts.role === 'user') {
        menuItems.push({
          id: 'fork-message',
          label: t('timeline:forkFromHere'),
          icon: <GitFork className="h-3.5 w-3.5" />,
          onSelect: () => void forkSessionFromEntry(opts.rewindTarget!),
        })
      }
    }
    if (menuItems.length === 0) return
    e.preventDefault()
    e.stopPropagation()
    openTimelineContextMenu({ x: e.clientX, y: e.clientY, items: menuItems })
  }

  if (item.type === 'user-message') {
    if (isEditing && ownEntryId) {
      return (
        <div className="timeline-message-row timeline-user-row">
          <MessageInlineEditor
            initialText={String(item.text ?? '')}
            role="user"
            align="right"
            onCancel={() => onCancelEdit?.()}
            onSave={(nextText) =>
              editSessionMessageInPlace({
                itemId: String(item.id),
                entryId: ownEntryId,
                text: nextText,
              })
            }
          />
        </div>
      )
    }

    const storedSegments = (item.segments as Segment[] | undefined)?.length
      ? (item.segments as Segment[])
      : null
    const segments: Segment[] = storedSegments ?? [{ type: 'text', text: String(item.text || '') }]
    // Copying rebuilt file chips must not alter how the bubble renders inline code or plain text.
    const copySegments: Segment[] = storedSegments ?? parseUserMessageSegments(String(item.text || ''))
    return (
      <div
        data-pi-slot="timeline-user-row"
        className="timeline-message-row timeline-user-row"
        onContextMenu={(e) =>
          openMessageContextMenu(e, {
            role: 'user',
            text: String(item.text ?? ''),
            copySegments,
            editTargetId: ownEntryId,
            rewindTarget: rewindTargetFor(item),
            allowFork: true,
          })
        }
      >
        <MessageHoverShell
          align={userActionAlign}
          reserve={showMessageActions}
          actions={
            showMessageActions ? (
              <MessageHoverActions
                text={String(item.text ?? '')}
                copySegments={copySegments}
                timestamp={Number(item.timestamp ?? 0)}
                align={userActionAlign}
                sessionEntryId={rewindTargetFor(item)}
                editEntryId={ownEntryId}
                editDisabled={editDisabled}
                onEdit={onStartEdit ? () => onStartEdit(String(item.id)) : undefined}
                onRewind={(id) => void navigateSessionToEntry(id)}
                onFork={(id) => void forkSessionFromEntry(id)}
              />
            ) : null
          }
        >
          <UserMessageBubble segments={segments} rawText={String(item.text ?? '')} />
        </MessageHoverShell>
      </div>
    )
  }

  if (item.type === 'assistant-message') {
    const hasText = !!String(item.text ?? '').trim()
    const hasThinking = !!String(item.thinkingText ?? '').trim()
    const sessionEntryId = item.sessionEntryId as string | undefined
    const isInterrupted = isInterruptedAssistantRow(item as { type?: string; incomplete?: boolean; stopReason?: string; text?: string; thinkingText?: string })
    // Empty incomplete leaf: rewind to previous user so session becomes continuable
    const resolvedRewindEntryId = rewindTargetFor(item)
    // Activity-density row: thinking-only (no prose) — no 32px hover slot, no message padding
    const isActivityThinkingOnly = hasThinking && !hasText && !isInterrupted
    // Mid-turn bridge prose is part of the same reply — no per-segment message chrome.
    const allowMessageActions = showMessageActions && !streaming

    if (!hasText && !hasThinking) {
      // Settled incomplete leaves (from an earlier abort/error) must stay static even when a later turn boots.
      if (isInterrupted && !streaming) {
        if (isEditing && sessionEntryId) {
          return (
            <div className="timeline-message-row timeline-prose-row">
              <MessageInlineEditor
                initialText=""
                role="assistant"
                align="left"
                forceAllowUnchanged
                onCancel={() => onCancelEdit?.()}
                onSave={(nextText) =>
                  editSessionMessageInPlace({
                    itemId: String(item.id),
                    entryId: sessionEntryId,
                    text: nextText,
                  })
                }
              />
            </div>
          )
        }
        return (
          <div
            className="timeline-message-row timeline-prose-row"
            onContextMenu={(e) =>
              openMessageContextMenu(e, {
                role: 'assistant',
                text: '',
                editTargetId: sessionEntryId,
                rewindTarget: resolvedRewindEntryId,
              })
            }
          >
            <MessageHoverShell
              align="left"
              actions={
                allowMessageActions ? (
                  <MessageHoverActions
                    text=""
                    timestamp={Number(item.timestamp ?? 0)}
                    align="left"
                    sessionEntryId={resolvedRewindEntryId}
                    editEntryId={sessionEntryId}
                    editDisabled={editDisabled}
                    onEdit={onStartEdit ? () => onStartEdit(String(item.id)) : undefined}
                    onRewind={(id) => void navigateSessionToEntry(id)}
                  />
                ) : null
              }
            >
              <div className="timeline-status-line timeline-status-line--warn text-[12px]">
                {/* A failed request (retries exhausted) keeps its reason when read back from history. */}
                {typeof item.errorMessage === 'string' && item.errorMessage.trim()
                  ? t('timeline:interruptedError', { error: item.errorMessage.trim() })
                  : t('timeline:interruptedEmpty')}
              </div>
            </MessageHoverShell>
          </div>
        )
      }
      // Optimistic / live wait: show thinking placeholder (not empty silence).
      if (streaming || agentBoot) {
        return (
          <div className="timeline-message-row timeline-activity-item">
            <ReplyPlaceholder
              startedAt={Number(item.timestamp ?? 0) || undefined}
              labelSeed={String(item.id)}
            />
          </div>
        )
      }
      // Empty tool-bridge residue (should usually be absorbed by display clustering)
      return null
    }

    const proseBody = (
      <>
        {hasThinking && (
          <ThinkingChainBlock
            text={String(item.thinkingText ?? '')}
            streaming={streaming && !hasText}
            startedAt={Number(item.timestamp ?? 0) || undefined}
            duration={Number(item.thinkingDuration ?? 0) || undefined}
            labelSeed={String(item.id)}
          />
        )}
        {hasText ? (
          <div
            data-pi-slot={midTurnProse ? 'timeline-mid-prose' : undefined}
            className={cn(
              'min-w-0 timeline-text-body',
              streaming && 'assistant-stream-live',
            )}
          >
            <SmoothAssistantMarkdown text={String(item.text ?? '')} streaming={streaming} />
          </div>
        ) : isInterrupted && !hasText ? (
          <div className="text-[12px] timeline-text-quiet">
            {t('timeline:interruptedPartial')}
          </div>
        ) : null}
      </>
    )

    if (isEditing && sessionEntryId) {
      return (
        <div className="timeline-message-row timeline-prose-row">
          {hasThinking && (
            <ThinkingChainBlock
              text={String(item.thinkingText ?? '')}
              streaming={streaming && !hasText}
              startedAt={Number(item.timestamp ?? 0) || undefined}
              duration={Number(item.thinkingDuration ?? 0) || undefined}
              labelSeed={String(item.id)}
            />
          )}
          <MessageInlineEditor
            initialText={String(item.text ?? '')}
            role="assistant"
            align="left"
            forceAllowUnchanged={isInterrupted}
            onCancel={() => onCancelEdit?.()}
            onSave={(nextText) =>
              editSessionMessageInPlace({
                itemId: String(item.id),
                entryId: sessionEntryId,
                text: nextText,
              })
            }
          />
        </div>
      )
    }

    return (
      <div
        data-pi-slot={isActivityThinkingOnly ? undefined : 'timeline-prose-row'}
        className={cn(
          'timeline-message-row',
          isActivityThinkingOnly ? 'timeline-activity-item' : 'timeline-prose-row',
        )}
        onContextMenu={
          streaming || isActivityThinkingOnly
            ? undefined
            : (e) =>
                openMessageContextMenu(e, {
                  role: 'assistant',
                  text: String(item.text ?? ''),
                  editTargetId: sessionEntryId,
                  rewindTarget: isInterrupted && !hasText ? resolvedRewindEntryId : sessionEntryId,
                })
        }
      >
        <MessageHoverShell
          align="left"
          floating={floatingMessageActions}
          actions={
            allowMessageActions && !isActivityThinkingOnly ? (
              <MessageHoverActions
                text={String(item.text ?? '')}
                timestamp={Number(item.timestamp ?? 0)}
                align="left"
                sessionEntryId={isInterrupted && !hasText ? resolvedRewindEntryId : sessionEntryId}
                editEntryId={sessionEntryId}
                editDisabled={editDisabled}
                onEdit={onStartEdit ? () => onStartEdit(String(item.id)) : undefined}
                onRewind={(id) => void navigateSessionToEntry(id)}
              />
            ) : null
          }
        >
          {proseBody}
        </MessageHoverShell>
      </div>
    )
  }

  if (item.type === 'slash') {
    const status = item.slashStatus || 'dispatched'
    const rawSlashText = String(item.text ?? '')
    const slashText =
      rawSlashText === '已发送给 Pi 执行'
        ? t('timeline:slashSentToPi')
        : rawSlashText === '命令已执行（详见下方助手/工具输出）'
          ? t('timeline:slashExecutedDetail')
          : rawSlashText.startsWith('执行失败:')
            ? t('timeline:slashExecFailed', { error: rawSlashText.slice('执行失败:'.length).trim() })
            : rawSlashText
    const iconCls =
      status === 'error'
        ? 'text-destructive/70'
        : status === 'ok'
          ? 'text-emerald-600/70 dark:text-emerald-400/70'
          : 'timeline-text-quiet'
    const Icon = status === 'error' ? XCircle : status === 'ok' ? CheckCircle2 : CornerDownLeft
    const label =
      status === 'error'
        ? t('timeline:statusFailed')
        : status === 'ok'
          ? t('timeline:statusDone')
          : rawSlashText.includes('失败') || rawSlashText.startsWith('Execution failed:')
            ? t('timeline:statusFailed')
            : t('timeline:statusExecuted')
    return (
      <div className="timeline-activity-enter py-1">
        <div className="timeline-status-line">
          <Icon className={cn('h-3 w-3 shrink-0', iconCls)} />
          <span className="font-mono text-[12px] timeline-text-secondary">{String(item.slashCommand ?? '')}</span>
          <span className={cn('text-[11px]', iconCls)}>{label}</span>
          {slashText.length > 0 && (
            <span className="truncate timeline-text-quiet">{slashText}</span>
          )}
        </div>
      </div>
    )
  }

  if (item.type === 'shell') return <TimelineShellRow item={item} />

  if (item.type === 'compaction') {
    return (
      <div className="timeline-activity-enter py-1.5">
        <div className="timeline-status-line">
          <Archive className="h-3 w-3 shrink-0 timeline-text-placeholder" />
          <span className="text-[12px] timeline-text-quiet">{t('timeline:compacted')}</span>
          {String(item.text ?? '').length > 0 && (
            <span className="truncate text-[11px] timeline-text-placeholder">
              {String(item.text ?? '').slice(0, 100)}...
            </span>
          )}
        </div>
      </div>
    )
  }

  if (item.type === 'error') {
    const kind = item.errorKind as string | undefined
    const isAbort = kind === 'aborted'
    const title = isAbort
      ? t('timeline:aborted')
      : kind === 'retry'
        ? t('timeline:retryFailed')
        : t('timeline:runError')
    return (
      <div className="py-1.5">
        <div className={cn('timeline-status-line', isAbort ? 'timeline-status-line--warn' : 'timeline-status-line--error')}>
          <AlertCircle className="h-3.5 w-3.5 shrink-0 opacity-80" />
          <span className="text-[12px] font-medium">{title}</span>
        </div>
        {item.text != null && String(item.text) && (
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words border-l-2 border-transparent pl-2.5 font-mono text-[11px] leading-relaxed timeline-text-quiet">
            {String(item.text)}
          </pre>
        )}
      </div>
    )
  }

  return null
})

function rowStructureKey(row: TimelineItem): string {
  if (row.type === 'assistant-message') {
    const incomplete = (row as { incomplete?: boolean }).incomplete ? '1' : '0'
    const stop = String((row as { stopReason?: string }).stopReason || '')
    return `${row.id}:a:${row.sessionEntryId ?? ''}:${incomplete}:${stop}`
  }
  if (row.type === 'tool-call') {
    const tool = row as ToolTimelineItem
    return `${row.id}:t:${tool.toolPhase ?? ''}:${tool.toolName ?? ''}`
  }
  return `${row.id}:${row.type}:${row.sessionEntryId ?? ''}:${row.timestamp ?? 0}`
}

/**
 * Latest turn completion lookup. `waiting` means the reply row has not landed in
 * the store yet (retry on the next items update); an error/aborted/empty/incomplete
 * reply is terminal and must never trigger a completion jump.
 */
function resolveTurnCompletion(items: readonly TimelineItem[]): { promptId: string | null; waiting: boolean } {
  const promptId = findSettledTurnPromptId(items)
  if (promptId) return { promptId, waiting: false }
  let userIndex = -1
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.type === 'user-message') {
      userIndex = i
      break
    }
  }
  if (userIndex < 0) return { promptId: null, waiting: false }
  let hasAssistant = false
  let hasError = false
  for (let i = userIndex + 1; i < items.length; i++) {
    const item = items[i]
    if (item?.type === 'assistant-message') hasAssistant = true
    if (item?.type === 'error') hasError = true
  }
  return { promptId: null, waiting: !hasAssistant && !hasError }
}

export function Timeline() {
  const items = useUIStore((s) => s.timelineItems)
  const streamingAssistantId = useUIStore((s) => s.streamingAssistantId)
  const extensionDialogOpen = useExtensionUIStore((s) => s.activePending != null)
  const sessionChrome = useSessionChrome({ extensionDialogOpen })
  const agentRunning = sessionChrome.canStop || sessionChrome.showSpinner
  const agentBoot = useUIStore((s) => s.agentTurnBootstrapping)
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const ephemeralDraft = useUIStore((s) => s.ephemeralSandboxDraft)
  const hasWorkspace = !!currentWorkspace || ephemeralDraft
  const isEphemeralEmpty = ephemeralDraft && !currentWorkspace
  const historyTotalCount = useUIStore((s) => s.historyTotalCount)
  const historyLoadedCount = useUIStore((s) => s.historyLoadedCount)
  const historyLoadError = useUIStore((s) => s.historyLoadError)
  const historySessionFile = useUIStore((s) => s.historySessionFile)
  const readOnlySubagentPreview = useUIStore((s) =>
    isSubagentSessionPreview(s.subagentSessionGroup, s.historySessionFile),
  )
  const historyLoading = useUIStore((s) => s.historyLoading)
  const { t } = useTranslation()

  // Turns alone are unbounded (one question can involve hundreds of tools). Keep
  // a second row budget for the initial paint and increase it on explicit reveals.
  const PAGE_TURNS = useUIStore((s) => s.timelineVisibleTurns)
  const FIRST_PAINT_TURNS = Math.min(2, PAGE_TURNS)
  const firstRows = 18
  const steadyRows = STEADY_TIMELINE_BLOCKS
  const windowSessionFile = historySessionFile ?? null
  const [windowState, setWindowState] = useState(() => ({
    sessionFile: windowSessionFile, count: FIRST_PAINT_TURNS, rows: firstRows,
  }))
  const sameWindow = windowState.sessionFile === windowSessionFile
  const windowTurns = sameWindow ? windowState.count : FIRST_PAINT_TURNS
  const rowBudget = sameWindow ? windowState.rows : firstRows
  const windowSessionRef = useRef(windowSessionFile)
  windowSessionRef.current = windowSessionFile
  const setWindowTurns = useCallback((update: number | ((turns: number) => number), target?: number | 'reset') => {
    const sessionFile = windowSessionRef.current
    setWindowState((previous) => {
      const same = previous.sessionFile === sessionFile
      const base = same ? previous.count : FIRST_PAINT_TURNS
      const baseRows = same ? previous.rows : firstRows
      const count = typeof update === 'function' ? update(base) : update
      const rows = target === 'reset' ? firstRows : Math.max(baseRows, target ?? baseRows + 56)
      return same && previous.count === count && previous.rows === rows ? previous : { sessionFile, count, rows }
    })
  }, [FIRST_PAINT_TURNS])
  const prevHistoryRef = useRef<TimelineItem[]>([])
  const segments = useMemo(() => {
    const raw = splitTimelineRenderSegments(items, { streamingAssistantId, agentRunning })
    const prev = prevHistoryRef.current
    if (raw.history.length === prev.length && raw.history.every((row, i) => row === prev[i])) {
      return { history: prev, liveHead: raw.liveHead }
    }
    prevHistoryRef.current = raw.history
    return raw
  }, [items, streamingAssistantId, agentRunning])
  /** Rows of history the turn window covers (what the row-based reveal/jump logic works in). */
  const requestedRows = useMemo(() => rowsForTurns(segments.history, windowTurns), [segments.history, windowTurns])
  const isSessionTurnLive =
    !!streamingAssistantId || agentRunning || agentBoot || sessionChrome.phase === 'waiting_ui'
  const { renderCount, visibleItems, displayItems } = useMemo(
    () => buildTimelineRenderWindow(segments, requestedRows, rowBudget, !isSessionTurnLive),
    [segments, requestedRows, rowBudget, isSessionTurnLive],
  )
  const containerRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  /**
   * Session-entry bottom anchor: every switch into a (historical) session opens at the
   * latest content. Armed on session change / initial mount, cleared by any real user
   * scroll intent or an explicit message-view jump (which owns the viewport itself).
   */
  const sessionEntryBottomPendingRef = useRef(false)
  const explicitViewJumpRef = useRef(false)
  const clearSessionEntryBottom = useCallback(() => {
    sessionEntryBottomPendingRef.current = false
  }, [])
  const armSessionEntryBottom = useCallback(() => {
    sessionEntryBottomPendingRef.current = true
  }, [])
  const pendingAnchorRef = useRef<ViewportScrollAnchor | null>(null)
  const settleGuardCleanupRef = useRef<(() => void) | null>(null)
  const clearSettleGuard = useCallback(() => {
    settleGuardCleanupRef.current?.()
    settleGuardCleanupRef.current = null
  }, [])

  const canQuote = useUIStore((s) => {
    const canCompose = !!s.currentWorkspace || s.ephemeralSandboxDraft
    if (!canCompose) return false
    const locked =
      !s.ephemeralSandboxDraft &&
      !s.pendingNewSessionPlaceholder &&
      !!s.historySessionFile &&
      isSessionPreviewComposeLocked(
        s.historySessionFile,
        s.workerLiveSnapshot.sessionFile,
        s.workerLiveSnapshot.status,
        readOnlySubagentPreview,
      )
    return !locked
  })

  // ---- Non-destructive view jumps from the session tree (click = view, dblclick = rewind) ----
  const viewSeqRef = useRef(0)
  const viewLoadRef = useRef<{ entryId: string; seq: number } | null>(null)
  const viewTailSnapshotRef = useRef<{ id?: string; type?: string } | null>(null)
  const viewLandedRef = useRef<{ entryId: string; seq: number } | null>(null)
  const [viewTarget, setViewTarget] = useState<string | null>(null)
  const [editingState, setEditingState] = useState<{ sessionFile: string | null; itemId: string } | null>(null)
  const handleStartEdit = useCallback(
    (itemId: string) => setEditingState({ sessionFile: windowSessionRef.current, itemId }),
    [],
  )
  const handleCancelEdit = useCallback(() => setEditingState(null), [])
  // Session-entry fade: the column DOM node is kept mounted across switches (scroll anchors, text
  // selection and lazy images survive). A real switch between two sessions replays the one-shot
  // fade: the switch commit lands with the fade class OFF and the column held invisible, then the
  // class is re-added on the next frame so the CSS animation starts from opacity 0 on the same node.
  // Holding the column invisible for that one frame avoids the two-step look (rows painted opaque,
  // then faded in). A draft promoted to its first real session file does not replay the fade.
  const [entryFade, setEntryFade] = useState<{ session: string | null; armed: boolean }>(() => ({
    session: historySessionFile,
    armed: true,
  }))
  if (entryFade.session !== historySessionFile) {
    const previous = entryFade.session
    const promotedFromDraft = previous === null && historySessionFile != null
    setEntryFade({ session: historySessionFile, armed: promotedFromDraft })
  }
  useLayoutEffect(() => {
    if (entryFade.armed || historySessionFile == null) return
    const frame = requestAnimationFrame(() => setEntryFade((state) => ({ ...state, armed: true })))
    return () => cancelAnimationFrame(frame)
  }, [entryFade, historySessionFile])
  // Window growth (first-paint → steady) must not land while the entry fade is still running:
  // the extra rows would re-layout mid-fade and read as a second paint. Wait for the fade first.
  const windowGrowDelayMs = TIMELINE_CONTENT_ENTER_MS + 40
  const [entryFadeSettled, setEntryFadeSettled] = useState(true)
  const entryFadeSettledRef = useRef(true)
  entryFadeSettledRef.current = entryFadeSettled
  useEffect(() => {
    if (entryFade.armed || historySessionFile == null) return
    setEntryFadeSettled(false)
    const timer = window.setTimeout(() => setEntryFadeSettled(true), windowGrowDelayMs)
    return () => window.clearTimeout(timer)
  }, [entryFade, historySessionFile, windowGrowDelayMs])
  const lastTailId = items[items.length - 1]?.id
  // contentEpoch intentionally ignores raw stream text length — height growth is observed.
  const contentEpoch = `${lastTailId ?? ''}:${renderCount}:${historySessionFile ?? ''}`
  // While a completion jump is pending/executing, automatic follow pins stay off so
  // ResizeObserver growth / stream-end recovery cannot pull the viewport back down.
  const completionPinPausedRef = useRef(false)
  const { followLiveRef, syncFollowFromScroll, onUserScrollIntent, noteUserScroll } = useTimelineLiveFollow(
    scrollRef,
    contentRef,
    {
      lastTailId,
      streamingAssistantId,
      streamingTailLen: 0, // Compatibility only; ResizeObserver tracks actual growth.
      contentEpoch,
      agentRunning,
      autoPinPausedRef: completionPinPausedRef,
      sessionKey: historySessionFile ?? null,
      suppressSessionDetachRef: sessionEntryBottomPendingRef,
    },
  )
  const sessionReadyKey = `${historySessionFile ?? ''}:${historyLoading ? 1 : 0}:${items.length > 0 ? 1 : 0}:${historyTotalCount > 0 ? 1 : 0}`
  useTimelineBottomAnchorController(scrollRef, followLiveRef, historySessionFile, {
    contentRef,
    sessionReadyKey,
    blockSessionAnchorRef: explicitViewJumpRef,
    autoPinPausedRef: completionPinPausedRef,
  })

  // Turn-completion reading position: when a reply the reader was following
  // finishes, bring its prompt to the top so the answer reads from the start.
  // Seed the live tracker with the mount state: a draft/first turn can already be
  // live when Timeline first commits, and its settle must still count as a completion.
  const wasTurnLiveRef = useRef(isSessionTurnLive)
  const wasFollowingAtLiveRef = useRef(isSessionTurnLive)
  const pendingCompletionPromptRef = useRef<string | null>(null)
  const awaitingCompletionRef = useRef(false)
  const completionFrameRef = useRef<number | null>(null)
  const completionSessionRef = useRef(historySessionFile ?? null)
  const clearPendingCompletion = useCallback(() => {
    pendingCompletionPromptRef.current = null
    awaitingCompletionRef.current = false
    completionPinPausedRef.current = false
    if (completionFrameRef.current != null) {
      cancelAnimationFrame(completionFrameRef.current)
      completionFrameRef.current = null
    }
  }, [])
  useEffect(() => {
    if (completionSessionRef.current !== (historySessionFile ?? null)) {
      completionSessionRef.current = historySessionFile ?? null
      wasTurnLiveRef.current = isSessionTurnLive
      wasFollowingAtLiveRef.current = followLiveRef.current
      clearPendingCompletion()
      return
    }
    if (isSessionTurnLive) {
      wasTurnLiveRef.current = true
      wasFollowingAtLiveRef.current = followLiveRef.current
      clearPendingCompletion()
      return
    }
    if (wasTurnLiveRef.current) {
      wasTurnLiveRef.current = false
      const wasFollowing = followLiveRef.current || wasFollowingAtLiveRef.current
      if (wasFollowing && !readOnlySubagentPreview) {
        const completion = resolveTurnCompletion(items)
        if (completion.promptId) {
          pendingCompletionPromptRef.current = completion.promptId
          awaitingCompletionRef.current = false
        } else if (completion.waiting) {
          awaitingCompletionRef.current = true
        } else {
          clearPendingCompletion()
        }
      }
    } else if (awaitingCompletionRef.current && !readOnlySubagentPreview) {
      const completion = resolveTurnCompletion(items)
      if (completion.promptId) {
        pendingCompletionPromptRef.current = completion.promptId
        awaitingCompletionRef.current = false
      } else if (!completion.waiting) {
        clearPendingCompletion()
      }
    }
    const promptId = pendingCompletionPromptRef.current
    if (!promptId) return
    if (!followLiveRef.current) {
      clearPendingCompletion()
      return
    }
    const el = scrollRef.current
    if (!el) return
    // Cancel any queued pin and block automatic pins until the prompt jump resolves.
    cancelScheduledTimelineScrollToBottom(el)
    completionPinPausedRef.current = true
    if (completionFrameRef.current != null) {
      cancelAnimationFrame(completionFrameRef.current)
      completionFrameRef.current = null
    }
    const frame = requestAnimationFrame(() => {
      if (completionFrameRef.current === frame) completionFrameRef.current = null
      if (pendingCompletionPromptRef.current !== promptId) {
        if (pendingCompletionPromptRef.current == null) clearPendingCompletion()
        return
      }
      if (isSessionTurnLive) {
        clearPendingCompletion()
        return
      }
      if (!followLiveRef.current) {
        clearPendingCompletion()
        return
      }
      const scroller = scrollRef.current
      const content = contentRef.current
      if (!scroller || !content) {
        clearPendingCompletion()
        return
      }
      const behavior: ScrollBehavior = typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
      const scrolled = scrollTimelinePromptIntoView(scroller, content, promptId, behavior)
      clearPendingCompletion()
      if (scrolled) followLiveRef.current = false
    })
    completionFrameRef.current = frame
    return () => {
      if (completionFrameRef.current === frame) {
        cancelAnimationFrame(frame)
        completionFrameRef.current = null
      }
      completionPinPausedRef.current = false
    }
  }, [isSessionTurnLive, items, readOnlySubagentPreview, followLiveRef, historySessionFile, clearPendingCompletion])

  // When a session skeleton finishes loading (cold open / switch-back), the
  // session-enter anchor above may have run while scrollRef was still null
  // (loading view renders no scroll pane), so the pin was lost. Re-anchor once
  // the pane exists so the viewport lands on the latest content.
  const prevHistoryLoadingRef = useRef(historyLoading)
  useEffect(() => {
    const wasLoading = prevHistoryLoadingRef.current
    prevHistoryLoadingRef.current = historyLoading
    if (wasLoading && !historyLoading && historySessionFile && !explicitViewJumpRef.current) {
      armSessionEntryBottom()
      requestTimelineBottomAnchor('session-enter')
    }
  }, [historyLoading, historySessionFile, armSessionEntryBottom])

  // View-jump listener: the tree side only dispatches an entry id; reveal logic
  // lives here because the viewport (renderCount / scrollRef / items) is local.
  useEffect(() => {
    const onViewEntry = (e: Event) => {
      const detail = (e as CustomEvent<TimelineViewEntryDetail>).detail
      const entryId = detail?.entryId
      if (!entryId || typeof entryId !== 'string') return
      const pending = viewLoadRef.current
      if (pending?.entryId === entryId && pending.seq === viewSeqRef.current) return
      viewSeqRef.current += 1
      viewLandedRef.current = null
      viewTailSnapshotRef.current = useUIStore.getState().timelineItems.at(-1) ?? null
      // A view jump is a navigation away from the leaf: detach live-follow and cancel
      // any session-entry bottom anchor so the reveal target is not pulled back down.
      explicitViewJumpRef.current = true
      clearSessionEntryBottom()
      cancelTimelineBottomAnchor()
      followLiveRef.current = false
      setViewTarget(entryId)
    }
    window.addEventListener(TIMELINE_VIEW_ENTRY_EVENT, onViewEntry)
    return () => window.removeEventListener(TIMELINE_VIEW_ENTRY_EVENT, onViewEntry)
  }, [followLiveRef, clearSessionEntryBottom])

  // Reveal a pending view target: scroll when rendered, expand the virtual
  // window when loaded, or fetch a bounded read-only chunk when not loaded.
  // Any user interaction (wheel, sending a message, a newer request) cancels it.
  useLayoutEffect(() => {
    if (!viewTarget) return
    const seq = viewSeqRef.current
    const el = scrollRef.current
    if (el) {
      const entryId = viewTarget
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(entryId) : entryId
      const row = el.querySelector(`[data-session-entry-id="${escaped}"]`)
      if (row) {
        followLiveRef.current = false
        pendingAnchorRef.current = null
        clearSettleGuard()
        row.scrollIntoView(VIEW_JUMP_SCROLL)
        window.dispatchEvent(new Event('timeline-scroll'))
        viewSeqRef.current += 1
        // Remember the landing: if a later store replacement (e.g. a late
        // session-shell hydrate bind) removes the target from the store, the
        // self-heal effect below re-plans so the jump is not undone.
        viewLandedRef.current = { entryId, seq: viewSeqRef.current }
        setViewTarget(null)
        return
      }
    }

    const st = useUIStore.getState()
    const all = st.timelineItems
    const plan = planViewReveal(viewTarget, all, renderCountRef.current, st.historySessionFile)
    if (plan.kind === 'none' && plan.reason === 'covered' && el) {
      // The target is inside the render window, so its row is in the DOM — but
      // possibly without a data-session-entry-id (optimistic placeholder whose
      // entry id never arrived). Fall back to the item-id anchor so the click
      // still lands on the message instead of silently doing nothing.
      const targetItem = all.find(
        (it) => it.sessionEntryId === viewTarget || it.id === viewTarget,
      )
      const anchor = targetItem
        ? el.querySelector(`[data-item-id="${CSS.escape(String(targetItem.id))}"]`)
        : null
      if (anchor) {
        followLiveRef.current = false
        pendingAnchorRef.current = null
        clearSettleGuard()
        anchor.scrollIntoView(VIEW_JUMP_SCROLL)
        window.dispatchEvent(new Event('timeline-scroll'))
        viewSeqRef.current += 1
        viewLandedRef.current = { entryId: viewTarget, seq: viewSeqRef.current }
      }
      setViewTarget(null)
      return
    }
    if (plan.kind === 'scroll') {
      const needed = turnsForRows(all, plan.requiredRenderCount)
      setWindowTurns((turns) => Math.max(turns, needed), Math.max(steadyRows + 1, plan.requiredRenderCount))
      return
    }
    if (plan.kind === 'load') {
      // A different target must not wait for an obsolete request to finish.
      if (viewLoadRef.current?.seq === seq) return
      const sessionFile = st.historySessionFile
      if (!sessionFile) return
      const navToken = getSessionNavigationToken()
      const stillCurrent = () => isSessionNavigationCurrent(navToken) && seq === viewSeqRef.current &&
        sessionFilesEqual(useUIStore.getState().historySessionFile, sessionFile)
      const captured = viewTailSnapshotRef.current
      const tail = all.at(-1) ?? null
      const load = { entryId: plan.entryId, seq }
      viewLoadRef.current = load
      void loadViewRevealChunk({ sessionFile, entryId: plan.entryId, stillCurrent, captured, tail })
        .catch((error: unknown) => {
          console.error('[Timeline] view-entry load failed', error)
        })
        .finally(() => {
          if (viewLoadRef.current !== load) return
          viewLoadRef.current = null
          if (stillCurrent() && !useUIStore.getState().timelineItems.some((it) => it.sessionEntryId === load.entryId || it.id === load.entryId)) {
            setViewTarget(null)
          }
        })
    }
  }, [viewTarget, renderCount, items, historySessionFile])

  // Keeping the landed view-jump target stable while the window grows (older rows are
  // prepended above it) — the default bottom anchor must not win over an explicit jump.
  useLayoutEffect(() => {
    const landed = viewLandedRef.current
    if (!landed || !explicitViewJumpRef.current) return
    if (viewSeqRef.current !== landed.seq) return
    const el = scrollRef.current
    if (!el) return
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(landed.entryId) : landed.entryId
    const row = el.querySelector(`[data-session-entry-id="${escaped}"]`)
    if (!row) return
    pendingAnchorRef.current = null
    clearSettleGuard()
    row.scrollIntoView(VIEW_JUMP_SCROLL)
  }, [renderCount, visibleItems.length, historySessionFile, clearSettleGuard])

  // Self-heal: a view jump that already landed must survive a store replacement
  // that drops its target (late hydrate bind, focus re-bind, …). When the landed
  // entry vanishes from the store, re-plan the reveal instead of leaving the
  // viewport on unrelated content.
  useEffect(() => {
    const landed = viewLandedRef.current
    if (!landed) return
    if (viewSeqRef.current !== landed.seq) {
      viewLandedRef.current = null
      return
    }
    const present = useUIStore
      .getState()
      .timelineItems.some((it) => it.sessionEntryId === landed.entryId || it.id === landed.entryId)
    if (present) return
    viewLandedRef.current = null
    setViewTarget(landed.entryId)
  }, [items, viewTarget])

  // The scroll container is absent while a session shows its loading skeleton and appears
  // later without any of the deps below changing; track the node itself so registration and
  // listeners follow it (otherwise an older session opened from disk was never registered).
  const [scrollNode, setScrollNode] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (scrollRef.current !== scrollNode) setScrollNode(scrollRef.current)
  })

  useEffect(() => {
    const el = scrollNode
    registerTimelineScrollEl(el)
    if (!el) return () => registerTimelineScrollEl(null)
    let frame: number | null = null
    const notify = () => {
      if (frame != null) return
      frame = requestAnimationFrame(() => {
        frame = null
        closeTimelineContextMenu()
        window.dispatchEvent(new Event('timeline-scroll'))
      })
    }
    el.addEventListener('scroll', notify, { passive: true })
    const detachHoverGuard = attachTimelineScrollHoverGuard(el)
    // Upward wheel detaches live-follow immediately so stream growth never fights the user.
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY !== 0) {
        onUserScrollIntent(e.deltaY)
        // A manual upward scroll cancels any pending completion jump / session-entry bottom.
        if (e.deltaY < 0) {
          clearPendingCompletion()
          clearSessionEntryBottom()
        }
        // A pending/landed view jump yields to the user's own scroll.
        if (explicitViewJumpRef.current) {
          explicitViewJumpRef.current = false
          pendingAnchorRef.current = null
          clearSettleGuard()
        }
        viewSeqRef.current += 1
        viewLandedRef.current = null
        setViewTarget(null)
      }
    }
    el.addEventListener('wheel', onWheel, { passive: true })
    const onGesture = () => noteUserScroll()
    el.addEventListener('touchstart', onGesture, { passive: true })
    el.addEventListener('touchmove', onGesture, { passive: true })
    el.addEventListener('pointerdown', onGesture, { passive: true })
    el.addEventListener('keydown', onGesture)
    const ro = new ResizeObserver(notify)
    ro.observe(el)
    notify()
    return () => {
      if (frame != null) cancelAnimationFrame(frame)
      detachHoverGuard()
      registerTimelineScrollEl(null)
      el.removeEventListener('scroll', notify)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onGesture)
      el.removeEventListener('touchmove', onGesture)
      el.removeEventListener('pointerdown', onGesture)
      el.removeEventListener('keydown', onGesture)
      ro.disconnect()
    }
  }, [hasWorkspace, onUserScrollIntent, noteUserScroll, clearPendingCompletion, clearSessionEntryBottom, clearSettleGuard, historySessionFile, scrollNode])

  const renderCountRef = useRef(renderCount)
  renderCountRef.current = renderCount
  const windowTurnsRef = useRef(windowTurns)
  windowTurnsRef.current = windowTurns

  const [fetchingOlder, setFetchingOlder] = useState(false)
  const olderLoadSeqRef = useRef(0)

  useEffect(() => clearSettleGuard, [clearSettleGuard])

  const loadMoreHistory = useCallback((grow = true) => {
    const el = scrollRef.current
    // Concurrent click / scroll-triggered load guard (do not use scroll-anchor as a permanent lock).
    if (!el || fetchingOlder) return

    const st = useUIStore.getState()
    const current = renderCountRef.current
    const all = st.timelineItems
    const segs = splitTimelineRenderSegments(all, {
      streamingAssistantId: st.streamingAssistantId,
      agentRunning: st.runState.status === 'running',
    })

    const canFetchDisk =
      !!st.historySessionFile && st.historyLoadedCount < st.historyTotalCount
    const canRevealInMemory = current < segs.history.length

    if (!canFetchDisk && !canRevealInMemory) return

    // Prefer 0ms in-memory reveal when RAM already holds enough buffered rows to cover the
    // full step without hitting the end of loaded items (or when disk has nothing more).
    // When the step reaches the end of the RAM buffer and disk has older pages, fetch now so
    // one scroll/click seamlessly loads and reveals a full batch.
    if (grow && canRevealInMemory) {
      const maxStep = st.timelineVisibleTurns
      const targetTurns = nextTurnWindowStep(segs.history, windowTurnsRef.current, maxStep)
      const nextBudget = Math.max(rowBudget, current) + 56
      const revealedRows = Math.min(nextBudget, rowsForTurns(segs.history, targetTurns))
      const hitBufferCeiling = revealedRows >= segs.history.length
      if (!canFetchDisk || !hitBufferCeiling || current < requestedRows) {
        pendingAnchorRef.current = captureViewportAnchor(el)
        setWindowTurns(targetTurns, nextBudget)
        if (canFetchDisk && segs.history.length - revealedRows <= 36) {
          prefetchTimelineHistoryPage(st.historySessionFile!, st.historyLoadedCount)
        }
        return
      }
    }

    if (canFetchDisk) {
      const loadSeq = ++olderLoadSeqRef.current
      setFetchingOlder(true)
      const fetchStartScrollHeight = el.scrollHeight
      const offset = st.historyLoadedCount
      const sessionFile = st.historySessionFile!
      const navToken = getSessionNavigationToken()
      const stillCurrent = () => isSessionNavigationCurrent(navToken) &&
        sessionFilesEqual(useUIStore.getState().historySessionFile, sessionFile)
      void prependOlderTimelinePage(sessionFile, offset, SESSION_HISTORY_PAGE, {
        onBeforeCommit: ({ nextTimelineItems }) => {
          if (loadSeq !== olderLoadSeqRef.current || !stillCurrent()) return
          const curEl = scrollRef.current
          if (curEl) {
            // Capture the DOM viewport anchor at the exact commit instant (never stale across
            // async IPC, even if the user kept scrolling while the fetch was in flight).
            pendingAnchorRef.current = captureViewportAnchor(curEl, {
              fallbackScrollHeight: fetchStartScrollHeight,
            })
          }
          if (grow) {
            const latest = useUIStore.getState()
            const nextSegs = splitTimelineRenderSegments(nextTimelineItems, {
              streamingAssistantId: latest.streamingAssistantId,
              agentRunning: latest.runState.status === 'running',
            })
            const maxStep = latest.timelineVisibleTurns
            // Batched in the same tick as `useUIStore.setState` so prepend + window growth
            // land in ONE single atomic React commit (zero anchor wipe / zero jump).
            setWindowTurns((turns) => nextTurnWindowStep(nextSegs.history, turns, maxStep), Math.max(rowBudget, current) + 56)
          }
        },
      })
        .then(({ items: older, error, cancelled }) => {
          if (cancelled || !stillCurrent()) {
            if (loadSeq === olderLoadSeqRef.current) pendingAnchorRef.current = null
            return
          }
          if (error) {
            console.error('[Timeline] load older failed', error)
            pendingAnchorRef.current = null
            return
          }
          if (!older.length) pendingAnchorRef.current = null
        })
        .catch((error) => {
          if (!stillCurrent()) return
          console.error('[Timeline] load older failed', error)
          pendingAnchorRef.current = null
        })
        .finally(() => { if (loadSeq === olderLoadSeqRef.current) setFetchingOlder(false) })
    }
  }, [fetchingOlder, rowBudget, requestedRows, setWindowTurns])

  const visibleHeadId = visibleItems[0]?.id ?? null

  // Session switch resets viewport bookkeeping BEFORE any anchor restore effect can see a
  // stale anchor from the previous session, and arms the bottom anchor for the new one.
  const prevLayoutSessionRef = useRef<string | null | undefined>(undefined)
  useLayoutEffect(() => {
    const nextSessionFile = historySessionFile ?? null
    const previousSessionFile = prevLayoutSessionRef.current
    if (previousSessionFile === nextSessionFile) return
    prevLayoutSessionRef.current = nextSessionFile
    // A real session switch drops any explicit view jump from the leaving session.
    // First hydration (null → file) preserves a view jump requested during the skeleton.
    if (previousSessionFile != null) explicitViewJumpRef.current = false
    pendingAnchorRef.current = null
    clearSettleGuard()
    olderLoadSeqRef.current += 1
    setFetchingOlder(false)
    if (!nextSessionFile || explicitViewJumpRef.current) {
      clearSessionEntryBottom()
    } else {
      armSessionEntryBottom()
    }
  }, [historySessionFile, clearSettleGuard, clearSessionEntryBottom, armSessionEntryBottom])

  // Every content/window/layout commit during session entry pins to the latest row before
  // paint. This covers cold loads whose skeleton mounted before items, window growth, late
  // history completion (historyTotalCount/items arriving later) and async layout updates.
  useLayoutEffect(() => {
    if (!sessionEntryBottomPendingRef.current || explicitViewJumpRef.current) return
    if (completionPinPausedRef.current) return
    if (!historySessionFile || items.length === 0) return
    if (!followLiveRef.current) return
    const el = scrollRef.current
    if (!el) return
    cancelScheduledTimelineScrollToBottom(el)
    scrollTimelineToBottom(el)
  }, [
    historySessionFile,
    historyLoading,
    items.length,
    visibleItems.length,
    visibleHeadId,
    historyTotalCount,
    historyLoadedCount,
    windowTurns,
    rowBudget,
    followLiveRef,
  ])

  // Restore scroll anchor ONLY when the actually mounted DOM slice (`visibleItems`) prepends rows —
  // never prematurely on a store buffer update whose rows are still hidden outside the window.
  useLayoutEffect(() => {
    const el = scrollRef.current
    const anchor = pendingAnchorRef.current
    if (!el || anchor == null) return
    pendingAnchorRef.current = null
    clearSettleGuard()
    if (followLiveRef.current) {
      scheduleTimelineScrollToBottom(el)
      return
    }
    restoreViewportAnchor(el, anchor)
    settleGuardCleanupRef.current = startAnchorSettleGuard(
      el,
      contentRef.current,
      anchor,
      () => followLiveRef.current,
    )
  }, [visibleHeadId, visibleItems.length, clearSettleGuard, followLiveRef])

  // Reset the virtualization window only when the session file changes — not when
  // older messages are prepended (that changes items[0].id and must not reset).
  const prevSessionFileRef = useRef<string | null>(null)
  useEffect(() => {
    setWindowTurns(FIRST_PAINT_TURNS, 'reset')
    pendingAnchorRef.current = null
    clearSettleGuard()
    olderLoadSeqRef.current += 1
    setFetchingOlder(false)
    const prevFile = prevSessionFileRef.current
    prevSessionFileRef.current = historySessionFile ?? null
    // First hydration (null → file): keep a pending view jump so it re-plans
    // against the freshly loaded store. A real session switch drops the old jump
    // and cancels its in-flight fetch.
    if (prevFile != null) {
      viewSeqRef.current += 1
      viewLoadRef.current = null
      viewLandedRef.current = null
      explicitViewJumpRef.current = false
      setViewTarget(null)
    }
    const preserveViewJump = prevFile == null && explicitViewJumpRef.current
    if (preserveViewJump) {
      // An explicit view jump requested during initial loading owns the viewport.
      followLiveRef.current = false
      clearSessionEntryBottom()
    } else {
      followLiveRef.current = true
      armSessionEntryBottom()
    }
    const bottomFrame = requestAnimationFrame(() => {
      const el = scrollRef.current
      if (el && followLiveRef.current && !explicitViewJumpRef.current) scheduleTimelineScrollToBottom(el)
    })
    // Grow to the steady window once the small first commit has painted AND the entry fade has
    // settled (rows landing mid-fade re-layout and read as a second paint). Anchor the viewport so
    // rows added above do not move what the user is looking at.
    const growDelay = entryFadeSettledRef.current ? 0 : windowGrowDelayMs + 16
    let growTimer: number | null = null
    let growFrame = requestAnimationFrame(() => {
      growFrame = requestAnimationFrame(() => {
        growTimer = window.setTimeout(() => {
          growTimer = null
          const el = scrollRef.current
          if (el && !explicitViewJumpRef.current) pendingAnchorRef.current = captureViewportAnchor(el)
          setWindowTurns((turns) => Math.max(turns, useUIStore.getState().timelineVisibleTurns), steadyRows)
        }, growDelay)
      })
    })
    return () => {
      cancelAnimationFrame(bottomFrame)
      if (growFrame != null) cancelAnimationFrame(growFrame)
      if (growTimer != null) window.clearTimeout(growTimer)
    }
  }, [historySessionFile, followLiveRef, setWindowTurns, clearSettleGuard, armSessionEntryBottom, clearSessionEntryBottom])

  // Auto-fill only an actually underfilled viewport, at most once per navigation.
  // A duplicate/error response must not start an effect → cache → render loop.
  const autoFilledRef = useRef(false)
  useEffect(() => { autoFilledRef.current = false }, [historySessionFile])
  useEffect(() => {
    if (autoFilledRef.current || fetchingOlder || historyLoading || viewTarget || !historySessionFile ||
        historyLoadedCount >= historyTotalCount || items.length >= steadyRows || rowBudget < steadyRows) return
    const frame = requestAnimationFrame(() => {
      const el = scrollRef.current
      if (!el || !el.clientHeight || el.scrollHeight > el.clientHeight || viewLoadRef.current || autoFilledRef.current) return
      if (rowsForTurns(items, windowTurns) < items.length) return
      autoFilledRef.current = true
      loadMoreHistory(false)
    })
    return () => cancelAnimationFrame(frame)
  }, [fetchingOlder, historyLoading, viewTarget, historySessionFile, historyLoadedCount, historyTotalCount, items, windowTurns, rowBudget, loadMoreHistory])

  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    syncFollowFromScroll()
    if (!followLiveRef.current) {
      clearPendingCompletion()
      clearSessionEntryBottom()
    }
    const storeState = useUIStore.getState()
    const canFetch = !!storeState.historySessionFile && storeState.historyLoadedCount < storeState.historyTotalCount

    // Warm the next disk page silently in the approach zone before hitting the reveal threshold.
    if (
      !followLiveRef.current &&
      canFetch &&
      el.scrollTop >= TIMELINE_LOAD_OLDER_SCROLL_TOP_PX &&
      el.scrollTop < TIMELINE_LOAD_OLDER_SCROLL_TOP_PX * 2.4
    ) {
      const segs = splitTimelineRenderSegments(storeState.timelineItems, {
        streamingAssistantId: storeState.streamingAssistantId,
        agentRunning: storeState.runState.status === 'running',
      })
      if (segs.history.length - renderCountRef.current <= 36) {
        prefetchTimelineHistoryPage(storeState.historySessionFile!, storeState.historyLoadedCount)
      }
    }

    // Older history is loaded ONLY by the explicit "更早 N" button (and explicit view-jump
    // requests), never by scroll events. Reaching the top merely warms the page cache.
  }, [followLiveRef, loadMoreHistory, syncFollowFromScroll, clearPendingCompletion, clearSessionEntryBottom])

  // Structure-only fingerprint: stream text must not rebuild timings / rewind targets.
  const historyStructureEpoch = useMemo(
    () => segments.history.map(rowStructureKey).join('|'),
    [segments.history],
  )
  const liveStructureEpoch = useMemo(
    () => segments.liveHead.map(rowStructureKey).join('|'),
    [segments.liveHead],
  )
  const structureEpoch = `${historyStructureEpoch}||${liveStructureEpoch}`
  const editDisabled = isSessionTurnLive || readOnlySubagentPreview
  const activeEditingItemId =
    editingState &&
    editingState.sessionFile === (historySessionFile ?? null) &&
    !editDisabled
      ? editingState.itemId
      : null
  const onStartEditRow = readOnlySubagentPreview ? undefined : handleStartEdit
  const { leading, turns: turnGroups } = useMemo(
    () => groupDisplayBlocksByTurn(displayItems),
    [displayItems],
  )

  const rewindEntryByItemId = useMemo(() => {
    const map = new Map<string, string | undefined>()
    const raw = items as unknown as TimelineRawItem[]
    for (const row of raw) {
      if (row.type === 'user-message' || row.type === 'assistant-message') {
        map.set(row.id, resolveRewindTargetEntryId(raw, row))
      }
    }
    return map
    // Keyed on structureEpoch on purpose (not `items`): stream text must not rebuild the map.
  }, [structureEpoch])

  if (!hasWorkspace) {
    return (
      <EmptyState
        title={t('timeline:emptyWorkspace')}
        description={t('timeline:emptyHint')}
      />
    )
  }

  const historyLoadMiss =
    !historyLoading &&
    !!historySessionFile &&
    items.length === 0 &&
    historyTotalCount > 0
  const historyLoadFailed =
    !historyLoading &&
    !!historySessionFile &&
    items.length === 0 &&
    !!historyLoadError

  if (items.length === 0) {
    // Skeleton ONLY while explicitly loading. Do not treat "empty after rewind to first
    // message" (historyTotalCount=0, session still selected) as loading — that was a stuck spinner.
    if (historyLoading) {
      return <SessionOpenLoadingView key={historySessionFile ?? 'loading'} />
    }
    if (historyLoadFailed) {
      // A failed hydrate is not an empty conversation: keep a retry affordance instead of
      // showing the new-chat placeholder (which made a session look empty until re-opened).
      return (
        <EmptyState
          title={t('timeline:historyLoadFailed')}
          description={t('timeline:historyLoadFailedHint')}
        >
          <button
            type="button"
            className="mt-2 rounded-md border border-border/50 px-3 py-1.5 text-[12px] text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground"
            onClick={() => void reloadCurrentSessionData()}
          >
            {t('timeline:honestyReload')}
          </button>
        </EmptyState>
      )
    }
    if (historyLoadMiss) {
      return (
        <EmptyState
          title={t('timeline:historyIncomplete')}
          description={t('timeline:historyIncompleteHint', { count: historyTotalCount })}
        >
          <button
            type="button"
            className="mt-2 rounded-md border border-border/50 px-3 py-1.5 text-[12px] text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground"
            onClick={() => void reloadCurrentSessionData()}
          >
            {t('timeline:honestyReload')}
          </button>
        </EmptyState>
      )
    }
    return (
      <EmptyState
        title={isEphemeralEmpty ? t('timeline:newChat') : t('timeline:placeholder')}
        description={isEphemeralEmpty ? t('timeline:firstMessageHint') : t('timeline:emptyHint')}
      />
    )
  }

  const hiddenInMemory = Math.max(0, segments.history.length - renderCount)
  const hiddenOnServer = Math.max(0, historyTotalCount - historyLoadedCount)
  const hiddenCount = hiddenOnServer + hiddenInMemory
  const showHonestyBanner = shouldShowTimelineHonestyBanner({
    items: items as TimelineItem[],
    historyTotalCount,
    historyLoadedCount,
    historyLoading,
    historySessionFile,
  })

  const renderDisplayBlock = (
    block: TimelineDisplayItem,
    blockKey: string,
    opts?: {
      showMessageActions?: boolean
      floatingMessageActions?: boolean
      midTurnProse?: boolean
      allowBootPlaceholder?: boolean
    },
  ) => {
    const showMessageActions = opts?.showMessageActions !== false
    const floatingMessageActions = !!opts?.floatingMessageActions
    const midTurnProse = !!opts?.midTurnProse
    const rowAgentBoot = agentBoot && !!opts?.allowBootPlaceholder
    if (block.kind === 'tool-group') {
      const groupThinking = block.thinkingText?.trim() || ''
      const stableGroupKey = block.groupId || `tg-${block.tools[0]?.id || blockKey}`
      return (
        <Fragment key={stableGroupKey}>
          <div className="timeline-message-row timeline-activity-item">
            <ToolGroupSummary
              groupId={stableGroupKey}
              tools={block.tools as unknown as ToolTimelineItem[]}
              clusterChildren={block.children}
              thinkingText={groupThinking || undefined}
              foldedAssistantTexts={block.foldedAssistantTexts}
            />
          </div>
        </Fragment>
      )
    }
    const { item } = block
    if (item.type === 'tool-call') {
      return (
        <Fragment key={item.id || blockKey}>
          <div className="timeline-message-row timeline-activity-item">
            <ToolCallRow item={item as unknown as ToolTimelineItem} />
          </div>
        </Fragment>
      )
    }
    const rowEntryId = item.sessionEntryId as string | undefined
    const row = (
      <TimelineItemBase
        item={item}
        streaming={streamingAssistantId === item.id}
        agentBoot={rowAgentBoot}
        rewindEntryId={rewindEntryByItemId.get(item.id)}
        showMessageActions={showMessageActions}
        floatingMessageActions={floatingMessageActions}
        midTurnProse={midTurnProse}
        isEditing={activeEditingItemId === item.id}
        editDisabled={editDisabled}
        onStartEdit={onStartEditRow}
        onCancelEdit={handleCancelEdit}
      />
    )
    return rowEntryId ? (
      <div key={item.id || blockKey} data-session-entry-id={rowEntryId} data-item-id={item.id}>
        {row}
      </div>
    ) : (
      <div key={item.id || blockKey} data-item-id={item.id}>
        {row}
      </div>
    )
  }

  /**
   * Sibling keys must be unique: rows merged from several sources (disk pages, live cache,
   * worker reloads) can share an id, and duplicate React keys silently reorder/misplace rows
   * until a remount. Suffix repeats so each sibling list stays well-keyed.
   */
  const createKeyClaimer = () => {
    const used = new Set<string>()
    return (key: string): string => {
      if (!used.has(key)) {
        used.add(key)
        return key
      }
      let n = 1
      while (used.has(`${key}~${n}`)) n++
      const unique = `${key}~${n}`
      used.add(unique)
      return unique
    }
  }
  const claimTopKey = createKeyClaimer()

  /** Last assistant prose block id in a turn (or trailing interrupted leaf) — only that leaf gets message actions. */
  const lastProseIdInTurn = (blocks: TimelineDisplayItem[]): string | null => {
    let fallbackInterruptedId: string | null = null
    for (let index = blocks.length - 1; index >= 0; index--) {
      const block = blocks[index]
      if (block.kind !== 'single' || block.item.type !== 'assistant-message') continue
      if (String(block.item.text ?? '').trim()) {
        return block.item.id
      }
      if (
        !fallbackInterruptedId &&
        isInterruptedAssistantRow(
          block.item as {
            type?: string
            incomplete?: boolean
            stopReason?: string
            text?: string
            thinkingText?: string
          },
        )
      ) {
        fallbackInterruptedId = block.item.id
      }
    }
    return fallbackInterruptedId
  }

  return (
    <div ref={containerRef} data-pi-slot="timeline-viewport" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
    <OverlayScrollHost
      className="timeline-scroll-viewport timeline-scroll-with-dock min-h-0 flex-1 w-full"
      scrollClassName="timeline-scroll-with-dock-pane w-full"
      showOnPassiveScroll={false}
      scrollRef={scrollRef}
      onScroll={handleScroll}
    >
      <div
        ref={contentRef}
        data-pi-slot="timeline-column"
        // No React key: remounting the transcript on session switch dropped scroll anchors,
        // text selection and lazy-image state. `timeline-content-fade-in` is re-applied for one
        // frame after a real session switch (see the `entryFade` effect) so the CSS animation replays.
        className={cn(
          'chat-content-column py-4',
          entryFade.armed && historySessionFile != null && 'timeline-content-fade-in',
        )}
        // Un-armed (the single frame after a real switch): hold the new rows invisible so they are
        // never painted opaque before the fade restarts on the next frame.
        style={entryFade.armed || historySessionFile == null ? undefined : { opacity: 0 }}
      >
      {(hiddenCount > 0 || historyLoading || fetchingOlder) && (
        <button
          type="button"
          onClick={() => loadMoreHistory()}
          disabled={historyLoading || fetchingOlder}
          className="row-hover ui-enter mb-2 w-full rounded-lg py-2 text-center text-[11px] text-foreground-secondary hover:text-foreground disabled:opacity-60"
        >
          {historyLoading || fetchingOlder
            ? t('timeline:loadingOlder')
            : t('timeline:loadOlder', { count: hiddenCount })}
        </button>
      )}
      {showHonestyBanner && (
        <div
          className="ui-enter mb-2 flex items-center justify-between gap-2 rounded-md border border-[color:var(--status-warn)]/25 bg-[color:var(--status-warn)]/[0.06] px-2.5 py-1.5 text-[11px] text-foreground-secondary"
          role="status"
        >
          <span className="min-w-0 flex-1">{t('timeline:honestyBanner')}</span>
          <button
            type="button"
            className="shrink-0 rounded px-1.5 py-0.5 font-medium text-foreground hover:bg-[var(--bg-hover)]"
            onClick={() => void reloadCurrentSessionData()}
            disabled={historyLoading}
          >
            {t('timeline:honestyReload')}
          </button>
        </div>
      )}
      {leading.map((block, i) => {
        const isAssistantSingle = block.kind === 'single' && block.item.type === 'assistant-message'
        const leadLastId = lastProseIdInTurn(leading)
        const isLeadLast = isAssistantSingle && block.item.id === leadLastId
        const isLeadMidProse =
          isAssistantSingle && !isLeadLast && !!String(block.item.text ?? '').trim()
        return (
          <Fragment key={claimTopKey(block.kind === 'tool-group' ? block.groupId : block.item.id || `lead-${i}`)}>
            {renderDisplayBlock(block, `lead-${i}`, {
              showMessageActions: isLeadLast || isLeadMidProse,
              floatingMessageActions: isLeadMidProse,
              midTurnProse: isLeadMidProse,
              allowBootPlaceholder: isSessionTurnLive && turnGroups.length === 0 && i === leading.length - 1,
            })}
          </Fragment>
        )
      })}
      {/* History paging can start mid-turn, leaving that turn's tail in `leading` above the
          first mounted user message; still surface its present deliverables card there. */}
      {leading.length > 0 && !isSessionTurnLive ? (
        <TurnOutputFilesBlock blocks={leading} />
      ) : null}
      {turnGroups.map((turn, turnIndex) => {
        const isLiveTurn =
          turnIndex === turnGroups.length - 1 &&
          (!!streamingAssistantId || agentRunning || sessionChrome.phase === 'waiting_ui')
        const turnLastProseId = lastProseIdInTurn(turn.blocks)
        const claimBlockKey = createKeyClaimer()
        return (
          <div
            key={claimTopKey(turn.turnId)}
            data-pi-slot="timeline-turn"
            className="timeline-turn-group"
            data-turn-id={turn.turnId}
            data-live={isLiveTurn ? 'true' : 'false'}
          >
            {(() => {
              const userEntryId = turn.userItem.sessionEntryId as string | undefined
              const userRow = (
                <TimelineItemBase
                  item={turn.userItem as unknown as TimelineRawItem}
                  streaming={false}
                  agentBoot={false}
                  rewindEntryId={rewindEntryByItemId.get(String(turn.userItem.id))}
                  showMessageActions
                  isEditing={activeEditingItemId === turn.userItem.id}
                  editDisabled={editDisabled}
                  onStartEdit={onStartEditRow}
                  onCancelEdit={handleCancelEdit}
                />
              )
              return userEntryId ? (
                <div data-session-entry-id={userEntryId} data-item-id={turn.userItem.id}>
                  {userRow}
                </div>
              ) : (
                <div data-item-id={turn.userItem.id}>{userRow}</div>
              )
            })()}
            {turn.blocks.map((block, bi) => {
              const isAssistantSingle =
                block.kind === 'single' && block.item.type === 'assistant-message'
              const isLastProse =
                !isLiveTurn && isAssistantSingle && block.item.id === turnLastProseId
              // Mid-turn assistant prose messages also expose a zero-gap floating hover bar
              // so every persisted assistant block can be edited or copied in place.
              const isMidTurnProse =
                !isLiveTurn &&
                isAssistantSingle &&
                !isLastProse &&
                !!String(block.item.text ?? '').trim()
              const blockKey =
                block.kind === 'tool-group'
                  ? block.groupId
                  : block.kind === 'single'
                    ? block.item.id
                    : `${turn.turnId}-b${bi}`
              return (
                <Fragment key={claimBlockKey(blockKey || `${turn.turnId}-b${bi}`)}>
                  {renderDisplayBlock(block, blockKey, {
                    showMessageActions: isLastProse || isMidTurnProse,
                    floatingMessageActions: isMidTurnProse,
                    midTurnProse: isMidTurnProse,
                    allowBootPlaceholder: isLiveTurn && bi === turn.blocks.length - 1,
                  })}
                </Fragment>
              )
            })}
            {/* The live turn has nothing to show yet (its optimistic reply row is dropped when
                the view is rebuilt after a switch back): keep the waiting slot visible. */}
            {isLiveTurn && turn.blocks.length === 0 && (agentBoot || agentRunning) ? (
              <div className="timeline-message-row timeline-activity-item">
                <ReplyPlaceholder
                  startedAt={Number(turn.userItem.timestamp ?? 0) || undefined}
                  labelSeed={String(turn.turnId)}
                />
              </div>
            ) : null}
            {/* Cursor-style files card: only on the last completed turn.
                Older turns never keep a card; a new live turn hides this until done. */}
            {turnIndex === turnGroups.length - 1 && !isLiveTurn ? (
              <TurnActivityBlock blocks={turn.blocks} />
            ) : null}
            {!isLiveTurn ? <TurnOutputFilesBlock blocks={turn.blocks} /> : null}
          </div>
        )
      })}
      {leading.length === 0 &&
        turnGroups.length === 0 &&
        displayItems.map((block, i) => {
          const isAssistantSingle = block.kind === 'single' && block.item.type === 'assistant-message'
          const orphanLastId = lastProseIdInTurn(displayItems)
          const isOrphanLast = isAssistantSingle && block.item.id === orphanLastId
          const isOrphanMidProse =
            isAssistantSingle && !isOrphanLast && !!String(block.item.text ?? '').trim()
          return renderDisplayBlock(block, `orphan-${i}`, {
            showMessageActions: isOrphanLast || isOrphanMidProse,
            floatingMessageActions: isOrphanMidProse,
            midTurnProse: isOrphanMidProse,
            allowBootPlaceholder: isSessionTurnLive && i === displayItems.length - 1,
          })
        })}
      {/*
        Stream tail pad: while agent is live, leave blank room under the last bubble so
        new tokens grow into empty space instead of constantly shoving the viewport.
        Static sessions keep a small spacer only.
      */}
      <div
        className="timeline-stream-tail-pad shrink-0"
        style={{
          height:
            agentRunning || streamingAssistantId != null
              ? TIMELINE_STREAM_TAIL_PAD_PX
              : 16,
        }}
        aria-hidden
      />
      </div>
    </OverlayScrollHost>
    <TimelineSelectionToolbar
      containerRef={containerRef}
      contentRef={contentRef}
      scrollRef={scrollRef}
      canQuote={canQuote}
    />
    <TimelineBottomAnchorButton
      key={historySessionFile}
      scrollRef={scrollRef}
      contentRef={contentRef}
      followLiveRef={followLiveRef}
    />
    <TimelineContextMenuHost />
    </div>
  )
}

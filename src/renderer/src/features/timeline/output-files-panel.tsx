import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ChevronDown, Copy, FileText, FolderOpen } from '@renderer/components/icons'
import { AnimatedCollapse } from '@renderer/components/ui/animated-collapse'
import { cn } from '@renderer/lib/utils'
import type { ToolTimelineItem } from '@renderer/stores/ui-store-types'
import type { TimelineDisplayItem } from './timeline-display-items'
import { openTimelineFile, revealTimelineFile } from './open-timeline-file'

const COLLAPSED_COUNT = 4

export interface OutputFileItem {
  path: string
  name: string
}

function baseName(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return normalized.split('/').filter(Boolean).pop() || path
}

function isLocalFilePath(path: string): boolean {
  const value = path.trim()
  if (!value || /^(?:https?|data|blob):/i.test(value)) return false
  return !/[\u0000-\u001f\u007f]/.test(value)
}

function collectToolsFromBlocks(blocks: readonly TimelineDisplayItem[]): ToolTimelineItem[] {
  const tools: ToolTimelineItem[] = []
  for (const block of blocks) {
    if (block.kind === 'tool-group') {
      for (const tool of block.tools) tools.push(tool as unknown as ToolTimelineItem)
    } else if (block.kind === 'single' && block.item.type === 'tool-call') {
      tools.push(block.item as unknown as ToolTimelineItem)
    }
  }
  return tools
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed.startsWith('{')) return null
    try {
      const parsed: unknown = JSON.parse(trimmed)
      return recordOf(parsed)
    } catch {
      return null
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** Normalize files declared by a `present` tool call (args or stored details). */
function presentedFiles(tool: ToolTimelineItem): OutputFileItem[] {
  const files: OutputFileItem[] = []
  const seen = new Set<string>()
  const collect = (value: unknown) => {
    const filesField = recordOf(value)?.files
    if (!Array.isArray(filesField)) return
    for (const entry of filesField) {
      const rec = recordOf(entry)
      const raw = typeof rec?.path === 'string' ? rec.path.trim() : ''
      if (!raw || !isLocalFilePath(raw)) continue
      const key = raw.replace(/\\/g, '/')
      if (seen.has(key)) continue
      seen.add(key)
      files.push({ path: raw, name: baseName(raw) })
    }
  }
  collect(tool.toolDetails)
  if (files.length === 0) collect(tool.toolArgs)
  return files
}

/**
 * Collect the files explicitly delivered by this turn's `present` tool calls.
 * Mirrors DeepSeek Harness deliverables: only explicit present declarations become output files;
 * intermediate scripts, raw downloads, temp files, source edits, and final-reply mentions do not.
 */
export function collectTurnOutputFiles(blocks: readonly TimelineDisplayItem[]): OutputFileItem[] {
  const files: OutputFileItem[] = []
  const seen = new Set<string>()
  for (const tool of collectToolsFromBlocks(blocks)) {
    if (tool.isError) continue
    if ((tool.toolName || '').toLowerCase() !== 'present') continue
    for (const file of presentedFiles(tool)) {
      const key = file.path.replace(/\\/g, '/')
      if (seen.has(key)) continue
      seen.add(key)
      files.push(file)
    }
  }
  return files
}

function fileTypeLabel(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  return name.slice(dot + 1).toUpperCase().slice(0, 5)
}

function OutputFileCard({ file }: { file: OutputFileItem }) {
  const { t } = useTranslation()
  const copyPath = () => {
    void navigator.clipboard.writeText(file.path).then(() => {
      toast.success(t('composer:outputFilesCopied'))
    }).catch(() => {})
  }
  const ext = fileTypeLabel(file.name)
  return (
    <div
      className="group flex min-w-0 items-center gap-2.5 rounded-lg border border-border/55 bg-[var(--bg-1)]/85 px-2.5 py-2 transition-colors hover:bg-[var(--bg-hover)]"
      data-output-file={file.path}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border/45 bg-[var(--bg-2)]/55 text-foreground-secondary" aria-hidden>
        <FileText className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => void openTimelineFile(file.path)}
          title={file.path}
          className="block max-w-full truncate text-left text-[12.5px] font-medium text-foreground hover:underline"
        >
          {file.name}
        </button>
        {ext ? (
          <div className="truncate text-[10px] text-foreground-secondary/65" title={file.path}>
            {ext}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={() => void openTimelineFile(file.path)}
          className="rounded-md border border-border/60 bg-[var(--bg-1)] px-2 py-0.5 text-[11px] text-foreground transition-colors hover:bg-[var(--bg-hover)]"
        >
          {t('composer:outputFilesOpen')}
        </button>
        <button
          type="button"
          onClick={() => void revealTimelineFile(file.path)}
          title={t('composer:outputFilesReveal')}
          aria-label={`${t('composer:outputFilesReveal')}: ${file.name}`}
          className="flex h-6 w-6 items-center justify-center rounded-md text-foreground-secondary transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
        >
          <FolderOpen className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={copyPath}
          title={t('composer:outputFilesCopyPath')}
          aria-label={`${t('composer:outputFilesCopyPath')}: ${file.name}`}
          className="flex h-6 w-6 items-center justify-center rounded-md text-foreground-secondary transition-colors hover:bg-[var(--bg-hover)] hover:text-foreground"
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}

/** Per-turn output files card at the end of a completed conversation turn. */
export function TurnOutputFilesBlock({ blocks }: { blocks: readonly TimelineDisplayItem[] }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const files = useMemo(() => collectTurnOutputFiles(blocks), [blocks])
  if (files.length === 0) return null
  const collapsible = files.length > COLLAPSED_COUNT
  const shown = collapsible && !expanded ? files.slice(0, COLLAPSED_COUNT) : files
  return (
    <div
      data-pi-slot="turn-output-files"
      className="ui-enter mt-1.5 mb-0.5 flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-w-0 items-center gap-1.5 px-0.5 text-[11px] text-foreground-secondary/75">
        <span className="font-medium">{t('composer:outputFilesTitle', { count: files.length })}</span>
      </div>
      <div className={cn('grid min-w-0 gap-2', files.length === 1 ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2')}>
        {shown.map((file) => (
          <OutputFileCard key={file.path} file={file} />
        ))}
      </div>
      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="self-center inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-foreground-secondary hover:bg-[var(--bg-hover)] hover:text-foreground"
        >
          <span>
            {expanded
              ? t('composer:outputFilesCollapse')
              : t('composer:outputFilesExpand')}
          </span>
          <ChevronDown className={cn('h-3 w-3 transition-transform', expanded && 'rotate-180')} />
        </button>
      )}
    </div>
  )
}

// Tool card template renderers (兼容层 v2).
// 通用模板，由 adapter.toolCard.template 声明调用：media/list/tree/kv/default。
// 不含任何插件名分支；所有结构化字段抽取走 adapter.toolCard.fields 或通用 details 扫描。
import { useEffect, useState, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import i18n from '@renderer/lib/i18n'
import { sanitizeHtml } from '@renderer/lib/sanitize'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { syntaxHighlight } from '@renderer/lib/syntax-highlight'
import { FileText } from '@renderer/components/icons'
import { openTimelineFile as open, revealTimelineFile as reveal } from './open-timeline-file'
import { MarkdownLink } from './markdown-link'
import { useImagePreview } from './use-image-preview'
import { renderNativeToolPreview } from './tool-previews'
import { TreeToolCard } from './tree-tool-card'
import { applyToolCardFields } from '@extension-compat/json-path'
import { resolveToolCardDef } from './tool-card-registry'
import { localFilePathFromHref } from '@renderer/lib/open-workspace-path'
import { resolveFsPathAgainstRoot } from '@renderer/features/workspace-files/path-utils'
import { isKnownBareFileName, PROSE_ABSOLUTE_PATH_RE } from './file-kind'

export interface ToolItem {
  id?: string
  toolCallId?: string
  toolName?: string
  toolOutput?: string
  toolDetails?: unknown
  toolArgs?: unknown
  toolPhase?: string
  toolStatusLine?: string
  isError?: boolean
}

type ToolCardComponent = ComponentType<{ item: ToolItem; adapterId?: string }>

// ── helpers (shared across templates) ──

interface ToolOutput {
  content?: unknown
  text?: unknown
  images?: unknown
  result?: unknown
  [key: string]: unknown
}

function parseOutput(out: string): ToolOutput | null {
  if (!out) return null
  try { return JSON.parse(out) } catch { return null }
}

function extractText(out: string, parsed = parseOutput(out)): string {
  if (Array.isArray(parsed?.content)) {
    return parsed.content.filter(c => c?.type === 'text').map(c => c.text || '').join('\n')
  }
  if (typeof parsed?.text === 'string') return parsed.text
  if (typeof parsed?.output === 'string') return parsed.output
  if (typeof parsed?.result === 'string') return parsed.result
  return out
}

export interface Asset { path?: string; url?: string; name?: string; label?: string }

const ABSOLUTE_ASSET_RE = /^[/\\]|^[a-zA-Z]:[/\\]/
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/
const REMOTE_URL_RE = /^(?:https?|data|blob):/i
const ASSET_PATH_KEYS = [
  'file', 'path', 'filePath', 'file_path', 'image', 'imagePath', 'image_path',
  'outputPath', 'output_path', 'savedPath', 'saved_path', 'filename', 'fileName',
  'outputFile', 'output_file', 'localPath', 'local_path', 'resultPath', 'result_path',
] as const
const ASSET_ARRAY_KEYS = ['paths', 'images', 'media', 'files'] as const
const ASSET_CONTAINER_KEYS = ['result', 'parsed', 'data', 'output', 'content'] as const
const BASE_DIR_KEYS = [
  'cwd', 'workdir', 'workingDirectory', 'working_directory', 'directory', 'dir',
  'basePath', 'base_path', 'workspace', 'outputDir', 'output_dir', 'outputDirectory', 'output_directory',
  'outDir', 'out_dir',
] as const

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed.startsWith('{')) return null
    try { return asRecord(JSON.parse(trimmed)) } catch { return null }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function isAbsoluteAssetPath(path: string): boolean {
  return ABSOLUTE_ASSET_RE.test(path)
}

/** Decode local file URIs and percent-encoded paths; leave ordinary paths byte-for-byte intact. */
function normalizeAssetPath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null
  if (/^file:/i.test(trimmed)) {
    const local = localFilePathFromHref(trimmed)
    return local && !CONTROL_CHARS_RE.test(local) ? local : null
  }
  if (/%[0-9a-fA-F]{2}/.test(trimmed)) {
    try {
      const decoded = decodeURIComponent(trimmed)
      if (decoded && !CONTROL_CHARS_RE.test(decoded)) return decoded
    } catch { /* Malformed escapes stay literal. */ }
  }
  return trimmed
}

/** Reject prose/commands that happen to sit in a path-shaped field without looking like a file. */
function looksLikePathValue(value: string): boolean {
  if (value.length > 1024 || /[<>"|*?]/.test(value)) return false
  if (/[/\\]/.test(value)) return true
  return /\.[a-zA-Z0-9]{1,16}$/.test(value) || /^[\p{L}\p{N}_.-]+$/u.test(value)
}

function assetBaseName(path: string): string {
  const raw = path.split(/[/\\]/).pop() || path
  if (/%[0-9a-fA-F]{2}/.test(raw)) {
    try { return decodeURIComponent(raw) } catch { /* keep raw */ }
  }
  return raw
}

function combineAssetPath(baseDir: string, relativePath: string): string {
  return resolveFsPathAgainstRoot(relativePath, baseDir) ?? `${baseDir.replace(/[/\\]+$/, '')}/${relativePath.replace(/^[/\\]+/, '')}`
}

function isBaseDirValue(path: string): boolean {
  if (!path || path.length > 1024 || CONTROL_CHARS_RE.test(path)) return false
  if (REMOTE_URL_RE.test(path) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) return false
  if (isAbsoluteAssetPath(path)) return true
  // Relative output directories such as `.image-gen`, `./out` or `output/`.
  return /^\.{1,2}(?:[\\/]|$)/.test(path) || /[\\/]$/.test(path) || /^\.?[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(path)
}

function collectBaseDirs(value: unknown, out: string[], depth = 0): void {
  if (depth > 4) return
  const rec = asRecord(value)
  if (!rec) return
  for (const key of BASE_DIR_KEYS) {
    const raw = rec[key]
    if (typeof raw !== 'string') continue
    const path = normalizeAssetPath(raw)
    if (path && isBaseDirValue(path)) out.push(path)
  }
  for (const key of ASSET_CONTAINER_KEYS) collectBaseDirs(rec[key], out, depth + 1)
}

function findBaseDirInText(text: string): string[] {
  if (!text) return []
  const found: string[] = []
  const re = /(?:^|[\s,;:：])(?:cwd|workdir|working[_ -]?directory|directory|base[_ -]?path|workspace|(?:output|out)[_ -]?dir(?:ectory)?|输出目录|工作目录)\s*[:=：]\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s,;，。；]+))/gi
  for (const match of text.matchAll(re)) {
    const raw = match[1] ?? match[2] ?? match[3]
    if (!raw) continue
    const path = normalizeAssetPath(raw)
    if (path && isBaseDirValue(path)) found.push(path)
  }
  return found
}

/** Collect image/file assets from toolDetails + args + output (generic: file/path/*Path/paths/images/media/files). */
export function collectAssets(
  details: unknown,
  text: string,
  parsed: ToolOutput | null,
  args?: unknown,
): Asset[] {
  const assets: Asset[] = []
  const seen = new Set<string>()
  const baseDirCandidates: string[] = []
  collectBaseDirs(details, baseDirCandidates)
  collectBaseDirs(parsed, baseDirCandidates)
  collectBaseDirs(args, baseDirCandidates)
  baseDirCandidates.push(...findBaseDirInText(text))
  const baseDir = baseDirCandidates.find(isAbsoluteAssetPath) ?? baseDirCandidates[0]

  const push = (a: Asset) => {
    const path = typeof a.path === 'string' ? a.path : undefined
    const url = typeof a.url === 'string' ? a.url : undefined
    const key = path || url
    if (!key) return
    if (path && !isAbsoluteAssetPath(path)) {
      const rel = path.replace(/^\.?[/\\]+/, '')
      if (assets.some((existing) => existing.path && isAbsoluteAssetPath(existing.path) &&
        (existing.path.endsWith(`/${rel}`) || existing.path.endsWith(`\\${rel}`)))) return
    }
    if (seen.has(key)) {
      if (a.label) {
        const existing = assets.find((asset) => asset.path === path || asset.url === url)
        if (existing && !existing.label) existing.label = a.label
      }
      return
    }
    if (path && isAbsoluteAssetPath(path)) {
      const rel = path.replace(/^.*[/\\]/, '')
      const index = assets.findIndex((existing) => existing.path && !isAbsoluteAssetPath(existing.path) &&
        assetBaseName(existing.path) === rel && (path.endsWith(`/${existing.path.replace(/^\.?[/\\]+/, '')}`) || path.endsWith(`\\${existing.path.replace(/^\.?[/\\]+/, '')}`)))
      if (index >= 0) {
        const previous = assets[index]
        seen.delete(previous.path!)
        seen.add(path)
        assets[index] = {
          path,
          url: url ?? previous.url,
          name: typeof a.name === 'string' ? a.name : assetBaseName(path),
          label: a.label ?? previous.label,
        }
        return
      }
    }
    seen.add(key)
    const name = typeof a.name === 'string' ? a.name : path ? assetBaseName(path) : undefined
    assets.push({ path, url, name, label: a.label })
  }

  const pushPath = (raw: string, label?: string) => {
    const normalized = normalizeAssetPath(raw)
    if (!normalized || REMOTE_URL_RE.test(normalized) || !looksLikePathValue(normalized)) return
    let path = normalized
    if (!isAbsoluteAssetPath(path) && baseDir) {
      const base = baseDir.replace(/[\\/]+$/, '')
      const already = path.replace(/^\.?[\\/]+/, '').startsWith(`${base.replace(/^\.?[\\/]+/, '')}/`) ||
        path.replace(/^\.?[\\/]+/, '').startsWith(`${base.replace(/^\.?[\\/]+/, '')}\\`)
      if (!already) path = combineAssetPath(baseDir, path)
    }
    push({ path, label })
  }

  const pushUrl = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return
    if (/^file:/i.test(trimmed)) {
      pushPath(trimmed)
      return
    }
    push({ url: trimmed, name: 'url' })
  }

  const visited = new WeakSet<object>()
  const scanValue = (value: unknown, key: string, label?: string, depth = 0) => {
    if (typeof value === 'string') {
      if (key === 'url') pushUrl(value)
      else if (key === 'image' && /^https?:\/\//i.test(value.trim())) push({ url: value.trim(), name: 'image' })
      else if (key === 'content' && !/[/\\]/.test(value) && !isKnownBareFileName(value)) return
      else pushPath(value, label)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') scanValue(item, key, label, depth + 1)
        else {
          const rec = asRecord(item)
          if (rec) scanRecord(rec, depth + 1)
        }
      }
      return
    }
    const rec = asRecord(value)
    if (rec) scanRecord(rec, depth + 1)
  }

  const scanRecord = (rec: Record<string, unknown> | null, depth = 0) => {
    if (!rec || depth > 4 || visited.has(rec)) return
    visited.add(rec)
    for (const key of ASSET_PATH_KEYS) {
      if (key in rec) scanValue(rec[key], key, undefined, depth)
    }
    if (typeof rec.url === 'string') pushUrl(rec.url)
    for (const key of ASSET_ARRAY_KEYS) {
      if (key in rec) scanValue(rec[key], key, undefined, depth)
    }
    for (const key of ASSET_CONTAINER_KEYS) {
      if (!(key in rec)) continue
      const child = rec[key]
      if (Array.isArray(child)) scanValue(child, key, undefined, depth)
      else if (asRecord(child)) scanRecord(asRecord(child), depth + 1)
    }
  }

  scanRecord(asRecord(details))
  scanRecord(asRecord(parsed))

  if (text) {
    const isErrorText = /No such file|ENOENT|not found|does not exist|No such directory/i.test(text)
    const label = i18n.t('timeline:toolAnalyzedImage')
    const filenameRe = /filename\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|((?:[a-zA-Z]:)?[/\\][^\s,;，。；]+))/gi
    for (const match of text.matchAll(filenameRe)) {
      const raw = match[1] ?? match[2] ?? match[3]
      if (!raw) continue
      const candidate = normalizeAssetPath(raw)
      if (!candidate) continue
      if (isErrorText && !isAbsoluteAssetPath(candidate)) continue
      pushPath(raw, label)
    }
    const fileUriRe = /file:\/\/[^\s"'<>]+/gi
    for (const match of text.matchAll(fileUriRe)) {
      const raw = match[0].replace(/[,;，。；、]+$/, '')
      pushPath(raw, label)
    }
    const proseRe = new RegExp(PROSE_ABSOLUTE_PATH_RE.source, PROSE_ABSOLUTE_PATH_RE.flags)
    for (const match of text.matchAll(proseRe)) pushPath(match[0])
    // A result that only names the produced file still lives under an explicit output directory.
    if (baseDir && !isErrorText) {
      const bareRe = /(?<![\w./\\-])([\p{L}\p{N}_.-]+\.[a-zA-Z][a-zA-Z0-9]{0,7})(?![\w])/gu
      for (const match of text.matchAll(bareRe)) {
        const name = match[1]
        if (!name || !isKnownBareFileName(name)) continue
        if (assets.some((asset) => asset.path && isAbsoluteAssetPath(asset.path) && assetBaseName(asset.path) === name)) continue
        pushPath(name)
      }
    }
  }

  return assets
}

function InlineImage({ path, workspaceRoot, adapterId }: { path: string; workspaceRoot: string | null; adapterId?: string }) {
  const { t } = useTranslation()
  // Never start image I/O on a previous workspace's preference or before the first read.
  const [enabled, setEnabled] = useState(!adapterId)
  useEffect(() => {
    if (!adapterId) return
    const workspaceId = workspaceRoot ?? ''
    let active = true
    void ipcClient.invoke('adapter.config.get', { adapterId, workspaceId }).then((result) => {
      if (active && result?.view) setEnabled(result.view.showInlinePreview !== false && !result.view.__configFileError)
    }).catch(() => { /* Unreadable preferences: keep file actions, don't auto-load the image. */ })
    const onSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId: string; adapterId: string; enabled: boolean }>).detail
      if (detail.workspaceId !== workspaceId || detail.adapterId !== adapterId) return
      active = false
      setEnabled(detail.enabled)
    }
    window.addEventListener('pi-desktop:inline-preview-changed', onSaved)
    return () => {
      active = false
      window.removeEventListener('pi-desktop:inline-preview-changed', onSaved)
    }
  }, [adapterId, workspaceRoot])
  const src = useImagePreview(workspaceRoot, enabled ? path : null)
  if (!enabled) return null
  if (src === null) return <div className="text-[10px] text-muted-foreground/50">{t('timeline:toolPreviewUnavailable')}</div>
  if (!src) return <div className="h-24 animate-pulse rounded-md bg-muted/40" />
  return <img src={src} alt="" className="max-h-48 max-w-full rounded-md border border-border/50 object-contain" />
}

function ToolAssetRows({ assets, className }: { assets: Asset[]; className?: string }) {
  const { t } = useTranslation()
  if (assets.length === 0) return null
  return (
    <div className={className ?? 'space-y-2'}>
      {assets.map((a, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2 text-[11px]">
          {a.label && <span className="text-muted-foreground">{a.label}</span>}
          {a.url && <MarkdownLink href={a.url} className="font-mono text-primary hover:underline">{a.url}</MarkdownLink>}
          {a.path && (
            <>
              <MarkdownLink
                href={a.path}
                assumeFileExists
                title={a.path}
                className="font-mono text-muted-foreground hover:text-primary hover:underline truncate max-w-[240px]"
              >
                {a.name || a.path}
              </MarkdownLink>
              <button type="button" onClick={() => open(a.path!)} className="text-[10px] text-primary hover:underline">{t('timeline:toolOpen')}</button>
              <button type="button" onClick={() => reveal(a.path!)} className="text-[10px] text-muted-foreground hover:text-foreground">{t('timeline:toolRevealFolder')}</button>
            </>
          )}
          {!a.path && !a.url && a.name && <span className="font-mono text-muted-foreground">{a.name}</span>}
        </div>
      ))}
    </div>
  )
}

// ── media template (image_gen / image_review / analyze_image / multimodal) ──
const MediaTemplate: ToolCardComponent = ({ item, adapterId }) => {
  const workspace = useUIStore((s) => s.currentWorkspace)
  const out = item.toolOutput || ''
  const parsed = parseOutput(out)
  const textSummary = extractText(out, parsed)
  const assets = collectAssets(item.toolDetails, textSummary, parsed, item.toolArgs)
  const previewPath = assets.find((a) => a.path)?.path

  return (
    <div className="mt-1 space-y-2 rounded-md border border-border/35 p-2">
      {previewPath && <InlineImage key={JSON.stringify([workspace, adapterId])} path={previewPath} workspaceRoot={workspace} adapterId={adapterId} />}
      {assets.length === 0 && !textSummary && (
        <div className="text-[11px] text-muted-foreground/50">—</div>
      )}
      <ToolAssetRows assets={assets} className="space-y-2" />
      {textSummary && (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/30 p-2 text-[10px] text-muted-foreground" style={{ background: 'color-mix(in srgb, var(--bg-2) 45%, transparent)' }}>
          {textSummary}
        </pre>
      )}
    </div>
  )
}

// Generic tree renderer selected exclusively by adapter.toolCard.template.
const TreeTemplate: ToolCardComponent = ({ item }) => <TreeToolCard item={item} className="mt-1" />

// ── list template (search / docs_search / web_fetch etc.) ──
// Generic: render a list of items (sources/results) + metadata; in-progress status from toolStatusLine.
const ListTemplate: ToolCardComponent = ({ item }) => {
  const { t } = useTranslation()
  const details = item.toolDetails as Record<string, unknown> | null | undefined
  const isRunning = item.toolPhase === 'start' || item.toolPhase === 'update'
  const statusLine = item.toolStatusLine
  const meta: { label: string; value: unknown }[] = []
  if (details?.session_id) meta.push({ label: 'session', value: details.session_id })
  if (details?.sources_count != null) meta.push({ label: t('timeline:toolSources'), value: details.sources_count })
  if (details?.returned_sources_count != null) meta.push({ label: t('timeline:toolReturned'), value: details.returned_sources_count })
  if (details?.profile) meta.push({ label: 'profile', value: details.profile })
  if (details?.mode) meta.push({ label: 'mode', value: details.mode })
  if (details?.model) meta.push({ label: 'model', value: details.model })

  return (
    <div className="mt-1 space-y-2 rounded-md border border-border/35 p-2">
      {isRunning && statusLine ? (
        <div className="text-[11px] text-foreground-secondary/70 animate-tool-live-pulse">
          {statusLine}
        </div>
      ) : null}
      {meta.length > 0 && (
        <div className="flex flex-wrap gap-2 text-[10px] text-muted-foreground">
          {meta.map((m, i) => (
            <span key={i} className="rounded-sm px-1.5 py-0.5 font-mono" style={{ background: 'color-mix(in srgb, var(--bg-2) 50%, transparent)' }}>
              <span className="text-muted-foreground/55">{m.label}</span>{' '}
              <span className="text-foreground/70">{String(m.value)}</span>
            </span>
          ))}
        </div>
      )}
      <ToolTextOutput item={item} />
    </div>
  )
}

// ── kv template (ask_user_question structured preview) ──
const KvTemplate: ToolCardComponent = ({ item }) => {
  const cardDef = resolveToolCardDef(item.toolName)
  const mapped = applyToolCardFields(
    { args: item.toolArgs, details: item.toolDetails, output: item.toolOutput },
    cardDef?.fields,
  )
  let parsed: { questions?: unknown; input?: { questions?: unknown } } | null = null
  try {
    parsed = typeof item.toolOutput === 'string' ? JSON.parse(item.toolOutput) : (item.toolOutput as unknown as typeof parsed)
  } catch {
    parsed = null
  }
  const args = item.toolArgs as { questions?: unknown } | undefined
  const questions = mapped.questions ?? parsed?.questions ?? parsed?.input?.questions ?? args?.questions
  if (!Array.isArray(questions) || questions.length === 0) {
    return <ToolTextOutput item={item} />
  }
  return (
    <div className="mt-1 space-y-2 rounded-md border border-border/35 p-2">
      {(questions as Array<{ question?: string; options?: Array<{ label?: string }> }>).map((q, i) => (
        <div key={i}>
          <div className="text-[12px] font-medium">{q.question}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {(q.options || []).map((o) => (
              <span key={o.label} className="rounded-sm border border-border/35 px-1.5 py-0.5 text-[10px] text-foreground-secondary">{o.label}</span>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

// ── default template (syntax-highlighted text + artifact paths) ──
const DefaultTemplate: ToolCardComponent = ({ item }) => {
  const { t } = useTranslation()
  const nativePreview = renderNativeToolPreview(item, { flat: true })
  const details = item.toolDetails as { paths?: string[]; format?: string } | null | undefined
  const detailPaths: string[] = Array.isArray(details?.paths) ? details.paths : []
  const isExportTool = detailPaths.length > 0 && (item.toolName === 'preview_export' || item.toolName === 'studio_export_pdf' || item.toolName === 'studio_export_html')
  const out = item.toolOutput || ''
  const parsed = parseOutput(out)
  const textSummary = extractText(out, parsed)
  const assets = collectAssets(item.toolDetails, textSummary, parsed, item.toolArgs)
    .filter((a) => !(isExportTool && a.path && detailPaths.includes(a.path)))

  return (
    <div className="mt-1 space-y-1">
      {nativePreview}
      {isExportTool && detailPaths.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1.5">
          {detailPaths.map((p, i) => {
            const name = p.split(/[\\/]/).pop() || p
            const fmt = details?.format ? String(details.format).toUpperCase() : ''
            return (
              <div key={i} className="flex items-center gap-1 rounded-md border border-border/60 bg-background px-1.5 py-0.5">
                <FileText className="h-3 w-3 text-blue-500" />
                <span className="font-mono text-[10px]">{fmt && <span className="text-muted-foreground/50 mr-1">{fmt}</span>}{name}</span>
                <button onClick={() => open(p)} className="rounded px-1 text-[10px] text-primary hover:underline">{t('timeline:toolOpen')}</button>
                <button onClick={() => reveal(p)} className="rounded px-1 text-[10px] text-muted-foreground hover:text-foreground">{t('timeline:toolRevealFolder')}</button>
              </div>
            )
          })}
        </div>
      )}
      <ToolAssetRows assets={assets} className="space-y-1.5" />
      {textSummary && !nativePreview && (
        <div className="overflow-hidden rounded-md border border-border/35" style={{ background: 'color-mix(in srgb, var(--bg-2) 45%, transparent)' }}>
          <div className="overflow-auto p-2 text-[11px] font-mono leading-relaxed max-h-56">
            <pre className="whitespace-pre-wrap break-all text-muted-foreground" dangerouslySetInnerHTML={{ __html: sanitizeHtml(syntaxHighlight(textSummary, item.toolName || '')) }} />
          </div>
        </div>
      )}
    </div>
  )
}

// shared text output renderer (used inside list/kv fallbacks) — truncate with expand
const ToolTextOutput: ToolCardComponent = ({ item }) => {
  const { t } = useTranslation()
  const out = item.toolOutput || ''
  const parsed = parseOutput(out)
  const text = extractText(out, parsed)
  const assets = collectAssets(item.toolDetails, text, parsed, item.toolArgs)
  const [expanded, setExpanded] = useState(false)
  if (!text) return assets.length > 0 ? <ToolAssetRows assets={assets} /> : null
  const PREVIEW_CHARS = 2400
  const needsFold = text.length > PREVIEW_CHARS
  const shown = expanded || !needsFold ? text : text.slice(0, PREVIEW_CHARS)
  return (
    <div className="space-y-2">
      <ToolAssetRows assets={assets} />
      <div className="overflow-hidden rounded-md border border-border/30" style={{ background: 'color-mix(in srgb, var(--bg-2) 40%, transparent)' }}>
        <div className={cn('overflow-auto p-2 text-[11px] font-mono leading-relaxed', expanded ? 'max-h-96' : 'max-h-40')}>
          <pre className="whitespace-pre-wrap break-all text-muted-foreground" dangerouslySetInnerHTML={{ __html: sanitizeHtml(syntaxHighlight(shown, item.toolName || '')) }} />
        </div>
        {needsFold && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="w-full border-t border-border/30 py-1 text-center text-[10px] text-foreground-secondary hover:text-foreground"
          >
            {expanded
              ? t('timeline:toolOutputCollapse')
              : t('timeline:toolOutputExpand', { count: text.length })}
          </button>
        )}
      </div>
    </div>
  )
}

// ── template registry ──
export const TEMPLATE_RENDERERS: Record<string, ToolCardComponent> = {
  media: MediaTemplate,
  tree: TreeTemplate,
  list: ListTemplate,
  kv: KvTemplate,
  default: DefaultTemplate,
}

/** Render the appropriate template for a tool item. templateFromAdapter overrides if present. */
export function renderToolCard(item: ToolItem, templateFromAdapter?: string, adapterId?: string): React.ReactNode {
  const template = templateFromAdapter || 'default'
  const Comp = TEMPLATE_RENDERERS[template] || DefaultTemplate
  return <Comp item={item} adapterId={adapterId} />
}

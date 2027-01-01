import { memo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { localFilePathFromHref, openReviewGitForPath } from '@renderer/lib/open-workspace-path'
import { openTimelineFile } from './open-timeline-file'
import { useResolvedTimelineFile } from './use-resolved-timeline-file'
import { ABSOLUTE_ROOTS, isAutoLinkablePath, isKnownBareFileName, PROSE_ABSOLUTE_PATH_RE } from './file-kind'
import { FilePathLink } from './markdown-file-path'

const REL_PATH_STOP = String.raw`<>"|*?\x60，。；：、！？「」『』【】（）,:;=\[\]{}`
const REL_SEGMENT_START = String.raw`[^/\\${REL_PATH_STOP}\s()]+`
const REL_SEGMENT = String.raw`[^/\\${REL_PATH_STOP}]+`
const REL_FILE_ATOM = String.raw`(?:[^/\\${REL_PATH_STOP}\s()]|\([^()/\\${REL_PATH_STOP}\s]+\))`
const REL_DIR_PATH_RE = new RegExp(
  String.raw`(?:^|(?<=[\s(（:：，,;；、。\[【「『]))(@?)((?:\.{1,2}[\\/]|${REL_SEGMENT_START}[\\/])(?:${REL_SEGMENT}[\\/])*?${REL_FILE_ATOM}+\.[a-zA-Z][a-zA-Z0-9]{0,7})(:\d+(?::\d+)?)?(?=$|[\s,;:)\]}，。；、）])`,
  'gu',
)
const BARE_FILE_RE = new RegExp(
  String.raw`(?:^|(?<=[\s(（:：，,;；、。\[【「『]))(@?)([\p{L}\p{N}_.-]+\.[a-zA-Z][a-zA-Z0-9]{0,7})(:\d+(?::\d+)?)?(?=$|[\s,;:)\]}，。；、）])`,
  'gu',
)

type RelativeMatch = { start: number; end: number; at: string; path: string; suffix: string }

/** Relative folder paths (with spaces/CJK/parentheses) and bare file names in plain prose. */
function collectRelativeMatches(text: string, allowBareFiles = false): RelativeMatch[] {
  const matches: RelativeMatch[] = []
  const collect = (re: RegExp, accept: (path: string) => boolean) => {
    for (const match of text.matchAll(re)) {
      const start = match.index ?? 0
      const at = match[1] ?? ''
      const path = match[2] ?? ''
      const suffix = match[3] ?? ''
      if (!path || !accept(path)) continue
      const end = start + match[0].length
      if (matches.some((known) => start < known.end && end > known.start)) continue
      matches.push({ start, end, at, path, suffix })
    }
  }
  collect(REL_DIR_PATH_RE, (path) => /[/\\]/.test(path) && isAutoLinkablePath(path))
  // A bare name only links when the message/tool provided a directory context (mentioned dir / baseDir);
  // ordinary prose mentions of `node`, `npm`, `node-shim.test.ts` stay plain text.
  if (allowBareFiles) collect(BARE_FILE_RE, (path) => !/[/\\]/.test(path) && isKnownBareFileName(path))
  return matches.sort((a, b) => a.start - b.start)
}

export interface MarkdownPathTextProps {
  text: string
  baseDirectory?: string
  candidateRoots?: string[]
}

/** Absolute POSIX/Windows paths in prose become file links; the text between them goes through the relative-path pass. */
export const MarkdownPathText = memo(function MarkdownPathText({ text, baseDirectory, candidateRoots }: MarkdownPathTextProps) {
  const parts: ReactNode[] = []
  let last = 0
  const matches = [...text.matchAll(new RegExp(PROSE_ABSOLUTE_PATH_RE.source, PROSE_ABSOLUTE_PATH_RE.flags))]
    .filter((match) => isAutoLinkablePath(match[0]))
  for (const match of matches) {
    const start = match.index ?? 0
    if (start > last) {
      parts.push(
        <RelativePathText
          key={`t${last}`}
          text={text.slice(last, start)}
          baseDirectory={baseDirectory}
          candidateRoots={candidateRoots}
        />,
      )
    }
    parts.push(
      <FilePathLink
        key={`p${start}`}
        path={match[0]}
        baseDirectory={baseDirectory}
        candidateRoots={candidateRoots}
      />,
    )
    last = start + match[0].length
  }
  if (last === 0) {
    return <RelativePathText text={text} baseDirectory={baseDirectory} candidateRoots={candidateRoots} />
  }
  if (last < text.length) {
    parts.push(
      <RelativePathText
        key={`t${last}`}
        text={text.slice(last)}
        baseDirectory={baseDirectory}
        candidateRoots={candidateRoots}
      />,
    )
  }
  return <>{parts}</>
})

const RelativePathMatch = memo(function RelativePathMatch({
  match,
  baseDirectory,
  candidateRoots,
}: {
  match: RelativeMatch
  baseDirectory?: string
  candidateRoots?: string[]
}) {
  const { t } = useTranslation()
  const resolved = useResolvedTimelineFile(match.path, { baseDir: baseDirectory, candidateRoots })
  const full = `${match.at}${match.path}${match.suffix}`
  if (typeof resolved.resolvedPath !== 'string') return <>{full}</>
  return (
    <button
      type="button"
      className="mx-0.5 inline rounded px-0.5 font-mono text-[12px] text-primary hover:underline"
      onClick={(e) => {
        e.preventDefault()
        if (e.shiftKey) openReviewGitForPath(match.path)
        else void openTimelineFile(
          resolved.resolvedPath as string,
          match.suffix ? Number(match.suffix.split(':')[1]) : undefined,
          false,
          { baseDir: baseDirectory, candidateRoots },
        )
      }}
      title={t('timeline:openPathHint')}
    >
      {full}
    </button>
  )
})

const RelativePathText = memo(function RelativePathText({ text, baseDirectory, candidateRoots }: MarkdownPathTextProps) {
  const parts: ReactNode[] = []
  let last = 0
  for (const match of collectRelativeMatches(text, !!baseDirectory || !!candidateRoots?.length)) {
    if (match.start > last) parts.push(text.slice(last, match.start))
    parts.push(
      <RelativePathMatch
        key={`${match.start}-${match.path}`}
        match={match}
        baseDirectory={baseDirectory}
        candidateRoots={candidateRoots}
      />,
    )
    last = match.end
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
})

export function enrichPlainTextWithPaths(text: string): ReactNode {
  const probe = new RegExp(PROSE_ABSOLUTE_PATH_RE.source, PROSE_ABSOLUTE_PATH_RE.flags)
  if (!probe.test(text) && collectRelativeMatches(text).length === 0) return text
  return <MarkdownPathText text={text} />
}

// ── Mentioned directory extraction ──────────────────────────────────────────
// A message may name an output directory (e.g. `交付目录 \`/tmp/work/形象照/微侧身/\``)
// and later only refer to a bare file name (e.g. `形象照_微侧身_主推.jpg`). Resolving that
// bare name against the workspace root alone opens the wrong path; collect the directories
// mentioned in this message as candidate roots for the click handler.

const MENTION_MAX = 8
const MENTION_MAX_LENGTH = 400
const MENTION_CONTROL_RE = /[\u0000-\u001f\u007f]/
const MENTION_FILE_EXT_RE = /\.[a-zA-Z][a-zA-Z0-9]{0,7}$/
const MENTION_ABSOLUTE_RE = new RegExp(
  String.raw`^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/]|\/(?:${ABSOLUTE_ROOTS})\/|~[\\/])`,
)
const MENTION_PATH_PREFIX = String.raw`(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/]|\/(?:${ABSOLUTE_ROOTS})\/|~[\\/])`
const MENTION_SEGMENT = String.raw`[^\s/\\\n\r\t<>"|*?\x60，。；：、！？「」『』【】（）](?:[^/\\\n\r\t<>"|*?\x60，。；：、！？「」『』【】（）]*[^\s/\\\n\r\t<>"|*?\x60，。；：、！？「」『』【】（）])?[\\/]`
const MENTION_LAST_ATOM = String.raw`(?:[^\s/\\\n\r\t<>"|*?\x60，。；：、！？「」『』【】（）()]|\([^()\s/\\\n\r\t<>"|*?\x60，。；：、！？「」『』【】（）]+\)|\s+(?=\())`
const PROSE_FILE_URL_RE = /file:\/\/[^\s<>"'`)\]}，。；：、！？]+/gi
const PROSE_TRAILING_DIR_RE = new RegExp(
  String.raw`(?<![\w:./\\])${MENTION_PATH_PREFIX}(?:${MENTION_SEGMENT})+`,
  'gu',
)
const PROSE_ABSOLUTE_DIR_RE = new RegExp(
  String.raw`(?<![\w:./\\])${MENTION_PATH_PREFIX}(?:${MENTION_SEGMENT})*(?:${MENTION_LAST_ATOM})+[\\/]?`,
  'gu',
)
const PROSE_RELATIVE_DIR_RE = /(?<![\w./\\-])(?:\.{1,2}[\\/](?:[\p{L}\p{N}_.-]+[\\/])*|\.[\p{L}\p{N}_-][\p{L}\p{N}_.-]*[\\/])/gu

interface MentionDirectory {
  dir: string
  absolute: boolean
}

function toMentionDirectory(raw: string): MentionDirectory | null {
  let value = raw.trim()
  if (!value) return null
  value = value.replace(/^[`"“”‘’']+|[`"“”‘’']+$/g, '').trim()
  value = value.replace(/[,.;:!?，。；：、！？]+$/g, '').trim()
  if (!value || value.length > MENTION_MAX_LENGTH || MENTION_CONTROL_RE.test(value)) return null
  if (/^file:/i.test(value)) {
    const local = localFilePathFromHref(value)
    if (!local) return null
    value = local.trim()
  }
  if (!value || value.length > MENTION_MAX_LENGTH) return null
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(value) && !/^[a-zA-Z]:[\\/]/.test(value)) return null
  value = value.replace(/:\d+(?::\d+)?$/, '').trim()
  if (/^(?:[a-zA-Z]:[\\/]|\\\\|\/|~[\\/])/.test(value)) {
    if (!MENTION_ABSOLUTE_RE.test(value)) return null
    if (/[\\/]$/.test(value)) {
      const dir = value.replace(/[\\/]+$/, '')
      if (!dir || /^[a-zA-Z]:$/.test(dir)) return null
      return { dir, absolute: true }
    }
    const base = value.split(/[\\/]/).pop() ?? ''
    // A file path contributes its parent directory; a directory mention stays as written.
    if (base && !base.startsWith('.') && MENTION_FILE_EXT_RE.test(base)) {
      const index = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
      if (index <= 0) return null
      const dir = value.slice(0, index)
      if (!dir || /^[a-zA-Z]:$/.test(dir)) return null
      return { dir, absolute: true }
    }
    return { dir: value, absolute: true }
  }
  if (!(/^\.{1,2}[\\/]/.test(value) || /^\.(?!\d)/.test(value) || /[\\/]$/.test(value) || /^[\p{L}\p{N}_.-]+[\\/][^\\/]+/u.test(value))) {
    return null
  }
  if (!/[\\/]$/.test(value)) {
    const base = value.split(/[\\/]/).pop() ?? ''
    // A relative file path already resolves against the workspace; only directory mentions are roots.
    if (base && !base.startsWith('.') && MENTION_FILE_EXT_RE.test(base)) return null
  }
  const dir = value.replace(/[\\/]+$/, '')
  if (!dir || dir === '.' || dir === '..' || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(dir)) return null
  return { dir, absolute: false }
}

/**
 * Absolute directories mentioned in a Markdown message (backticked paths first, then prose).
 * File paths contribute their `dirname`; relative directories such as `.image-gen/` are kept
 * after absolute ones. URLs and bare file names are never treated as roots.
 */
export function extractMentionedDirectories(text: string): string[] {
  if (!text || !/[/\\]/.test(text)) return []
  const absolute: string[] = []
  const relative: string[] = []
  const seen = new Set<string>()
  const add = (candidate: MentionDirectory | null) => {
    if (!candidate) return
    const dir = candidate.dir.trim()
    if (!dir || dir.length > MENTION_MAX_LENGTH || MENTION_CONTROL_RE.test(dir)) return
    const key = dir.replace(/\\/g, '/').replace(/\/+$/, '')
    if (!key || seen.has(key)) return
    seen.add(key)
    if (candidate.absolute) absolute.push(dir)
    else relative.push(dir)
  }

  // Backticked full paths are the most reliable mention; keep them ahead of prose matches.
  for (const match of text.matchAll(/`([^`\n]+)`/g)) add(toMentionDirectory(match[1] ?? ''))
  for (const match of text.matchAll(PROSE_FILE_URL_RE)) add(toMentionDirectory(match[0]))
  for (const match of text.matchAll(PROSE_ABSOLUTE_PATH_RE)) add(toMentionDirectory(match[0]))
  for (const match of text.matchAll(PROSE_TRAILING_DIR_RE)) add(toMentionDirectory(match[0]))
  for (const match of text.matchAll(PROSE_ABSOLUTE_DIR_RE)) add(toMentionDirectory(match[0]))
  for (const match of text.matchAll(PROSE_RELATIVE_DIR_RE)) add(toMentionDirectory(match[0]))

  return [...absolute, ...relative].slice(0, MENTION_MAX)
}

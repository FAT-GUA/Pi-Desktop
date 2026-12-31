import { segmentsToPromptPayload } from '@renderer/features/composer/attachment-text'
import { getAttachmentKind, type Segment } from '@renderer/features/composer/attachments'

const COPY_MARKER_ATTR = 'data-pi-user-message-copy'
const COPY_SEGMENTS_ATTR = 'data-pi-segments'

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
}

function visibleHtmlForSegments(segments: Segment[]): string {
  return segments.map((segment) => {
    if (segment.type === 'text') return escapeHtml(segment.text).replace(/\r?\n/g, '<br>')
    if (segment.type === 'file') {
      const label = segment.attachment.name || segment.attachment.path
      return `<span data-pi-copied-attachment="${escapeHtml(segment.attachment.path)}">${escapeHtml(label)}</span>`
    }
    return `<span data-pi-copied-attachment="${escapeHtml(segment.path)}">${escapeHtml(segment.name)}</span>`
  }).join('')
}

/** Copy a user message as rich clipboard content so pasting into the composer restores its attachment chips. */
export function buildUserMessageClipboardPayload(text: string, segments?: Segment[]): { plain: string; html: string } {
  const list = segments?.length ? segments : ([{ type: 'text', text }] as Segment[])
  const plain = segments?.length ? segmentsToPromptPayload(segments) : text
  const encoded = encodeURIComponent(JSON.stringify(list))
  const html = `<div ${COPY_MARKER_ATTR}="1" ${COPY_SEGMENTS_ATTR}="${encoded}"><p>${visibleHtmlForSegments(list)}</p></div>`
  return { plain: plain || text, html }
}

/** Extract composer segments from a user-message clipboard HTML payload; null for unrelated HTML. */
export function parseCopiedUserMessageHtml(html: string): Segment[] | null {
  if (!html || !html.includes(COPY_MARKER_ATTR)) return null
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const holder = doc.querySelector(`[${COPY_MARKER_ATTR}]`)
    const encoded = holder?.getAttribute(COPY_SEGMENTS_ATTR)
    if (!encoded) return null
    const parsed: unknown = JSON.parse(decodeURIComponent(encoded))
    if (!Array.isArray(parsed)) return null
    const valid = parsed.filter((segment): segment is Segment => {
      if (!segment || typeof segment !== 'object') return false
      const candidate = segment as { type?: unknown; text?: unknown; path?: unknown; name?: unknown; attachment?: unknown }
      if (candidate.type === 'text') return typeof candidate.text === 'string'
      if (candidate.type === 'clipboard-image') {
        return typeof candidate.path === 'string' && typeof candidate.name === 'string'
      }
      if (candidate.type === 'file') {
        const attachment = candidate.attachment as { path?: unknown; name?: unknown; kind?: unknown } | null
        return Boolean(
          attachment &&
            typeof attachment === 'object' &&
            typeof attachment.path === 'string' &&
            typeof attachment.name === 'string',
        )
      }
      return false
    })
    return valid.length > 0 ? valid : null
  } catch {
    return null
  }
}

export async function copyUserMessageToClipboard(text: string, segments?: Segment[]): Promise<void> {
  const { plain, html } = buildUserMessageClipboardPayload(text, segments)
  try {
    if (typeof ClipboardItem !== 'undefined' && typeof navigator !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([plain], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ])
      return
    }
  } catch {
    /* fall through to plain text */
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(plain)
    return
  }
  throw new Error('clipboard unavailable')
}

/** Ranges covered by fenced/inline code, where @paths and clipboard paths are literal text. */
function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  let masked = text
  const fence = /```[\s\S]*?```/g
  let m: RegExpExecArray | null
  while ((m = fence.exec(text))) {
    ranges.push([m.index, m.index + m[0].length])
    masked = masked.slice(0, m.index) + ' '.repeat(m[0].length) + masked.slice(m.index + m[0].length)
  }
  const inline = /`[^`\r\n]+`/g
  while ((m = inline.exec(masked))) {
    ranges.push([m.index, m.index + m[0].length])
  }
  return ranges
}

/** Rebuild file segments from a plain/payload user message string (for history rows without stored segments). */
export function parseUserMessageSegments(text: string): Segment[] {
  if (!text) return text === '' ? [] : [{ type: 'text', text }]
  const segments: Segment[] = []
  const code = codeRanges(text)
  const re = /(?:^|(?<=[\s（(：:，。；]))(?:@"([^"\r\n]+)"|@([^\s"<>]+)|((?:[a-z]:)?[/\\][^\s"<>]*[/\\]pi-clipboard-[^/\\\s"<>]+\.[a-z0-9]+))/gi
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const start = match.index ?? 0
    if (code.some(([from, to]) => start >= from && start < to)) continue
    const rawPath = match[1] || match[2] || match[3]
    if (!rawPath) continue
    // Unquoted @token must look like a path/file, matching the timeline prose linkification rule.
    if (match[2] && !/[\/\\]|\.[\w-]+(?::\d+(?:-\d+)?)?$/.test(rawPath)) continue
    if (start > last) segments.push({ type: 'text', text: text.slice(last, start) })
    const location = /:(\d+)(?:-(\d+))?$/.exec(rawPath)
    const filePath = location ? rawPath.slice(0, location.index) : rawPath
    const name = filePath.split(/[\\/]/).pop() || filePath
    segments.push({
      type: 'file',
      attachment: {
        path: filePath,
        name: location ? `${name}${location[0]}` : name,
        kind: location ? 'line-ref' : getAttachmentKind(name),
        ...(location ? { line: Number(location[1]), ...(location[2] ? { endLine: Number(location[2]) } : {}) } : {}),
      },
    })
    last = start + match[0].length
  }
  if (last < text.length) segments.push({ type: 'text', text: text.slice(last) })
  return segments.length > 0 ? segments : [{ type: 'text', text }]
}

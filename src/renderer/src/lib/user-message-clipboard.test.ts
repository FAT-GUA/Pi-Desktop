import { describe, expect, it } from 'vitest'
import {
  buildUserMessageClipboardPayload,
  parseCopiedUserMessageHtml,
  parseUserMessageSegments,
} from './user-message-clipboard'
import type { Segment } from '@renderer/features/composer/attachments'

describe('user message clipboard payload', () => {
  const segments: Segment[] = [
    { type: 'text', text: 'check this ' },
    { type: 'file', attachment: { path: '/tmp/a file.pdf', name: 'a file.pdf', kind: 'pdf' } },
    { type: 'text', text: ' and ' },
    { type: 'file', attachment: { path: '/tmp/img.png', name: 'img.png', kind: 'image' } },
  ]

  it('round-trips text and attachment segments through HTML', () => {
    const { plain, html } = buildUserMessageClipboardPayload('check this', segments)
    expect(plain).toContain('@"/tmp/a file.pdf"')
    expect(html).toContain('data-pi-user-message-copy')
    expect(parseCopiedUserMessageHtml(html)).toEqual(segments)
  })

  it('ignores unrelated HTML', () => {
    expect(parseCopiedUserMessageHtml('<p>hello</p>')).toBeNull()
    expect(parseCopiedUserMessageHtml('')).toBeNull()
  })

  it('drops malformed segment payloads instead of crashing the composer paste handler', () => {
    const html = `<div data-pi-user-message-copy="1" data-pi-segments="${encodeURIComponent(JSON.stringify([{ type: 'file' }, { type: 'text', text: 'ok' }]))}"></div>`
    expect(parseCopiedUserMessageHtml(html)).toEqual([{ type: 'text', text: 'ok' }])
    const broken = `<div data-pi-user-message-copy="1" data-pi-segments="%E0%A4%A"></div>`
    expect(parseCopiedUserMessageHtml(broken)).toBeNull()
  })

  it('falls back to a text-only payload when segments are absent', () => {
    const { plain, html } = buildUserMessageClipboardPayload('hello', undefined)
    expect(plain).toBe('hello')
    expect(parseCopiedUserMessageHtml(html)).toEqual([{ type: 'text', text: 'hello' }])
  })
})

describe('parseUserMessageSegments', () => {
  it('reconstructs attachment chips from @path and clipboard paths', () => {
    const segments = parseUserMessageSegments('look @/repo/src/a.ts and /tmp/pi-clipboard-x.png')
    expect(segments).toContainEqual(expect.objectContaining({
      type: 'file',
      attachment: expect.objectContaining({ path: '/repo/src/a.ts', kind: 'code' }),
    }))
    expect(segments).toContainEqual(expect.objectContaining({
      type: 'file',
      attachment: expect.objectContaining({ path: '/tmp/pi-clipboard-x.png', kind: 'image' }),
    }))
  })

  it('handles quoted paths with spaces without leaving @ markers in text', () => {
    const segments = parseUserMessageSegments('open @"My Files/a b.md" now')
    expect(segments[0]).toEqual({ type: 'text', text: 'open ' })
    expect(segments[1]).toMatchObject({ type: 'file', attachment: { path: 'My Files/a b.md', name: 'a b.md' } })
    expect(segments[2]).toEqual({ type: 'text', text: ' now' })
  })

  it('does not turn @paths inside code spans or fences into attachments', () => {
    const text = 'open `/repo/src/a.ts` and\n```\n@/repo/src/b.ts\n```\nsee @/repo/src/c.ts'
    const segments = parseUserMessageSegments(text)
    expect(segments.filter((s) => s.type === 'file')).toEqual([
      expect.objectContaining({ type: 'file', attachment: expect.objectContaining({ path: '/repo/src/c.ts' }) }),
    ])
    expect(segments.map((s) => (s.type === 'text' ? s.text : '')).join('')).toContain('`/repo/src/a.ts`')
  })

  it('keeps URLs as plain text', () => {
    expect(parseUserMessageSegments('see https://example.test/a.ts')).toEqual([
      { type: 'text', text: 'see https://example.test/a.ts' },
    ])
  })
})

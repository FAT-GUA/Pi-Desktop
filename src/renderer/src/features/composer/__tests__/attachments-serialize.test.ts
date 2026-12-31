import { afterEach, describe, expect, it, vi } from 'vitest'
import { insertAttachmentAtCursor, renderRichFromSegments, renderRichTextFromPlain, serializeRichInput, type Segment } from '../attachments'

function setupEditor(html: string): HTMLElement {
  const el = document.createElement('div')
  el.contentEditable = 'true'
  el.innerHTML = html
  document.body.appendChild(el)
  return el
}

function texts(segments: Segment[]): string {
  return segments
    .map((s) => {
      if (s.type === 'text') return s.text
      if (s.type === 'file') return `[chip:${s.attachment.name}]`
      return `[chip:${s.name}]`
    })
    .join('|')
}

afterEach(() => {
  document.body.replaceChildren()
  window.getSelection()?.removeAllRanges()
})

describe('serializeRichInput block boundaries (rich-text paste)', () => {
  it('turns div boundaries into newlines', () => {
    const el = setupEditor('<div>line1</div><div>line2</div>')
    expect(serializeRichInput(el).displayText).toBe('line1\nline2')
  })

  it('does not add leading newlines for a leading block', () => {
    const el = setupEditor('<div>a</div><div>b</div><div>c</div>')
    expect(serializeRichInput(el).displayText).toBe('a\nb\nc')
  })

  it('keeps br newlines inside blocks without doubling', () => {
    const el = setupEditor('<div>a<br>b</div><div>c</div>')
    expect(serializeRichInput(el).displayText).toBe('a\nb\nc')
  })

  it('handles nested blocks with a single newline', () => {
    const el = setupEditor('<div><div>a</div><div>b</div></div><div>c</div>')
    expect(serializeRichInput(el).displayText).toBe('a\nb\nc')
  })

  it('treats p/li/blockquote as block breaks', () => {
    const el = setupEditor('<p>one</p><p>two</p><ul><li>x</li><li>y</li></ul>')
    expect(serializeRichInput(el).displayText).toBe('one\ntwo\nx\ny')
  })

  it('ignores inline wrappers (span/b/i) as newlines', () => {
    const el = setupEditor('<span>a</span><b>b</b><i>c</i>')
    expect(serializeRichInput(el).displayText).toBe('abc')
  })

  it('separates blocks after a bare text node', () => {
    const el = setupEditor('text<div>b</div>')
    expect(serializeRichInput(el).displayText).toBe('text\nb')
  })

  it('keeps chip segments when blocks surround them', () => {
    const el = setupEditor(
      '<div>a</div>\u200B<span contenteditable="false" data-attachment-path="C:/x.ts" data-attachment-name="x.ts" data-attachment-kind="code"></span>\u200B<div>b</div>',
    )
    const result = serializeRichInput(el)
    // chip 是分段边界：块分隔符只在前一段文本非空时补齐，chip 两侧的换行不跨段合成。
    expect(texts(result.segments)).toBe('a|[chip:x.ts]|b')
    expect(result.displayText).toBe('ab')
  })
})

describe('restored composer newlines', () => {
  it.each(['', '\n', '\ntext', 'line1\nline2', 'text\n', 'text\n\n'])('round-trips %j without invisible line anchors', (text) => {
    const el = setupEditor('')
    for (const restore of [
      () => renderRichTextFromPlain(el, text),
      () => renderRichFromSegments(el, [{ type: 'text', text }]),
    ]) {
      restore()
      expect(serializeRichInput(el).displayText).toBe(text)
      expect(el.textContent).toBe(text)
      expect(el.querySelectorAll('br')).toHaveLength(text.endsWith('\n') ? 1 : 0)
    }
  })

  it('ignores the native empty-editor placeholder but preserves actual BR line breaks', () => {
    const el = setupEditor('<br>')
    expect(serializeRichInput(el).displayText).toBe('')
    el.innerHTML = '<br><br>'
    expect(serializeRichInput(el).displayText).toBe('\n')
    el.innerHTML = 'line1<br>line2<br>'
    expect(serializeRichInput(el).displayText).toBe('line1\nline2')
  })

  it('preserves inline attachments between restored text lines', () => {
    const el = setupEditor('')
    renderRichFromSegments(el, [
      { type: 'text', text: 'before\n' },
      { type: 'file', attachment: { path: '/x.ts', name: 'x.ts', kind: 'code' } },
      { type: 'text', text: '\nafter\n' },
    ])
    const result = serializeRichInput(el)
    expect(texts(result.segments)).toBe('before\n|[chip:x.ts]|\nafter\n')
    expect(result.attachments).toHaveLength(1)
  })
})

describe('insertAttachmentAtCursor', () => {
  it('inserts the chip with ZWSP anchors and places the caret after it (jsdom fallback path)', () => {
    const el = setupEditor('hi')
    const sel = window.getSelection()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    sel?.removeAllRanges()
    sel?.addRange(range)

    insertAttachmentAtCursor(el, { path: 'C:/x.ts', name: 'x.ts', kind: 'code' })

    const chip = el.querySelector('.rich-attachment-chip')
    expect(chip).toBeTruthy()
    expect(el.textContent).toBe('hi\u200Bx.ts\u200B')
    // 光标停在 chip 与其后缀 ZWSP 之间，按一次退格直接删除 chip。
    const caretRange = sel?.getRangeAt(0)
    expect(caretRange?.startContainer).toBe(el)
    expect(caretRange?.startOffset).toBe(Array.prototype.indexOf.call(el.childNodes, chip) + 1)
  })

  it('removes the delayed tooltip when a chip is deleted after being hovered', async () => {
    vi.useFakeTimers()
    try {
      const el = setupEditor('')
      renderRichFromSegments(el, [{ type: 'file', attachment: { path: '/ws/a.ts', name: 'a.ts', kind: 'code' } }])
      const chip = el.querySelector('.rich-attachment-chip') as HTMLElement
      expect(chip.dataset.piTooltipWired).toBe('1')
      chip.dispatchEvent(new MouseEvent('mouseenter'))
      vi.advanceTimersByTime(450)
      expect(document.querySelector('.delayed-tooltip-bubble')).not.toBeNull()
      chip.remove()
      await Promise.resolve()
      expect(document.querySelector('.delayed-tooltip-bubble')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('replaces an existing selection with the chip', () => {
    const el = setupEditor('hello')
    const sel = window.getSelection()
    const range = document.createRange()
    const textNode = el.firstChild as Text
    range.setStart(textNode, 1)
    range.setEnd(textNode, 4)
    sel?.removeAllRanges()
    sel?.addRange(range)

    insertAttachmentAtCursor(el, { path: 'C:/x.ts', name: 'x.ts', kind: 'code' })

    expect(el.textContent).toBe('h\u200Bx.ts\u200Bo')
    expect(el.querySelectorAll('.rich-attachment-chip').length).toBe(1)
  })
})

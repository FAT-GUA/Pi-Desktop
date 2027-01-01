import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import MarkdownView from './markdown-view'

describe('conversation transcript links', () => {
  afterEach(() => cleanup())

  it('keeps only web links clickable in conversation mode', async () => {
    render(
      <MarkdownView allowLocalFileLinks={false}>
        {'看这里 https://example.com/docs 以及 `/tmp/report.md` 和 [本地文件](file:///tmp/a.txt) 与 [网页](https://example.org)'}
      </MarkdownView>,
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    const links = screen.getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://example.com/docs',
      'https://example.org',
    ])
    expect(screen.queryByRole('link', { name: /report\\.md|本地文件/ })).toBeNull()
  })
})

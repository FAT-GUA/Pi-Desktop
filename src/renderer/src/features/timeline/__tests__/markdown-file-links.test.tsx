import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MarkdownView from '../markdown-view'
import { openTimelineFile, revealTimelineFile } from '../open-timeline-file'
import { useUIStore } from '@renderer/stores/ui-store'
import { ipcClient } from '@renderer/lib/ipc-client'
import i18n from '@renderer/lib/i18n'
import { localFileLineFromHref, localFilePathFromHref, resolveWorkspaceFilePath } from '@renderer/lib/open-workspace-path'
import { toast } from 'sonner'

vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: vi.fn() }, onAppEvent: vi.fn(() => () => {}) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }))

const root = '/home/user/project'
const path = '/home/user/project/output/pdf/实验 报告.md'
const markdown = `[下载实验报告](<${path}>)`

beforeEach(async () => {
  await i18n.changeLanguage('en')
  vi.clearAllMocks()
  vi.mocked(ipcClient.invoke).mockReset().mockImplementation(async (method, req) => {
    if (method === 'fs.resolvePath') return { path: req.path, exists: true, exact: true, fuzzy: false }
    return { ok: true }
  })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } })
  useUIStore.setState({ currentWorkspace: root, rightPanelCollapsed: true })
})
afterEach(() => { cleanup() })

async function clickLink(name = '下载实验报告') {
  await act(async () => { fireEvent.click(screen.getByRole('link', { name })) })
}

function expectOpenedOnce(path: string) {
  const opens = vi.mocked(ipcClient.invoke).mock.calls.filter(([method]) => method === 'shell.openPath')
  expect(opens).toEqual([['shell.openPath', { path }]])
}

describe('Markdown file links open in the system app', () => {
  it('opens a Chinese-named absolute file on first click', async () => {
    render(<MarkdownView>{markdown}</MarkdownView>)
    const link = screen.getByRole('link', { name: '下载实验报告' })
    await act(async () => { expect(fireEvent.click(link)).toBe(false) })
    expectOpenedOnce(path)
  })

  it.each(['report.pdf', '实验报告.docx', 'slides.pptx', 'grades.xlsx'])('opens %s with the default app in one click', async (name) => {
    render(<MarkdownView>{`[file](/home/user/project/output/${name})`}</MarkdownView>)
    await clickLink('file')
    expectOpenedOnce(`${root}/output/${name}`)
  })

  it.each([
    ['实验…报告.pdf', '实验数据报告.pdf'],
    ['report.pdf', 'Report.pdf'],
  ])('opens the resolved file for %s', async (requested, resolved) => {
    vi.mocked(ipcClient.invoke).mockResolvedValueOnce({ exists: true, path: `${root}/${resolved}`, exact: false, fuzzy: true })
    render(<MarkdownView>{`[report](./${requested})`}</MarkdownView>)
    await clickLink('report')
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', { path: `${root}/${requested}`, workspaceRoot: root })
    expectOpenedOnce(`${root}/${resolved}`)
  })

  it('resolves relative paths against the current workspace', async () => {
    render(<MarkdownView>{'[report](./report.md)'}</MarkdownView>)
    await clickLink('report')
    expectOpenedOnce(`${root}/report.md`)
  })

  it('resolves ../ paths outside the workspace to absolute paths', async () => {
    render(<MarkdownView>{'see `../other/report.md` here'}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'File: ../other/report.md' })) })
    expectOpenedOnce('/home/user/other/report.md')
  })

  it('decodes encoded file links', async () => {
    render(<MarkdownView>{'[report](file:///home/user/project/output/pdf/%E5%AE%9E%E9%AA%8C%20%E6%8A%A5%E5%91%8A.md)'}</MarkdownView>)
    await clickLink('report')
    expectOpenedOnce(path)
  })

  it('opens a Windows drive link with the workspace-relative path', async () => {
    useUIStore.setState({ currentWorkspace: 'C:\\work' })
    render(<MarkdownView>{'[report](C:/work/report.md)'}</MarkdownView>)
    await clickLink('report')
    expectOpenedOnce('C:/work/report.md')
  })

  it('keeps non-path inline code as code', () => {
    render(<MarkdownView>{'see `sp.integrate(f, 0, 1)` here'}</MarkdownView>)
    expect(document.querySelector('code')).toHaveTextContent('sp.integrate(f, 0, 1)')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('turns real file paths in backticks into links', () => {
    render(<MarkdownView>{'see `deploy.sh` here'}</MarkdownView>)
    expect(screen.getByRole('link', { name: 'File: deploy.sh' })).toBeInTheDocument()
  })

  it('handles file links in streaming blocks', async () => {
    render(<MarkdownView streaming>{`${markdown}\n\n${'More details are being generated. '.repeat(4)}`}</MarkdownView>)
    await clickLink()
    expectOpenedOnce(path)
  })

  it('reports when opening an executable-like link rather than launching it', async () => {
    render(<MarkdownView>{'[run](/home/user/project/tool.sh)'}</MarkdownView>)
    await clickLink('run')
    expect(ipcClient.invoke).toHaveBeenCalledWith('shell.showItemInFolder', { path: '/home/user/project/tool.sh' })
    expect(ipcClient.invoke).not.toHaveBeenCalledWith('shell.openPath', expect.anything())
  })

  it('reveals the resolved file from the context menu without opening it', async () => {
    vi.mocked(ipcClient.invoke).mockResolvedValueOnce({ exists: true, path: `${root}/Report.pdf`, exact: false, fuzzy: true })
    render(<MarkdownView>{'[report](./report.pdf)'}</MarkdownView>)
    fireEvent.contextMenu(screen.getByRole('link', { name: 'report' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in folder' })) })
    expect(vi.mocked(ipcClient.invoke).mock.calls).toEqual([
      ['fs.resolvePath', { path: `${root}/report.pdf`, workspaceRoot: root }],
      ['shell.showItemInFolder', { path: `${root}/Report.pdf` }],
    ])
  })

  it('offers reveal and copy path from the context menu', async () => {
    render(<MarkdownView>{'[source](src/main.ts:12:3)'}</MarkdownView>)
    fireEvent.contextMenu(screen.getByRole('link', { name: 'source' }))
    expect(screen.getByRole('menuitem', { name: 'Open file' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Open with default app' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Reveal in folder' })).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' })) })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('/home/user/project/src/main.ts')
  })

  it('leaves web links external and blocks javascript', () => {
    render(<MarkdownView>{'[website](https://example.com/report.md) [unsafe](javascript:alert%281%29)'}</MarkdownView>)
    expect(screen.getByRole('link', { name: 'website' })).toHaveAttribute('href', 'https://example.com/report.md')
    expect(screen.queryByRole('link', { name: 'unsafe' })).toBeNull()
  })

  it('reports missing workspace for relative links', () => {
    useUIStore.setState({ currentWorkspace: null })
    render(<MarkdownView>{'[report](./report.md)'}</MarkdownView>)
    fireEvent.click(screen.getByRole('link', { name: 'report' }))
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('shows file-missing error when system open reports not_found', async () => {
    vi.mocked(ipcClient.invoke).mockResolvedValue({ ok: false, error: 'not_found' })
    render(<MarkdownView>{markdown}</MarkdownView>)
    await clickLink()
    expect(toast.error).toHaveBeenCalledOnce()
  })
})

describe.each([
  ['shell.openPath', openTimelineFile],
  ['shell.showItemInFolder', revealTimelineFile],
] as const)('timeline path fallback for %s', (method, action) => {
  it.each(['no match', 'resolver failure'])('uses the original absolute path on %s', async (reason) => {
    const invoke = vi.mocked(ipcClient.invoke)
    if (reason === 'no match') invoke.mockResolvedValueOnce({ exists: false, path: null, exact: false, fuzzy: false })
    else invoke.mockRejectedValueOnce(new Error('resolver unavailable'))
    await action('./output/report.pdf')
    expect(invoke.mock.calls).toEqual([
      ['fs.resolvePath', { path: `${root}/output/report.pdf`, workspaceRoot: root }],
      [method, { path: `${root}/output/report.pdf` }],
    ])
  })
})

describe('file path helpers', () => {
  it('extracts line numbers and decodes local hrefs', () => {
    expect(localFileLineFromHref('/a/b.ts:12:3')).toBe(12)
    expect(localFilePathFromHref('file:///home/user/project/a%20b.md')).toBe('/home/user/project/a b.md')
    expect(localFilePathFromHref('https://example.com/a')).toBeNull()
  })

  it('resolves workspace-relative paths', () => {
    expect(resolveWorkspaceFilePath('src/a.ts', root)).toBe('/home/user/project/src/a.ts')
    expect(resolveWorkspaceFilePath('../x.md', root)).toBeNull()
  })
})

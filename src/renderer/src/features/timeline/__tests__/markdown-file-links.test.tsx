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

describe('generated files outside the workspace', () => {
  const externalDir = '/home/zty/AI工作区/AI会话/匿名评审3 (副本)'
  const externalImage = `${externalDir}/形象照_微侧身_主推.jpg`

  it('links a POSIX absolute path in prose with CJK, spaces and parentheses', async () => {
    render(<MarkdownView>{`已生成商务肖像：${externalImage}`}</MarkdownView>)
    const link = screen.getByRole('link', { name: 'File: 形象照_微侧身_主推.jpg' })
    expect(link).toHaveTextContent('形象照_微侧身_主推.jpg')
    await act(async () => { fireEvent.click(link) })
    expect(ipcClient.invoke).toHaveBeenNthCalledWith(1, 'fs.resolvePath', { path: externalImage, workspaceRoot: root })
    expect(ipcClient.invoke).toHaveBeenNthCalledWith(2, 'shell.openPath', { path: externalImage })
  })

  it('links the same path inside a Markdown list item', async () => {
    render(<MarkdownView>{`- 输出文件：${externalImage}`}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'File: 形象照_微侧身_主推.jpg' })) })
    expectOpenedOnce(externalImage)
  })

  it('recovers a path from a Markdown link broken by an unescaped space', async () => {
    render(<MarkdownView>{`[形象照](${externalImage})`}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'File: 形象照_微侧身_主推.jpg' })) })
    expectOpenedOnce(externalImage)
  })

  it.each(['形象照_微侧身_主推.jpg', '肖像.png', '报告.docx', '报告.pdf', '数据.csv', 'archive.epub'])(
    'opens an external prose path for %s',
    async (name) => {
      const file = `${externalDir}/${name}`
      render(<MarkdownView>{`生成结果：${file}`}</MarkdownView>)
      await act(async () => { fireEvent.click(screen.getByRole('link', { name: `File: ${name}` })) })
      expectOpenedOnce(file)
    },
  )

  it('opens a backticked relative path with spaces, CJK and parentheses', async () => {
    render(<MarkdownView>{'已生成：`../AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg`'}</MarkdownView>)
    const relative = '../AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg'
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: `File: ${relative}` })) })
    expectOpenedOnce('/home/user/AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg')
  })

  it('opens a relative prose path with spaces, CJK and parentheses', async () => {
    render(<MarkdownView>{'输出：AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg 完成'}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg' })) })
    expectOpenedOnce(`${root}/AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg`)
  })

  it('decodes file:// tool card paths before opening', async () => {
    await openTimelineFile(`file://${encodeURI(externalImage)}`)
    expectOpenedOnce(externalImage)
  })

  it('still reports a missing external file through IPC', async () => {
    vi.mocked(ipcClient.invoke).mockReset()
      .mockResolvedValueOnce({ exists: false, path: null, exact: false, fuzzy: false })
      .mockResolvedValueOnce({ ok: false, error: 'not_found' })
    render(<MarkdownView>{`已生成：${externalDir}/不存在.jpg`}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'File: 不存在.jpg' })) })
    expect(ipcClient.invoke).toHaveBeenLastCalledWith('shell.openPath', { path: `${externalDir}/不存在.jpg` })
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('keeps Windows prose paths with spaces, CJK, parentheses and trailing prose', async () => {
    const winPath = 'C:\\用户\\匿名评审3 (副本)\\形象照_微侧身_主推.jpg'
    useUIStore.setState({ currentWorkspace: 'C:\\work' })
    render(<MarkdownView>{`保存到${winPath}（4.8 MB）完成`}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'File: 形象照_微侧身_主推.jpg' })) })
    expectOpenedOnce(winPath)
  })

  it('does not link scheme-less web addresses as local files', () => {
    render(<MarkdownView>{'来源 example.com/a.pdf 和 /api/users.json'}</MarkdownView>)
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('rejects an unopened network share even when clicked directly', async () => {
    await openTimelineFile('//evil.example/share/形象照.jpg')
    expect(ipcClient.invoke).not.toHaveBeenCalledWith('shell.openPath', expect.anything())
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('passes tool cwd candidate roots for relative tool paths instead of binding only the workspace', async () => {
    vi.mocked(ipcClient.invoke).mockReset().mockImplementation(async (method, req) => {
      if (method === 'fs.resolvePath') {
        return { exists: true, path: `${req.candidateRoots?.[0]}/形象照.jpg`, exact: true, fuzzy: false }
      }
      return { ok: true }
    })
    await openTimelineFile('形象照.jpg', undefined, false, { cwd: '/tmp/其他目录 (副本)' })
    expect(vi.mocked(ipcClient.invoke).mock.calls).toEqual([
      ['fs.resolvePath', {
        path: '形象照.jpg',
        workspaceRoot: root,
        candidateRoots: ['/tmp/其他目录 (副本)'],
      }],
      ['shell.openPath', { path: '/tmp/其他目录 (副本)/形象照.jpg' }],
    ])
  })
})

describe('bare file names resolve against directories mentioned in the same message', () => {
  const mentionedDir = '/tmp/AI工作区/形象照/微侧身'
  const mentionedFile = `${mentionedDir}/形象照_微侧身_主推.jpg`

  function mockCandidateResolver(rootMap: Record<string, string>) {
    vi.mocked(ipcClient.invoke).mockReset().mockImplementation(async (method, req) => {
      if (method === 'fs.resolvePath') {
        for (const [base, resolved] of Object.entries(rootMap)) {
          if (req.candidateRoots?.includes(base)) return { exists: true, path: resolved, exact: true, fuzzy: false }
        }
        return { exists: false, path: null, exact: false, fuzzy: false }
      }
      return { ok: true }
    })
  }

  it('opens a table cell bare file name from the mentioned output directory, not the workspace root', async () => {
    mockCandidateResolver({ [mentionedDir]: mentionedFile })
    render(<MarkdownView>{`交付目录 \`${mentionedDir}/\`\n\n| 文件 | 说明 |\n| --- | --- |\n| 形象照_微侧身_主推.jpg | 主推 |`}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '形象照_微侧身_主推.jpg' })) })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', {
      path: '形象照_微侧身_主推.jpg',
      workspaceRoot: root,
      candidateRoots: [mentionedDir],
    })
    expectOpenedOnce(mentionedFile)
  })

  it('handles a mentioned directory with spaces, parentheses and CJK', async () => {
    const dir = '/tmp/AI工作区/AI会话/匿名评审3 (副本)'
    const file = `${dir}/形象照_微侧身_主推.jpg`
    mockCandidateResolver({ [dir]: file })
    render(<MarkdownView>{`- 交付目录：\`${dir}/\`\n- 文件：形象照_微侧身_主推.jpg`}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '形象照_微侧身_主推.jpg' })) })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', {
      path: '形象照_微侧身_主推.jpg',
      workspaceRoot: root,
      candidateRoots: [dir],
    })
    expectOpenedOnce(file)
  })

  it('resolves a relative Markdown link against a mentioned directory', async () => {
    const dir = '/tmp/图片 (副本)'
    const file = `${dir}/主推.jpg`
    mockCandidateResolver({ [dir]: file })
    render(<MarkdownView>{`交付目录 \`${dir}/\`\n\n[主推](主推.jpg)`}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: '主推' })) })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', {
      path: '主推.jpg',
      workspaceRoot: root,
      candidateRoots: [dir],
    })
    expectOpenedOnce(file)
  })

  it('keeps an explicit absolute path ahead of mentioned directories', async () => {
    const absoluteFile = '/tmp/other/绝对文件.jpg'
    render(<MarkdownView>{`交付目录 \`${mentionedDir}/\`\n\n- ${absoluteFile}`}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'File: 绝对文件.jpg' })) })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', { path: absoluteFile, workspaceRoot: root })
    expectOpenedOnce(absoluteFile)
  })

  it('falls back to the mentioned directory path when the file really does not exist', async () => {
    vi.mocked(ipcClient.invoke).mockReset().mockImplementation(async (method) => {
      if (method === 'fs.resolvePath') return { exists: false, path: null, exact: false, fuzzy: false }
      if (method === 'shell.openPath') return { ok: false, error: 'not_found' }
      return { ok: true }
    })
    render(<MarkdownView>{`交付目录 \`${mentionedDir}/\`\n\n- 缺失.jpg`}</MarkdownView>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '缺失.jpg' })) })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', {
      path: '缺失.jpg',
      workspaceRoot: root,
      candidateRoots: [mentionedDir],
    })
    expect(ipcClient.invoke).toHaveBeenLastCalledWith('shell.openPath', { path: `${mentionedDir}/缺失.jpg` })
    expect(toast.error).toHaveBeenCalledOnce()
  })
})

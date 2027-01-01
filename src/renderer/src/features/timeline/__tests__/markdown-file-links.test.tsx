import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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


/** Flush the async existence check (effect -> IPC -> state) before querying links. */
async function findRole(role: Parameters<typeof screen.findByRole>[0], options?: Parameters<typeof screen.findByRole>[1]) {
  await new Promise((resolve) => setTimeout(resolve, 100))
  return screen.findByRole(role, options)
}

async function clickRole(role: Parameters<typeof screen.findByRole>[0], options?: Parameters<typeof screen.findByRole>[1]) {
  const el = await findRole(role, options)
  await act(async () => { fireEvent.click(el) })
}

async function clickLink(name = '下载实验报告') {
  await clickRole('link', { name })
}

async function expectOpenedOnce(path: string) {
  await waitFor(() => {
    const opens = vi.mocked(ipcClient.invoke).mock.calls.filter(([method]) => method === 'shell.openPath')
    expect(opens).toEqual([['shell.openPath', { path }]])
  })
}

describe('Markdown file links open in the system app', () => {
  it('opens a Chinese-named absolute file on first click', async () => {
    render(<MarkdownView>{markdown}</MarkdownView>)
    const link = await findRole('link', { name: '下载实验报告' })
    await act(async () => { expect(fireEvent.click(link)).toBe(false) })
    await expectOpenedOnce(path)
  })

  it.each(['report.pdf', '实验报告.docx', 'slides.pptx', 'grades.xlsx'])('opens %s with the default app in one click', async (name) => {
    render(<MarkdownView>{`[file](/home/user/project/output/${name})`}</MarkdownView>)
    await clickLink('file')
    await expectOpenedOnce(`${root}/output/${name}`)
  })

  it.each([
    ['实验…报告.pdf', '实验数据报告.pdf'],
    ['report.pdf', 'Report.pdf'],
  ])('opens the resolved file for %s', async (requested, resolved) => {
    vi.mocked(ipcClient.invoke).mockResolvedValueOnce({ exists: true, path: `${root}/${resolved}`, exact: false, fuzzy: true })
    render(<MarkdownView>{`[report](./${requested})`}</MarkdownView>)
    await clickLink('report')
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', { path: `${root}/${requested}`, workspaceRoot: root })
    await expectOpenedOnce(`${root}/${resolved}`)
  })

  it('resolves relative paths against the current workspace', async () => {
    render(<MarkdownView>{'[report](./report.md)'}</MarkdownView>)
    await clickLink('report')
    await expectOpenedOnce(`${root}/report.md`)
  })

  it('resolves ../ paths outside the workspace to absolute paths', async () => {
    render(<MarkdownView>{'see `../other/report.md` here'}</MarkdownView>)
    await clickRole('link', { name: 'File: ../other/report.md' })
    await expectOpenedOnce('/home/user/other/report.md')
  })

  it('decodes encoded file links', async () => {
    render(<MarkdownView>{'[report](file:///home/user/project/output/pdf/%E5%AE%9E%E9%AA%8C%20%E6%8A%A5%E5%91%8A.md)'}</MarkdownView>)
    await clickLink('report')
    await expectOpenedOnce(path)
  })

  it('opens a Windows drive link with the workspace-relative path', async () => {
    useUIStore.setState({ currentWorkspace: 'C:\\work' })
    render(<MarkdownView>{'[report](C:/work/report.md)'}</MarkdownView>)
    await clickLink('report')
    await expectOpenedOnce('C:/work/report.md')
  })

  it('does not link executable command names in backticks even if a resolver says exists', async () => {
    render(<MarkdownView>{'run `node.exe` and `node.cmd` and `node` now'}</MarkdownView>)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.queryByRole('link')).toBeNull()
    expect(document.querySelectorAll('code')).toHaveLength(3)
  })

  it('keeps extensionless command script paths out of automatic links', async () => {
    render(<MarkdownView>{'npm 路径是 `/home/zty/.pi/agent/bin/npm`，node 路径是 `~/.config/pi-desktop-humanities/bin/node`'}</MarkdownView>)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('keeps non-path inline code as code', () => {
    render(<MarkdownView>{'see `sp.integrate(f, 0, 1)` here'}</MarkdownView>)
    expect(document.querySelector('code')).toHaveTextContent('sp.integrate(f, 0, 1)')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('turns real file paths in backticks into links when they include a path', async () => {
    render(<MarkdownView>{'see `scripts/deploy.sh` here'}</MarkdownView>)
    expect(await findRole('link', { name: 'File: scripts/deploy.sh' })).toBeInTheDocument()
  })

  it('keeps bare file names in ordinary prose plain without a mentioned directory', async () => {
    render(<MarkdownView>{'说明：`deploy.sh` 和 `test-file.md` 和 `node-shim.test.ts` 只是名字'}</MarkdownView>)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('handles file links in streaming blocks', async () => {
    render(<MarkdownView streaming>{`${markdown}\n\n${'More details are being generated. '.repeat(4)}`}</MarkdownView>)
    await clickLink()
    await expectOpenedOnce(path)
  })

  it('reports when opening an executable-like link rather than launching it', async () => {
    render(<MarkdownView>{'[run](/home/user/project/tool.sh)'}</MarkdownView>)
    await clickLink('run')
    expect(ipcClient.invoke).toHaveBeenCalledWith('shell.showItemInFolder', { path: '/home/user/project/tool.sh' })
    expect(ipcClient.invoke).not.toHaveBeenCalledWith('shell.openPath', expect.anything())
  })

  it('reveals the resolved file from the context menu without opening it', async () => {
    vi.mocked(ipcClient.invoke).mockResolvedValueOnce({ exists: true, path: `${root}/Report.pdf`, exact: false, fuzzy: true })
    render(<MarkdownView>{'[report](./context-report.pdf)'}</MarkdownView>)
    fireEvent.contextMenu(await findRole('link', { name: 'report' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Reveal in folder' })) })
    expect(vi.mocked(ipcClient.invoke).mock.calls).toEqual([
      ['fs.resolvePath', { path: `${root}/context-report.pdf`, workspaceRoot: root }],
      ['fs.resolvePath', { path: `${root}/Report.pdf`, workspaceRoot: root }],
      ['shell.showItemInFolder', { path: `${root}/Report.pdf` }],
    ])
  })

  it('offers reveal and copy path from the context menu', async () => {
    render(<MarkdownView>{'[source](src/main.ts:12:3)'}</MarkdownView>)
    fireEvent.contextMenu(await findRole('link', { name: 'source' }))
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

  it('hides relative links when there is no workspace to resolve them', async () => {
    useUIStore.setState({ currentWorkspace: null })
    render(<MarkdownView>{'[report](./report.md)'}</MarkdownView>)
    await waitFor(() => expect(screen.queryByRole('link', { name: 'report' })).toBeNull())
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('shows file-missing error when the existing file open reports not_found', async () => {
    vi.mocked(ipcClient.invoke).mockImplementation(async (method, req) => {
      if (method === 'fs.resolvePath') return { path: req.path, exists: true, exact: true, fuzzy: false }
      return { ok: false, error: 'not_found' }
    })
    render(<MarkdownView>{markdown}</MarkdownView>)
    await clickLink()
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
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
    const link = await findRole('link', { name: 'File: 形象照_微侧身_主推.jpg' })
    expect(link).toHaveTextContent('形象照_微侧身_主推.jpg')
    await act(async () => { fireEvent.click(link) })
    expect(ipcClient.invoke).toHaveBeenNthCalledWith(1, 'fs.resolvePath', { path: externalImage, workspaceRoot: root })
    expect(ipcClient.invoke).toHaveBeenLastCalledWith('shell.openPath', { path: externalImage })
  })

  it('links the same path inside a Markdown list item', async () => {
    render(<MarkdownView>{`- 输出文件：${externalImage}`}</MarkdownView>)
    await clickRole('link', { name: 'File: 形象照_微侧身_主推.jpg' })
    await expectOpenedOnce(externalImage)
  })

  it('recovers a path from a Markdown link broken by an unescaped space', async () => {
    render(<MarkdownView>{`[形象照](${externalImage})`}</MarkdownView>)
    await clickRole('link', { name: 'File: 形象照_微侧身_主推.jpg' })
    await expectOpenedOnce(externalImage)
  })

  it.each(['形象照_微侧身_主推.jpg', '肖像.png', '报告.docx', '报告.pdf', '数据.csv', 'archive.epub'])(
    'opens an external prose path for %s',
    async (name) => {
      const file = `${externalDir}/${name}`
      render(<MarkdownView>{`生成结果：${file}`}</MarkdownView>)
      await clickRole('link', { name: `File: ${name}` })
      await expectOpenedOnce(file)
    },
  )

  it('opens a backticked relative path with spaces, CJK and parentheses', async () => {
    render(<MarkdownView>{'已生成：`../AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg`'}</MarkdownView>)
    const relative = '../AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg'
    await clickRole('link', { name: `File: ${relative}` })
    await expectOpenedOnce('/home/user/AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg')
  })

  it('opens a relative prose path with spaces, CJK and parentheses', async () => {
    render(<MarkdownView>{'输出：AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg 完成'}</MarkdownView>)
    await clickRole('button', { name: 'AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg' })
    await expectOpenedOnce(`${root}/AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg`)
  })

  it('decodes file:// tool card paths before opening', async () => {
    await openTimelineFile(`file://${encodeURI(externalImage)}`)
    await expectOpenedOnce(externalImage)
  })

  it('does not mark a missing external file as a blue link', async () => {
    vi.mocked(ipcClient.invoke).mockReset().mockResolvedValue({ exists: false, path: null, exact: false, fuzzy: false })
    render(<MarkdownView>{`已生成：${externalDir}/不存在.jpg`}</MarkdownView>)
    await waitFor(() => expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', {
      path: `${externalDir}/不存在.jpg`,
      workspaceRoot: root,
    }))
    expect(screen.queryByRole('link', { name: 'File: 不存在.jpg' })).toBeNull()
    expect(ipcClient.invoke).not.toHaveBeenCalledWith('shell.openPath', expect.anything())
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('keeps Windows prose paths with spaces, CJK, parentheses and trailing prose', async () => {
    const winPath = 'C:\\用户\\匿名评审3 (副本)\\形象照_微侧身_主推.jpg'
    useUIStore.setState({ currentWorkspace: 'C:\\work' })
    render(<MarkdownView>{`保存到${winPath}（4.8 MB）完成`}</MarkdownView>)
    await clickRole('link', { name: 'File: 形象照_微侧身_主推.jpg' })
    await expectOpenedOnce(winPath)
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
    await clickRole('button', { name: '形象照_微侧身_主推.jpg' })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', {
      path: '形象照_微侧身_主推.jpg',
      workspaceRoot: root,
      candidateRoots: [mentionedDir],
    })
    await expectOpenedOnce(mentionedFile)
  })

  it('handles a mentioned directory with spaces, parentheses and CJK', async () => {
    const dir = '/tmp/AI工作区/AI会话/匿名评审3 (副本)'
    const file = `${dir}/形象照_微侧身_主推.jpg`
    mockCandidateResolver({ [dir]: file })
    render(<MarkdownView>{`- 交付目录：\`${dir}/\`\n- 文件：形象照_微侧身_主推.jpg`}</MarkdownView>)
    await clickRole('button', { name: '形象照_微侧身_主推.jpg' })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', {
      path: '形象照_微侧身_主推.jpg',
      workspaceRoot: root,
      candidateRoots: [dir],
    })
    await expectOpenedOnce(file)
  })

  it('resolves a relative Markdown link against a mentioned directory', async () => {
    const dir = '/tmp/图片 (副本)'
    const file = `${dir}/主推.jpg`
    mockCandidateResolver({ [dir]: file })
    render(<MarkdownView>{`交付目录 \`${dir}/\`\n\n[主推](主推.jpg)`}</MarkdownView>)
    await clickRole('link', { name: '主推' })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', {
      path: '主推.jpg',
      workspaceRoot: root,
      candidateRoots: [dir],
    })
    await expectOpenedOnce(file)
  })

  it('keeps an explicit absolute path ahead of mentioned directories', async () => {
    const absoluteFile = '/tmp/other/绝对文件.jpg'
    render(<MarkdownView>{`交付目录 \`${mentionedDir}/\`\n\n- ${absoluteFile}`}</MarkdownView>)
    await clickRole('link', { name: 'File: 绝对文件.jpg' })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', { path: absoluteFile, workspaceRoot: root })
    await expectOpenedOnce(absoluteFile)
  })

  it('does not mark a missing bare file name when the mentioned directory has no such file', async () => {
    vi.mocked(ipcClient.invoke).mockReset().mockImplementation(async (method) => {
      if (method === 'fs.resolvePath') return { exists: false, path: null, exact: false, fuzzy: false }
      return { ok: true }
    })
    render(<MarkdownView>{`交付目录 \`${mentionedDir}/\`\n\n- 缺失.jpg`}</MarkdownView>)
    await waitFor(() => expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', {
      path: '缺失.jpg',
      workspaceRoot: root,
      candidateRoots: [mentionedDir],
    }))
    expect(screen.queryByRole('button', { name: '缺失.jpg' })).toBeNull()
    expect(ipcClient.invoke).not.toHaveBeenCalledWith('shell.openPath', expect.anything())
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('blue file links only for existing output files', () => {
  it('does not probe or link ordinary bare names in prose without a mentioned directory', async () => {
    vi.mocked(ipcClient.invoke).mockReset().mockResolvedValue({ ok: true })
    render(<MarkdownView>{'说明：models.json 和 provider-add-dialog.tsx 只是名字，不是输出文件'}</MarkdownView>)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('button', { name: /models\.json|provider-add-dialog\.tsx/ })).toBeNull()
  })

  it('opens an existing output file under the home-relative ~/ path', async () => {
    const resolved = '/home/user/报告.docx'
    vi.mocked(ipcClient.invoke).mockReset().mockImplementation(async (method, req) => {
      if (method === 'fs.resolvePath') {
        if (req.path === '~/报告.docx') return { path: resolved, exists: true, exact: true, fuzzy: false }
        return { path: req.path, exists: true, exact: true, fuzzy: false }
      }
      return { ok: true }
    })
    render(<MarkdownView>{'已生成：~/报告.docx'}</MarkdownView>)
    const link = await findRole('link', { name: 'File: 报告.docx' })
    await act(async () => { fireEvent.click(link) })
    expect(ipcClient.invoke).toHaveBeenCalledWith('fs.resolvePath', { path: '~/报告.docx', workspaceRoot: root })
    await waitFor(() => expect(ipcClient.invoke).toHaveBeenLastCalledWith('shell.openPath', { path: resolved }))
  })
})

import { act, cleanup, fireEvent, render, waitFor, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveAdapterText, type AdapterJson } from '@extension-compat/adapter-schema'
import { AdapterConfigPanel } from '@renderer/features/extension-ui/adapter-config-panel'
import i18n from '@renderer/lib/i18n'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { collectAssets, renderToolCard } from './tool-card-templates'

const original = useUIStore.getState().currentWorkspace

afterEach(() => {
  cleanup()
  useUIStore.setState({ currentWorkspace: original })
  vi.restoreAllMocks()
})

it('waits for the scoped preference and ignores late replies, even when file paths match', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke')
  let finish!: (result: { view: { showInlinePreview: boolean } }) => void
  const first = new Promise<{ view: { showInlinePreview: boolean } }>(resolve => { finish = resolve })
  invoke.mockReturnValueOnce(first).mockResolvedValue({ view: { showInlinePreview: false } })
  useUIStore.setState({ currentWorkspace: '/project-a' })
  const item = { toolName: 'analyze_image', toolDetails: { file: 'art.png' } }
  const { container } = render(renderToolCard(item, 'media', 'pi-multimodal-proxy'))
  expect(invoke).toHaveBeenCalledExactlyOnceWith('adapter.config.get', { workspaceId: '/project-a', adapterId: 'pi-multimodal-proxy' })
  await act(async () => { useUIStore.setState({ currentWorkspace: '/project-b' }) })
  expect(invoke).toHaveBeenLastCalledWith('adapter.config.get', { workspaceId: '/project-b', adapterId: 'pi-multimodal-proxy' })
  await act(async () => { finish({ view: { showInlinePreview: true } }); await first })
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelectorAll('button')).toHaveLength(2)
})

it('applies a saved switch immediately and does not let a pending read revert it', async () => {
  const [adapter] = Object.values(import.meta.glob<AdapterJson>(
    '/src/extension-compat/builtin/pi-multimodal-proxy.adapter.json', { eager: true, import: 'default' },
  ))
  const label = resolveAdapterText(adapter, i18n.language).sections
    .flatMap(section => section.fields ?? []).find(field => field.key === 'showInlinePreview')!.label
  let finish!: (result: { view: { showInlinePreview: boolean } }) => void
  const first = new Promise<{ view: { showInlinePreview: boolean } }>(resolve => { finish = resolve })
  const invoke = vi.spyOn(ipcClient, 'invoke').mockReturnValueOnce(first)
    .mockResolvedValueOnce({ view: { showInlinePreview: true } })
    .mockResolvedValueOnce({ view: { showInlinePreview: false } })
  useUIStore.setState({ currentWorkspace: '/project' })
  const { findByRole, getByRole } = render(<>
    {renderToolCard({ toolName: 'analyze_image', toolDetails: { file: 'art.png' } }, 'media', adapter.id)}
    <AdapterConfigPanel adapter={adapter} />
  </>)
  fireEvent.click(await findByRole('switch', { name: label }))
  await act(async () => { fireEvent.click(getByRole('button', { name: i18n.t('extension:save') })) })
  expect(invoke).toHaveBeenLastCalledWith('adapter.config.set', {
    adapterId: adapter.id, workspaceId: '/project', patch: { showInlinePreview: false },
  })
  await act(async () => { finish({ view: { showInlinePreview: true } }); await first })
  expect(invoke).toHaveBeenCalledTimes(3)
})

it('does no config or image I/O for text-only output or malformed media entries', () => {
  const invoke = vi.spyOn(ipcClient, 'invoke')
  const item = { toolName: 'image_gen', toolOutput: 'No assets', toolDetails: { images: [null, { path: 1 }], paths: [null] } }
  const { container } = render(renderToolCard(item, 'media', 'pi-image-gen'))
  expect(container).toHaveTextContent('No assets')
  expect(invoke).not.toHaveBeenCalled()
})

it('keeps valid output text and deduplicates assets among malformed entries', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke').mockResolvedValue({ view: { showInlinePreview: false } })
  const toolOutput = JSON.stringify({
    content: [{ type: 'text', text: 'First' }, { type: 'text', text: 'Second' }],
    result: { images: [null, { path: 'render.png' }, { path: 'render.png' }] },
  })
  const { container } = render(renderToolCard({ toolOutput }, 'media', 'project.images'))
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
  expect(container.querySelector('pre')?.textContent).toBe('First\nSecond')
  expect(container.querySelectorAll('button')).toHaveLength(2)
})

it.each(['unavailable', 'invalid_json'])('keeps manual actions without reading the file when settings are %s', async (failure) => {
  const invoke = vi.spyOn(ipcClient, 'invoke')
  if (failure === 'unavailable') invoke.mockRejectedValueOnce(new Error('settings unavailable'))
  else invoke.mockResolvedValueOnce({ view: { __configFileError: failure } })
  useUIStore.setState({ currentWorkspace: '/workspace' })
  const item = { toolDetails: { file: 'private.png' } }
  const { container } = render(renderToolCard(item, 'media', 'project.images'))
  await act(async () => { await Promise.allSettled([invoke.mock.results[0].value]) })
  expect(invoke).toHaveBeenCalledExactlyOnceWith('adapter.config.get', { workspaceId: '/workspace', adapterId: 'project.images' })
  expect(container.querySelectorAll('button')).toHaveLength(2)
})

const externalDir = '/tmp/AI工作区/AI会话/匿名评审3 (副本)'
const externalImage = `${externalDir}/形象照_微侧身_主推.jpg`

function pathsOf(details: unknown, text = '', parsed: Parameters<typeof collectAssets>[2] = null, args?: unknown) {
  return collectAssets(details, text, parsed, args).map((asset) => asset.path)
}

describe('collectAssets file output paths', () => {
  it.each([
    ['imagePath', { imagePath: externalImage }],
    ['output_path', { output_path: externalImage }],
    ['outputPath', { outputPath: externalImage }],
    ['savedPath', { savedPath: externalImage }],
    ['path', { path: externalImage }],
    ['file', { file: externalImage }],
    ['filename', { filename: externalImage }],
    ['images[].path', { images: [{ path: externalImage }] }],
    ['media[].path', { media: [{ path: externalImage }] }],
    ['nested result.filename', { result: { filename: externalImage } }],
  ] as const)('keeps absolute external path from %s unchanged', (_label, details) => {
    useUIStore.setState({ currentWorkspace: '/project' })
    expect(pathsOf(details)).toEqual([externalImage])
  })

  it('extracts paths from JSON output, file:// URLs and percent-encoded absolute paths', () => {
    expect(pathsOf(null, '', { result: { images: [{ path: externalImage }] } })).toEqual([externalImage])
    expect(pathsOf({ file: `file://${encodeURI(externalImage)}` }, '', null)).toEqual([externalImage])
    expect(pathsOf({ output_path: encodeURI(externalImage) }, '', null)).toEqual([externalImage])
  })

  it('resolves a relative path against the tool cwd instead of the project workspace', () => {
    useUIStore.setState({ currentWorkspace: '/project' })
    expect(pathsOf({ path: '形象照.jpg', cwd: '/tmp/other-dir' })).toEqual(['/tmp/other-dir/形象照.jpg'])
    expect(pathsOf({ path: '形象照.jpg' }, '', null, { workdir: '/tmp/other-dir' })).toEqual(['/tmp/other-dir/形象照.jpg'])
    expect(pathsOf({ path: '形象照.jpg', directory: '/tmp/other-dir' }, 'cwd: /tmp/ignored')).toEqual(['/tmp/other-dir/形象照.jpg'])
  })

  it('does not grab cwd, commands or ordinary non-file strings as assets', () => {
    expect(pathsOf({ cwd: '/tmp/other-dir', command: 'convert a.jpg b.jpg', note: 'No such file', path: '形象照.jpg' }))
      .toEqual(['/tmp/other-dir/形象照.jpg'])
    expect(pathsOf({ command: 'ls -la /tmp/other-dir', result: 'ok' })).toEqual([])
  })

  it('keeps absolute and file:// paths from output text without prefixing the workspace', () => {
    useUIStore.setState({ currentWorkspace: '/project' })
    expect(pathsOf(null, `analyzed filename="${externalImage}"`)).toEqual([externalImage])
    expect(pathsOf(null, `analyzed filename='${externalImage}'`)).toEqual([externalImage])
    expect(pathsOf(null, `saved ${externalImage}`)).toEqual([externalImage])
    expect(pathsOf(null, `saved file://${encodeURI(externalImage)}`)).toEqual([externalImage])
    expect(pathsOf(null, 'saved filename="形象照.jpg"')).toEqual(['形象照.jpg'])
  })

  it('combines a bare result file name with an absolute output directory from details, args and nested output', () => {
    expect(pathsOf({ outputDir: externalDir }, '形象照_微侧身_主推.jpg')).toEqual([externalImage])
    expect(pathsOf({ output_directory: externalDir }, '形象照_微侧身_主推.jpg')).toEqual([externalImage])
    expect(pathsOf(null, '形象照_微侧身_主推.jpg', null, { outputDir: externalDir })).toEqual([externalImage])
    expect(pathsOf({ output: { outputDir: externalDir } }, '形象照_微侧身_主推.jpg')).toEqual([externalImage])
    expect(pathsOf({ result: { output_directory: externalDir, filename: '形象照_微侧身_主推.jpg' } })).toEqual([externalImage])
    expect(pathsOf(null, '形象照.jpg 已生成', null, { outputDir: '.image-gen' })).toEqual(['.image-gen/形象照.jpg'])
  })

  it('prefers an absolute output directory over a relative candidate', () => {
    expect(pathsOf({ outputDir: '.image-gen' }, '形象照_微侧身_主推.jpg', null, { output_dir: externalDir })).toEqual([externalImage])
  })

  it('does not turn a No such file error into a workspace file link', () => {
    useUIStore.setState({ currentWorkspace: '/project' })
    expect(pathsOf(null, 'Error: No such file or directory')).toEqual([])
    expect(pathsOf(null, 'Error: filename="形象照.jpg" No such file or directory')).toEqual([])
  })
})

it('opens the original external path from a media tool card', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke').mockImplementation(async (method, req) => {
    if (method === 'fs.resolvePath') return { exists: true, path: req.path, exact: true, fuzzy: false }
    if (method === 'shell.readImagePreview') return { ok: false, error: 'outside_workspace' }
    return { ok: true }
  })
  useUIStore.setState({ currentWorkspace: '/project' })
  const { getByRole } = render(renderToolCard({ toolName: 'image_gen', toolDetails: { imagePath: externalImage } }, 'media'))
  expect(getByRole('button', { name: i18n.t('timeline:toolOpen') })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '形象照_微侧身_主推.jpg' })).toBeNull()
  await act(async () => {
    fireEvent.click(getByRole('button', { name: i18n.t('timeline:toolOpen') }))
    await Promise.resolve()
  })
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('shell.openPath', { path: externalImage }))
  expect(invoke).not.toHaveBeenCalledWith('shell.openPath', { path: `/project/${externalImage.split('/').pop()}` })
})

it('opens a relative media asset against the tool cwd, not the project workspace', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke').mockImplementation(async (method, req) => {
    if (method === 'fs.resolvePath') return { exists: true, path: req.path, exact: true, fuzzy: false }
    if (method === 'shell.readImagePreview') return { ok: false, error: 'outside_workspace' }
    return { ok: true }
  })
  useUIStore.setState({ currentWorkspace: '/project' })
  const { getByRole } = render(renderToolCard({
    toolName: 'image_gen',
    toolDetails: { path: '形象照.jpg', cwd: '/tmp/other-dir' },
  }, 'media'))
  await act(async () => {
    fireEvent.click(getByRole('button', { name: i18n.t('timeline:toolOpen') }))
    await Promise.resolve()
  })
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('shell.openPath', { path: '/tmp/other-dir/形象照.jpg' }))
})

it('opens a bare result file under the tool outputDir instead of the project workspace', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke').mockImplementation(async (method, req) => {
    if (method === 'fs.resolvePath') return { exists: true, path: req.path, exact: true, fuzzy: false }
    if (method === 'shell.readImagePreview') return { ok: false, error: 'outside_workspace' }
    return { ok: true }
  })
  useUIStore.setState({ currentWorkspace: '/project' })
  const { getByRole } = render(renderToolCard({
    toolName: 'image_gen',
    toolArgs: { outputDir: externalDir },
    toolOutput: '形象照_微侧身_主推.jpg',
  }, 'default'))
  await act(async () => {
    fireEvent.click(getByRole('button', { name: i18n.t('timeline:toolOpen') }))
    await Promise.resolve()
  })
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('shell.openPath', { path: externalImage }))
  expect(invoke).not.toHaveBeenCalledWith('shell.openPath', { path: `/project/形象照_微侧身_主推.jpg` })
})

it('shows and opens an external file path from the default tool template', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke').mockImplementation(async (method, req) => {
    if (method === 'fs.resolvePath') return { exists: true, path: req.path, exact: true, fuzzy: false }
    return { ok: true }
  })
  useUIStore.setState({ currentWorkspace: '/project' })
  const { getByRole } = render(renderToolCard({ toolName: 'image_gen', toolDetails: { savedPath: externalImage }, toolOutput: 'done' }, 'default'))
  expect(screen.queryByRole('link', { name: '形象照_微侧身_主推.jpg' })).toBeNull()
  expect(screen.getByText('形象照_微侧身_主推.jpg')).toBeInTheDocument()
  await act(async () => {
    fireEvent.click(getByRole('button', { name: i18n.t('timeline:toolOpen') }))
    await Promise.resolve()
  })
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('shell.openPath', { path: externalImage }))
})

it('uses the default on a missing preference and stops loading when switching adapters', async () => {
  const invoke = vi.spyOn(ipcClient, 'invoke')
    .mockResolvedValueOnce({ view: {} })
    .mockResolvedValueOnce({ ok: false, error: 'not_found' })
    .mockResolvedValue({ view: { showInlinePreview: false } })
  useUIStore.setState({ currentWorkspace: '/workspace' })
  const item = { toolName: 'image_gen', toolDetails: { file: 'first.png' } }
  const { rerender } = render(renderToolCard(item, 'media', 'pi-image-gen'))
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('shell.readImagePreview', { workspaceRoot: '/workspace', path: 'first.png' }))
  await act(async () => {
    rerender(renderToolCard({ ...item, toolDetails: { file: 'second.png' } }, 'media', 'project.images'))
  })
  expect(invoke).toHaveBeenLastCalledWith('adapter.config.get', { adapterId: 'project.images', workspaceId: '/workspace' })
  expect(invoke).toHaveBeenCalledTimes(3)
})

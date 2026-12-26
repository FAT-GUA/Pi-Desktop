import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  downloadLazyNpm,
  ensureLazyNpm,
  installManagedNpm,
  npmSpawnError,
  readManagedNpmStatus,
  resolveLazyNpmCommand,
  resolveManagedNpmCli,
  uninstallManagedNpm,
  upgradeManagedNpm,
} from './sdk-manager-npm'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({ app: { getPath: () => paths.userData } }))

const version = '12.2.3'
const manifest = JSON.stringify({ name: 'npm', version })
// The fake CLI can only report its version when its bundled module is present.
const cliSource = `
  if (process.argv[2] !== '--version' || process.env.ELECTRON_RUN_AS_NODE !== '1') process.exit(1)
  console.log(require('../lib/cli.js'))
`
const files = {
  'bin/npm-cli.js': cliSource,
  'package.json': manifest,
  'lib/cli.js': `module.exports = '${version}'`,
}

function tar(entries: Record<string, string>): Buffer {
  const blocks: Buffer[] = []
  for (const [path, content] of Object.entries(entries)) {
    const data = Buffer.from(content)
    const header = Buffer.alloc(512)
    header.write(`package/${path}`)
    header.write('0000644', 100)
    header.write(data.length.toString(8).padStart(11, '0'), 124)
    header.fill(32, 148, 156)
    header.write('0', 156)
    header.write('ustar', 257)
    const checksum = header.reduce((sum, byte) => sum + byte, 0)
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148)
    blocks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)])
}

function archiveResponse(data = tar(files)): Response {
  return new Response(new Uint8Array(gzipSync(data)))
}

function filesFor(ver: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    'bin/npm-cli.js': cliSource,
    'package.json': JSON.stringify({ name: 'npm', version: ver }),
    'lib/cli.js': `module.exports = '${ver}'`,
    ...overrides,
  }
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
}

describe('downloadLazyNpm', () => {
  const fetchNpm = vi.fn<typeof fetch>()
  let root: string
  let base: string
  let cli: string

  beforeEach(() => {
    paths.userData = mkdtempSync(join(tmpdir(), 'pi-lazy-npm-'))
    root = join(paths.userData, 'npm-runtime')
    base = join(root, `npm-${version}`)
    cli = join(base, 'bin', 'npm-cli.js')
    vi.stubGlobal('fetch', fetchNpm.mockReset())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    rmSync(paths.userData, { recursive: true, force: true })
  })

  it('shares a single download, publishes the verified package and reuses it offline', async () => {
    fetchNpm.mockResolvedValueOnce(archiveResponse())
    const progress = vi.fn()
    await expect(Promise.all([downloadLazyNpm(progress), ensureLazyNpm()])).resolves.toEqual([cli, cli])
    expect(fetchNpm).toHaveBeenCalledWith(`https://registry.npmjs.org/npm/-/npm-${version}.tgz`, expect.anything())
    expect(readFileSync(cli, 'utf8')).toBe(cliSource)
    expect(readdirSync(root)).toEqual([`npm-${version}`])
    await expect(downloadLazyNpm(progress)).resolves.toBe(cli)
    expect(fetchNpm).toHaveBeenCalledTimes(1)
    expect(progress).toHaveBeenCalledTimes(1)
  })

  it('leaves an incomplete legacy cache untouched on extraction failure, then replaces only that version', async () => {
    mkdirSync(join(base, 'bin'), { recursive: true })
    writeFileSync(cli, 'partial')
    const sibling = join(root, 'npm-other')
    mkdirSync(sibling)
    writeFileSync(join(sibling, 'keep'), 'untouched')
    // A valid gzip stream ends partway through a tar entry after the CLI was written.
    const truncated = tar({ ...files, 'lib/last.js': 'unfinished' }).subarray(0, -1024 - 512 + 2)
    fetchNpm.mockResolvedValueOnce(archiveResponse(truncated)).mockResolvedValueOnce(archiveResponse())
    await expect(downloadLazyNpm()).rejects.toThrow('Truncated npm tar archive')
    expect(readFileSync(cli, 'utf8')).toBe('partial')
    expect(readdirSync(root).sort()).toEqual([`npm-${version}`, 'npm-other'])
    await expect(downloadLazyNpm()).resolves.toBe(cli)
    expect(readFileSync(cli, 'utf8')).toBe(cliSource)
    expect(readFileSync(join(sibling, 'keep'), 'utf8')).toBe('untouched')
  })

  it.each([
    ['missing CLI', { 'package.json': manifest }],
    ['wrong package', { ...files, 'package.json': JSON.stringify({ name: 'other', version }) }],
    ['missing bundled module', { 'bin/npm-cli.js': cliSource, 'package.json': manifest }],
    ['wrong CLI version', { ...files, 'lib/cli.js': "module.exports = '1.0.0'" }],
  ] as const)('never publishes a package with %s', async (_reason, entries) => {
    fetchNpm.mockResolvedValueOnce(archiveResponse(tar(entries)))
    await expect(downloadLazyNpm()).rejects.toThrow()
    expect(readdirSync(root)).toEqual([])
  })

  it('does not trust an unmarked legacy extraction even if --version would work', async () => {
    mkdirSync(join(base, 'bin'), { recursive: true })
    writeFileSync(join(base, 'package.json'), manifest)
    writeFileSync(cli, `console.log('${version}')`)
    fetchNpm.mockResolvedValueOnce(archiveResponse())
    await expect(downloadLazyNpm()).resolves.toBe(cli)
    expect(readFileSync(cli, 'utf8')).toBe(cliSource)
  })

  it('repairs a previously published package whose CLI no longer runs', async () => {
    fetchNpm.mockResolvedValueOnce(archiveResponse()).mockResolvedValueOnce(archiveResponse())
    await downloadLazyNpm()
    rmSync(join(base, 'lib', 'cli.js'))
    await expect(downloadLazyNpm()).resolves.toBe(cli)
    expect(fetchNpm).toHaveBeenCalledTimes(2)
    expect(readFileSync(join(base, 'lib', 'cli.js'), 'utf8')).toBe(files['lib/cli.js'])
  })

  it('releases the shared request after HTTP failure so the next call can retry', async () => {
    fetchNpm.mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(archiveResponse())
    const attempts = [downloadLazyNpm(), ensureLazyNpm()]
    await Promise.all(attempts.map((attempt) => expect(attempt).rejects.toThrow('HTTP 503')))
    await expect(downloadLazyNpm()).resolves.toBe(cli)
    expect(fetchNpm).toHaveBeenCalledTimes(2)
  })

  it('runs the cached npm CLI with Electron even when host npm is absent from PATH', async () => {
    fetchNpm.mockResolvedValueOnce(archiveResponse())
    await downloadLazyNpm()
    fetchNpm.mockClear()
    const previousPath = process.env.PATH
    process.env.PATH = join(paths.userData, 'missing-host-bin')
    try {
      await expect(resolveLazyNpmCommand()).resolves.toEqual([process.execPath, cli])
    } finally {
      if (previousPath === undefined) delete process.env.PATH
      else process.env.PATH = previousPath
    }
    expect(fetchNpm).not.toHaveBeenCalled()
  })

  it('never downloads when resolving npm for an operation and reports a clear install hint', async () => {
    await expect(resolveLazyNpmCommand()).rejects.toThrow('未安装 npm，请先在 设置 → 运行时 安装 npm')
    expect(fetchNpm).not.toHaveBeenCalled()
    fetchNpm.mockResolvedValueOnce(archiveResponse())
    await expect(installManagedNpm()).resolves.toBe(cli)
    expect(fetchNpm).toHaveBeenCalledTimes(1)
    await expect(resolveLazyNpmCommand()).resolves.toEqual([process.execPath, cli])
    expect(resolveManagedNpmCli()).toBe(cli)
    expect(readManagedNpmStatus()).toEqual({ installed: true, version, managed: true })
    expect(fetchNpm).toHaveBeenCalledTimes(1)
  })

  it('reports installed status only for a verified marker-backed package', async () => {
    expect(readManagedNpmStatus()).toEqual({ installed: false, version: null, managed: false })
    mkdirSync(join(base, 'bin'), { recursive: true })
    writeFileSync(join(base, 'package.json'), manifest)
    writeFileSync(cli, cliSource)
    expect(readManagedNpmStatus().installed).toBe(false)
    writeFileSync(join(base, '.pi-npm-ready'), version)
    expect(readManagedNpmStatus()).toEqual({ installed: true, version, managed: true })
  })

  it('refuses to upgrade without an installed managed npm and never contacts the registry', async () => {
    await expect(upgradeManagedNpm()).rejects.toThrow('未安装 npm')
    expect(fetchNpm).not.toHaveBeenCalled()
  })

  it('upgrades an installed managed npm from the official registry without touching external files', async () => {
    const outside = join(paths.userData, 'system-npm')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'keep'), 'system-npm')
    fetchNpm.mockResolvedValueOnce(archiveResponse())
    await installManagedNpm()
    fetchNpm.mockClear()
    const next = '13.0.0'
    fetchNpm
      .mockResolvedValueOnce(jsonResponse({ name: 'npm', version: next }))
      .mockResolvedValueOnce(archiveResponse(tar(filesFor(next))))
    const progress = vi.fn()

    const result = await upgradeManagedNpm(progress)

    expect(fetchNpm).toHaveBeenNthCalledWith(
      1,
      'https://registry.npmjs.org/npm/latest',
      expect.objectContaining({ headers: { accept: 'application/json' } }),
    )
    expect(fetchNpm).toHaveBeenNthCalledWith(
      2,
      `https://registry.npmjs.org/npm/-/npm-${next}.tgz`,
      expect.anything(),
    )
    const nextCli = join(root, `npm-${next}`, 'bin', 'npm-cli.js')
    expect(result).toEqual({
      upgraded: true,
      cli: nextCli,
      status: { installed: true, version: next, managed: true },
    })
    expect(readFileSync(nextCli, 'utf8')).toBe(cliSource)
    expect(resolveManagedNpmCli()).toBe(nextCli)
    expect(readdirSync(root)).toEqual([`npm-${next}`])
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('system-npm')
    expect(progress).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['invalid CLI version', () => archiveResponse(tar(filesFor('13.0.0', { 'lib/cli.js': "module.exports = '1.0.0'" })))],
    ['HTTP failure', () => new Response(null, { status: 503 })],
  ] as const)('keeps the old npm intact when upgrade fails with %s', async (_reason, badDownload) => {
    fetchNpm.mockResolvedValueOnce(archiveResponse())
    const oldCli = await installManagedNpm()
    fetchNpm.mockClear()
    fetchNpm
      .mockResolvedValueOnce(jsonResponse({ name: 'npm', version: '13.0.0' }))
      .mockResolvedValueOnce(badDownload())

    await expect(upgradeManagedNpm()).rejects.toThrow('升级 npm 失败')

    expect(readManagedNpmStatus()).toEqual({ installed: true, version, managed: true })
    expect(resolveManagedNpmCli()).toBe(oldCli)
    expect(readFileSync(oldCli, 'utf8')).toBe(cliSource)
    expect(readdirSync(root)).toEqual([`npm-${version}`])
  })

  it('reports already-latest without downloading a tarball', async () => {
    fetchNpm.mockResolvedValueOnce(archiveResponse())
    const cli = await installManagedNpm()
    fetchNpm.mockClear()
    fetchNpm.mockResolvedValueOnce(jsonResponse({ name: 'npm', version }))

    await expect(upgradeManagedNpm()).resolves.toEqual({
      upgraded: false,
      cli,
      status: { installed: true, version, managed: true },
    })
    expect(fetchNpm).toHaveBeenCalledTimes(1)
  })

  it('blocks install, upgrade, and uninstall while another npm operation is running', async () => {
    fetchNpm.mockResolvedValueOnce(archiveResponse())
    await installManagedNpm()
    fetchNpm.mockClear()
    let releaseMetadata!: () => void
    fetchNpm
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { releaseMetadata = () => resolve(jsonResponse({ version: '13.0.0' })) }))
      .mockResolvedValueOnce(archiveResponse(tar(filesFor('13.0.0'))))
    const pending = upgradeManagedNpm()
    await vi.waitFor(() => expect(fetchNpm).toHaveBeenCalledTimes(1))

    await expect(installManagedNpm()).rejects.toThrow('npm 正在安装、升级或卸载')
    expect(() => uninstallManagedNpm()).toThrow('npm 正在安装、升级或卸载')

    releaseMetadata()
    await expect(pending).resolves.toMatchObject({ upgraded: true })
    expect(fetchNpm).toHaveBeenCalledTimes(2)
  })

  it('uninstalls only the app-managed npm directory, idempotently and without touching sibling files', async () => {
    const outside = join(paths.userData, 'user-npm-keep')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'keep'), 'system-npm')
    fetchNpm.mockResolvedValueOnce(archiveResponse())
    await installManagedNpm()
    expect(readManagedNpmStatus().installed).toBe(true)
    expect(uninstallManagedNpm()).toEqual({
      removed: true,
      status: { installed: false, version: null, managed: false },
    })
    expect(fetchNpm).toHaveBeenCalledTimes(1)
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('system-npm')
    expect(uninstallManagedNpm()).toEqual({
      removed: false,
      status: { installed: false, version: null, managed: false },
    })
    await expect(resolveLazyNpmCommand()).rejects.toThrow('未安装 npm')
    expect(fetchNpm).toHaveBeenCalledTimes(1)
  })
})

describe('npmSpawnError', () => {
  it('localizes a spawn failure for the resolved npm command without masking other commands', () => {
    const command = [process.execPath, '/cache/bin/npm-cli.js']
    const electronFailure = Object.assign(new Error(`spawn ${process.execPath} ENOENT`), { code: 'ENOENT' })
    expect(npmSpawnError(electronFailure, command).message).toContain('npm 启动失败')
    expect(npmSpawnError(new Error('spawn /usr/bin/npm ENOENT')).message).toContain('npm 启动失败')
    const gitFailure = Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })
    expect(npmSpawnError(gitFailure, command).message).toBe('spawn git ENOENT')
  })
})

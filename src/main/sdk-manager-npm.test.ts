import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadLazyNpm, ensureLazyNpm } from './sdk-manager-npm'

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
})

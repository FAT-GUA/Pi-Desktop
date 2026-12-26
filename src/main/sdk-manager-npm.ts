import { app } from 'electron'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { mainLabel } from '@shared/main-labels'
import { getMainUiLanguage } from '@shared/main-language'

const LAZY_NPM_VERSION = '12.2.3'
const LAZY_NPM_URL = `https://registry.npmjs.org/npm/-/npm-${LAZY_NPM_VERSION}.tgz`
const READY_FILE = '.pi-npm-ready'
const execFileAsync = promisify(execFile)
const pendingDownloads = new Map<string, Promise<string>>()

function downloadError(reason: string): Error {
  return new Error(mainLabel(getMainUiLanguage(), 'sdk.npmDownloadFailed', { reason }))
}

/** Minimal tar.gz extractor for the published npm package tarball (no external tar needed). */
function extractTgz(tgz: Buffer, destDir: string): void {
  const tar = gunzipSync(tgz)
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((b) => b === 0)) {
      if (offset + 1024 <= tar.length && tar.subarray(offset + 512, offset + 1024).every((b) => b === 0)) return
      break
    }
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const sizeField = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim()
    if (!/^[0-7]+$/.test(sizeField)) throw downloadError('Invalid npm tar entry size')
    const size = parseInt(sizeField, 8)
    const nextOffset = offset + 512 + Math.ceil(size / 512) * 512
    if (nextOffset > tar.length) break
    const type = String.fromCharCode(header[156] || 48)
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const full = prefix ? `${prefix}/${rawName}` : rawName
    const rel = full.split('/').slice(1).join('/')
    if (rel && (type === '5' || type === '0')) {
      if (rel.split('/').includes('..') || rel.startsWith('/') || rel.includes('\\') || rel.includes(':')) {
        throw downloadError('Invalid npm tar path')
      }
      const target = join(destDir, rel)
      if (type === '5') {
        mkdirSync(target, { recursive: true })
      } else {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, tar.subarray(offset + 512, offset + 512 + size), { mode: 0o644 })
      }
    }
    offset = nextOffset
  }
  throw downloadError('Truncated npm tar archive')
}

async function isUsableNpm(dir: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    if (pkg.name !== 'npm' || pkg.version !== LAZY_NPM_VERSION) return false
    const cli = join(dir, 'bin', 'npm-cli.js')
    if (!statSync(cli).isFile()) return false
    const { stdout } = await execFileAsync(process.execPath, [cli, '--version'], {
      windowsHide: true,
      timeout: 15_000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', npm_config_offline: 'true', npm_config_update_notifier: 'false' },
    })
    return stdout.trim() === LAZY_NPM_VERSION
  } catch {
    return false
  }
}

async function prepareNpm(base: string, onProgress?: (line: string) => void): Promise<string> {
  const cli = join(base, 'bin', 'npm-cli.js')
  // Legacy caches were extracted in place and may be missing files not loaded by --version.
  try {
    if (readFileSync(join(base, READY_FILE), 'utf8') === LAZY_NPM_VERSION && await isUsableNpm(base)) return cli
  } catch {
    // Missing or unreadable completion marker: rebuild from a fresh archive.
  }
  onProgress?.(mainLabel(getMainUiLanguage(), 'sdk.npmDownloading'))
  const resp = await fetch(LAZY_NPM_URL, { signal: AbortSignal.timeout(120_000) })
  if (!resp.ok) throw downloadError(`HTTP ${resp.status}`)
  const tgz = Buffer.from(await resp.arrayBuffer())
  mkdirSync(dirname(base), { recursive: true })
  const staging = mkdtempSync(`${base}.tmp-`)
  try {
    extractTgz(tgz, staging)
    if (!(await isUsableNpm(staging))) throw downloadError('Invalid npm package or CLI version')
    writeFileSync(join(staging, READY_FILE), LAZY_NPM_VERSION)
    rmSync(base, { recursive: true, force: true })
    renameSync(staging, base)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return cli
}

/** Download npm on demand (only when installing/upgrading the runtime) and return its CLI entry. */
export async function downloadLazyNpm(onProgress?: (line: string) => void): Promise<string> {
  const base = join(app.getPath('userData'), 'npm-runtime', `npm-${LAZY_NPM_VERSION}`)
  const pending = pendingDownloads.get(base)
  if (pending) return pending
  const request = prepareNpm(base, onProgress).finally(() => pendingDownloads.delete(base))
  pendingDownloads.set(base, request)
  return request
}

export const ensureLazyNpm = downloadLazyNpm

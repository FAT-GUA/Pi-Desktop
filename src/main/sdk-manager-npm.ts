import { app } from 'electron'
import { execFile } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { errorMessage } from '@shared/error-message'
import { mainLabel } from '@shared/main-labels'
import { getMainUiLanguage } from '@shared/main-language'

const LAZY_NPM_VERSION = '12.2.3'
const NPM_REGISTRY_LATEST_URL = 'https://registry.npmjs.org/npm/latest'
const npmTarballUrl = (version: string): string => `https://registry.npmjs.org/npm/-/npm-${version}.tgz`
const READY_FILE = '.pi-npm-ready'
const execFileAsync = promisify(execFile)
const pendingOperations = new Map<string, PendingNpmOperation>()

export interface ManagedNpmStatus {
  installed: boolean
  version: string | null
  managed: boolean
}

export interface ManagedNpmUpgradeResult {
  upgraded: boolean
  cli: string
  status: ManagedNpmStatus
}

type NpmOperationKind = 'install' | 'upgrade'

interface PendingNpmOperation {
  kind: NpmOperationKind
  promise: Promise<unknown>
}

interface ManagedNpmInstall {
  version: string
  base: string
  cli: string
}

function downloadError(reason: string): Error {
  return new Error(mainLabel(getMainUiLanguage(), 'sdk.npmDownloadFailed', { reason }))
}

function upgradeError(reason: string): Error {
  return new Error(mainLabel(getMainUiLanguage(), 'sdk.npmUpgradeFailed', { reason }))
}

function managedNpmRoot(userDataDir: string): string {
  return join(userDataDir, 'npm-runtime')
}

function managedNpmBase(userDataDir: string, version = LAZY_NPM_VERSION): string {
  return join(managedNpmRoot(userDataDir), `npm-${version}`)
}

function parseNpmVersion(version: string): { core: [number, number, number]; prerelease: string[] } | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version)
  if (!match) return null
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

/** Semver precedence; returns 0 when either value is not a plain semver string. */
function compareNpmVersions(a: string, b: string): number {
  const left = parseNpmVersion(a)
  const right = parseNpmVersion(b)
  if (!left || !right) return a === b ? 0 : a.localeCompare(b)
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return left.core[i] - right.core[i]
  }
  if (!left.prerelease.length && !right.prerelease.length) return 0
  if (!left.prerelease.length) return 1
  if (!right.prerelease.length) return -1
  const length = Math.max(left.prerelease.length, right.prerelease.length)
  for (let i = 0; i < length; i++) {
    const x = left.prerelease[i]
    const y = right.prerelease[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) return Number(x) - Number(y)
    if (xNum) return -1
    if (yNum) return 1
    return x.localeCompare(y)
  }
  return 0
}

function readManagedNpmInstallAt(root: string, entryName: string): ManagedNpmInstall | null {
  const version = entryName.slice('npm-'.length)
  if (!parseNpmVersion(version)) return null
  const base = join(root, entryName)
  try {
    if (readFileSync(join(base, READY_FILE), 'utf8') !== version) return null
    const pkg = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown }
    if (pkg.name !== 'npm' || pkg.version !== version) return null
    const cli = join(base, 'bin', 'npm-cli.js')
    if (!statSync(cli).isFile()) return null
    return { version, base, cli }
  } catch {
    return null
  }
}

/** Verified app-managed installs, newest first. Never scans system or user npm. */
function findManagedNpmInstalls(userDataDir: string): ManagedNpmInstall[] {
  const root = managedNpmRoot(userDataDir)
  let entries: Array<{ name: string; isDirectory: () => boolean }>
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('npm-'))
    .map((entry) => readManagedNpmInstallAt(root, entry.name))
    .filter((install): install is ManagedNpmInstall => install !== null)
    .sort((a, b) => compareNpmVersions(b.version, a.version))
}

/** Synchronous, marker-backed status: only a verified explicit install counts as app-managed npm. */
export function readManagedNpmStatus(userDataDir = app.getPath('userData')): ManagedNpmStatus {
  const current = findManagedNpmInstalls(userDataDir)[0]
  if (!current) return { installed: false, version: null, managed: false }
  return { installed: true, version: current.version, managed: true }
}

/** Minimal tar.gz extractor for the published npm package tarball (no external tar needed). */
function extractTgz(tgz: Buffer, destDir: string, fail: (reason: string) => Error = downloadError): void {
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
    if (!/^[0-7]+$/.test(sizeField)) throw fail('Invalid npm tar entry size')
    const size = parseInt(sizeField, 8)
    const nextOffset = offset + 512 + Math.ceil(size / 512) * 512
    if (nextOffset > tar.length) break
    const type = String.fromCharCode(header[156] || 48)
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const full = prefix ? `${prefix}/${rawName}` : rawName
    const rel = full.split('/').slice(1).join('/')
    if (rel && (type === '5' || type === '0')) {
      if (rel.split('/').includes('..') || rel.startsWith('/') || rel.includes('\\') || rel.includes(':')) {
        throw fail('Invalid npm tar path')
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
  throw fail('Truncated npm tar archive')
}

async function isUsableNpm(dir: string, expectedVersion: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    if (pkg.name !== 'npm' || pkg.version !== expectedVersion) return false
    const cli = join(dir, 'bin', 'npm-cli.js')
    if (!statSync(cli).isFile()) return false
    const { stdout } = await execFileAsync(process.execPath, [cli, '--version'], {
      windowsHide: true,
      timeout: 15_000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', npm_config_offline: 'true', npm_config_update_notifier: 'false' },
    })
    return stdout.trim() === expectedVersion
  } catch {
    return false
  }
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
    throw error
  }
}

/**
 * Publish a verified staging directory. The old directory stays in place until the rename
 * succeeds, and is restored if publishing fails.
 */
function publishNpmDirectory(staging: string, target: string, fail: (reason: string) => Error): void {
  const backup = `${target}.old-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  let movedBackup = false
  if (pathExists(target)) {
    try {
      renameSync(target, backup)
      movedBackup = true
    } catch (error) {
      throw fail(errorMessage(error))
    }
  }
  try {
    renameSync(staging, target)
  } catch (error) {
    if (movedBackup) {
      try {
        renameSync(backup, target)
      } catch (rollbackError) {
        console.warn('[npm] failed to restore previous npm directory:', errorMessage(rollbackError))
      }
    }
    throw fail(errorMessage(error))
  }
  if (movedBackup) {
    try {
      rmSync(backup, { recursive: true, force: true })
    } catch (error) {
      console.warn('[npm] failed to remove previous npm directory:', errorMessage(error))
    }
  }
}

async function prepareNpmAt(
  base: string,
  version: string,
  onProgress: ((line: string) => void) | undefined,
  fail: (reason: string) => Error,
): Promise<string> {
  const cli = join(base, 'bin', 'npm-cli.js')
  // Legacy caches were extracted in place and may be missing files not loaded by --version.
  try {
    if (readFileSync(join(base, READY_FILE), 'utf8') === version && await isUsableNpm(base, version)) return cli
  } catch {
    // Missing or unreadable completion marker: rebuild from a fresh archive.
  }
  onProgress?.(mainLabel(getMainUiLanguage(), 'sdk.npmDownloading'))
  let resp: Response
  try {
    resp = await fetch(npmTarballUrl(version), { signal: AbortSignal.timeout(120_000) })
  } catch (error) {
    throw fail(errorMessage(error))
  }
  if (!resp.ok) throw fail(`HTTP ${resp.status}`)
  let tgz: Buffer
  try {
    tgz = Buffer.from(await resp.arrayBuffer())
  } catch (error) {
    throw fail(errorMessage(error))
  }
  mkdirSync(dirname(base), { recursive: true })
  const staging = mkdtempSync(`${base}.tmp-`)
  try {
    extractTgz(tgz, staging, fail)
    if (!(await isUsableNpm(staging, version))) throw fail('Invalid npm package or CLI version')
    writeFileSync(join(staging, READY_FILE), version)
    publishNpmDirectory(staging, base, fail)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return cli
}

async function fetchLatestNpmVersion(fail: (reason: string) => Error): Promise<string> {
  let resp: Response
  try {
    resp = await fetch(NPM_REGISTRY_LATEST_URL, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(25_000),
    })
  } catch (error) {
    throw fail(errorMessage(error))
  }
  if (!resp.ok) throw fail(`HTTP ${resp.status}`)
  let data: { version?: unknown }
  try {
    data = (await resp.json()) as { version?: unknown }
  } catch (error) {
    throw fail(errorMessage(error))
  }
  if (typeof data?.version !== 'string' || !parseNpmVersion(data.version)) {
    throw fail('Invalid npm registry metadata')
  }
  return data.version
}

function runNpmOperation<T>(
  root: string,
  kind: NpmOperationKind,
  task: () => Promise<T>,
): Promise<T> {
  const pending = pendingOperations.get(root)
  if (pending) {
    if (pending.kind === kind) return pending.promise as Promise<T>
    return Promise.reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.npmBusy')))
  }
  const promise = Promise.resolve().then(task).finally(() => {
    if (pendingOperations.get(root)?.promise === promise) pendingOperations.delete(root)
  })
  pendingOperations.set(root, { kind, promise })
  return promise
}

/**
 * Explicitly download and verify the app-managed npm package. Only the user-facing
 * "install npm" action reaches this path; runtime/package operations require it already exists.
 */
export async function installManagedNpm(
  onProgress?: (line: string) => void,
  userDataDir = app.getPath('userData'),
): Promise<string> {
  const root = managedNpmRoot(userDataDir)
  return runNpmOperation(root, 'install', () =>
    prepareNpmAt(managedNpmBase(userDataDir), LAZY_NPM_VERSION, onProgress, downloadError))
}

/**
 * Upgrade the app-managed npm from the official registry. Only an already installed managed
 * npm can be upgraded; the new package is verified in a temporary directory and the previous
 * version remains active if anything fails. System/user npm is never touched.
 */
export async function upgradeManagedNpm(
  onProgress?: (line: string) => void,
  userDataDir = app.getPath('userData'),
): Promise<ManagedNpmUpgradeResult> {
  const root = managedNpmRoot(userDataDir)
  return runNpmOperation(root, 'upgrade', async () => {
    const before = readManagedNpmStatus(userDataDir)
    if (!before.installed || !before.version) {
      throw new Error(mainLabel(getMainUiLanguage(), before.managed ? 'sdk.npmNotManaged' : 'sdk.npmNotInstalled'))
    }
    if (!before.managed) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.npmNotManaged'))
    const latest = await fetchLatestNpmVersion(upgradeError)
    if (compareNpmVersions(latest, before.version) <= 0) {
      const current = findManagedNpmInstalls(userDataDir)[0]
      if (!current) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.npmNotInstalled'))
      return { upgraded: false, cli: current.cli, status: before }
    }
    const targetBase = managedNpmBase(userDataDir, latest)
    const cli = await prepareNpmAt(targetBase, latest, onProgress, upgradeError)
    const previousBase = managedNpmBase(userDataDir, before.version)
    if (previousBase !== targetBase) {
      try {
        rmSync(previousBase, { recursive: true, force: true })
      } catch (error) {
        console.warn('[npm] failed to remove previous npm version:', errorMessage(error))
      }
    }
    return { upgraded: true, cli, status: readManagedNpmStatus(userDataDir) }
  })
}

/** Compatibility name for the explicit install path; never called by package/runtime operations. */
export async function downloadLazyNpm(onProgress?: (line: string) => void): Promise<string> {
  return installManagedNpm(onProgress)
}

/** @deprecated Explicit install alias retained for older imports. */
export const ensureLazyNpm = downloadLazyNpm

/** Path of an already-installed managed npm CLI; never downloads. */
export function resolveManagedNpmCli(userDataDir = app.getPath('userData')): string {
  const current = findManagedNpmInstalls(userDataDir)[0]
  if (!current) {
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.npmNotInstalled'))
  }
  return current.cli
}

/** argv for the SDK package manager: run the verified npm CLI on Electron's Node runtime. */
export function lazyNpmCommand(cli: string): string[] {
  return [process.execPath, cli]
}

/** Resolve an existing app-managed npm command without ever downloading one. */
export async function resolveLazyNpmCommand(
  _onProgress?: (line: string) => void,
  userDataDir = app.getPath('userData'),
): Promise<string[]> {
  return lazyNpmCommand(resolveManagedNpmCli(userDataDir))
}

export const resolveManagedNpmCommand = resolveLazyNpmCommand

/**
 * Remove only the app-managed npm directory under userData. System/user npm installs are
 * untouched and missing state is a successful no-op.
 */
export function uninstallManagedNpm(
  userDataDir = app.getPath('userData'),
): { removed: boolean; status: ManagedNpmStatus } {
  const root = managedNpmRoot(userDataDir)
  if (pendingOperations.has(root)) {
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.npmBusy'))
  }
  let exists = false
  try {
    lstatSync(root)
    exists = true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') {
      throw new Error(mainLabel(getMainUiLanguage(), 'sdk.npmUninstallFailed', { reason: errorMessage(error) }))
    }
  }
  if (!exists) return { removed: false, status: readManagedNpmStatus(userDataDir) }
  try {
    const stat = lstatSync(root)
    if (stat.isSymbolicLink()) unlinkSync(root)
    else rmSync(root, { recursive: true, force: true })
  } catch (error) {
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.npmUninstallFailed', { reason: errorMessage(error) }))
  }
  return { removed: true, status: readManagedNpmStatus(userDataDir) }
}

/** Replace a raw spawn ENOENT/EACCES for npm with a friendly localized failure. */
export function npmSpawnError(error: unknown, npmCommand?: readonly string[]): Error {
  const message = errorMessage(error)
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : ''
  const spawnFailure = code === 'ENOENT' || code === 'EACCES' || /\b(?:ENOENT|EACCES)\b/.test(message)
  if (!spawnFailure) return error instanceof Error ? error : new Error(message)
  const targetsNpm = (npmCommand ?? []).some((part) => part.length > 0 && message.includes(part))
    || /\bspawn\s+(?:.*[\\/])?npm(?:\.cmd|\.exe)?\b/i.test(message)
  if (!targetsNpm) return error instanceof Error ? error : new Error(message)
  return new Error(mainLabel(getMainUiLanguage(), 'sdk.npmStartFailed', { reason: message }))
}

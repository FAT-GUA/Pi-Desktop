// SDK Manager - current.json 读写、registry 查询、独立运行时安装编排

import { lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { spawn } from 'child_process'
import { app } from 'electron'
import { errorMessage } from '@shared/error-message'
import { emitOperationEvent } from './operation-events'
import {
  resolveActiveSdk,
  clearGlobalSdkPathCache,
  isRuntimeGeneration,
  readSdkPointer,
  readSdkSelection,
  setSdkCandidate,
  resolveUserSdkPath,
  readUserSdkVersion,
  listManagedLegacyRuntimeEntries,
  type SdkKind,
  type SdkSelection,
} from './sdk-loader'
import {
  resolveWslActiveSdk,
  assertWslSdkAvailable,
  invalidateWslSdkResolveCache,
} from './wsl/sdk-resolve'
import { invalidateWslEnvCaches } from './wsl/wsl-exec'
import { readManagedNpmStatus, resolveManagedNpmCli, type ManagedNpmStatus } from './sdk-manager-npm'
import { mainLabel } from '@shared/main-labels'
import { getMainUiLanguage } from '@shared/main-language'

const PKG = '@earendil-works/pi-coding-agent'
const REGISTRY_URL = 'https://registry.npmjs.org/@earendil-works%2Fpi-coding-agent'

export interface SdkStatus {
  builtinVersion: string
  globalVersion: string | null
  userVersion: string | null
  runtimeVersion?: string | null
  active: { kind: SdkKind; version: string; fallbackReason?: string }
  latest: string | null
  /** Compatibility flag: true only when the app-managed npm package is installed. */
  npmAvailable: boolean
  /** Installed app-managed npm (status, version, managed by the app). */
  npm: ManagedNpmStatus
  /** Flat compatibility view of npm.version and npm.managed. */
  npmVersion?: string | null
  npmManaged?: boolean
  /** True when the active host runtime is an app-managed legacy prefix or UUID generation (safe to uninstall). */
  runtimeManaged: boolean
  /** Worker init 时目标 SDK 加载失败已回退内置（运行时信号）。 */
  workerFallback?: boolean
}

const SDK_STATUS_TTL_MS = 60_000
let sdkStatusCache: { at: number; value: SdkStatus } | null = null

const REGISTRY_TTL_MS = 10 * 60_000
let registryCache: { at: number; value: { versions: string[]; latest: string | null } } | null = null

export function invalidateSdkManagerCaches(): void {
  clearGlobalSdkPathCache()
  sdkStatusCache = null
  wslSdkCache = null
  registryCache = null
  invalidateWslSdkResolveCache()
  invalidateWslEnvCaches()
}

export function readSdkStatus(userDataDir: string): SdkStatus {
  const { kind, version, fallbackReason } = resolveActiveSdk(userDataDir)
  const runtimeVersion = kind === 'user' ? version : null
  const npm = readManagedNpmStatus(userDataDir)
  const pointer = readSdkPointer(userDataDir)
  return {
    builtinVersion: '',
    globalVersion: null,
    userVersion: runtimeVersion,
    runtimeVersion,
    active: { kind, version, fallbackReason },
    latest: null,
    npmAvailable: npm.installed,
    npm,
    npmVersion: npm.version,
    npmManaged: npm.managed,
    runtimeManaged: kind === 'user' && (
      (!!pointer.userDir && isRuntimeGeneration(pointer.userDir)) ||
      listManagedLegacyRuntimeEntries(userDataDir).length > 0
    ),
  }
}

export function readSdkStatusCached(userDataDir: string, opts?: { refresh?: boolean }): SdkStatus {
  const now = Date.now()
  if (!opts?.refresh && sdkStatusCache && now - sdkStatusCache.at < SDK_STATUS_TTL_MS) {
    return sdkStatusCache.value
  }
  const value = readSdkStatus(userDataDir)
  sdkStatusCache = { at: now, value }
  return value
}

/**
 * WSL 模式下全局 SDK 探测：发行版内 `npm i -g` 的 pi-coding-agent 视为全局版本。
 * 探测是异步的（要跑 wsl.exe bash 探测脚本），返回发行版内 SDK 的版本与生效 kind。
 */
export async function readWslSdkStatus(
  distro: string,
  opts?: { refresh?: boolean },
): Promise<{
  globalVersion: string | null
  active: SdkStatus['active']
}> {
  const sdk = await resolveWslActiveSdk(distro, opts)
  if (!sdk) {
    return { globalVersion: null, active: { kind: 'builtin', version: '' } }
  }
  return {
    globalVersion: sdk.version,
    active: { kind: 'global', version: sdk.version || '' },
  }
}

let wslSdkCache: { at: number; distro: string; value: { globalVersion: string | null; active: SdkStatus['active'] } } | null = null

/**
 * WSL 模式生效环境探测（含 TTL 缓存，独立于宿主 sdkStatusCache）。
 * WSL 模式下 worker 实际用 resolveWslActiveSdk 决定 SDK，current.json 只在宿主模式生效。
 */
export async function readWslSdkStatusCached(
  distro: string,
  opts?: { refresh?: boolean },
): Promise<{ globalVersion: string | null; active: SdkStatus['active'] }> {
  const now = Date.now()
  if (!opts?.refresh && wslSdkCache && wslSdkCache.distro === distro && now - wslSdkCache.at < SDK_STATUS_TTL_MS) {
    return wslSdkCache.value
  }
  const value = await readWslSdkStatus(distro, opts)
  wslSdkCache = { at: now, distro, value }
  return value
}

export function isAllowedSdkVersion(version: string, registry: { versions: string[]; latest: string | null }): boolean {
  const v = version.trim()
  if (!v) return false
  if (registry.latest && v === registry.latest) return true
  return registry.versions.includes(v)
}

export async function listRegistryVersionsCached(opts?: { refresh?: boolean }): Promise<{
  versions: string[]
  latest: string | null
}> {
  const now = Date.now()
  if (!opts?.refresh && registryCache && now - registryCache.at < REGISTRY_TTL_MS) {
    return registryCache.value
  }
  const value = await listRegistryVersions()
  registryCache = value.versions.length ? { at: now, value } : null
  return value
}

export async function listRegistryVersions(): Promise<{ versions: string[]; latest: string | null }> {
  const started = Date.now()
  emitOperationEvent({ operation: 'sdk.listRegistryVersions', status: 'start' })
  try {
    const resp = await fetch(REGISTRY_URL, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(25_000) })
    if (!resp.ok) {
      emitOperationEvent({ operation: 'sdk.listRegistryVersions', status: 'error', durationMs: Date.now() - started, detail: `http_${resp.status}` })
      return { versions: [], latest: null }
    }
    const data = (await resp.json()) as { versions?: Record<string, unknown>; 'dist-tags'?: { latest?: string } }
    const versions = Object.keys(data.versions || {})
    const latest = data['dist-tags']?.latest || null
    emitOperationEvent({ operation: 'sdk.listRegistryVersions', status: 'ok', durationMs: Date.now() - started })
    return { versions, latest }
  } catch (e) {
    const detail = errorMessage(e)
    emitOperationEvent({
      operation: 'sdk.listRegistryVersions',
      status: detail.toLowerCase().includes('timeout') ? 'timeout' : 'error',
      durationMs: Date.now() - started,
      detail,
    })
    return { versions: [], latest: null }
  }
}

let installing = false

function sdkDir(): string {
  return join(app.getPath('userData'), 'sdk')
}

function currentJsonPath(): string {
  return join(sdkDir(), 'current.json')
}

function writeSelectionFile(contents: string): void {
  mkdirSync(sdkDir(), { recursive: true })
  const currentPath = currentJsonPath()
  const tempPath = `${currentPath}.${randomUUID()}.tmp`
  try {
    writeFileSync(tempPath, contents, 'utf8')
    renameSync(tempPath, currentPath)
  } catch (error) {
    try { rmSync(tempPath, { force: true }) } catch (cleanupError) {
      console.warn('[SDK] failed to clean temporary pointer:', errorMessage(cleanupError))
    }
    throw error
  }
}

function removeGeneration(userDir: string, failedCandidate = false): void {
  if (!isRuntimeGeneration(userDir)) return
  const runtime = join(app.getPath('userData'), 'runtime')
  try {
    if (lstatSync(runtime).isSymbolicLink()) return
    const prefix = join(runtime, userDir)
    if (!lstatSync(prefix).isDirectory()) return
    // A failed npm invocation may have left only a partial installation. For older
    // generations require a contained entry and matching package, not just a UUID.
    if (!failedCandidate && !readUserSdkVersion(app.getPath('userData'), userDir)) return
    rmSync(prefix, { recursive: true, force: true })
  } catch (error) {
    console.warn('[SDK] failed to clean runtime generation:', errorMessage(error))
  }
}

export interface InstalledSdkVersion {
  userDir: string
}

let pending: { userDir: string; committed: boolean; retired?: string } | null = null

/** Keep the lock and old generation until the main process and worker confirm the upgrade. */
export async function installVersion(
  version: string,
  onProgress: (line: string) => void,
): Promise<InstalledSdkVersion> {
  if (installing) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.installBusy'))
  installing = true
  let created: string | undefined
  try {
    const userDataDir = app.getPath('userData')
    // Runtime installs never bootstrap npm: the user must explicitly install npm first.
    const npmCli = resolveManagedNpmCli(userDataDir)
    const runtime = join(userDataDir, 'runtime')
    mkdirSync(runtime, { recursive: true })
    if (lstatSync(runtime).isSymbolicLink()) throw new Error('Invalid runtime directory')
    const userDir = `runtime-${randomUUID()}`
    const prefix = join(runtime, userDir)
    mkdirSync(prefix)
    created = userDir
    const npmArgs = [
      'install', '-g',
      '--ignore-scripts',
      '--no-audit', '--no-fund',
      '--prefix', prefix,
      `${PKG}@${version}`,
    ]
    onProgress(`npm ${npmArgs.join(' ')}`)
    await new Promise<void>((resolve, reject) => {
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(process.execPath, [npmCli, ...npmArgs], {
          windowsHide: true,
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            npm_config_update_notifier: 'false',
            npm_config_fund: 'false',
            npm_config_audit: 'false',
          },
        })
      } catch (error) {
        reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.npmStartFailed', { reason: errorMessage(error) })))
        return
      }
      const onLine = (buf: Buffer) => {
        for (const line of buf.toString().split('\n')) {
          const t = line.replace(/\r$/, '').trim()
          if (t) onProgress(t)
        }
      }
      child.stdout?.on('data', onLine)
      child.stderr?.on('data', onLine)
      const timer = setTimeout(() => {
        reject(new Error('npm install timeout (300s)'))
        child.kill('SIGKILL')
      }, 300_000)
      child.on('error', (err) => {
        clearTimeout(timer)
        reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.npmStartFailed', { reason: err.message })))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.npmExit', { code: String(code) })))
      })
    })
    const actual = readUserSdkVersion(userDataDir, userDir)
    if (!actual) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.entryMissing'))
    if (actual !== version) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.kindMismatch', { expected: version, actual }))
    invalidateSdkManagerCaches()
    setSdkCandidate(userDataDir, userDir)
    pending = { userDir, committed: false }
    return { userDir }
  } catch (error) {
    installing = false
    if (created) removeGeneration(created, true)
    throw error
  }
}

/** The rename is the commit point: on any write error the old pointer is still intact. */
export function commitVersionInstall(userDir: string): void {
  if (!pending || pending.userDir !== userDir || pending.committed) throw new Error('No pending runtime installation')
  const userDataDir = app.getPath('userData')
  const previous = readSdkPointer(userDataDir)
  const previousUserDir = previous.userDir && isRuntimeGeneration(previous.userDir) ? previous.userDir : undefined
  writeSelectionFile(JSON.stringify({ active: 'user', userDir, previousUserDir }, null, 2))
  pending.committed = true
  if (previousUserDir && previous.previousUserDir !== previousUserDir && previous.previousUserDir !== userDir) {
    pending.retired = previous.previousUserDir
  }
}

/** Drop the override before restarting the old worker; never rewrite the old pointer. */
export async function rollbackVersionInstall(): Promise<void> {
  if (!pending || pending.committed) throw new Error('No pending runtime installation')
  setSdkCandidate(app.getPath('userData'), null)
  invalidateSdkManagerCaches()
}

export function finalizeVersionInstall(userDir: string): void {
  if (!pending || pending.userDir !== userDir) return
  try {
    setSdkCandidate(app.getPath('userData'), null)
    if (!pending.committed) removeGeneration(userDir, true)
    else if (pending.retired) removeGeneration(pending.retired)
  } finally {
    installing = false
    pending = null
    invalidateSdkManagerCaches()
  }
}

export async function switchTo(selection: SdkSelection): Promise<void> {
  if (installing) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.installBusy'))
  const { getAgentRuntimeConfig } = await import('./wsl/runtime-config')
  const runtime = getAgentRuntimeConfig()
  if (runtime.mode === 'wsl' && runtime.distro) {
    if (selection.kind !== 'global') {
      throw new Error(mainLabel(getMainUiLanguage(), selection.kind === 'user' ? 'sdk.wslNoStandalone' : 'sdk.wslGlobalOnly'))
    }
    await assertWslSdkAvailable(runtime.distro, { refresh: true })
    return
  }
  if (selection.kind === 'global') throw new Error(mainLabel(getMainUiLanguage(), 'sdk.globalUnavailable'))
  if (selection.kind !== 'user' || !resolveUserSdkPath(app.getPath('userData'), selection.userDir)) {
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.standaloneMissing'))
  }
  if (selection.userDir) writeSelectionFile(JSON.stringify({ active: 'user', userDir: selection.userDir }, null, 2))
  invalidateSdkManagerCaches()
}

export function isInstalling(): boolean {
  return installing
}

export type RuntimeUninstallPlan =
  | { removable: true; generation?: string; previousUserDir?: string; legacy: boolean }
  | { removable: false; reason: 'none' | 'not-managed' }

/** Decide whether app-managed runtime data (legacy prefix and/or UUID generations) exists. */
export function planRuntimeUninstall(userDataDir: string): RuntimeUninstallPlan {
  const pointer = readSdkPointer(userDataDir)
  const selection = readSdkSelection(userDataDir)
  const legacy = listManagedLegacyRuntimeEntries(userDataDir).length > 0
  const generation = pointer.userDir && isRuntimeGeneration(pointer.userDir) ? pointer.userDir : undefined
  if (generation || legacy) {
    return {
      removable: true,
      generation,
      previousUserDir: pointer.previousUserDir && pointer.previousUserDir !== generation
        ? pointer.previousUserDir
        : undefined,
      legacy,
    }
  }
  if (pointer.userDir || selection.kind === 'user') return { removable: false, reason: 'not-managed' }
  return { removable: false, reason: 'none' }
}

function removeManagedRuntime(userDataDir: string): boolean {
  const runtimeRoot = join(userDataDir, 'runtime')
  const pointerPath = join(userDataDir, 'sdk', 'current.json')
  const unsafeMessage = mainLabel(getMainUiLanguage(), 'sdk.runtimeUnsafe')
  let runtimeExists = false
  try {
    const stat = lstatSync(runtimeRoot)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(unsafeMessage)
    runtimeExists = true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') {
      if (error instanceof Error && error.message === unsafeMessage) throw error
      throw error
    }
  }

  let pointerExists = false
  try {
    lstatSync(pointerPath)
    pointerExists = true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') {
      throw new Error(mainLabel(getMainUiLanguage(), 'sdk.runtimeUninstallFailed', { reason: errorMessage(error) }))
    }
  }

  const generations = runtimeExists
    ? readdirSync(runtimeRoot, { withFileTypes: true })
      .map((entry) => entry.name)
      .filter(isRuntimeGeneration)
      .sort()
    : []
  const legacyEntries = runtimeExists ? listManagedLegacyRuntimeEntries(userDataDir) : []

  const trash: Array<{ from: string; to: string }> = []
  let removed = false
  try {
    for (const generation of generations) {
      const from = join(runtimeRoot, generation)
      let stat
      try {
        stat = lstatSync(from)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code === 'ENOENT') continue
        throw error
      }
      if (!stat.isSymbolicLink() && !stat.isDirectory()) {
        throw new Error(unsafeMessage)
      }
      const to = join(runtimeRoot, `.${generation}.uninstall-${randomUUID()}`)
      renameSync(from, to)
      trash.push({ from, to })
      removed = true
    }
    for (const entry of legacyEntries) {
      const segments = entry.split('/')
      const parent = join(runtimeRoot, ...segments.slice(0, -1))
      if (segments.length > 1) {
        const parentStat = lstatSync(parent)
        if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
          throw new Error(unsafeMessage)
        }
      }
      const from = join(parent, segments[segments.length - 1])
      let stat
      try {
        stat = lstatSync(from)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code === 'ENOENT') continue
        throw error
      }
      if (!stat.isSymbolicLink() && !stat.isDirectory()) {
        throw new Error(unsafeMessage)
      }
      const to = join(parent, `.${segments[segments.length - 1]}.uninstall-${randomUUID()}`)
      renameSync(from, to)
      trash.push({ from, to })
      removed = true
    }
    if (pointerExists) {
      rmSync(pointerPath, { force: true })
      removed = true
    }
  } catch (error) {
    for (const item of trash.reverse()) {
      try { renameSync(item.to, item.from) } catch (rollbackError) {
        console.warn('[SDK] failed to roll back runtime uninstall:', errorMessage(rollbackError))
      }
    }
    if (error instanceof Error && error.message === unsafeMessage) throw error
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.runtimeUninstallFailed', { reason: errorMessage(error) }))
  }

  const cleanupFailures: string[] = []
  for (const item of trash) {
    try {
      if (lstatSync(item.to).isSymbolicLink()) unlinkSync(item.to)
      else rmSync(item.to, { recursive: true, force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue
      cleanupFailures.push(errorMessage(error))
    }
  }
  if (cleanupFailures.length > 0) {
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.runtimeCleanupFailed', { reason: cleanupFailures.join('; ') }))
  }
  try {
    rmdirSync(join(runtimeRoot, 'lib'))
  } catch {
    // Keep lib when it still holds user files.
  }
  try {
    rmdirSync(runtimeRoot)
  } catch {
    // Keep the root when it still holds user files.
  }
  return removed
}

/**
 * Remove all app-managed runtime versions (UUID generations, previous/orphan generations,
 * legacy runtime/lib/node_modules and runtime/node_modules) and the selection pointer.
 * External/global user directories are never deleted; those selections fail explicitly.
 */
export function uninstallRuntime(userDataDir: string): {
  removed: boolean
  active: { kind: SdkKind; version: string; fallbackReason?: string }
} {
  if (installing || pending) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.installBusy'))
  const plan = planRuntimeUninstall(userDataDir)
  if (!plan.removable) {
    if (plan.reason === 'none') {
      const active = resolveActiveSdk(userDataDir)
      return { removed: false, active: { kind: active.kind, version: active.version, fallbackReason: active.fallbackReason } }
    }
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.runtimeNotManaged'))
  }
  const removed = removeManagedRuntime(userDataDir)
  setSdkCandidate(userDataDir, null)
  invalidateSdkManagerCaches()
  const active = resolveActiveSdk(userDataDir)
  return { removed, active: { kind: active.kind, version: active.version, fallbackReason: active.fallbackReason } }
}

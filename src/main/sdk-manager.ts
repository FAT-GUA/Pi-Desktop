// SDK Manager - current.json 读写、registry 查询、独立环境安装编排、npm 可用性检测

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { gunzipSync } from 'zlib'
import { randomUUID } from 'crypto'
import { spawn, spawnSync } from 'child_process'
import { app } from 'electron'
import { errorMessage } from '@shared/error-message'
import { emitOperationEvent } from './operation-events'
import {
  resolveActiveSdk,
  resolveGlobalSdkPath,
  resolveUserSdkPath,
  resolveUserSdkInstallDir,
  readGlobalSdkVersion,
  readUserSdkVersion,
  readBuiltinSdkVersion,
  type SdkKind,
  type SdkSelection,
} from './sdk-loader'
import {
  resolveWslActiveSdk,
  assertWslSdkAvailable,
  invalidateWslSdkResolveCache,
} from './wsl/sdk-resolve'
import { invalidateWslEnvCaches } from './wsl/wsl-exec'
import { resolvePackageEntryPath } from './global-sdk-resolve'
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
  npmAvailable: boolean
  /** Worker init 时目标 SDK 加载失败已回退内置（运行时信号）。 */
  workerFallback?: boolean
}

let npmAvailableCache: boolean | null = null

const SDK_STATUS_TTL_MS = 60_000
let sdkStatusCache: { at: number; value: SdkStatus } | null = null

const REGISTRY_TTL_MS = 10 * 60_000
let registryCache: { at: number; value: { versions: string[]; latest: string | null } } | null = null

export function invalidateSdkManagerCaches(): void {
  sdkStatusCache = null
  wslSdkCache = null
  registryCache = null
  invalidateWslSdkResolveCache()
  invalidateWslEnvCaches()
}

const LAZY_NPM_VERSION = '12.2.3'
const LAZY_NPM_URL = `https://registry.npmjs.org/npm/-/npm-${LAZY_NPM_VERSION}.tgz`

/** Minimal tar.gz extractor for the published npm package tarball (no external tar needed). */
function extractTgz(tgz: Buffer, destDir: string): void {
  const tar = gunzipSync(tgz)
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((b) => b === 0)) break
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const sizeField = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim()
    const size = parseInt(sizeField || '0', 8) || 0
    const type = String.fromCharCode(header[156] || 48)
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const full = prefix ? `${prefix}/${rawName}` : rawName
    const rel = full.split('/').slice(1).join('/')
    if (rel && !rel.split('/').includes('..') && !rel.startsWith('/')) {
      const target = join(destDir, rel)
      if (type === '5') {
        mkdirSync(target, { recursive: true })
      } else if (type === '0' || type === '48') {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, tar.subarray(offset + 512, offset + 512 + size), { mode: 0o644 })
      }
    }
    offset += 512 + Math.ceil(size / 512) * 512
  }
}

/** Download npm on demand (only when installing/upgrading the runtime) and return its CLI entry. */
async function ensureLazyNpm(onProgress?: (line: string) => void): Promise<string> {
  const base = join(app.getPath('userData'), 'npm-runtime', `npm-${LAZY_NPM_VERSION}`)
  const cli = join(base, 'bin', 'npm-cli.js')
  if (existsSync(cli)) return cli
  onProgress?.(mainLabel(getMainUiLanguage(), 'sdk.npmDownloading'))
  const resp = await fetch(LAZY_NPM_URL, { signal: AbortSignal.timeout(120_000) })
  if (!resp.ok) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.npmDownloadFailed', { reason: `HTTP ${resp.status}` }))
  const tgz = Buffer.from(await resp.arrayBuffer())
  rmSync(base, { recursive: true, force: true })
  mkdirSync(base, { recursive: true })
  extractTgz(tgz, base)
  if (!existsSync(cli)) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.npmDownloadFailed', { reason: 'npm-cli.js missing' }))
  return cli
}

/** 运行时安装/升级不依赖系统 npm：按需下载 npm 到 userData 缓存。 */
export function checkNpmAvailable(): boolean {
  return true
}

/** Global npm prefix that can be used without sudo on each platform. */
function runtimeInstallPrefix(): string {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm')
  }
  return join(homedir(), '.local')
}

export function readSdkStatus(userDataDir: string): SdkStatus {
  const active = resolveActiveSdk(userDataDir)
  const runtimeVersion = readUserSdkVersion(userDataDir)
  const activeView = runtimeVersion
    ? { kind: 'user' as const, version: runtimeVersion }
    : { kind: active.kind, version: active.version, fallbackReason: active.fallbackReason }
  return {
    builtinVersion: readBuiltinSdkVersion(),
    globalVersion: readGlobalSdkVersion(),
    userVersion: runtimeVersion,
    runtimeVersion,
    active: activeView,
    latest: null,
    npmAvailable: true,
  }
}

/** 设置页等高频读取：默认 TTL 缓存，避免每次清全局 SDK 缓存并重复 spawn npm/where。 */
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
    const builtinVersion = readBuiltinSdkVersion()
    return { globalVersion: null, active: { kind: 'builtin', version: builtinVersion } }
  }
  return {
    globalVersion: sdk.version,
    active: { kind: 'global', version: sdk.version || readBuiltinSdkVersion() },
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

/** 查询 npm registry 全部已发布版本与 latest dist-tag。网络失败返回空，不抛错。 */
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
  registryCache = { at: now, value }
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

function writeActive(selection: SdkSelection): void {
  const dir = sdkDir()
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const currentPath = currentJsonPath()
  const tempPath = `${currentPath}.${randomUUID()}.tmp`
  writeFileSync(
    tempPath,
    JSON.stringify(
      {
        active: selection.kind,
        ...(selection.kind === 'user' && selection.userDir ? { userDir: selection.userDir } : {}),
      },
      null,
      2,
    ),
    'utf-8',
  )
  try {
    renameSync(tempPath, currentPath)
  } catch (error) {
    rmSync(tempPath, { force: true })
    throw error
  }
}

function userInstallDir(name: string): string {
  return join(sdkDir(), name)
}

function removeOtherUserInstalls(activeDir: string): void {
  for (const name of readdirSync(sdkDir())) {
    if (name !== activeDir && (name === 'current' || name.startsWith('user-'))) {
      try {
        rmSync(userInstallDir(name), { recursive: true, force: true })
      } catch (error) {
        console.warn('[SDK] failed to clean old user SDK:', errorMessage(error))
      }
    }
  }
}

export interface InstalledSdkVersion {
  userDir: string
}

/**
 * 安装/升级终端 Pi 运行时：按需下载 npm，安装到用户级全局 prefix（~/.local 或 %APPDATA%/npm），
 * 生成 `pi` 终端命令，并切换到它作为桌面端运行时。
 */
export async function installVersion(
  version: string,
  onProgress: (line: string) => void,
): Promise<InstalledSdkVersion> {
  if (installing) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.installBusy'))
  installing = true
  const prefix = join(app.getPath('userData'), 'runtime')
  try {
    const npmCli = await ensureLazyNpm(onProgress)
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
      child.on('error', (err) => {
        reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.npmStartFailed', { reason: err.message })))
      })
      child.on('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.npmExit', { code: String(code) })))
      })
    })
    invalidateSdkManagerCaches()
    const root = resolveUserSdkPath(app.getPath('userData'))
    if (!root) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.entryMissing'))
    writeActive({ kind: 'user' })
    invalidateSdkManagerCaches()
    return { userDir: prefix }
  } finally {
    installing = false
  }
}

export function finalizeVersionInstall(_userDir: string, _confirmed: boolean): void {
  invalidateSdkManagerCaches()
}

/** 切换生效环境。global/user 需先校验对应 pi 可解析；builtin 直接写。 */
export async function switchTo(selection: SdkSelection): Promise<void> {
  const target = selection.kind
  const done = () => {
    invalidateSdkManagerCaches()
  }
  const requestedUserDir = selection.kind === 'user' ? selection.userDir : undefined
  const userRoot = target === 'user'
    ? resolveUserSdkPath(app.getPath('userData'), requestedUserDir)
    : null
  const userDir = target === 'user'
    ? requestedUserDir ?? resolveUserSdkInstallDir(app.getPath('userData'))
    : undefined
  const { getAgentRuntimeConfig } = await import('./wsl/runtime-config')
  const runtime = getAgentRuntimeConfig()
  const wslDistro = runtime.mode === 'wsl' && runtime.distro ? runtime.distro : null

  if (target === 'builtin') {
    if (wslDistro) {
      // WSL 模式下 worker 由 resolveWslActiveSdk 决定 SDK，current.json 只在宿主生效，
      // 写入 builtin 标记是无效的，直接拒绝以免 UI 状态与真实行为不一致。
      return Promise.reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.wslGlobalOnly')))
    }
    writeActive({ kind: 'builtin' })
    done()
    return
  }
  if (target === 'global') {
    if (wslDistro) {
      await assertWslSdkAvailable(wslDistro, { refresh: true })
    } else if (!resolveGlobalSdkPath()) {
      return Promise.reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.globalUnavailable')))
    }
    writeActive({ kind: 'user' })
    done()
    return
  }
  // user
  if (wslDistro) {
    return Promise.reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.wslNoStandalone')))
  }
  if (!userRoot) {
    return Promise.reject(new Error(mainLabel(getMainUiLanguage(), 'sdk.standaloneMissing')))
  }
  writeActive({ kind: 'user', userDir })
  done()
  return
}

export function isInstalling(): boolean {
  return installing
}

// Host runtime selection. WSL resolves its SDK separately inside the distro.
import { lstatSync, readFileSync, realpathSync, statSync } from 'fs'
import { join, sep } from 'path'
import { resolvePackageEntryPath } from './global-sdk-resolve'

const PKG = '@earendil-works/pi-coding-agent'
const PKG_SEGMENTS = ['@earendil-works', 'pi-coding-agent'] as const

export type LegacyRuntimeEntry = 'lib/node_modules' | 'node_modules'

const LEGACY_RUNTIME_ENTRIES: ReadonlyArray<{ entry: LegacyRuntimeEntry; segments: readonly string[] }> = [
  { entry: 'lib/node_modules', segments: ['lib', 'node_modules'] },
  { entry: 'node_modules', segments: ['node_modules'] },
]

export type SdkKind = 'builtin' | 'global' | 'user'

export interface ActiveSdk {
  kind: SdkKind
  version: string
  entryPath: string
  fallbackReason?: string
}

const FAILED_RESOLVE_TTL_MS = 30 * 1000
let activeSdkCache: { key: string; value: ActiveSdk; at: number } | null = null

export function clearGlobalSdkPathCache(): void {
  activeSdkCache = null
}

export type SdkSelection =
  | { kind: 'builtin' | 'global' }
  | { kind: 'user'; userDir?: string }

export function isRuntimeGeneration(name: string): boolean {
  return /^runtime-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(name)
}

function isManagedLegacyPackage(entryPath: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(entryPath, ...PKG_SEGMENTS, 'package.json'), 'utf8'))
    return pkg?.name === PKG && typeof pkg?.version === 'string'
  } catch {
    return false
  }
}

/**
 * List legacy global-prefix runtime entries owned by the app under userData/runtime.
 * Parent directories must be real directories; a symlinked leaf is reported because
 * uninstall removes only the link itself. Symlinked runtime roots are never traversed.
 */
export function listManagedLegacyRuntimeEntries(userDataDir: string): LegacyRuntimeEntry[] {
  const runtime = join(userDataDir, 'runtime')
  let rootStat
  try {
    rootStat = lstatSync(runtime)
  } catch {
    return []
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return []
  return LEGACY_RUNTIME_ENTRIES.filter(({ segments }) => {
    let current = runtime
    for (const segment of segments.slice(0, -1)) {
      current = join(current, segment)
      let parentStat
      try {
        parentStat = lstatSync(current)
      } catch {
        return false
      }
      if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) return false
    }
    const leaf = join(current, segments[segments.length - 1])
    let leafStat
    try {
      leafStat = lstatSync(leaf)
    } catch {
      return false
    }
    if (!leafStat.isSymbolicLink() && !leafStat.isDirectory()) return false
    return isManagedLegacyPackage(leaf)
  }).map(({ entry }) => entry)
}

// Workers and preview processes receive the resolved entry path from the main process.
// A fresh process must see only current.json, even if validation was interrupted.
let candidate: { userDataDir: string; userDir: string } | null = null

export function setSdkCandidate(userDataDir: string, userDir: string | null): void {
  if (userDir !== null && !isRuntimeGeneration(userDir)) throw new Error('Invalid SDK generation')
  candidate = userDir === null ? null : { userDataDir, userDir }
  clearGlobalSdkPathCache()
}

export function readSdkPointer(userDataDir: string): { userDir?: string; previousUserDir?: string } {
  try {
    const data = JSON.parse(readFileSync(join(userDataDir, 'sdk', 'current.json'), 'utf8'))
    const name = data?.userDir
    if (data?.active === 'user' && typeof name === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(name)) {
      const previous = data.previousUserDir
      return { userDir: name, previousUserDir: typeof previous === 'string' && isRuntimeGeneration(previous) ? previous : undefined }
    }
  } catch { /* first install or unreadable selection */ }
  return {}
}

function selectedDirectory(userDataDir: string): string | undefined {
  return candidate?.userDataDir === userDataDir ? candidate.userDir : readSdkPointer(userDataDir).userDir
}

/** An explicit generation must never fall through to an older working runtime. */
export function resolveUserSdkPath(userDataDir: string, userDir = selectedDirectory(userDataDir)): string | null {
  const runtime = join(userDataDir, 'runtime')
  const generation = userDir && isRuntimeGeneration(userDir)
  const prefix = generation ? join(runtime, userDir) : runtime
  const roots = [join(prefix, 'lib', 'node_modules', PKG), join(prefix, 'node_modules', PKG)]
  if (!generation) {
    // Legacy global-prefix runtime takes precedence over pre-runtime sdk/<userDir> installs.
    if (userDir && !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(userDir)) return null
    roots.push(join(userDataDir, 'sdk', userDir || 'current', 'node_modules', PKG))
  }
  for (const root of roots) {
    const entry = resolvePackageEntryPath(root)
    if (!entry) continue
    if (generation) {
      const realPrefix = join(realpathSync(runtime), userDir) + sep
      if (!realpathSync(entry).startsWith(realPrefix) || !realpathSync(join(root, 'package.json')).startsWith(realPrefix)) continue
    }
    return root
  }
  return null
}

export function resolveActiveSdkRoot(userDataDir: string): string | null {
  return resolveUserSdkPath(userDataDir)
}

export function readUserSdkVersion(userDataDir: string, userDir?: string): string | null {
  const root = resolveUserSdkPath(userDataDir, userDir)
  if (!root) return null
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    return pkg.name === PKG && typeof pkg.version === 'string' ? pkg.version : null
  } catch {
    return null
  }
}

/** Snapshot the effective selection, including legacy installations without a pointer. */
export function readSdkSelection(userDataDir: string): SdkSelection {
  const userDir = selectedDirectory(userDataDir)
  if (!resolveUserSdkPath(userDataDir, userDir)) return { kind: 'builtin' }
  return userDir ? { kind: 'user', userDir } : { kind: 'user' }
}

function sdkConfigStamp(userDataDir: string): string {
  try {
    const p = join(userDataDir, 'sdk', 'current.json')
    return `${userDataDir}|${statSync(p).mtimeMs}`
  } catch {
    return `${userDataDir}|missing`
  }
}

export function resolveActiveSdk(userDataDir: string): ActiveSdk {
  const key = sdkConfigStamp(userDataDir)
  const cached = activeSdkCache
  if (cached && cached.key === key) {
    // 失败结果（fallbackReason）只缓存 FAILED_RESOLVE_TTL_MS：
    // 用户新装/修复 SDK 后，设置页强制刷新不应永远命中旧的 builtin 回退。
    const isFailure = cached.value.fallbackReason !== undefined
    if (!isFailure || Date.now() - cached.at < FAILED_RESOLVE_TTL_MS) return cached.value
  }
  const root = resolveUserSdkPath(userDataDir)
  const entryPath = root && resolvePackageEntryPath(root)
  // Keep the protocol's builtin sentinel for an uninstalled host; never probe terminal Pi.
  const value: ActiveSdk = entryPath
    ? { kind: 'user', version: readUserSdkVersion(userDataDir) || '', entryPath }
    : { kind: 'builtin', version: '', entryPath: '', fallbackReason: 'runtime-not-installed' }
  activeSdkCache = { key, value, at: Date.now() }
  return value
}

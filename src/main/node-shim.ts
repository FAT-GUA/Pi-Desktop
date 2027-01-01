import { accessSync, chmodSync, constants, existsSync, linkSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'

/** Escape a path for a POSIX shell single-quoted string. */
function quotePosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Build a POSIX `node` wrapper that runs the bundled Electron binary in Node mode. */
export function posixNodeShimScript(execPath: string): string {
  return `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quotePosix(execPath)} "$@"\n`
}

/** Windows `.cmd` wrapper; libuv's `spawn('node.exe')` resolves the hardlink when available. */
function windowsNodeShimCmd(execPath: string): string {
  return `@ECHO off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${execPath}" %*\r\n`
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(filePath).isFile()) return false
    accessSync(filePath, platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** True when a usable `node` executable already exists on PATH (the bundled shim dir is ignored). */
export function hasNodeOnPath(
  pathValue: string,
  platform: NodeJS.Platform = process.platform,
  shimDir?: string,
): boolean {
  const normalizedShim = shimDir ? resolve(shimDir) : undefined
  // spawn('node.exe', { shell: false }) on Windows only resolves real executables, not .cmd/.bat.
  const names = platform === 'win32' ? ['node.exe'] : ['node']
  for (const rawDir of pathValue.split(delimiter)) {
    const dir = rawDir.trim()
    if (!dir) continue
    if (normalizedShim && resolve(dir) === normalizedShim) continue
    for (const name of names) {
      if (isExecutableFile(join(dir, name), platform)) return true
    }
  }
  return false
}

function setPath(env: NodeJS.ProcessEnv, value: string): void {
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
  env[key] = value
}

export interface EnsureNodeShimOptions {
  /** Writable app data directory; the shim lives in `<baseDir>/bin`. */
  baseDir: string
  platform?: NodeJS.Platform
  execPath?: string
  env?: NodeJS.ProcessEnv
}

/**
 * Make `node` resolvable for child processes (extensions such as pi-subagents spawn it).
 * On a system without Node, expose the already-bundled Electron binary through a tiny
 * `node` wrapper so subagents/workflows do not fail with `spawn node ENOENT`.
 * Returns the shim directory when PATH was updated.
 */
export function ensureBundledNodeShim(options: EnsureNodeShimOptions): string | null {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const execPath = options.execPath ?? process.execPath
  const pathValue = String(env.PATH ?? env.Path ?? '')
  const binDir = join(options.baseDir, 'bin')

  if (hasNodeOnPath(pathValue, platform, binDir)) return null

  mkdirSync(binDir, { recursive: true })
  if (platform === 'win32') {
    // spawn('node.exe') needs a real .exe on PATH. Hardlink/symlink the bundled Electron binary
    // (never copy 200MB); the worker sets ELECTRON_RUN_AS_NODE=1 so the linked exe runs as Node.
    const nodeExe = join(binDir, 'node.exe')
    if (!existsSync(nodeExe)) {
      try {
        linkSync(execPath, nodeExe)
      } catch {
        try {
          symlinkSync(execPath, nodeExe, 'file')
        } catch {
          /* fall back to the .cmd shim only */
        }
      }
    }
    writeFileSync(join(binDir, 'node.cmd'), windowsNodeShimCmd(execPath), 'utf8')
  } else {
    const shimPath = join(binDir, 'node')
    const content = posixNodeShimScript(execPath)
    let current: string | null = null
    try {
      current = readFileSync(shimPath, 'utf8')
    } catch {
      /* missing */
    }
    if (current !== content) writeFileSync(shimPath, content, { mode: 0o755 })
    chmodSync(shimPath, 0o755)
  }

  const existingDirs = pathValue
    .split(delimiter)
    .filter((dir) => dir.trim().length > 0)
    .filter((dir) => resolve(dir) !== resolve(binDir))
  setPath(env, [binDir, ...existingDirs].join(delimiter))
  return binDir
}

export type PiSettingsSnapshot = Record<string, unknown>

export type PiInfo = {
  sdkVersion?: string
  agentDir?: string
  authStatus?: string
  authProviders?: Array<{ provider?: string }>
}

export type ManagedNpmStatus = {
  installed: boolean
  version: string | null
  managed: boolean
}

export type SdkStatus = {
  builtinVersion?: string
  globalVersion?: string | null
  userVersion?: string | null
  runtimeVersion?: string | null
  /** Compatibility flag: true only when app-managed npm is installed. */
  npmAvailable?: boolean
  npm?: ManagedNpmStatus
  npmVersion?: string | null
  npmManaged?: boolean
  /** True only for an app-managed legacy prefix or UUID runtime generation that can be safely uninstalled. */
  runtimeManaged?: boolean
  workerFallback?: boolean
  active?: { version?: string; kind?: 'builtin' | 'global' | 'user'; fallbackReason?: string }
}

export function settingsEqual(a: PiSettingsSnapshot | null, b: PiSettingsSnapshot | null): boolean {
  if (!a || !b) return a === b
  return JSON.stringify(a) === JSON.stringify(b)
}

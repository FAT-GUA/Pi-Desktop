import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici'

const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'] as const
type ProxyEnvKey = (typeof PROXY_ENV_KEYS)[number]

/** Prefer the conventional uppercase names, then lowercase, matching undici's env reader. */
const PROXY_ENV_LOOKUP_ORDER: ProxyEnvKey[] = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']

let appliedProxy = ''
const originalEnv = new Map<ProxyEnvKey, string | undefined>()
const managedEnvKeys = new Set<ProxyEnvKey>()

/** EnvHttpProxyAgent accepts HTTP(S) proxies; SOCKS schemes need a different dispatcher. */
export function isSupportedPiProxyUrl(proxy: string): boolean {
  try {
    const protocol = new URL(proxy).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function getAppliedPiNetworkProxy(): string {
  return appliedProxy
}

function readExternalEnvProxy(): string {
  for (const key of PROXY_ENV_LOOKUP_ORDER) {
    const value = managedEnvKeys.has(key) ? originalEnv.get(key) : process.env[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function normalizeProxy(raw: string, label: string): string {
  if (!raw) return ''
  if (!isSupportedPiProxyUrl(raw)) {
    console.warn(
      `[Main] Ignoring unsupported ${label} "${raw}" (supported schemes: http://, https://; SOCKS is not supported)`,
    )
    return ''
  }
  return raw
}

function setManagedProxyEnv(proxy: string): void {
  for (const key of PROXY_ENV_KEYS) {
    if (!managedEnvKeys.has(key)) {
      originalEnv.set(key, process.env[key])
      managedEnvKeys.add(key)
    }
    process.env[key] = proxy
  }
}

function restoreManagedProxyEnv(): void {
  for (const key of managedEnvKeys) {
    const original = originalEnv.get(key)
    if (original === undefined) delete process.env[key]
    else process.env[key] = original
  }
  managedEnvKeys.clear()
  originalEnv.clear()
}

/** Apply the global pi `httpProxy` setting (or external env proxy) to the main-process fetch stack. */
export function applyPiNetworkProxy(agentDir: string): string {
  let settingsProxy = ''
  try {
    const settings = JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8')) as { httpProxy?: unknown }
    if (typeof settings.httpProxy === 'string') settingsProxy = settings.httpProxy.trim()
  } catch {
    /* settings may not exist yet */
  }

  let proxy = normalizeProxy(settingsProxy, 'Pi httpProxy')
  if (!proxy) proxy = normalizeProxy(readExternalEnvProxy(), 'environment proxy')

  if (proxy) {
    if (proxy === appliedProxy) return proxy
    const previous = appliedProxy
    try {
      setManagedProxyEnv(proxy)
      setGlobalDispatcher(new EnvHttpProxyAgent({ proxyTunnel: true }))
      appliedProxy = proxy
    } catch (e) {
      console.warn('[Main] Could not apply Pi httpProxy:', e instanceof Error ? e.message : String(e))
      if (previous) setManagedProxyEnv(previous)
      else restoreManagedProxyEnv()
    }
    return appliedProxy
  }

  if (appliedProxy || managedEnvKeys.size > 0) {
    const previous = appliedProxy
    try {
      restoreManagedProxyEnv()
      setGlobalDispatcher(new EnvHttpProxyAgent({ proxyTunnel: true }))
      appliedProxy = ''
    } catch (e) {
      console.warn('[Main] Could not restore the default Pi dispatcher:', e instanceof Error ? e.message : String(e))
      if (previous) setManagedProxyEnv(previous)
    }
  }
  return appliedProxy
}

export function resetPiNetworkProxyForTest(): void {
  restoreManagedProxyEnv()
  appliedProxy = ''
}

import { createRequire } from 'node:module'
import { errorMessage } from '@shared/error-message'

/**
 * Node's fetch gives a request 10s to resolve the host and connect, DNS included.
 * A resolver that stalls (for example an IPv6 lookup that goes unanswered behind a
 * TUN proxy) runs past that, so the reply fails with UND_ERR_CONNECT_TIMEOUT and Pi
 * retries into the same stall. 30s lets such a connection finish, only slower.
 */
export const MODEL_CONNECT_TIMEOUT_MS = 30_000

const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'] as const
type ProxyEnvKey = (typeof PROXY_ENV_KEYS)[number]
const PROXY_ENV_LOOKUP_ORDER: ProxyEnvKey[] = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']

type UndiciModule = {
  Agent: new (options: { connect: { timeout: number } }) => unknown
  EnvHttpProxyAgent?: new (options: { proxyTunnel: boolean; connect: { timeout: number } }) => unknown
  setGlobalDispatcher(dispatcher: unknown): void
}

let installedKey: string | null = null
let installedProxy = ''
const originalEnv = new Map<ProxyEnvKey, string | undefined>()
const managedEnvKeys = new Set<ProxyEnvKey>()

function isSupportedProxyUrl(proxy: string): boolean {
  try {
    const protocol = new URL(proxy).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function readExternalProxy(): string {
  for (const key of PROXY_ENV_LOOKUP_ORDER) {
    const value = managedEnvKeys.has(key) ? originalEnv.get(key) : process.env[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function normalizeProxy(raw: string, label: string): string {
  if (!raw) return ''
  if (!isSupportedProxyUrl(raw)) {
    console.warn(
      `[Worker] Ignoring unsupported ${label} "${raw}" (supported schemes: http://, https://; SOCKS is not supported)`,
    )
    return ''
  }
  return raw
}

function resolveProxy(proxyUrl: unknown): string {
  const explicit = typeof proxyUrl === 'string' ? normalizeProxy(proxyUrl.trim(), 'Pi httpProxy') : ''
  if (explicit) return explicit
  return normalizeProxy(readExternalProxy(), 'environment proxy')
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

export function resolveHttpConnectTimeoutMs(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw)
  if (Number.isFinite(num) && num > 0) return Math.floor(num)
  return MODEL_CONNECT_TIMEOUT_MS
}

/**
 * Install a global dispatcher with a longer connect timeout, built from the undici
 * the active SDK resolves, so it matches the copy Pi loads in either the Windows or
 * the WSL worker. When a proxy is configured (argument or external env), requests
 * tunnel through it; clearing the proxy restores a direct agent and removes only
 * the env entries this function managed. Run after the SDK is imported.
 */
export function widenHttpConnectTimeout(
  sdkEntry: string,
  timeoutMs: unknown = MODEL_CONNECT_TIMEOUT_MS,
  proxyUrl?: unknown,
): boolean {
  const resolved = resolveHttpConnectTimeoutMs(timeoutMs)
  const proxy = resolveProxy(proxyUrl)

  const key = `${resolved}\n${proxy}`
  if (installedKey === key) return true

  const previousProxy = installedProxy
  try {
    const undici = createRequire(sdkEntry)('undici') as UndiciModule
    const EnvHttpProxyAgent = undici.EnvHttpProxyAgent
    const useProxy = proxy !== '' && typeof EnvHttpProxyAgent === 'function'
    if (proxy && !useProxy) {
      console.warn('[Worker] undici.EnvHttpProxyAgent is unavailable; the configured httpProxy was ignored')
    }
    try {
      let dispatcher: unknown
      if (useProxy && EnvHttpProxyAgent) {
        setManagedProxyEnv(proxy)
        dispatcher = new EnvHttpProxyAgent({ proxyTunnel: true, connect: { timeout: resolved } })
      } else {
        restoreManagedProxyEnv()
        dispatcher = new undici.Agent({ connect: { timeout: resolved } })
      }
      undici.setGlobalDispatcher(dispatcher)
    } catch (e) {
      if (previousProxy) setManagedProxyEnv(previousProxy)
      else restoreManagedProxyEnv()
      throw e
    }
    installedKey = key
    installedProxy = useProxy ? proxy : ''
    return true
  } catch (e) {
    console.warn('[Worker] Could not widen the HTTP connect timeout:', errorMessage(e))
    return false
  }
}

export function resetHttpConnectTimeoutForTest(): void {
  restoreManagedProxyEnv()
  installedKey = null
  installedProxy = ''
}

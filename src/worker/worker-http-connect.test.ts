import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MODEL_CONNECT_TIMEOUT_MS,
  resetHttpConnectTimeoutForTest,
  resolveHttpConnectTimeoutMs,
  widenHttpConnectTimeout,
} from './worker-http-connect'

const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'] as const
const originalEnv = new Map<string, string | undefined>(PROXY_ENV_KEYS.map((key) => [key, process.env[key]]))

type FakeDispatcher = {
  kind: string
  options: unknown
  env: Record<string, string | undefined>
}

type FakeGlobals = {
  __fakeDispatcher?: FakeDispatcher
  __fakeDispatcherCount?: number
}

let root: string

function clearProxyEnv(): void {
  for (const key of PROXY_ENV_KEYS) delete process.env[key]
}

function restoreOriginalProxyEnv(): void {
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

function lastDispatcher(): FakeDispatcher | undefined {
  return (globalThis as FakeGlobals).__fakeDispatcher
}

function dispatcherCount(): number {
  return (globalThis as FakeGlobals).__fakeDispatcherCount ?? 0
}

/** A fake SDK whose own undici records the dispatcher it is given. */
function fakeSdk(options?: { withEnvProxyAgent?: boolean }): string {
  const pkg = join(root, 'node_modules', '@earendil-works', 'pi-coding-agent')
  mkdirSync(join(pkg, 'dist'), { recursive: true })
  const entry = join(pkg, 'dist', 'index.js')
  writeFileSync(entry, '')
  const undici = join(pkg, 'node_modules', 'undici')
  mkdirSync(undici, { recursive: true })
  writeFileSync(join(undici, 'package.json'), JSON.stringify({ name: 'undici', main: 'index.js' }))
  const withProxyAgent = options?.withEnvProxyAgent !== false
  writeFileSync(join(undici, 'index.js'), `
    const envSnapshot = () => ({
      HTTP_PROXY: process.env.HTTP_PROXY,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      http_proxy: process.env.http_proxy,
      https_proxy: process.env.https_proxy,
    })
    class Agent { constructor(options) { this.kind = 'Agent'; this.options = options; this.env = envSnapshot() } }
    ${withProxyAgent ? "class EnvHttpProxyAgent { constructor(options) { this.kind = 'EnvHttpProxyAgent'; this.options = options; this.env = envSnapshot() } }" : ''}
    module.exports = {
      Agent,
      ${withProxyAgent ? 'EnvHttpProxyAgent,' : ''}
      setGlobalDispatcher(d) {
        globalThis.__fakeDispatcher = d
        globalThis.__fakeDispatcherCount = (globalThis.__fakeDispatcherCount || 0) + 1
      },
    }
  `)
  return entry
}

beforeEach(() => {
  resetHttpConnectTimeoutForTest()
  clearProxyEnv()
  root = mkdtempSync(join(tmpdir(), 'pi-http-connect-'))
  const g = globalThis as FakeGlobals
  delete g.__fakeDispatcher
  delete g.__fakeDispatcherCount
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  resetHttpConnectTimeoutForTest()
  clearProxyEnv()
  restoreOriginalProxyEnv()
  const g = globalThis as FakeGlobals
  delete g.__fakeDispatcher
  delete g.__fakeDispatcherCount
  vi.restoreAllMocks()
})

describe('worker HTTP connect timeout', () => {
  it('should_install_a_30s_connect_timeout_from_the_sdks_own_undici', () => {
    expect(widenHttpConnectTimeout(fakeSdk())).toBe(true)
    const d = lastDispatcher()
    expect(d?.kind).toBe('Agent')
    expect(d?.options).toEqual({ connect: { timeout: 30_000 } })
    expect(MODEL_CONNECT_TIMEOUT_MS).toBe(30_000)
  })

  it('should_install_only_once_when_timeout_is_unchanged_and_update_when_changed', () => {
    const entry = fakeSdk()
    widenHttpConnectTimeout(entry, 30_000)
    const first = lastDispatcher()
    widenHttpConnectTimeout(entry, 30_000)
    expect(lastDispatcher()).toBe(first)
    expect(dispatcherCount()).toBe(1)

    widenHttpConnectTimeout(entry, 45_000)
    const second = lastDispatcher()
    expect(second).not.toBe(first)
    expect(second?.kind).toBe('Agent')
    expect(second?.options).toEqual({ connect: { timeout: 45_000 } })
    expect(dispatcherCount()).toBe(2)
    expect(resolveHttpConnectTimeoutMs(0)).toBe(30_000)
    expect(resolveHttpConnectTimeoutMs(undefined)).toBe(30_000)
  })

  it('should_leave_the_session_running_when_the_sdk_has_no_undici', () => {
    expect(widenHttpConnectTimeout(join(root, 'nowhere', 'index.js'))).toBe(false)
    expect(lastDispatcher()).toBeUndefined()
  })

  it('should_resolve_undici_from_the_bundled_sdk_entry', () => {
    const entry = resolve('node_modules/@earendil-works/pi-coding-agent/dist/index.js')
    const undici = createRequire(entry)('undici') as { Agent: unknown; EnvHttpProxyAgent: unknown; setGlobalDispatcher: unknown }
    expect(typeof undici.Agent).toBe('function')
    expect(typeof undici.EnvHttpProxyAgent).toBe('function')
    expect(typeof undici.setGlobalDispatcher).toBe('function')
  })

  it('should_tunnel_requests_through_the_configured_proxy_and_reuse_unchanged_config', () => {
    const entry = fakeSdk()
    const proxy = 'http://127.0.0.1:7890'
    expect(widenHttpConnectTimeout(entry, 30_000, proxy)).toBe(true)

    const first = lastDispatcher()
    expect(first?.kind).toBe('EnvHttpProxyAgent')
    expect(first?.options).toEqual({ proxyTunnel: true, connect: { timeout: 30_000 } })
    expect(first?.env).toMatchObject({
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      http_proxy: proxy,
      https_proxy: proxy,
    })
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBe(proxy)
    expect(dispatcherCount()).toBe(1)

    widenHttpConnectTimeout(entry, 30_000, proxy)
    expect(lastDispatcher()).toBe(first)
    expect(dispatcherCount()).toBe(1)
  })

  it('should_rebuild_when_proxy_changes_and_restore_a_direct_agent_when_cleared', () => {
    const entry = fakeSdk()
    widenHttpConnectTimeout(entry, 30_000, 'http://proxy-a:1111')
    const first = lastDispatcher()
    widenHttpConnectTimeout(entry, 35_000, 'http://proxy-b:2222')

    const second = lastDispatcher()
    expect(second).not.toBe(first)
    expect(second?.kind).toBe('EnvHttpProxyAgent')
    expect(second?.options).toEqual({ proxyTunnel: true, connect: { timeout: 35_000 } })
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBe('http://proxy-b:2222')

    widenHttpConnectTimeout(entry, 35_000)
    const third = lastDispatcher()
    expect(third).not.toBe(second)
    expect(third?.kind).toBe('Agent')
    expect(third?.options).toEqual({ connect: { timeout: 35_000 } })
    expect(third?.env).toMatchObject({
      HTTP_PROXY: undefined,
      HTTPS_PROXY: undefined,
      http_proxy: undefined,
      https_proxy: undefined,
    })
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBeUndefined()

    widenHttpConnectTimeout(entry, 35_000)
    expect(lastDispatcher()).toBe(third)
    expect(dispatcherCount()).toBe(3)
  })

  it('should_restore_a_direct_agent_when_an_empty_proxy_string_clears_the_setting', () => {
    const entry = fakeSdk()
    widenHttpConnectTimeout(entry, 30_000, 'http://127.0.0.1:7890')
    expect(lastDispatcher()?.kind).toBe('EnvHttpProxyAgent')

    widenHttpConnectTimeout(entry, 30_000, '')
    expect(lastDispatcher()?.kind).toBe('Agent')
    expect(lastDispatcher()?.options).toEqual({ connect: { timeout: 30_000 } })
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBeUndefined()
  })

  it('should_reuse_an_external_proxy_env_without_deleting_it', () => {
    process.env.HTTPS_PROXY = 'http://env-proxy:8080'
    const entry = fakeSdk()
    expect(widenHttpConnectTimeout(entry, 30_000)).toBe(true)

    const first = lastDispatcher()
    expect(first?.kind).toBe('EnvHttpProxyAgent')
    expect(first?.options).toEqual({ proxyTunnel: true, connect: { timeout: 30_000 } })
    expect(process.env.HTTPS_PROXY).toBe('http://env-proxy:8080')
    expect(process.env.HTTP_PROXY).toBe('http://env-proxy:8080')

    widenHttpConnectTimeout(entry, 30_000, 'http://settings:9090')
    expect(process.env.HTTPS_PROXY).toBe('http://settings:9090')

    widenHttpConnectTimeout(entry, 30_000)
    expect(lastDispatcher()?.kind).toBe('EnvHttpProxyAgent')
    expect(process.env.HTTPS_PROXY).toBe('http://env-proxy:8080')
    expect(process.env.HTTP_PROXY).toBe('http://env-proxy:8080')

    resetHttpConnectTimeoutForTest()
    expect(process.env.HTTPS_PROXY).toBe('http://env-proxy:8080')
    expect(process.env.HTTP_PROXY).toBeUndefined()
  })

  it('should_warn_and_use_a_direct_agent_for_unsupported_proxy_schemes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const entry = fakeSdk()

    expect(widenHttpConnectTimeout(entry, 30_000, 'socks5://127.0.0.1:1080')).toBe(true)
    const d = lastDispatcher()
    expect(d?.kind).toBe('Agent')
    expect(d?.options).toEqual({ connect: { timeout: 30_000 } })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SOCKS is not supported'))
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBeUndefined()
  })

  it('should_ignore_the_proxy_when_the_sdks_undici_has_no_env_http_proxy_agent', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const entry = fakeSdk({ withEnvProxyAgent: false })

    expect(widenHttpConnectTimeout(entry, 30_000, 'http://127.0.0.1:7890')).toBe(true)
    expect(lastDispatcher()?.kind).toBe('Agent')
    expect(warn).toHaveBeenCalledWith('[Worker] undici.EnvHttpProxyAgent is unavailable; the configured httpProxy was ignored')
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBeUndefined()
  })
})

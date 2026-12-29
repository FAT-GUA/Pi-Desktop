import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'] as const

type FakeDispatcher = {
  kind: 'EnvHttpProxyAgent'
  options: unknown
  env: Record<string, string | undefined>
}

const undiciMock = vi.hoisted(() => {
  const state = {
    throwOnConstruct: false,
    dispatchers: [] as FakeDispatcher[],
    setGlobalDispatcher: vi.fn(),
  }
  class EnvHttpProxyAgent {
    kind = 'EnvHttpProxyAgent' as const
    options: unknown
    env: Record<string, string | undefined>
    constructor(options: unknown) {
      if (state.throwOnConstruct) throw new Error('invalid proxy')
      this.options = options
      this.env = {
        HTTP_PROXY: process.env.HTTP_PROXY,
        HTTPS_PROXY: process.env.HTTPS_PROXY,
        http_proxy: process.env.http_proxy,
        https_proxy: process.env.https_proxy,
      }
      state.dispatchers.push(this)
    }
  }
  return { state, EnvHttpProxyAgent }
})

vi.mock('undici', () => ({
  EnvHttpProxyAgent: undiciMock.EnvHttpProxyAgent,
  setGlobalDispatcher: undiciMock.state.setGlobalDispatcher,
}))

import {
  applyPiNetworkProxy,
  getAppliedPiNetworkProxy,
  isSupportedPiProxyUrl,
  resetPiNetworkProxyForTest,
} from './pi-network-proxy'

const originalEnv = new Map<string, string | undefined>(PROXY_ENV_KEYS.map((key) => [key, process.env[key]]))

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

function writeSettings(settings: Record<string, unknown>): void {
  writeFileSync(join(root, 'settings.json'), JSON.stringify(settings), 'utf8')
}

function lastDispatcher(): FakeDispatcher | undefined {
  const calls = undiciMock.state.setGlobalDispatcher.mock.calls
  return calls.at(-1)?.[0] as FakeDispatcher | undefined
}

beforeEach(() => {
  resetPiNetworkProxyForTest()
  clearProxyEnv()
  root = mkdtempSync(join(tmpdir(), 'pi-network-proxy-'))
  undiciMock.state.throwOnConstruct = false
  undiciMock.state.dispatchers.length = 0
  undiciMock.state.setGlobalDispatcher.mockClear()
})

afterEach(() => {
  resetPiNetworkProxyForTest()
  clearProxyEnv()
  restoreOriginalProxyEnv()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('main Pi network proxy', () => {
  it('should_apply_the_settings_proxy_and_reuse_the_same_dispatcher', () => {
    writeSettings({ httpProxy: 'http://127.0.0.1:7890' })

    expect(applyPiNetworkProxy(root)).toBe('http://127.0.0.1:7890')
    expect(getAppliedPiNetworkProxy()).toBe('http://127.0.0.1:7890')
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBe('http://127.0.0.1:7890')
    expect(undiciMock.state.setGlobalDispatcher).toHaveBeenCalledTimes(1)
    expect(lastDispatcher()?.options).toEqual({ proxyTunnel: true })

    expect(applyPiNetworkProxy(root)).toBe('http://127.0.0.1:7890')
    expect(undiciMock.state.setGlobalDispatcher).toHaveBeenCalledTimes(1)
  })

  it('should_remove_managed_env_and_update_the_dispatcher_when_the_proxy_is_cleared', () => {
    writeSettings({ httpProxy: 'http://127.0.0.1:7890' })
    applyPiNetworkProxy(root)

    writeSettings({ httpProxy: '' })
    expect(applyPiNetworkProxy(root)).toBe('')
    expect(getAppliedPiNetworkProxy()).toBe('')
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBeUndefined()
    expect(undiciMock.state.setGlobalDispatcher).toHaveBeenCalledTimes(2)
    expect(lastDispatcher()?.options).toEqual({ proxyTunnel: true })
    expect(lastDispatcher()?.env).toMatchObject({
      HTTP_PROXY: undefined,
      HTTPS_PROXY: undefined,
      http_proxy: undefined,
      https_proxy: undefined,
    })
  })

  it('should_not_delete_a_preexisting_external_env_proxy', () => {
    process.env.HTTPS_PROXY = 'http://external:8080'
    writeSettings({ httpProxy: 'http://settings:7890' })

    expect(applyPiNetworkProxy(root)).toBe('http://settings:7890')
    expect(process.env.HTTPS_PROXY).toBe('http://settings:7890')
    expect(process.env.HTTP_PROXY).toBe('http://settings:7890')

    writeSettings({ httpProxy: '' })
    expect(applyPiNetworkProxy(root)).toBe('http://external:8080')
    expect(process.env.HTTPS_PROXY).toBe('http://external:8080')
    expect(process.env.HTTP_PROXY).toBe('http://external:8080')

    resetPiNetworkProxyForTest()
    expect(process.env.HTTPS_PROXY).toBe('http://external:8080')
    expect(process.env.HTTP_PROXY).toBeUndefined()
  })

  it('should_warn_and_ignore_unsupported_proxy_schemes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeSettings({ httpProxy: 'socks5://127.0.0.1:1080' })

    expect(applyPiNetworkProxy(root)).toBe('')
    expect(getAppliedPiNetworkProxy()).toBe('')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SOCKS is not supported'))
    expect(undiciMock.state.setGlobalDispatcher).not.toHaveBeenCalled()
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBeUndefined()
    expect(isSupportedPiProxyUrl('socks5://127.0.0.1:1080')).toBe(false)
    expect(isSupportedPiProxyUrl('http://127.0.0.1:7890')).toBe(true)
    expect(isSupportedPiProxyUrl('https://127.0.0.1:7890')).toBe(true)
    expect(isSupportedPiProxyUrl('not a url')).toBe(false)
  })

  it('should_roll_back_env_when_the_proxy_dispatcher_cannot_be_constructed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    undiciMock.state.throwOnConstruct = true
    writeSettings({ httpProxy: 'http://127.0.0.1:7890' })

    expect(applyPiNetworkProxy(root)).toBe('')
    expect(getAppliedPiNetworkProxy()).toBe('')
    for (const key of PROXY_ENV_KEYS) expect(process.env[key]).toBeUndefined()
    expect(undiciMock.state.setGlobalDispatcher).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('[Main] Could not apply Pi httpProxy:', 'invalid proxy')
  })
})

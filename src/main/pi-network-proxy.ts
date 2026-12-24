import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici'

let appliedProxy = ''

/** Apply the global pi `httpProxy` setting (or process env proxy) to the main-process fetch stack. */
export function applyPiNetworkProxy(agentDir: string): string {
  let proxy = (process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '').trim()
  try {
    const settings = JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8')) as { httpProxy?: unknown }
    if (typeof settings.httpProxy === 'string' && settings.httpProxy.trim()) proxy = settings.httpProxy.trim()
  } catch {
    /* settings may not exist yet */
  }
  if (proxy && proxy !== appliedProxy) {
    process.env.HTTP_PROXY = proxy
    process.env.HTTPS_PROXY = proxy
    process.env.http_proxy = proxy
    process.env.https_proxy = proxy
    setGlobalDispatcher(new EnvHttpProxyAgent({ proxyTunnel: true }))
    appliedProxy = proxy
  }
  return proxy
}

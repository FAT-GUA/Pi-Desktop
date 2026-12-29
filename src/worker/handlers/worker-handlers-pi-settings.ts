import { preferUnpackedAsarPath, resolveBuiltinSdkEntry } from '../worker-cli-entry.js'
import { errorMessage } from '@shared/error-message'
import type { WorkerIncomingMessage } from '../worker-port-types.js'
import type { WorkerReply } from '../worker-handler-types.js'
import { applyPiSettingsPatch } from '../pi-settings-patch.js'
import { piSettingsSnapshot, refreshSettingsManager } from '../pi-settings-snapshot.js'
import { widenHttpConnectTimeout } from '../worker-http-connect.js'
import { st } from '../worker-runtime.js'

type GlobalSettingsReader = { getGlobalSettings?: () => Record<string, unknown> }

/** Rebuild the worker dispatcher from the latest saved network settings; needs a loaded SDK. */
function applyWorkerNetworkConfig(timeoutMs: unknown, proxyUrl: unknown): void {
  if (!st.sdk) return
  try {
    const entry = st.activeSdkPath ? preferUnpackedAsarPath(st.activeSdkPath) : resolveBuiltinSdkEntry()
    widenHttpConnectTimeout(entry, timeoutMs, proxyUrl)
  } catch (e: unknown) {
    console.warn('[Worker] Could not apply the HTTP connect timeout:', errorMessage(e))
  }
}

export async function handleGetpisettings(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          if (!st.sdk) {
            reply({ type: 'getPiSettings-done', settings: {} })
            return
          }
          const sm = st.session?.settingsManager
            ?? st.sdk.SettingsManager.create(st.currentCwd || process.cwd(), st.sdk.getAgentDir())
          await refreshSettingsManager(sm)
          reply({ type: 'getPiSettings-done', settings: piSettingsSnapshot(sm) })
        } catch (e: unknown) {
          reply({ type: 'error', error: `getPiSettings failed: ${errorMessage(e)}` })
        }
        return
}


export async function handleSetpisettings(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const sm = st.session?.settingsManager
            ?? st.sdk!.SettingsManager.create(st.currentCwd || process.cwd(), st.sdk!.getAgentDir())
          const patch = msg.patch || {}
          await applyPiSettingsPatch(sm, patch)
          const globalCfg = (sm as unknown as GlobalSettingsReader).getGlobalSettings?.()
          applyWorkerNetworkConfig(globalCfg?.httpConnectTimeoutMs, globalCfg?.httpProxy)
          reply({ type: 'setPiSettings-done', ok: true })
        } catch (e: unknown) {
          reply({ type: 'error', error: `setPiSettings failed: ${errorMessage(e)}` })
        }
        return
}

/** Apply a saved connect timeout without touching settings.json; sent to every live worker. */
export async function handleApplyhttpconnecttimeout(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  // A worker still loading its SDK reads the saved value at the end of init.
  if (st.sdk) {
    try {
      const globalCfg = (st.session?.settingsManager as GlobalSettingsReader | undefined)?.getGlobalSettings?.()
      const proxyUrl = typeof msg.httpProxy === 'string' ? msg.httpProxy : globalCfg?.httpProxy
      applyWorkerNetworkConfig(msg.timeoutMs, proxyUrl)
    } catch (e: unknown) {
      console.warn('[Worker] Could not apply the HTTP connect timeout:', errorMessage(e))
    }
  }
  reply({ type: 'applyHttpConnectTimeout-done', ok: true })
}

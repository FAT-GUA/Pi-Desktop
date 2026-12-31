import { BrowserWindow, app } from 'electron'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHandler, registerHandlerWithSchema, sendEvent } from '../registry'
import { awaitWslVm } from '../../wsl/wsl-env'
import { piSettingsSetSchema, sdkInstallSchema } from '../schemas'
import { workerManager } from '../../worker-manager'
import { configStore } from '../../config-store'
import { readPiInfo, readResourceList } from '../../pi-info'
import { readModelsConfig, readModelsConfigRaw, writeModelsConfig, fetchRemoteModelIds } from '../../pi-models-json'
import { buildModelConnectivityProbe } from '../../model-connectivity'
import { getUpstreamModelCatalog } from '../../models-dev-catalog'
import { remoteTap } from '../../remote/tap'
import { clearGlobalSdkPathCache, readSdkSelection } from '../../sdk-loader'
import {
  readSdkStatusCached,
  readWslSdkStatusCached,
  listRegistryVersionsCached,
  listRegistryVersions,
  installVersion,
  commitVersionInstall,
  finalizeVersionInstall,
  switchTo,
  isAllowedSdkVersion,
  rollbackVersionInstall,
  invalidateSdkManagerCaches,
  planRuntimeUninstall,
  uninstallRuntime,
} from '../../sdk-manager'
import {
  installManagedNpm,
  readManagedNpmStatus,
  uninstallManagedNpm,
  upgradeManagedNpm,
} from '../../sdk-manager-npm'
import { errorMessage } from '@shared/error-message'
import { confirmSdkSelection } from '../../sdk-selection-transaction'
import { probeSelectedSdk, getActiveSdkModule } from '../sdk-session'
import { resolveActiveAgentDir } from '../../agent-dir'
import { getAgentRuntimeConfig } from '../../wsl/runtime-config'
import { assertWslSdkAvailable } from '../../wsl/sdk-resolve'
import { sessionPreviewProcess } from '../../session-preview-process'
import { flattenRawPiSettings } from '../../../worker/pi-settings-snapshot'
import { cleanupObsoleteGoogleAiPlanExtension } from '../../google-ai-plan/service'
import { registerDeepSeekOAuthProvider } from '../../deepseek-oauth'
import { mainLabel } from '@shared/main-labels'
import { getMainUiLanguage } from '@shared/main-language'

function sendSdkRuntimeChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    sendEvent(win, { type: 'sdk-runtime-changed' })
  }
}

function workerRestarter(): {
  restart: (target: 'builtin' | 'global' | 'user') => Promise<void>
  cleanup: () => Promise<void>
} {
  // Never substitute the saved project when there is no active worker: candidate
  // validation must not start a real user project. Use an isolated cwd instead.
  const cwd = workerManager.cwd
  const runtime = getAgentRuntimeConfig()
  const tempCwd = !cwd && runtime.mode === 'host' ? mkdtempSync(join(tmpdir(), 'pi-sdk-verify-')) : null
  const restartCwd = cwd || tempCwd
  return {
    restart: async (target: 'builtin' | 'global' | 'user'): Promise<void> => {
      await workerManager.stop()
      if (restartCwd && target !== 'builtin') await workerManager.start(restartCwd)
    },
    cleanup: async (): Promise<void> => {
      if (cwd) return
      // Only teardown is best-effort: restart errors above must still trigger rollback.
      try {
        await workerManager.stop()
      } catch {
        console.warn('[SDK] verification cleanup: failed to stop worker')
      }
      if (!tempCwd) return
      try {
        rmSync(tempCwd, { recursive: true, force: true })
      } catch {
        console.warn('[SDK] verification cleanup: failed to remove temporary directory')
      }
    },
  }
}

async function cleanupAfterSdkChange(): Promise<void> {
  try {
    if (cleanupObsoleteGoogleAiPlanExtension().removed && workerManager.isRunning) {
      await workerManager.reloadResources().catch((error) => console.warn('[SDK] resource reload failed:', error))
      await workerManager.reloadModels().catch((error) => console.warn('[SDK] model reload failed:', error))
    }
  } catch (error) {
    console.warn('[SDK] post-confirmation cleanup failed:', errorMessage(error))
  }
}

function rejectActiveTurns(): string | null {
  return workerManager.hasActiveTurns ? '当前有 Agent 正在运行，无法切换 SDK' : null
}

async function verifySelectedSdk(target: 'builtin' | 'global' | 'user') {
  const runtime = getAgentRuntimeConfig()
  if (runtime.mode === 'wsl' && runtime.distro) {
    // WSL 模式：worker 用发行版内 SDK，切换 global = 确认发行版内可解析后重启 worker
    if (target === 'global') {
      const sdk = await assertWslSdkAvailable(runtime.distro)
      return { kind: 'global' as const, version: sdk.version || '' }
    }
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.wslGlobalOnlySwitch'))
  }
  const active = await probeSelectedSdk(target, app.getPath('userData'))
  if (workerManager.lastSdkFallback) throw new Error(mainLabel(getMainUiLanguage(), 'sdk.workerFellBack'))
  return active
}

function changedProviderIds(
  before: ReturnType<typeof readModelsConfigRaw>,
  next: { providers: Record<string, unknown> },
): string[] | undefined {
  if (before.parseError || !before.config || typeof before.config !== 'object') return undefined
  const prev = (before.config as { providers?: Record<string, unknown> }).providers ?? {}
  const beforeRest = { ...(before.config as Record<string, unknown>) }
  delete beforeRest.providers
  const nextRest = { ...(next as Record<string, unknown>) }
  delete nextRest.providers
  if (JSON.stringify(beforeRest) !== JSON.stringify(nextRest)) return undefined
  const keys = new Set([...Object.keys(prev), ...Object.keys(next.providers)])
  const changed: string[] = []
  for (const key of keys) {
    const a = prev[key]
    const b = next.providers[key]
    if (JSON.stringify(a) === JSON.stringify(b)) continue
    // A removed provider cannot be updated by a scoped refresh; use the full refresh path.
    if (a !== undefined && b === undefined) return undefined
    changed.push(key)
  }
  return changed
}

export function registerPiSdkHandlers(): void {
  let changingRuntime = false
  registerHandler('ipc:pi.getInfo', async () => readPiInfo())

  registerHandler('ipc:pi.models.get', async () => {
    const r = await readModelsConfig()
    return {
      path: r.path,
      config: r.config,
      parseError: r.parseError,
      schemaError: r.schemaError,
      warnings: r.warnings,
    }
  })

  registerHandler('ipc:pi.models.set', async (req) => {
    const config = req?.config
    if (!config?.providers || typeof config.providers !== 'object') {
      return { ok: false, path: '', error: mainLabel(getMainUiLanguage(), 'models.invalidConfig') }
    }
    let before: ReturnType<typeof readModelsConfigRaw> | null = null
    try {
      before = readModelsConfigRaw()
    } catch {
      before = null
    }
    const r = await writeModelsConfig(config)
    if (!r.ok) return r
    try {
      // Refresh only providers whose config changed. A removed provider or an unreadable
      // previous config falls back to a full local refresh.
      const changedProviders = before ? changedProviderIds(before, config) : undefined
      // reloadModels covers every live slot and is a no-op when none exist; it must not be
      // gated on a foreground worker or background-only slots keep stale model config.
      await workerManager.reloadModels(changedProviders)
      return r
    } catch (e) {
      return { ...r, ok: false, error: mainLabel(getMainUiLanguage(), 'models.reloadFailed', { reason: errorMessage(e) }) }
    }
  })

  registerHandler('ipc:pi.models.fetch', async (req) =>
    fetchRemoteModelIds({
      baseUrl: String(req?.baseUrl || ''),
      apiKey: req?.apiKey,
      authHeader: req?.authHeader,
    }),
  )

  registerHandler('ipc:pi.models.fetchForProvider', async (req) => {
    const providerId = String(req?.providerId || '').trim()
    if (!providerId) return { ok: false, error: 'providerId required' }
    try {
      const sdk = await getActiveSdkModule(app.getPath('userData')) as unknown as {
        ModelRuntime?: { create?: (opts: Record<string, unknown>) => Promise<{
          getProvider?: (id: string) => { baseUrl?: string; api?: string; getModels?: () => Array<{ baseUrl?: string; api?: string }> } | undefined
          getAuth?: (id: string) => Promise<{ auth?: { apiKey?: string; headers?: Record<string, string | null> } } | undefined>
        }> }
      }
      const create = sdk.ModelRuntime?.create
      if (!create) return { ok: false, error: 'SDK_UNSUPPORTED' }
      const { join } = await import('node:path')
      const agentDir = resolveActiveAgentDir()
      const runtime = await create({
        authPath: join(agentDir, 'auth.json'),
        modelsPath: join(agentDir, 'models.json'),
        allowModelNetwork: false,
        refreshOnCreate: false,
      })
      try {
        await registerDeepSeekOAuthProvider(runtime)
      } catch (error) {
        console.warn('[IPC] DeepSeek OAuth provider registration skipped:', error instanceof Error ? error.message : String(error))
      }
      const provider = runtime.getProvider?.(providerId)
      const firstModel = provider?.getModels?.()[0]
      const baseUrl = provider?.baseUrl || firstModel?.baseUrl || ''
      const api = provider?.api || firstModel?.api || ''
      const resolved = await runtime.getAuth?.(providerId).catch(() => undefined)
      const authHeaders: Record<string, string> = {}
      for (const [k, v] of Object.entries(resolved?.auth?.headers || {})) {
        if (typeof v === 'string') authHeaders[k] = v
      }
      // DeepSeek OAuth authenticates with x-dsh-auth-token; never fall back to a Bearer token.
      const usesDeepSeekAccountToken = Object.keys(authHeaders).some(
        (name) => name.toLowerCase() === 'x-dsh-auth-token',
      )
      const fetched = await fetchRemoteModelIds({
        baseUrl,
        apiKey: usesDeepSeekAccountToken ? undefined : resolved?.auth?.apiKey,
        authHeader: true,
        headers: authHeaders,
      })
      return { ...fetched, baseUrl, api }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  registerHandler('ipc:pi.models.catalog', async (req) =>
    getUpstreamModelCatalog({ force: req?.force === true }),
  )

  registerHandler('ipc:pi.models.test', async (req) => {
    const providerKey = String(req?.providerKey || '').trim()
    const modelId = String(req?.modelId || '').trim()
    if (!providerKey || !modelId) return { ok: false, error: 'providerKey and modelId are required' }
    const { config } = readModelsConfigRaw()
    const probe = buildModelConnectivityProbe(config, providerKey, modelId)
    if ('error' in probe) return { ok: false, error: probe.error }
    // Run in the preview utility process (native or WSL): the SDK import and the
    // provider request stay off the main thread, matching model.list.
    return sessionPreviewProcess.testModel({
      providerKey,
      provider: probe.provider,
      model: probe.model,
      agentDir: resolveActiveAgentDir(),
    })
  })

  registerHandler('ipc:sdk.status', async (req) => {
    const refresh = req?.refresh === true
    const runtime = getAgentRuntimeConfig()
    if (runtime.mode === 'wsl' && runtime.distro) {
      const wsl = await readWslSdkStatusCached(runtime.distro, { refresh })
      return {
        ...wsl,
        runtimeVersion: wsl.globalVersion,
        userVersion: null,
        builtinVersion: '',
        latest: null,
        npmAvailable: false,
        npm: { installed: false, version: null, managed: false },
        npmVersion: null,
        npmManaged: false,
        runtimeManaged: false,
        workerFallback: workerManager.lastSdkFallback,
      }
    }
    if (refresh) clearGlobalSdkPathCache()
    const cachedStatus = readSdkStatusCached(app.getPath('userData'), { refresh })
    const status = { ...cachedStatus, active: { ...cachedStatus.active } }
    status.workerFallback = workerManager.lastSdkFallback
    return status
  })

  registerHandler('ipc:sdk.listAvailable', async (req) => {
    const refresh = req?.refresh === true
    return listRegistryVersionsCached({ refresh })
  })

  registerHandlerWithSchema('ipc:sdk.install', sdkInstallSchema, async (req) => {
    const version = String(req.version || '').trim()
    const activeTurnError = rejectActiveTurns()
    if (activeTurnError) return { ok: false, error: activeTurnError }
    const runtime = getAgentRuntimeConfig()
    if (runtime.mode === 'wsl' && runtime.distro) {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.wslNoStandaloneInstall') }
    }
    if (changingRuntime) return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.installBusy') }
    if (!readManagedNpmStatus(app.getPath('userData')).installed) {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.npmNotInstalled') }
    }
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
    changingRuntime = true
    try {
      const registry = await listRegistryVersions()
      if (!isAllowedSdkVersion(version, registry)) {
        return { ok: false, error: 'version not in registry list' }
      }
      const previousSelection = readSdkSelection(app.getPath('userData'))
      sessionPreviewProcess.stop()
      const installed = await installVersion(version, (line) => {
        if (win) sendEvent(win, { type: 'sdk-install-progress', version, line })
      })
      let restarter: ReturnType<typeof workerRestarter> | undefined
      let active
      try {
        restarter = workerRestarter()
        active = await confirmSdkSelection({
          target: 'user',
          targetVersion: version,
          rollbackTarget: previousSelection,
          restartWorker: restarter.restart,
          verifySelection: verifySelectedSdk,
          commitSelection: () => commitVersionInstall(installed.userDir),
          rollbackSelection: rollbackVersionInstall,
        })
      } finally {
        try {
          finalizeVersionInstall(installed.userDir)
        } catch {
          // The transaction has already committed or failed; preserve its result.
          console.warn('[SDK] install cleanup: failed to finalize installation')
        } finally {
          await restarter?.cleanup()
        }
      }
      await cleanupAfterSdkChange()
      if (win) sendEvent(win, { type: 'sdk-install-progress', version, done: true })
      sendSdkRuntimeChanged()
      return { ok: true, active }
    } catch (e: unknown) {
      const error = errorMessage(e)
      if (win) sendEvent(win, { type: 'sdk-install-progress', version, done: true, error })
      return { ok: false, error }
    } finally {
      changingRuntime = false
    }
  })

  registerHandler('ipc:sdk.installNpm', async () => {
    const runtime = getAgentRuntimeConfig()
    if (runtime.mode === 'wsl' && runtime.distro) {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.npmWslUnsupported') }
    }
    if (changingRuntime) return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.installBusy') }
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
    changingRuntime = true
    try {
      await installManagedNpm((line) => {
        if (win) sendEvent(win, { type: 'sdk-install-progress', version: 'npm', line })
      })
      invalidateSdkManagerCaches()
      if (win) sendEvent(win, { type: 'sdk-install-progress', version: 'npm', done: true })
      return { ok: true, npm: readManagedNpmStatus(app.getPath('userData')) }
    } catch (e: unknown) {
      const error = errorMessage(e)
      if (win) sendEvent(win, { type: 'sdk-install-progress', version: 'npm', done: true, error })
      return { ok: false, error }
    } finally {
      changingRuntime = false
    }
  })

  registerHandler('ipc:sdk.upgradeNpm', async () => {
    const runtime = getAgentRuntimeConfig()
    if (runtime.mode === 'wsl' && runtime.distro) {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.npmWslUnsupported') }
    }
    if (changingRuntime) return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.installBusy') }
    const userDataDir = app.getPath('userData')
    const current = readManagedNpmStatus(userDataDir)
    if (!current.installed) {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.npmNotInstalled') }
    }
    if (!current.managed) {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.npmNotManaged') }
    }
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
    changingRuntime = true
    try {
      const result = await upgradeManagedNpm((line) => {
        if (win) sendEvent(win, { type: 'sdk-install-progress', version: 'npm', line })
      }, userDataDir)
      invalidateSdkManagerCaches()
      if (win) sendEvent(win, { type: 'sdk-install-progress', version: 'npm', done: true })
      return { ok: true, upgraded: result.upgraded, npm: result.status }
    } catch (e: unknown) {
      const error = errorMessage(e)
      if (win) sendEvent(win, { type: 'sdk-install-progress', version: 'npm', done: true, error })
      return { ok: false, error }
    } finally {
      changingRuntime = false
    }
  })

  registerHandler('ipc:sdk.uninstallNpm', async () => {
    const runtime = getAgentRuntimeConfig()
    if (runtime.mode === 'wsl' && runtime.distro) {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.npmWslUnsupported') }
    }
    if (changingRuntime) return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.installBusy') }
    changingRuntime = true
    try {
      const result = uninstallManagedNpm(app.getPath('userData'))
      invalidateSdkManagerCaches()
      return { ok: true, removed: result.removed, npm: result.status }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    } finally {
      changingRuntime = false
    }
  })

  registerHandler('ipc:sdk.uninstallRuntime', async () => {
    const activeTurnError = rejectActiveTurns()
    if (activeTurnError) return { ok: false, error: activeTurnError }
    const runtime = getAgentRuntimeConfig()
    if (runtime.mode === 'wsl' && runtime.distro) {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.wslNoUninstall') }
    }
    if (changingRuntime) return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.installBusy') }
    const userDataDir = app.getPath('userData')
    let plan
    try {
      plan = planRuntimeUninstall(userDataDir)
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
    if (!plan.removable && plan.reason === 'not-managed') {
      return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.runtimeNotManaged') }
    }
    if (!plan.removable) {
      try {
        const result = uninstallRuntime(userDataDir)
        return { ok: true, active: result.active, removed: result.removed }
      } catch (e: unknown) {
        return { ok: false, error: errorMessage(e) }
      }
    }
    changingRuntime = true
    try {
      // Mirror install/switch: stop preview and workers before deleting the active runtime.
      sessionPreviewProcess.stop()
      await workerManager.stop()
      const result = uninstallRuntime(userDataDir)
      await cleanupAfterSdkChange()
      sendSdkRuntimeChanged()
      return { ok: true, active: result.active, removed: result.removed }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    } finally {
      changingRuntime = false
    }
  })

  registerHandler('ipc:sdk.switch', async (req) => {
    const target: 'builtin' | 'global' | 'user' =
      req?.target === 'global' ? 'global' : req?.target === 'user' ? 'user' : 'builtin'
    const activeTurnError = rejectActiveTurns()
    if (activeTurnError) return { ok: false, error: activeTurnError }
    if (changingRuntime) return { ok: false, error: mainLabel(getMainUiLanguage(), 'sdk.installBusy') }
    const runtime = getAgentRuntimeConfig()
    const previousSelection = runtime.mode === 'wsl' && runtime.distro
      ? { kind: 'global' as const }
      : readSdkSelection(app.getPath('userData'))
    changingRuntime = true
    try {
      const restarter = workerRestarter()
      let active
      try {
        sessionPreviewProcess.stop()
        await switchTo({ kind: target })
        active = await confirmSdkSelection({
          target,
          rollbackTarget: previousSelection,
          restartWorker: restarter.restart,
          verifySelection: verifySelectedSdk,
          rollbackSelection: switchTo,
        })
      } finally {
        await restarter.cleanup()
      }
      await cleanupAfterSdkChange()
      sendSdkRuntimeChanged()
      return { ok: true, active }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    } finally {
      changingRuntime = false
    }
  })

  registerHandler('ipc:pi.settings.get', async () => {
    await awaitWslVm() // startup: let the WSL VM boot off-thread before sync \\wsl.localhost reads
    if (workerManager.isRunning) {
      try {
        return { settings: await workerManager.getPiSettings() }
      } catch (e: unknown) {
        return { settings: null, error: errorMessage(e) }
      }
    }
    // No worker yet (e.g. launched into a temp-chat draft): read settings.json directly — instant,
    // unlike a cold preview process — flattened to the worker's shape (raw nests compaction/retry/
    // images, which would otherwise surface as UI defaults). The preview SDK is the fallback.
    const { readPiAgentGlobalSettingsFromDisk } = await import('../../pi-agent-settings-read')
    const disk = readPiAgentGlobalSettingsFromDisk()
    if (disk) return { settings: flattenRawPiSettings(disk), source: 'agent-settings-json' as const }
    try {
      const cwd = configStore.get('currentProject') || process.cwd()
      return { settings: await sessionPreviewProcess.getPiSettings(cwd), source: 'preview' as const }
    } catch (e: unknown) {
      return { settings: null, error: errorMessage(e) || 'Worker not started' }
    }
  })

  registerHandlerWithSchema('ipc:pi.settings.set', piSettingsSetSchema, async (req) => {
    try {
      if (workerManager.isRunning) {
        await workerManager.setPiSettings(req.patch)
      } else {
        const { writePiAgentGlobalSettings } = await import('../../pi-agent-settings-write')
        await writePiAgentGlobalSettings(req.patch)
      }
      if ((req.patch as { cacheWarming?: unknown }).cacheWarming !== undefined) remoteTap.settingsChanged('cacheWarming')
      return { ok: true }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandler('ipc:resources.list', async () => {
    const cwd = workerManager.cwd || configStore.get('currentProject') || process.cwd()
    return readResourceList(cwd)
  })
}

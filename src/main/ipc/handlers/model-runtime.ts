import { app } from 'electron'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import { workerManager } from '../../worker-manager'
import { normalizeSessionKey } from '../../worker-session-key'
import { configStore } from '../../config-store'
import { filterVisibleModels } from '../../model-visibility'
import { isSandboxWorkspacePath } from '../../sandbox-workspaces'
import { readModelsConfigRaw, modelsCatalogFromConfig } from '../../pi-models-json'
import { getActiveSdkModule } from '../sdk-session'
import { getSessionContextPreviewFromDisk } from '../../session-context-preview'
import { getSessionLeafOverride } from '../../session-leaf-override'
import { authorizeTrustedSessionFile } from '../../trusted-workspace'
import { getAgentRuntimeConfig, isWslRuntimeActive } from '../../wsl/runtime-config'
import { resolveActiveAgentDir } from '../../agent-dir'
import { sessionPreviewProcess } from '../../session-preview-process'
import { contextPreviewSchema } from '../schemas'
import type { ModelEntry } from '../../active-sdk-models'
import {
  listAvailableModelsWithSdk,
  listCatalogModelsWithSdk,
  resolveAvailableModels,
  resolveCatalogModels,
} from '../../active-sdk-models'
import { augmentModelsWithGoogleAiPlan } from '../../google-ai-plan/service'
import { registerDeepSeekOAuthProvider } from '../../deepseek-oauth'

/**
 * SDK model listing runs in the preview utility process: importing the SDK on the main process
 * blocks the browser UI thread for ~0.6s (window, IPC and renderer chunk loads all stall).
 * Only host mode may fall back to the in-process (host) SDK: under WSL that SDK would report
 * Windows models and auth, so a failed WSL preview surfaces as an error instead.
 */
async function listModelsOffThread(scope: 'available' | 'catalog'): Promise<readonly ModelEntry[]> {
  const runtime = getAgentRuntimeConfig()
  const wsl = isWslRuntimeActive()
  const assertSameRuntime = (): void => {
    const current = getAgentRuntimeConfig()
    if (current.mode !== runtime.mode || current.distro !== runtime.distro) {
      throw new Error('MODEL_RUNTIME_CHANGED')
    }
  }
  try {
    // WSL: the WSL preview resolves its own (native) agent dir.
    const models = await sessionPreviewProcess.listModels(scope, wsl ? '' : resolveActiveAgentDir())
    assertSameRuntime()
    return models
  } catch (error) {
    if (wsl || (error instanceof Error && error.message === 'MODEL_RUNTIME_CHANGED')) throw error
    console.warn(`[IPC] model.list ${scope} via preview failed, using main:`, error)
  }
  const sdk = await getActiveSdkModule(app.getPath('userData'))
  assertSameRuntime()
  return scope === 'available' ? listAvailableModelsWithSdk(sdk) : listCatalogModelsWithSdk(sdk)
}

export function registerModelRuntimeHandlers(): void {
  registerHandler('ipc:model.list', async (req) => {
    const scope = req?.scope === 'available' ? 'available' : req?.scope === 'settings' ? 'settings' : 'catalog'
    let providerDisplayNames: Record<string, string> = {}
    try {
      const { config } = readModelsConfigRaw()
      for (const [k, prov] of Object.entries(config.providers || {})) {
        const nm = typeof prov?.name === 'string' ? prov.name.trim() : ''
        if (nm && nm !== k) providerDisplayNames[k] = nm
      }
    } catch {
      providerDisplayNames = {}
    }

    const mapRegistry = (models: readonly ModelEntry[]) =>
      models.map((m) => {
        const provider = m.provider || ''
        const providerName = providerDisplayNames[provider]
        return {
          id: m.id,
          name: m.name || m.id,
          provider,
          ...(providerName ? { providerName } : {}),
          ...(typeof (m as { api?: unknown }).api === 'string' ? { api: String((m as { api?: unknown }).api) } : {}),
          ...(typeof (m as { baseUrl?: unknown }).baseUrl === 'string' ? { baseUrl: String((m as { baseUrl?: unknown }).baseUrl) } : {}),
          contextWindow: m.contextWindow || 0,
          maxOutput: m.maxOutput || m.maxTokens || 0,
          ...(typeof (m as { reasoning?: unknown }).reasoning === 'boolean' ? { reasoning: Boolean((m as { reasoning?: unknown }).reasoning) } : {}),
          ...(Array.isArray((m as { input?: unknown }).input) ? { input: ((m as { input?: unknown[] }).input || []).map(String) } : {}),
          ...((m as { cost?: unknown }).cost ? { cost: (m as { cost?: Record<string, unknown> }).cost } : {}),
          ...((m as { thinkingLevelMap?: unknown }).thinkingLevelMap ? { thinkingLevelMap: (m as { thinkingLevelMap?: Record<string, string | null> }).thinkingLevelMap } : {}),
          available: m.available ?? true,
          managedBy: m.managedBy,
          auth: m.auth,
        }
      })

    const catalogFromDisk = () => {
      const { config, parseError } = readModelsConfigRaw()
      if (parseError) return { models: [] as ReturnType<typeof mapRegistry> }
      return { models: modelsCatalogFromConfig(config) }
    }

    if (scope === 'settings' && workerManager.isRunning) {
      try {
        const cwd = workerManager.cwd
        const project = configStore.get('currentProject')
        const sameWorkspace = () => workerManager.isRunning && workerManager.cwd === cwd &&
          configStore.get('currentProject') === project
        // Running includes a foreground slot whose model runtime is still initializing.
        const matchesProject = !project || normalizeSessionKey(project) === normalizeSessionKey(cwd || '')
        if (matchesProject) await workerManager.awaitReady()
        const snapshot = matchesProject && sameWorkspace() ? await workerManager.getModelSettingsSnapshot() : undefined
        if (snapshot && sameWorkspace()) {
          const workerSnapshot = snapshot.filter(
            (model): model is typeof model & { id: string } => typeof model.id === 'string',
          )
          return {
            // Settings must show disabled providers/models too, so their switches can be re-enabled.
            models: mapRegistry(augmentModelsWithGoogleAiPlan(workerSnapshot, 'settings')),
          }
        }
      } catch (error) {
        console.error('[IPC] model.list settings worker failed:', error)
      }
    }

    if (scope === 'catalog' || scope === 'settings') {
      const models = await resolveCatalogModels({
        sdk: async () => {
          const catalog = augmentModelsWithGoogleAiPlan(await listModelsOffThread('catalog'), scope)
          return scope === 'settings'
            ? mapRegistry(catalog)
            : catalog.map((model) => ({
                id: model.id,
                name: model.name || model.id,
                provider: model.provider || '',
                contextWindow: model.contextWindow || 0,
                maxOutput: model.maxOutput || model.maxTokens || 0,
                available: true,
              }))
        },
        catalog: () => mapRegistry(augmentModelsWithGoogleAiPlan(catalogFromDisk().models, scope)),
        onSdkError: (error) => console.error('[IPC] model.list catalog failed:', error),
      })
      // Settings lists the complete catalog; disabling a provider/model only filters the pickers.
      return { models: scope === 'settings' ? models : filterVisibleModels(models) }
    }

    const models = await resolveAvailableModels({
      worker: workerManager.isRunning
        ? async () =>
            mapRegistry(
              augmentModelsWithGoogleAiPlan(
                (await workerManager.getModels()).filter(
                  (model): model is typeof model & { id: string } => typeof model.id === 'string',
                ),
                'available',
              ),
            )
        : undefined,
      sdk: async () => mapRegistry(augmentModelsWithGoogleAiPlan(await listModelsOffThread('available'), 'available')),
      onWorkerError: (error) => console.error('[IPC] model.list worker failed:', error),
      onSdkError: (error) => console.error('[IPC] model.list failed:', error),
    })
    return { models: filterVisibleModels(models) }
  })

  registerHandler('ipc:model.refreshCatalog', async (req) => {
    const provider = typeof req?.provider === 'string' && req.provider.trim() ? req.provider.trim() : undefined
    try {
      const sdk = await getActiveSdkModule(app.getPath('userData')) as unknown as {
        ModelRuntime?: { create?: (opts: Record<string, unknown>) => Promise<{ refresh?: (opts?: Record<string, unknown>) => Promise<unknown> }> } }
      const create = sdk.ModelRuntime?.create
      if (!create) return { ok: false, error: 'SDK_UNSUPPORTED' }
      const { join } = await import('node:path')
      const agentDir = resolveActiveAgentDir()
      const runtime = await create({
        authPath: join(agentDir, 'auth.json'),
        modelsPath: join(agentDir, 'models.json'),
      })
      try {
        await registerDeepSeekOAuthProvider(runtime)
      } catch (error) {
        console.warn('[IPC] DeepSeek OAuth provider registration skipped:', error instanceof Error ? error.message : String(error))
      }
      if (typeof runtime.refresh !== 'function') return { ok: false, error: 'REFRESH_UNSUPPORTED' }
      await runtime.refresh({ force: true, ...(provider ? { providers: [provider] } : {}) })
      if (workerManager.isRunning) await workerManager.reloadModels().catch(() => undefined)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  registerHandler('ipc:model.set', async (req) => {
    const sessionFile = String(req.sessionFile || '').trim() || undefined
    let provider: string
    let modelId: string
    if (req.provider && req.modelId) {
      provider = req.provider
      modelId = req.modelId
    } else {
      const raw = req.modelId || ''
      const separator = raw.indexOf('/')
      if (separator >= 0) {
        provider = raw.slice(0, separator)
        modelId = raw.slice(separator + 1)
      } else {
        provider = 'anthropic'
        modelId = raw
      }
    }
    if (!workerManager.isRunning && !sessionFile) {
      const cwd = workerManager.cwd || configStore.get('currentProject')
      if (!cwd || isSandboxWorkspacePath(cwd)) throw new Error('Worker not started')
      await workerManager.start(cwd)
    }
    const actualModel = await workerManager.setModel(provider, modelId, sessionFile)
    const { remoteTap } = await import('../../remote/tap')
    remoteTap.settingsChanged('models', sessionFile)
    return { modelId: actualModel }
  })

  registerHandler('ipc:model.cycle', async () => ({
    modelId: '',
    thinkingLevel: 'medium',
  }))

  registerHandler('ipc:thinkingLevel.set', async (req) => {
    const sessionFile = String(req.sessionFile || '').trim()
    if (!sessionFile) throw new Error('SESSION_FILE_REQUIRED')
    await workerManager.setThinkingLevel(req.level, sessionFile)
    const { remoteTap } = await import('../../remote/tap')
    remoteTap.settingsChanged('models', sessionFile)
    return { level: req.level }
  })

  registerHandler('ipc:runtime.getState', async (req) => {
    const workspaceId = String(req?.workspaceId || '').trim()
    const sessionFile = String(req?.sessionFile || '').trim()
    const stateOpts = { includeTools: req?.includeTools === true }
    if (sessionFile) {
      try {
        return { state: await workerManager.getState(sessionFile, stateOpts) }
      } catch {
        return { state: null }
      }
    }
    if (workspaceId && workspaceId !== workerManager.cwd) {
      const bg = await workerManager.getBackgroundRuntimeState(workspaceId)
      return { state: bg }
    }
    if (!workerManager.isRunning) return { state: null }
    return { state: await workerManager.getState(undefined, stateOpts) }
  })

  registerHandlerWithSchema('ipc:context.preview', contextPreviewSchema, async (req) => {
    const { sessionFile, workspaceId } = req
    const authorized = await authorizeTrustedSessionFile(workspaceId, sessionFile)
    if (!authorized.ok) return { preview: null }

    if (workerManager.isRunning) {
      try {
        const preview = await workerManager.getSessionContextPreview(authorized.sessionFile)
        if (preview) return { preview }
      } catch (e) {
        console.warn('[IPC] live context.preview failed, using disk:', e)
      }
    }
    try {
      const leafId = getSessionLeafOverride(authorized.sessionFile)
      // Off the main thread (see listModelsOffThread); in-process only as a fallback.
      const preview = await sessionPreviewProcess
        .getContextPreview(authorized.sessionFile, leafId)
        .catch((error) => {
          console.warn('[IPC] context.preview via preview failed:', error)
          // Host SDK fallback only for host sessions: it cannot read a WSL session's runtime.
          return isWslRuntimeActive() ? null : getSessionContextPreviewFromDisk(authorized.sessionFile, leafId)
        })
      return { preview }
    } catch (e) {
      console.error('[IPC] context.preview failed:', e)
      return { preview: null }
    }
  })
}

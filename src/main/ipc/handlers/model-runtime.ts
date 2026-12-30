import { app } from 'electron'
import { join } from 'node:path'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import { workerManager } from '../../worker-manager'
import { normalizeSessionKey } from '../../worker-session-key'
import { configStore } from '../../config-store'
import { filterVisibleModels } from '../../model-visibility'
import { explicitModelIdsByProvider, explicitModelAllowlist } from '@shared/explicit-models'
import { isSandboxWorkspacePath } from '../../sandbox-workspaces'
import { readModelsConfigRaw, modelsCatalogFromConfig } from '../../pi-models-json'
import { resolveActiveAgentDir } from '../../agent-dir'
import {
  createProviderCredentialChecker,
  filterModelsByProviderCredentials,
} from '../../provider-credentials'
import { getActiveSdkModule } from '../sdk-session'
import { getSessionContextPreviewFromDisk } from '../../session-context-preview'
import { getSessionLeafOverride } from '../../session-leaf-override'
import { authorizeTrustedSessionFile } from '../../trusted-workspace'
import { getAgentRuntimeConfig, isWslRuntimeActive } from '../../wsl/runtime-config'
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
import type { ModelsJsonCatalogEntry, PiModelsConfig } from '../../pi-models-json'

type ProviderConfigLike = {
  models?: Array<{ id?: unknown }>
  api?: unknown
  baseUrl?: unknown
} | undefined
type ModelsConfigLike = Pick<PiModelsConfig, 'providers'> | { providers?: Record<string, ProviderConfigLike> }

/**
 * Only models explicitly added under a provider in models.json appear in settings and the
 * model picker. The SDK catalog is still used as the spec source for explicit IDs, and the full
 * catalog remains available on the separate `catalog` scope for settings autocomplete/search.
 * Built-in SDK providers no longer expose their entire catalog just because a credential exists.
 */
function filterExplicitProviderModels(
  models: readonly ModelEntry[],
  config: ModelsConfigLike | null,
): ModelEntry[] {
  const providers = config?.providers
  const providerMap: Record<string, ProviderConfigLike> =
    providers && typeof providers === 'object' && !Array.isArray(providers) ? providers : {}
  const explicit = explicitModelIdsByProvider({ providers: providerMap })

  const localCatalog = new Map<string, ModelsJsonCatalogEntry>()
  let localEntries: ModelsJsonCatalogEntry[] = []
  try {
    localEntries = modelsCatalogFromConfig({ providers: providerMap } as PiModelsConfig)
  } catch {
    localEntries = []
  }
  for (const entry of localEntries) {
    if (!entry || typeof entry.id !== 'string') continue
    const provider = typeof entry.provider === 'string' ? entry.provider : ''
    const providerConfig = providerMap[provider] as { api?: unknown; baseUrl?: unknown } | undefined
    const enriched: ModelsJsonCatalogEntry = { ...entry }
    if (!enriched.api && typeof providerConfig?.api === 'string') enriched.api = providerConfig.api
    if (!enriched.baseUrl && typeof providerConfig?.baseUrl === 'string') enriched.baseUrl = providerConfig.baseUrl
    localCatalog.set(`${provider}\u0000${entry.id}`, enriched)
  }

  const providerDefaults = (provider: string): { api?: string; baseUrl?: string } => {
    const providerConfig = providerMap[provider]
    return {
      ...(typeof providerConfig?.api === 'string' && providerConfig.api ? { api: providerConfig.api } : {}),
      ...(typeof providerConfig?.baseUrl === 'string' && providerConfig.baseUrl ? { baseUrl: providerConfig.baseUrl } : {}),
    }
  }

  const mergeEntry = (
    sdkModel: ModelEntry | undefined,
    local: ModelsJsonCatalogEntry | undefined,
    provider: string,
    id: string,
  ): ModelEntry => {
    const merged: ModelEntry = sdkModel
      ? { ...sdkModel }
      : { id, provider, available: local?.available ?? true }
    merged.id = id
    merged.provider = provider
    if (!local) {
      const defaults = providerDefaults(provider)
      if (defaults.api) merged.api = defaults.api
      if (defaults.baseUrl) merged.baseUrl = defaults.baseUrl
      return merged
    }
    if (local.name && (local.name !== id || !merged.name)) merged.name = local.name
    if (local.contextWindow > 0) merged.contextWindow = local.contextWindow
    if (local.maxOutput > 0) {
      merged.maxOutput = local.maxOutput
      merged.maxTokens = local.maxOutput
    }
    if (local.api) merged.api = local.api
    if (local.baseUrl) merged.baseUrl = local.baseUrl
    if (typeof local.reasoning === 'boolean') merged.reasoning = local.reasoning
    if (local.input?.length) merged.input = [...local.input]
    if (local.cost) merged.cost = local.cost
    if (local.thinkingLevelMap) merged.thinkingLevelMap = local.thinkingLevelMap
    if (merged.available === undefined) merged.available = local.available
    return merged
  }

  const sdkByKey = new Map<string, ModelEntry>()
  for (const model of models) {
    if (!model.provider || !model.id) continue
    sdkByKey.set(`${model.provider}\u0000${model.id}`, model)
  }

  const seen = new Set<string>()
  const out: ModelEntry[] = []
  for (const [provider, ids] of explicit) {
    for (const id of ids) {
      const key = `${provider}\u0000${id}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(mergeEntry(sdkByKey.get(key), localCatalog.get(key), provider, id))
    }
  }
  return out
}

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
    let localModelsConfig: ModelsConfigLike | null = null
    try {
      const { config, parseError } = readModelsConfigRaw()
      if (!parseError) localModelsConfig = config as ModelsConfigLike
      for (const [k, prov] of Object.entries(config.providers || {})) {
        const nm = typeof prov?.name === 'string' ? prov.name.trim() : ''
        if (nm && nm !== k) providerDisplayNames[k] = nm
      }
    } catch {
      providerDisplayNames = {}
      localModelsConfig = null
    }

    let credentialChecker: ReturnType<typeof createProviderCredentialChecker> | null = null
    /** Settings/available listings only expose models whose provider has usable credentials. */
    const keepCredentialedModels = (models: readonly ModelEntry[]): ModelEntry[] => {
      if (models.length === 0) return []
      credentialChecker ??= createProviderCredentialChecker({
        config: localModelsConfig,
        authPath: join(resolveActiveAgentDir(), 'auth.json'),
      })
      return filterModelsByProviderCredentials(models, credentialChecker)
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
      if (!localModelsConfig) return { models: [] as ReturnType<typeof mapRegistry> }
      return { models: modelsCatalogFromConfig(localModelsConfig as PiModelsConfig) }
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
          const fullCatalog = augmentModelsWithGoogleAiPlan(workerSnapshot, 'settings')
          return {
            // Settings must show disabled providers/models too, so their switches can be re-enabled.
            models: mapRegistry(keepCredentialedModels(filterExplicitProviderModels(fullCatalog, localModelsConfig))),
            // Full SDK directory stays available for settings autocomplete and spec completion.
            catalogModels: mapRegistry(fullCatalog),
          }
        }
      } catch (error) {
        console.error('[IPC] model.list settings worker failed:', error)
      }
    }

    if (scope === 'settings') {
      const fullCatalog = await resolveCatalogModels({
        sdk: async () => augmentModelsWithGoogleAiPlan(await listModelsOffThread('catalog'), 'settings'),
        catalog: () => augmentModelsWithGoogleAiPlan(catalogFromDisk().models, 'settings'),
        onSdkError: (error) => console.error('[IPC] model.list settings failed:', error),
      })
      return {
        models: mapRegistry(keepCredentialedModels(filterExplicitProviderModels(fullCatalog, localModelsConfig))),
        // Full SDK directory for settings candidate search and ensureModelAdded spec lookup.
        catalogModels: mapRegistry(fullCatalog),
      }
    }

    if (scope === 'catalog') {
      const models = await resolveCatalogModels({
        sdk: async () => {
          const catalog = augmentModelsWithGoogleAiPlan(await listModelsOffThread('catalog'), scope)
          return catalog.map((model) => ({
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
      return { models: filterVisibleModels(models) }
    }

    const explicitAllowlist = localModelsConfig ? explicitModelAllowlist(localModelsConfig) : undefined
    const models = await resolveAvailableModels({
      worker: workerManager.isRunning
        ? async () => {
            const workerModels = (await workerManager.getModels(explicitAllowlist)).filter(
              (model): model is typeof model & { id: string } => typeof model.id === 'string',
            )
            return mapRegistry(
              keepCredentialedModels(
                filterExplicitProviderModels(
                  augmentModelsWithGoogleAiPlan(workerModels, 'available'),
                  localModelsConfig,
                ),
              ),
            )
          }
        : undefined,
      sdk: async () =>
        mapRegistry(
          keepCredentialedModels(
            filterExplicitProviderModels(
              augmentModelsWithGoogleAiPlan(await listModelsOffThread('available'), 'available'),
              localModelsConfig,
            ),
          ),
        ),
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

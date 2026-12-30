import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { KeyRound, Plus, RefreshCw, Sparkles } from '@renderer/components/icons'
import { PROVIDER_AUTH_CHANGED_EVENT, showAuth } from '@renderer/features/cli/cli-actions'
import { useModelVisibility } from '@renderer/lib/model-visibility'
import { ensureUpstreamCatalogLoaded } from '@renderer/features/settings/upstream-model-catalog'
import { ConfirmDialog } from '@renderer/features/settings/confirm-dialog'
import { ipcClient, onAppEvent } from '@renderer/lib/ipc-client'
import { SettingsPageHeader } from '@renderer/features/settings/settings-shell'
import { useSettingsDirtySlice } from '@renderer/features/settings/use-settings-dirty-slice'
import { notifySettingsDirtyChanged } from '@renderer/features/settings/settings-dirty-registry'
import type { PiModelsConfigPayload, PiModelsGetResponse, PiModelsProviderConfig, ModelInfo } from '@shared/ipc-contract'
import {
  clonePresetConfig,

  isSdkManagedProviderId,
  presetLabel,
  validateProviderKey,
  type ProviderPreset,
} from '@renderer/features/settings/model-provider-presets'
import { ManualModelAddDialog } from '@renderer/features/settings/manual-model-add-dialog'
import { ModelNumberBaselineContext, type LocalModelEntry } from '@renderer/features/settings/model-entry-editor'
import {
  refreshUpstreamCatalog,
  useUpstreamModelCatalogStore,
} from '@renderer/features/settings/upstream-model-catalog'
import { btnOutline, btnPrimary, cloneConfig, configEqual, defaultModelEntry } from './models-settings-shared'
import { ModelsProviderCard } from './models-provider-card'
import { ModelsSdkProviderSection, type SdkModelRename } from './models-sdk-provider-section'
import { notifyProviderAuthChanged } from '@renderer/features/cli/cli-actions'
import { ProviderAddDialog } from './provider-add-dialog'
import { saveModelsConfigDraft } from './save-models-config'
import { parseModelAuthSnapshot, withApiKeys, type ModelAuthSnapshot } from './model-auth-snapshot'
import { ModelDefaultsSection } from './model-defaults-section'
import { invalidateAvailableModels } from '@renderer/lib/available-models-cache'
import { cn } from '@renderer/lib/utils'

async function readAuthSnapshot(): Promise<ModelAuthSnapshot> {
  return parseModelAuthSnapshot(await ipcClient.invoke('auth.snapshot'))
}

async function restoreAuthSnapshot(snapshot: ModelAuthSnapshot): Promise<void> {
  const response = await ipcClient.invoke('auth.restoreSnapshot', { raw: snapshot.raw })
  if (response?.ok !== true) throw new Error('AUTH_WRITE_FAILED')
  invalidateAvailableModels()
}

/** Last loaded models config + SDK model list, so reopening the tab paints instantly (SWR). */
type ModelsPanelCache = {
  at: number
  filePath: string
  schemaError: string | null
  warnings: string[]
  config: PiModelsConfigPayload
  settingsModels: ModelInfo[]
}
let modelsPanelCache: ModelsPanelCache | null = null
const MODELS_PANEL_CACHE_TTL_MS = 30_000

/** SDK subscription providers that stay in the SDK section unless a custom API key overrides them. */
const SDK_OAUTH_SUBSCRIPTION_PROVIDER_IDS = new Set([
  'anthropic',
  'deepseek-oauth',
  'github-copilot',
  'google-ai-plan',
  'google-ai-ultra',
  'openai',
  'openai-codex',
])

export function invalidateModelsPanelCache(): void {
  modelsPanelCache = null
}

function validModelsConfig(response: PiModelsGetResponse & { ok?: boolean }): boolean {
  const providers = response?.config?.providers
  return response?.ok !== false && !response?.parseError && !!providers && typeof providers === 'object' && !Array.isArray(providers)
}

async function readSettingsModels(): Promise<ModelInfo[]> {
  const snapshot = await ipcClient.invoke('model.list', { scope: 'settings' })
  const catalog = Array.isArray(snapshot?.catalogModels) ? snapshot.catalogModels : null
  const models = Array.isArray(snapshot?.models) ? snapshot.models : null
  if (!catalog && !models) throw new Error('INVALID_MODEL_LIST')
  // Settings candidate search, auth status and ensureModelAdded specs need the full SDK
  // directory; `models` itself is the explicit added-model list rendered from models.json.
  return catalog ?? models!
}

/** Warm the in-memory panel cache before the user opens Models settings. */
export async function prewarmModelsPanelData(): Promise<void> {
  const previous = modelsPanelCache
  if (previous && Date.now() - previous.at < MODELS_PANEL_CACHE_TTL_MS) return
  try {
    const [res, models] = await Promise.all([
      ipcClient.invoke('pi.models.get', {}),
      readSettingsModels().catch(() => previous?.settingsModels ?? []),
    ])
    if (modelsPanelCache !== previous) return
    if (!validModelsConfig(res)) return
    const cfg = res.config
    modelsPanelCache = {
      at: Date.now(),
      filePath: res?.path || '',
      schemaError: res?.schemaError || null,
      warnings: res?.warnings?.length ? res.warnings : [],
      config: cloneConfig(cfg),
      settingsModels: models,
    }
  } catch {
    /* prewarm is best effort */
  }
}

export function ModelsSettingsPanel({ active = true }: { active?: boolean }) {
  const { t } = useTranslation('settings')
  const cache = modelsPanelCache
  const [filePath, setFilePath] = useState(cache?.filePath ?? '')
  const [baseline, setBaseline] = useState<PiModelsConfigPayload | null>(() =>
    cache ? cloneConfig(cache.config) : null,
  )
  // Signal confirmed saves/reloads even when the displayed number stays the same.
  const numberBaseline = useMemo(() => ({}), [baseline])
  const [draft, setDraft] = useState<PiModelsConfigPayload | null>(() =>
    cache ? cloneConfig(cache.config) : null,
  )
  const [sdkRenames, setSdkRenames] = useState<SdkModelRename[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadWarnings, setLoadWarnings] = useState<string[]>(cache?.warnings ?? [])
  const [manualAddProviderId, setManualAddProviderId] = useState<string | null>(null)
  const [schemaError, setSchemaError] = useState<string | null>(cache?.schemaError ?? null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [loading, setLoading] = useState(!cache)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [fetching, setFetching] = useState<string | null>(null)
  const [addDialogOpen, setAddDialogOpen] = useState(false)
  const [remoteCatalog, setRemoteCatalog] = useState<Record<string, { ids: string[]; error?: string }>>({})
  const [settingsModels, setSettingsModels] = useState<ModelInfo[]>(cache?.settingsModels ?? [])
  const [expandedLocalModel, setExpandedLocalModel] = useState<Record<string, boolean>>({})
  const [apiKeyVisible, setApiKeyVisible] = useState<Record<string, boolean>>({})
  const [confirmState, setConfirmState] = useState<{
    title: string
    message: string
    destructive?: boolean
    onConfirm: () => void
  } | null>(null)

  const catalogSnapshot = useUpstreamModelCatalogStore((s) => s.snapshot)
  const catalogLoading = useUpstreamModelCatalogStore((s) => s.loading)
  useEffect(() => useModelVisibility.subscribe(notifySettingsDirtyChanged), [])

  const draftRef = useRef(draft)
  const baselineRef = useRef(baseline)
  const saveInFlight = useRef<Promise<void> | null>(null)
  // A successful write advances the baseline even if its normalized readback fails.
  const pendingReadback = useRef(false)
  const configRequest = useRef(0)
  const modelsRequest = useRef(0)
  const load = useCallback(async (replace?: PiModelsConfigPayload | null, afterSave = false) => {
    if (!afterSave && (saveInFlight.current || (pendingReadback.current && replace === undefined))) return
    // Start both reads immediately, but never block local edits on the SDK worker.
    const loadId = ++configRequest.current
    const request = ++modelsRequest.current
    const configPromise = ipcClient.invoke('pi.models.get', {})
    const modelsPromise = active ? readSettingsModels().catch(() => null) : null
    const res = await configPromise.catch((error: unknown) => {
      if (loadId === configRequest.current && !afterSave) setLoadError(t('models.loadFailedToast'))
      throw error
    })
    if (loadId !== configRequest.current) return
    if (!validModelsConfig(res)) {
      setLoadError(t('models.loadFailedToast'))
      throw new Error(t('models.loadFailedToast'))
    }
    const cfg = res.config
    const warnings = res?.warnings?.length ? res.warnings : []
    const nextCache: ModelsPanelCache = {
      at: Date.now(),
      filePath: res?.path || '',
      schemaError: res?.schemaError || null,
      warnings,
      config: cloneConfig(cfg),
      settingsModels: modelsPanelCache?.settingsModels ?? [],
    }
    modelsPanelCache = nextCache
    void modelsPromise?.then((models) => {
      if (!models || request !== modelsRequest.current) return
      nextCache.settingsModels = models
      setSettingsModels(models)
    })
    setFilePath(res?.path || '')
    setLoadError(null)
    setSchemaError(res?.schemaError || null)
    setLoadWarnings(warnings)
    // A reload can replace only what the user saw when it started. A confirmed
    // write also advances the baseline when a newer draft must stay on screen.
    const replaceDraft = configEqual(draftRef.current, replace === undefined ? baselineRef.current : replace)
    if (replaceDraft || afterSave) {
      if (pendingReadback.current) {
        pendingReadback.current = false
        setSaveError(null)
      }
      baselineRef.current = nextCache.config
      setBaseline(nextCache.config)
      if (replaceDraft) {
        setSdkRenames([])
        draftRef.current = cloneConfig(nextCache.config)
        setDraft(draftRef.current)
      }
    }
    const keys = Object.keys(cfg.providers || {}).sort((a, b) => a.localeCompare(b))
    setExpanded((prev) => {
      const next = { ...prev }
      // Cards start closed, even a lone one.
      keys.forEach((k) => {
        if (next[k] === undefined) next[k] = false
      })
      return next
    })
  }, [active, t])

  const authBaseline = useRef<ModelAuthSnapshot | null>(null)
  const authCurrent = useRef<ModelAuthSnapshot | null>(null)
  const authRequest = useRef(0)
  const [auth, setAuth] = useState<ModelAuthSnapshot | null>(null)
  const keyDrafts = useRef<Record<string, string>>({})
  const [sdkApiKeyDrafts, setSdkApiKeyDrafts] = useState(keyDrafts.current)
  const updateKeys = useCallback((next: Record<string, string>) => {
    keyDrafts.current = next
    setSdkApiKeyDrafts(next)
    notifySettingsDirtyChanged()
  }, [])
  const pruneKeys = useCallback((submitted?: Record<string, string>) => {
    const current = Object.entries(keyDrafts.current)
    const remaining = current.filter(([pid, value]) =>
      submitted?.[pid] !== value && value !== (authCurrent.current?.entries[pid]?.key ?? ''))
    if (remaining.length !== current.length) updateKeys(Object.fromEntries(remaining))
  }, [updateKeys])
  const applyAuth = useCallback((next: ModelAuthSnapshot) => {
    authCurrent.current = next
    authBaseline.current ??= next
    setAuth(next)
    notifySettingsDirtyChanged()
  }, [])
  const refreshAuthSnapshot = useCallback(async () => {
    const request = ++authRequest.current
    try {
      const snapshot = await readAuthSnapshot()
      if (request !== authRequest.current) return
      applyAuth(snapshot)
      // An edit that now matches disk must not mask a later sign-in.
      if (!saveInFlight.current) pruneKeys()
    } catch {
      if (request === authRequest.current) toast.error(t('composer:cli.reloadFailed'))
    }
  }, [applyAuth, pruneKeys, t])

  /** Reload from disk; with unsaved edits, ask first instead of silently dropping them. */
  const reloadFromDisk = useCallback(() => {
    const reload = () =>
      void load(draftRef.current).catch(() => {
        toast.error(t('models.loadFailedToast'))
      })
    if (!pendingReadback.current && configEqual(draftRef.current, baselineRef.current)) {
      reload()
      return
    }
    setConfirmState({
      title: t('models.reloadDiscardTitle'),
      message: t('models.reloadDiscardConfirm'),
      destructive: true,
      onConfirm: () => {
        setConfirmState(null)
        reload()
      },
    })
  }, [load, t])
  const reloadFromDiskRef = useRef(reloadFromDisk)
  reloadFromDiskRef.current = reloadFromDisk

  useEffect(() => {
    if (!active) {
      setAddDialogOpen(false)
      setManualAddProviderId(null)
      setConfirmState(null)
      setApiKeyVisible({})
      return
    }
    void refreshAuthSnapshot()
    void useModelVisibility.getState().load().catch(() => toast.error(t('composer:cli.reloadFailed')))
    // Stale-while-revalidate: when a recent cache exists the panel already painted
    // from it, so refresh silently without flipping back to the loading state.
    const warm = modelsPanelCache
    const hasWarmCache = !!warm && Date.now() - warm.at < MODELS_PANEL_CACHE_TTL_MS
    if (!hasWarmCache) setLoading(true)
    let cancelled = false
    void load()
      .catch(() => { if (!cancelled) toast.error(t('models.loadFailedToast')) })
      .finally(() => { if (!cancelled) setLoading(false) })
    const refreshModelsOnly = () => {
      const request = ++modelsRequest.current
      void readSettingsModels().then((models) => {
        if (request !== modelsRequest.current) return
        setSettingsModels(models)
        if (modelsPanelCache) modelsPanelCache.settingsModels = models
      }).catch(() => {})
      void refreshAuthSnapshot()
    }
    // The worker may finish refreshing credentials after the auth event.
    let retries: number[] = []
    const clearRetries = () => retries.forEach((timer) => window.clearTimeout(timer))
    const onProviderAuthChanged = () => {
      clearRetries()
      refreshModelsOnly()
      retries = [
        window.setTimeout(refreshModelsOnly, 400),
        window.setTimeout(() => { void load().catch(() => {}) }, 600),
        window.setTimeout(refreshModelsOnly, 1200),
      ]
    }
    window.addEventListener(PROVIDER_AUTH_CHANGED_EVENT, onProviderAuthChanged)
    const unsubscribe = onAppEvent((event) => {
      if (event.type === 'sdk-runtime-changed') reloadFromDiskRef.current()
    })
    return () => {
      cancelled = true
      clearRetries()
      authRequest.current++
      // Leaving the page must not cancel the readback of an explicit save.
      if (!saveInFlight.current) configRequest.current++
      modelsRequest.current++
      window.removeEventListener(PROVIDER_AUTH_CHANGED_EVENT, onProviderAuthChanged)
      unsubscribe()
    }
  }, [active, load, refreshAuthSnapshot, t])

  const patchDraft = useCallback((fn: (c: PiModelsConfigPayload) => void) => {
    const prev = draftRef.current
    if (!prev) return
    // Retain cleared (undefined) fields in place: restoring a number must also
    // restore the original JSON key order for configEqual.
    const next = structuredClone(prev)
    fn(next)
    // Update synchronously so render + any in-flight background load see the change at once.
    draftRef.current = next
    setDraft(next)
    notifySettingsDirtyChanged()
  }, [])

  const updateBuiltInProviderConfig = useCallback(
    (providerId: string, updater: (config: PiModelsProviderConfig) => void) => {
      patchDraft((c) => {
        const providers = (c.providers ||= {})
        const current = { ...(providers[providerId] || {}) } as PiModelsProviderConfig
        updater(current)
        if (!current.models && baselineRef.current?.providers[providerId]?.models?.length === 0) current.models = []
        // Never persist an empty provider entry for a built-in SDK provider
        // (e.g. after deleting its last model/override): models.json validation rejects {}.
        if (Object.keys(current).length === 0) delete providers[providerId]
        else providers[providerId] = current
      })
    },
    [patchDraft],
  )

  const sdkApiKeyValues = useMemo(() => {
    const values: Record<string, string> = {}
    // Legacy models.json keys stay visible for bundled SDK-area vendors (e.g. Ollama);
    // auth.json entries and explicit drafts take precedence.
    for (const [pid, cfg] of Object.entries(draft?.providers ?? {})) {
      if (typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) values[pid] = cfg.apiKey
    }
    for (const [pid, entry] of Object.entries(auth?.entries ?? {})) {
      if (typeof entry.key === 'string') values[pid] = entry.key
    }
    return { ...values, ...sdkApiKeyDrafts }
  }, [auth, draft, sdkApiKeyDrafts])

  const isAuthDirty = () => authBaseline.current?.signature !== authCurrent.current?.signature
  const isKeyDirty = () => Object.keys(keyDrafts.current).length > 0

  const commit = async () => {
    const config = draftRef.current
    const visibility = useModelVisibility.getState()
    const saveVisibility = visibility.isDirty() ? visibility.captureSave() : null
    const submittedAuth = authCurrent.current
    const changes = keyDrafts.current
    setSaveError(null)
    const changed = !configEqual(config, baselineRef.current)
    if (config && (changed || pendingReadback.current)) {
      configRequest.current++
      try {
        if (!changed) {
          await load(config, true)
        } else {
          if (loadError) {
            const retry = await ipcClient.invoke('pi.models.get', {})
            if (!validModelsConfig(retry) || (!configEqual(retry.config, baselineRef.current) && !configEqual(retry.config, config))) {
              throw new Error(t('models.loadFailedToast'))
            }
          }
          await saveModelsConfigDraft(config, {
            setConfig: (config) => ipcClient.invoke('pi.models.set', { config }),
            onWritten: (written) => {
              baselineRef.current = written
              setBaseline(written)
              pendingReadback.current = true
              invalidateAvailableModels()
            },
            reload: () => load(config, true),
          })
        }
      } catch (error) {
        const containsKeys = Object.values(config.providers).some((provider) => provider.apiKey || provider.headers)
        const message = !containsKeys && error instanceof Error && error.message !== 'SAVE_FAILED' ? error.message : t('models.saveFailed')
        setSaveError(message)
        throw new Error(message)
      }
    }
    try {
      if (saveVisibility) {
        await saveVisibility()
        invalidateAvailableModels()
      }
      if (Object.keys(changes).length) {
        // Re-read immediately before merging so unrelated credentials survive.
        const latest = await readAuthSnapshot()
        const saved = withApiKeys(latest, changes)
        await restoreAuthSnapshot(saved)
        authRequest.current++
        authBaseline.current = saved
        applyAuth(saved)
        pruneKeys(changes)
      } else if (submittedAuth && submittedAuth.signature !== authBaseline.current?.signature) {
        // Login/logout already wrote to disk. Confirm it without rewriting or
        // accepting a newer login that happened during this save.
        const latest = await readAuthSnapshot()
        authBaseline.current = submittedAuth
        if (authCurrent.current === submittedAuth) applyAuth(latest)
      }
    } catch {
      // The global save handler logs thrown errors; IPC and parser messages may contain secrets.
      setSaveError(t('models.saveFailed'))
      throw new Error(t('models.saveFailed'))
    }
  }

  useSettingsDirtySlice({
    id: 'pi-models',
    label: t('models.modelConfig'),
    isDirty: () => pendingReadback.current || !configEqual(draftRef.current, baselineRef.current)
      || useModelVisibility.getState().isDirty() || isAuthDirty() || isKeyDirty(),
    commit: () => {
      if (!saveInFlight.current) {
        saveInFlight.current = commit().finally(() => {
          saveInFlight.current = null
          pruneKeys()
          notifySettingsDirtyChanged()
        })
      }
      return saveInFlight.current
    },
    discard: async () => {
      setSaveError(null)
      pendingReadback.current = false
      const discardedKeys = keyDrafts.current
      setSdkRenames([])
      draftRef.current = baselineRef.current
      setDraft(draftRef.current)
      useModelVisibility.getState().discard()
      const original = authBaseline.current
      if (original && isAuthDirty()) {
        try {
          // Don't replace credentials that changed outside the panel or failed to load.
          const latest = await readAuthSnapshot()
          if (latest.signature !== authCurrent.current?.signature) throw new Error('AUTH_CHANGED')
          await restoreAuthSnapshot(original)
          authRequest.current++
          applyAuth(original)
          if (active) void load().catch(() => {})
        } catch {
          setSaveError(t('composer:cli.reloadFailed'))
          notifySettingsDirtyChanged()
          return
        }
      }
      pruneKeys(discardedKeys)
      notifySettingsDirtyChanged()
    },
  })

  const sdkModelsByProvider = useMemo(() => {
    const byProvider: Record<string, ModelInfo[]> = {}
    const seen = new Map<string, Set<string>>()
    for (const model of settingsModels) {
      if (!model.provider || !model.id) continue
      const ids = seen.get(model.provider) ?? new Set<string>()
      if (ids.has(model.id)) continue
      ids.add(model.id)
      seen.set(model.provider, ids)
      ;(byProvider[model.provider] ??= []).push(model)
    }
    for (const models of Object.values(byProvider)) {
      models.sort((a, b) => a.id.localeCompare(b.id))
    }
    return byProvider
  }, [settingsModels])

  const sdkProviderIds = useMemo(
    () => Object.keys(sdkModelsByProvider).sort((a, b) => a.localeCompare(b)),
    [sdkModelsByProvider],
  )

  const sdkManagedProviderIds = useMemo(() => {
    const set = new Set<string>()
    for (const [provId, list] of Object.entries(sdkModelsByProvider)) {
      const configuredIds = new Set(
        (baseline?.providers?.[provId]?.models ?? []).map((m) => m.id),
      )
      // Only a true built-in/extension provider supplies models beyond what models.json itself declared.
      if (list.some((m) => !configuredIds.has(m.id))) {
        set.add(provId)
      }
    }
    return [...set]
  }, [baseline, sdkModelsByProvider])

  const providerIds = useMemo(
    () => Object.keys(draft?.providers || {}).sort((a, b) => a.localeCompare(b)),
    [draft],
  )
  const sdkAuthOverrides = useMemo(() => {
    const out: Record<string, { supported: boolean; configured: boolean; type: 'api_key' | 'oauth'; source: string }> = {}
    for (const [pid, entry] of Object.entries(auth?.entries ?? {})) {
      if (typeof entry.key !== 'string' && typeof entry.access !== 'string') continue
      out[pid] = {
        supported: true,
        configured: true,
        type: entry.type === 'oauth' ? 'oauth' : 'api_key',
        source: 'stored',
      }
    }
    return out
  }, [auth])
  const sdkStoredAuthProviderIds = useMemo(() => {
    const ids = new Set<string>(SDK_OAUTH_SUBSCRIPTION_PROVIDER_IDS)
    for (const [pid, entry] of Object.entries(auth?.entries ?? {})) {
      if (typeof entry.key === 'string' || typeof entry.access === 'string') ids.add(pid)
    }
    return ids
  }, [auth])
  const isSdkAreaProvider = useCallback(
    (id: string) => isSdkManagedProviderId(id) || sdkStoredAuthProviderIds.has(id),
    [sdkStoredAuthProviderIds],
  )
  const customProviderIds = useMemo(
    () => providerIds.filter((id) => {
      const p = draft?.providers[id]
      if (!p) return false
      // A catalog rename creates a local definition, not a new card for this draft.
      if (sdkRenames.some((rename) => rename.providerId === id)) return false
      // Every SDK-shipped/bundled provider belongs to the SDK provider section, including
      // API-key vendors whose key is stored in auth.json or legacy models.json entries.
      if (isSdkAreaProvider(id)) return false
      return Boolean(p.baseUrl || p.apiKey || p.api || Array.isArray(p.models))
    }),
    [providerIds, draft, sdkRenames, isSdkAreaProvider],
  )

  const sdkCatalogProviderIds = useMemo(() => {
    const ids = new Set<string>([...sdkProviderIds, ...Object.keys(sdkAuthOverrides)])
    for (const id of providerIds) if (isSdkAreaProvider(id)) ids.add(id)
    return [...ids].filter((id) => !customProviderIds.includes(id)).sort((a, b) => a.localeCompare(b))
  }, [sdkProviderIds, sdkAuthOverrides, providerIds, isSdkAreaProvider, customProviderIds])

  const sdkModelsByProviderFull = useMemo(() => {
    const out: Record<string, ModelInfo[]> = { ...sdkModelsByProvider }
    for (const id of sdkCatalogProviderIds) if (!out[id]) out[id] = []
    return out
  }, [sdkModelsByProvider, sdkCatalogProviderIds])

  const handleConfirmAddProvider = (key: string, config: PiModelsProviderConfig) => {
    const hasProviderOverride = Boolean(
      config.baseUrl || config.apiKey || config.api || config.name || config.models?.length,
    )
    // Merging into a built-in provider with auth-only credentials writes auth.json and no
    // models.json entry; never persist an empty provider stub that fails SDK validation.
    if (hasProviderOverride) {
      patchDraft((c) => {
        c.providers[key] = config
      })
    }
    setExpanded((prev) => {
      const next: Record<string, boolean> = {}
      for (const k of Object.keys(prev)) next[k] = false
      next[key] = true
      return next
    })
    setAddDialogOpen(false)
    toast.success(t('models.addedProviderToast', { label: config.name || key, key }))
  }

  const removeProvider = (id: string) => {
    patchDraft((c) => {
      delete c.providers[id]
    })
    useModelVisibility.getState().deleteProvider(id)
    setRemoteCatalog((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const removeSdkProviderConfig = useCallback(async (id: string) => {
    const cleanup = () => {
      patchDraft((c) => {
        delete c.providers[id]
      })
      setSdkRenames((prev) => prev.filter((rename) => rename.providerId !== id))
      useModelVisibility.getState().deleteProvider(id)
      setRemoteCatalog((prev) => {
        if (!(id in prev)) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
    }
    const base = baselineRef.current
    if (base?.providers && Object.prototype.hasOwnProperty.call(base.providers, id)) {
      // Persist the removal immediately from the saved baseline so unrelated unsaved edits
      // are not committed; deletion then stays consistent with the immediate auth logout.
      const nextBase = cloneConfig(base)
      delete nextBase.providers[id]
      try {
        await saveModelsConfigDraft(nextBase, {
          setConfig: (config) => ipcClient.invoke('pi.models.set', { config }),
          onWritten: (written) => {
            baselineRef.current = written
            setBaseline(written)
            invalidateAvailableModels()
          },
          reload: async () => {},
        })
      } catch {
        toast.error(t('models.saveFailed'))
        return
      }
    }
    cleanup()
    try {
      const res = (await Promise.resolve(
        ipcClient.invoke('auth.logout', { providerId: id }),
      )) as { ok?: boolean; error?: string } | undefined
      if (res?.ok === false) {
        toast.error(t('composer:cli.auth.logoutFailed'), { description: res.error })
      } else {
        toast.success(t('models.deletedProviderToast', { name: id }))
      }
    } catch (e: unknown) {
      toast.error(t('composer:cli.auth.logoutFailed'), { description: e instanceof Error ? e.message : String(e) })
    }
    // Adopt the post-logout auth file as the new baseline so this immediate deletion does not
    // look like an unsaved credential draft against the old baseline.
    const latestAuth = await readAuthSnapshot().catch(() => null)
    if (latestAuth) {
      authRequest.current++
      authBaseline.current = latestAuth
      applyAuth(latestAuth)
    }
    notifyProviderAuthChanged()
  }, [applyAuth, patchDraft, t])

  const renameProvider = (oldId: string, nextRaw: string): boolean => {
    if (!draft) return false
    const check = validateProviderKey(nextRaw, draft.providers, oldId)
    if (!check.ok) {
      toast.error(
        check.reason === 'duplicate'
          ? t('models.providerKeyDuplicate', { key: nextRaw.trim() })
          : t('models.providerKeyInvalid'),
      )
      return false
    }
    const nextId = check.key
    if (nextId === oldId) return true

    patchDraft((c) => {
      const entry = c.providers[oldId]
      if (!entry) return
      delete c.providers[oldId]
      c.providers[nextId] = entry
    })
    setExpanded((prev) => {
      const next = { ...prev, [nextId]: prev[oldId] ?? true }
      delete next[oldId]
      return next
    })
    setRemoteCatalog((prev) => {
      if (!(oldId in prev)) return prev
      const next = { ...prev, [nextId]: prev[oldId] }
      delete next[oldId]
      return next
    })
    setApiKeyVisible((prev) => {
      if (!(oldId in prev)) return prev
      const next = { ...prev, [nextId]: prev[oldId] }
      delete next[oldId]
      return next
    })
    toast.success(t('models.renamedProviderToast', { from: oldId, to: nextId }))
    return true
  }

  const updateProvider = (id: string, patch: Partial<PiModelsProviderConfig>) => {
    patchDraft((c) => {
      const next = { ...c.providers[id], ...patch }
      if (!next.name) delete next.name
      if (!next.baseUrl) delete next.baseUrl
      if (!next.apiKey) delete next.apiKey
      c.providers[id] = next
    })
  }

  const applyPresetToExisting = (providerId: string, preset: ProviderPreset) => {
    patchDraft((c) => {
      const prev = c.providers[providerId]
      const templ = clonePresetConfig(preset)
      c.providers[providerId] = {
        ...prev,
        api: templ.api || prev.api,
        baseUrl: templ.baseUrl || prev.baseUrl,
        ...(templ.compat ? { compat: templ.compat } : {}),
        apiKey: prev.apiKey || templ.apiKey,
        models: prev.models ?? [],
      }
    })
    toast.success(t('models.applyTemplateToast', { label: presetLabel(preset, t) }))
  }

  const fetchRemoteCatalog = async (providerId: string) => {
    const p = draft?.providers[providerId]
    if (!p?.baseUrl) {
      toast.error(t('models.fetchNeedBaseUrl'))
      return
    }
    // Explicit Fetch models click: warm the optional upstream spec catalog off the add path.
    void ensureUpstreamCatalogLoaded()
    setFetching(providerId)
    setRemoteCatalog((prev) => ({ ...prev, [providerId]: { ids: prev[providerId]?.ids || [] } }))
    try {
      const res = await ipcClient.invoke('pi.models.fetch', {
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        authHeader: p.authHeader,
      })
      if (!res?.ok) {
        setRemoteCatalog((prev) => ({
          ...prev,
          [providerId]: { ids: [], error: res?.error || t('models.fetchFailed') },
        }))
        toast.error(res?.error || t('models.fetchFailed'))
        return
      }
      const ids = res.ids || []
      setRemoteCatalog((prev) => ({ ...prev, [providerId]: { ids } }))
      toast.success(t('models.loadedModels', { count: ids.length }))
    } finally {
      setFetching(null)
    }
  }

  const addModelToLocal = (providerId: string, modelId: string, expandAdded = false) => {
    const prov = draft?.providers[providerId]
    if (!prov || (prov.models || []).some((m) => m.id === modelId)) return
    const snap = useUpstreamModelCatalogStore.getState().snapshot
    const built = defaultModelEntry(modelId, {
      catalog: snap,
      providerId,
      baseUrl: prov.baseUrl,
    })
    patchDraft((c) => {
      const target = c.providers[providerId]
      target.models = [...(target.models || []), built]
    })
    if (expandAdded || built.contextWindow == null) {
      const key = `${providerId}\0${modelId}`
      setExpandedLocalModel((e) => ({ ...e, [key]: true }))
    }
    toast.success(t('models.addedModelToast', { id: modelId }))
  }

  const addAllNewToLocal = (providerId: string) => {
    const prov = draft?.providers[providerId]
    if (!prov) return
    const catalog = remoteCatalog[providerId]?.ids || []
    const existing = new Set((prov.models || []).map((m) => m.id))
    const toAdd = catalog.filter((id) => !existing.has(id))
    if (!toAdd.length) {
      toast.message(t('models.noNewModels'))
      return
    }
    const snap = useUpstreamModelCatalogStore.getState().snapshot
    patchDraft((c) => {
      const target = c.providers[providerId]
      target.models = [
        ...(target.models || []),
        ...toAdd.map((id) =>
          defaultModelEntry(id, { catalog: snap, providerId, baseUrl: target.baseUrl }),
        ),
      ]
    })
    toast.success(t('models.addedModels', { count: toAdd.length }))
  }

  const renameModelEntry = (providerId: string, oldId: string, nextId: string, index?: number): boolean => {
    if (!nextId || /\s/.test(nextId)) return false
    const prov = draft?.providers?.[providerId]
    if (!prov?.models) return false
    const targetIndex = typeof index === 'number' && prov.models[index] && prov.models[index].id === oldId
      ? index
      : prov.models.findIndex((m) => m.id === oldId)
    if (targetIndex < 0) return false
    if (prov.models[targetIndex].id === nextId) return true
    // Only compare against OTHER entries so an existing duplicate can still be resolved.
    if (prov.models.some((m, i) => i !== targetIndex && m.id === nextId)) return false
    patchDraft((c) => {
      const target = c.providers[providerId]
      if (!target.models?.[targetIndex]) return
      target.models = target.models.map((m, i) => (i === targetIndex ? { ...m, id: nextId } : m))
    })
    return true
  }

  const removeModel = (providerId: string, modelId: string) => {
    patchDraft((c) => {
      const prov = c.providers[providerId]
      prov.models = (prov.models || []).filter((m) => m.id !== modelId)
    })
  }

  const updateModelEntry = (providerId: string, modelId: string, patch: Partial<LocalModelEntry>) => {
    patchDraft((c) => {
      const prov = c.providers[providerId]
      prov.models = (prov.models || []).map((m) => (m.id === modelId ? { ...m, ...patch } : m))
    })
  }

  const confirmManualModels = async (providerId: string, ids: string[]) => {
    const prov = draft?.providers[providerId]
    if (!prov) return
    const snap = useUpstreamModelCatalogStore.getState().snapshot
    const existing = new Set((prov.models || []).map((m) => m.id))
    const toAdd = ids.filter((id) => !existing.has(id))
    if (toAdd.length > 0) {
      patchDraft((c) => {
        const target = c.providers[providerId]
        target.models = [
          ...(target.models || []),
          ...toAdd.map((id) =>
            defaultModelEntry(id, { catalog: snap, providerId, baseUrl: target.baseUrl }),
          ),
        ]
      })
    }
    setManualAddProviderId(null)
    if (toAdd.length === 1) {
      toast.success(t('models.addedModelToast', { id: toAdd[0] }))
    } else if (toAdd.length > 1) {
      toast.success(t('models.addedModels', { count: toAdd.length }))
    }
  }

  const handleSyncCatalog = async () => {
    const snap = await refreshUpstreamCatalog()
    if (snap && snap.modelCount > 0 && !snap.error) {
      toast.success(t('models.catalogSyncedToast', { count: snap.modelCount }))
    } else if (snap?.error) {
      toast.error(t('models.catalogSyncFailedToast', { error: snap.error }))
    }
  }

  // Keep both draft slices, not the interactive cards, timers or portal dialogs.
  if (!active) {
    if (loading && !draft) return null
    return <div hidden><ModelDefaultsSection key="defaults" /></div>
  }

  if (loading && !draft) {
    return (
      <div className="settings-page-enter space-y-5">
        <SettingsPageHeader
          title={t('models.providerLabel')}
          description={t('models.description', { path: filePath || '~/.pi/agent/models.json' })}
        />
        <p className="text-sm text-muted-foreground">{t('models.loadingModels')}</p>
      </div>
    )
  }

  return (
    <div className="settings-page-enter space-y-5">
      <SettingsPageHeader
        title={t('models.providerLabel')}
        description={t('models.description', { path: filePath || '~/.pi/agent/models.json' })}
        action={
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="models-provider-auth-btn"
              className={cn(btnOutline, 'inline-flex items-center gap-1.5 text-[12px]')}
              onClick={() => showAuth('login')}
            >
              <KeyRound className="h-3 w-3 shrink-0" strokeWidth={1.8} />
              <span>{t('models.manageSignIns')}</span>
            </button>
            <button
              type="button"
              data-testid="sync-models-dev-btn"
              disabled={catalogLoading}
              title={t('models.catalogSyncTooltip')}
              className={cn(btnOutline, 'inline-flex items-center gap-1 text-[12px]')}
              onClick={() => void handleSyncCatalog()}
            >
              <Sparkles className={cn('h-3 w-3 text-primary', catalogLoading && 'animate-pulse')} strokeWidth={2} />
              <span>
                {catalogLoading
                  ? t('models.catalogSyncing')
                  : catalogSnapshot?.modelCount
                    ? t('models.catalogSyncedBadge', { count: catalogSnapshot.modelCount })
                    : t('models.catalogSyncBtn')}
              </span>
            </button>
            <button
              type="button"
              className={btnOutline}
              onClick={reloadFromDisk}
            >
              <RefreshCw className="mr-1 inline h-3 w-3" strokeWidth={2} />
              {t('models.reload')}
            </button>
          </div>
        }
      />

      <ModelDefaultsSection key="defaults" />

      {(loadError || schemaError || saveError) && (
        <div className="rounded-md border border-amber-500/35 bg-amber-500/10 whitespace-pre-wrap px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
          {loadError && <div>{loadError}</div>}
          {schemaError && <div>{schemaError}</div>}
          {saveError && <div>{saveError}</div>}
        </div>
      )}

      {loadWarnings.length > 0 && !loadError && (
        <details className="ui-enter rounded-md border border-border/50 bg-muted/20 px-3 py-2 text-sm text-muted-foreground">
          <summary className="cursor-pointer font-medium text-foreground/80">
            {t('models.autoFixedCount', { count: loadWarnings.length })}
          </summary>
          <ul className="mt-2 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-4">
            {loadWarnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </details>
      )}

      <section className="space-y-2.5" data-testid="user-provider-section">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 px-1">
            <h3 className="text-[13px] font-semibold leading-5 tracking-[-0.01em] text-foreground">{t('models.addedProvidersTitle')}</h3>
            <p className="mt-0.5 text-[12px] leading-[1.55] text-foreground-secondary/85">
              {t('models.addedProvidersDescription')}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              data-testid="open-add-provider-btn"
              className={btnPrimary}
              onClick={() => setAddDialogOpen(true)}
            >
              <Plus className="mr-1 inline h-3 w-3" strokeWidth={2} />
              {t('models.addProviderBtn')}
            </button>
          </div>
        </div>

        <ModelNumberBaselineContext.Provider value={numberBaseline}>
          {customProviderIds.length === 0 ? (
            <p className="rounded-md border border-dashed border-border/50 px-3 py-3 text-sm text-muted-foreground">
              {t('models.userProvidersEmpty')}
            </p>
          ) : (
            <div className="space-y-2">
              {customProviderIds.map((pid, cardIndex) => {
                const catalogIds = Array.from(
                  new Set(
                    (remoteCatalog[pid]?.ids || []).filter(
                      (id) => !(draft?.providers[pid].models || []).some((model) => model.id === id),
                    ),
                  ),
                )
                return (
                  <ModelsProviderCard
                    key={pid}
                    pid={pid}
                    cardIndex={cardIndex}
                    config={draft!}
                    open={expanded[pid] === true}
                    onToggleOpen={() => setExpanded((e) => ({ ...e, [pid]: !e[pid] }))}
                    fetching={fetching === pid}
                    remoteIds={catalogIds}
                    remoteError={remoteCatalog[pid]?.error}
                    apiKeyVisible={!!apiKeyVisible[pid]}
                    onToggleApiKeyVisible={() => setApiKeyVisible((s) => ({ ...s, [pid]: !s[pid] }))}
                    expandedLocalModel={expandedLocalModel}
                    onToggleLocalModel={(rowKey) =>
                      setExpandedLocalModel((e) => ({ ...e, [rowKey]: !e[rowKey] }))
                    }
                    onApplyPreset={(pr) =>
                      setConfirmState({
                        title: t('models.applyTemplateTitle'),
                        message: t('models.applyTemplateConfirm', { label: presetLabel(pr, t) }),
                        onConfirm: () => {
                          setConfirmState(null)
                          applyPresetToExisting(pid, pr)
                        },
                      })
                    }
                    onUpdateProvider={(patch) => updateProvider(pid, patch)}
                    onRenameProvider={(nextId) => renameProvider(pid, nextId)}
                    onFetchRemote={() => void fetchRemoteCatalog(pid)}
                    onManualAdd={() => setManualAddProviderId(pid)}
                    onRemoveProvider={() =>
                      setConfirmState({
                        title: t('models.deleteProvider'),
                        message: t('models.deleteProviderConfirm', {
                          name: draft!.providers[pid].name || pid,
                          id: pid,
                        }),
                        destructive: true,
                        onConfirm: () => {
                          setConfirmState(null)
                          removeProvider(pid)
                        },
                      })
                    }
                    onAddModel={(id) => addModelToLocal(pid, id)}
                    onAddAllNew={() => addAllNewToLocal(pid)}
                    onUpdateModel={(modelId, patch) => updateModelEntry(pid, modelId, patch)}
                    onRemoveModel={(modelId) => removeModel(pid, modelId)}
                    onRenameModel={(oldId, nextId, index) => renameModelEntry(pid, oldId, nextId, index)}
                    sdkModels={settingsModels}
                  />
                )
              })}
            </div>
          )}

          <ModelsSdkProviderSection
            providerIds={sdkCatalogProviderIds}
            excludedProviderIds={customProviderIds}
            renames={sdkRenames}
            onRenamesChange={setSdkRenames}
            modelsByProvider={sdkModelsByProviderFull}
            authOverrides={sdkAuthOverrides}
            providerConfig={(id) => draft?.providers?.[id]}
            baselineProviderConfig={(id) => baseline?.providers[id]}
            onUpdateProviderConfig={updateBuiltInProviderConfig}
            onDeleteProvider={removeSdkProviderConfig}
            apiKeyValues={sdkApiKeyValues}
            onApiKeyChange={(providerId, value) => {
              const next = { ...keyDrafts.current, [providerId]: value }
              // Reverting to A during a write of B is still an edit relative to B.
              if (!saveInFlight.current && value === (authCurrent.current?.entries[providerId]?.key ?? '')) delete next[providerId]
              updateKeys(next)
            }}
          />
        </ModelNumberBaselineContext.Provider>
      </section>

      <ProviderAddDialog
        open={addDialogOpen}
        existingProviders={draft?.providers || {}}
        runtimeSdkProviderIds={sdkManagedProviderIds}
        onConfirm={handleConfirmAddProvider}
        onClose={() => setAddDialogOpen(false)}
      />

      {manualAddProviderId && draft?.providers[manualAddProviderId] && (
        <ManualModelAddDialog
          open
          providerId={manualAddProviderId}
          baseUrl={draft.providers[manualAddProviderId].baseUrl}
          providerLabel={draft.providers[manualAddProviderId].name?.trim() || manualAddProviderId}
          existingIds={new Set((draft.providers[manualAddProviderId].models || []).map((m) => m.id))}
          onConfirm={(ids) => confirmManualModels(manualAddProviderId, ids)}
          onCancel={() => setManualAddProviderId(null)}
        />
      )}

      {confirmState && (
        <ConfirmDialog
          open
          title={confirmState.title}
          message={confirmState.message}
          destructive={confirmState.destructive}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  )
}

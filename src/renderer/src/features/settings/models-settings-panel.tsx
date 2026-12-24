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
import type { PiModelsConfigPayload, PiModelsProviderConfig, ModelInfo } from '@shared/ipc-contract'
import {
  clonePresetConfig,
  isBuiltInSdkProviderId,
  presetLabel,
  validateProviderKey,
  type ProviderPreset,
} from '@renderer/features/settings/model-provider-presets'
import { ManualModelAddDialog } from '@renderer/features/settings/manual-model-add-dialog'
import type { LocalModelEntry } from '@renderer/features/settings/model-entry-editor'
import {
  refreshUpstreamCatalog,
  useUpstreamModelCatalogStore,
} from '@renderer/features/settings/upstream-model-catalog'
import { btnOutline, btnPrimary, cloneConfig, configEqual, defaultModelEntry } from './models-settings-shared'
import { ModelsProviderCard } from './models-provider-card'
import { ModelsSdkProviderSection } from './models-sdk-provider-section'
import { ProviderAddDialog } from './provider-add-dialog'
import { saveModelsConfigDraft } from './save-models-config'

/** Stable text for comparing auth.json snapshots regardless of formatting/order. */
function canonicalAuth(raw: string): string {
  if (!raw.trim()) return ''
  try {
    const sort = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(sort)
      if (v && typeof v === 'object') {
        const out: Record<string, unknown> = {}
        for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = sort((v as Record<string, unknown>)[k])
        return out
      }
      return v
    }
    return JSON.stringify(sort(JSON.parse(raw)))
  } catch {
    return raw.trim()
  }
}
import { ModelDefaultsSection } from './model-defaults-section'
import { invalidateAvailableModels, prefetchAvailableModels } from '@renderer/lib/available-models-cache'
import { cn } from '@renderer/lib/utils'

/** Last loaded models config + SDK model list, so reopening the tab paints instantly (SWR). */
type ModelsPanelCache = {
  at: number
  filePath: string
  parseError: string | null
  schemaError: string | null
  warnings: string[]
  config: PiModelsConfigPayload
  settingsModels: ModelInfo[]
}
let modelsPanelCache: ModelsPanelCache | null = null
const MODELS_PANEL_CACHE_TTL_MS = 30_000
const MODELS_CACHE_ENABLED = import.meta.env?.MODE !== 'test'
const readPanelCache = (): ModelsPanelCache | null => (MODELS_CACHE_ENABLED ? modelsPanelCache : null)

/** Warm the in-memory/localStorage panel cache before the user opens Models settings. */
export async function prewarmModelsPanelData(): Promise<void> {
  if (readPanelCache() && Date.now() - readPanelCache()!.at < MODELS_PANEL_CACHE_TTL_MS) return
  try {
    const modelsPromise = Promise.resolve()
      .then(() => ipcClient.invoke('model.list', { scope: 'settings' }))
      .catch(() => ({ models: [] }))
    const [res, snapshot] = await Promise.all([ipcClient.invoke('pi.models.get', {}), modelsPromise])
    const cfg = res?.config ?? { providers: {} }
    modelsPanelCache = {
      at: Date.now(),
      filePath: res?.path || '',
      parseError: res?.parseError || null,
      schemaError: res?.schemaError || null,
      warnings: res?.warnings?.length ? res.warnings : [],
      config: cloneConfig(cfg),
      settingsModels: snapshot?.models || [],
    }
  } catch {
    /* prewarm is best effort */
  }
}

export function ModelsSettingsPanel() {
  const { t } = useTranslation('settings')
  const [filePath, setFilePath] = useState(readPanelCache()?.filePath ?? '')
  const [baseline, setBaseline] = useState<PiModelsConfigPayload | null>(() =>
    readPanelCache() ? cloneConfig(readPanelCache()!.config) : null,
  )
  const [draft, setDraft] = useState<PiModelsConfigPayload | null>(() =>
    readPanelCache() ? cloneConfig(readPanelCache()!.config) : null,
  )
  const [parseError, setParseError] = useState<string | null>(readPanelCache()?.parseError ?? null)
  const [loadWarnings, setLoadWarnings] = useState<string[]>(readPanelCache()?.warnings ?? [])
  const [manualAddProviderId, setManualAddProviderId] = useState<string | null>(null)
  const [schemaError, setSchemaError] = useState<string | null>(readPanelCache()?.schemaError ?? null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [loading, setLoading] = useState(!readPanelCache())
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [fetching, setFetching] = useState<string | null>(null)
  const [addDialogOpen, setAddDialogOpen] = useState(false)
  const [remoteCatalog, setRemoteCatalog] = useState<Record<string, { ids: string[]; error?: string }>>({})
  const [settingsModels, setSettingsModels] = useState<ModelInfo[]>(readPanelCache()?.settingsModels ?? [])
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
  const visibilityLoaded = useModelVisibility((s) => s.loaded)
  const visibilityBaselineRef = useRef<{ disabledProviders: string[]; disabledModels: string[]; addedProviderModels: Record<string, string[]>; removedProviderModels: Record<string, string[]> } | null>(null)
  const snapshotVisibility = () => {
    const v = useModelVisibility.getState()
    return {
      disabledProviders: [...v.disabledProviders],
      disabledModels: [...v.disabledModels],
      addedProviderModels: Object.fromEntries(Object.entries(v.addedProviderModels).map(([k, list]) => [k, [...list]])),
      removedProviderModels: Object.fromEntries(Object.entries(v.removedProviderModels || {}).map(([k, list]) => [k, [...list]])),
    }
  }
  const sameVisibility = (
    a: { disabledProviders: string[]; disabledModels: string[]; addedProviderModels: Record<string, string[]>; removedProviderModels: Record<string, string[]> } | null,
    b: { disabledProviders: string[]; disabledModels: string[]; addedProviderModels: Record<string, string[]>; removedProviderModels: Record<string, string[]> },
  ) => !!a && JSON.stringify(a) === JSON.stringify(b)
  useEffect(() => {
    if (!visibilityLoaded) return
    if (!visibilityBaselineRef.current) visibilityBaselineRef.current = snapshotVisibility()
  }, [visibilityLoaded])
  useEffect(() => {
    return useModelVisibility.subscribe(() => notifySettingsDirtyChanged())
  }, [])

  const load = useCallback(async (force = false) => {
    const modelsPromise = Promise.resolve()
      .then(() => ipcClient.invoke('model.list', { scope: 'settings' }))
      .catch(() => ({ models: [] }))
    const [res, snapshot] = await Promise.all([ipcClient.invoke('pi.models.get', {}), modelsPromise])
    const models = snapshot?.models || []
    const cfg = res?.config ?? { providers: {} }
    const warnings = res?.warnings?.length ? res.warnings : []
    if (MODELS_CACHE_ENABLED) modelsPanelCache = {
      at: Date.now(),
      filePath: res?.path || '',
      parseError: res?.parseError || null,
      schemaError: res?.schemaError || null,
      warnings,
      config: cloneConfig(cfg),
      settingsModels: models,
    }
    setFilePath(res?.path || '')
    setParseError(res?.parseError || null)
    setSchemaError(res?.schemaError || null)
    setLoadWarnings(warnings)
    setSaveError(null)
    setSettingsModels((prev) => {
      const sig = (list: ModelInfo[]) => list.map((m) => `${m.provider}/${m.id}/${m.name}/${m.contextWindow}/${m.maxOutput}/${m.reasoning ? 1 : 0}/${(m.input || []).join(',')}`).join('|')
      return sig(prev) === sig(models) ? prev : models
    })
    // Background refresh keeps edits the user already started; explicit reloads and
    // post-save reloads always replace the clean state.
    if (force || draftRef.current == null || configEqual(draftRef.current, baselineRef.current)) {
      const nextCfg = cloneConfig(cfg)
      const prevBaseline = baselineRef.current
      if (!prevBaseline || !configEqual(prevBaseline, nextCfg) || force) {
        const nextDraft = cloneConfig(nextCfg)
        draftRef.current = nextDraft
        setBaseline(nextCfg)
        setDraft(nextDraft)
      }
    }
    const keys = Object.keys(cfg.providers || {}).sort((a, b) => a.localeCompare(b))
    setExpanded((prev) => {
      const next = { ...prev }
      // Cards start closed, even a lone one; the chips above jump to a provider.
      keys.forEach((k) => {
        if (next[k] === undefined) next[k] = false
      })
      return next
    })
  }, [])

  const draftRef = useRef(draft)
  draftRef.current = draft
  const baselineRef = useRef(baseline)
  baselineRef.current = baseline
  const authBaselineRef = useRef<string | null>(null)
  const authCurrentRef = useRef<string | null>(null)
  const [authRawState, setAuthRawState] = useState('')
  const [sdkApiKeyDrafts, setSdkApiKeyDrafts] = useState<Record<string, string>>({})

  const refreshAuthSnapshot = useCallback(async (): Promise<string | null> => {
    const res = await ipcClient.invoke('auth.snapshot').catch(() => null) as { raw?: string } | null
    if (!res) return null
    const raw = typeof res.raw === 'string' ? res.raw : ''
    authCurrentRef.current = raw
    setAuthRawState(raw)
    notifySettingsDirtyChanged()
    return raw
  }, [])

  /** Reload from disk; with unsaved edits, ask first instead of silently dropping them. */
  const reloadFromDisk = useCallback(() => {
    const reload = () =>
      void load(true).catch((e: unknown) => {
        toast.error((e instanceof Error ? e.message : String(e)) || t('models.loadFailedToast'))
      })
    if (configEqual(draftRef.current, baselineRef.current)) {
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
    let cancelled = false
    void ipcClient.invoke('auth.snapshot').then((res) => {
      if (cancelled) return
      const raw = typeof (res as { raw?: string } | null)?.raw === 'string' ? (res as { raw?: string }).raw! : ''
      if (authBaselineRef.current === null) authBaselineRef.current = raw
      authCurrentRef.current = raw
      setAuthRawState(raw)
      notifySettingsDirtyChanged()
    }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    void ensureUpstreamCatalogLoaded()
    void useModelVisibility.getState().load()
    // Stale-while-revalidate: when a recent cache exists the panel already painted
    // from it, so refresh silently without flipping back to the loading state.
    const warm = readPanelCache()
    const hasWarmCache = !!warm && Date.now() - warm.at < MODELS_PANEL_CACHE_TTL_MS
    if (!hasWarmCache) setLoading(true)
    void load()
      .catch((e: unknown) => {
        toast.error((e instanceof Error ? e.message : String(e)) || t('models.loadFailedToast'))
      })
      .finally(() => setLoading(false))
    const refreshModelsOnly = () => {
      void ipcClient
        .invoke('model.list', { scope: 'settings' })
        .then((snapshot) => setSettingsModels(snapshot?.models || []))
        .catch(() => {})
    }
    // The auth flow may finish before the worker finishes refreshing credentials,
    // so re-check shortly after the event as well.
    const onProviderAuthChanged = () => {
      refreshModelsOnly()
      void refreshAuthSnapshot()
      window.setTimeout(() => { refreshModelsOnly(); void refreshAuthSnapshot() }, 400)
      window.setTimeout(() => { refreshModelsOnly(); void refreshAuthSnapshot() }, 1200)
      window.setTimeout(() => { void load().catch(() => {}) }, 600)
    }
    window.addEventListener(PROVIDER_AUTH_CHANGED_EVENT, onProviderAuthChanged)
    const unsubscribe = onAppEvent((event) => {
      if (event.type === 'sdk-runtime-changed') reloadFromDiskRef.current()
    })
    return () => {
      window.removeEventListener(PROVIDER_AUTH_CHANGED_EVENT, onProviderAuthChanged)
      unsubscribe()
    }
  }, [load, refreshAuthSnapshot, t])

  const patchDraft = useCallback((fn: (c: PiModelsConfigPayload) => void) => {
    const prev = draftRef.current
    if (!prev) return
    const next = cloneConfig(prev)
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
        // Never persist an empty provider entry for a built-in SDK provider
        // (e.g. after deleting its last model/override): models.json validation rejects {}.
        if (Object.keys(current).length === 0) delete providers[providerId]
        else providers[providerId] = current
      })
    },
    [patchDraft],
  )

  const authFileKeys = useMemo(() => {
    const out: Record<string, string> = {}
    try {
      const parsed = JSON.parse(authRawState || '{}') as Record<string, { type?: string; key?: string }>
      for (const [pid, entry] of Object.entries(parsed)) {
        if (entry && typeof entry.key === 'string') out[pid] = entry.key
      }
    } catch { /* ignore malformed snapshot */ }
    return out
  }, [authRawState])

  const sdkApiKeyValues = useMemo(() => {
    const out: Record<string, string> = { ...authFileKeys }
    for (const [pid, val] of Object.entries(sdkApiKeyDrafts)) out[pid] = val
    return out
  }, [authFileKeys, sdkApiKeyDrafts])

  const isSdkApiKeyDraftDirty = () =>
    Object.entries(sdkApiKeyDrafts).some(([pid, val]) => (val ?? '') !== (authFileKeys[pid] ?? ''))

  const isAuthDirty = () =>
    authBaselineRef.current !== null &&
    authCurrentRef.current !== null &&
    canonicalAuth(authBaselineRef.current) !== canonicalAuth(authCurrentRef.current)

  useSettingsDirtySlice({
    id: 'pi-models',
    label: t('models.modelConfig'),
    isDirty: () => !configEqual(draft, baseline) || !sameVisibility(visibilityBaselineRef.current, snapshotVisibility()) || isAuthDirty() || isSdkApiKeyDraftDirty(),
    commit: async () => {
      if (draft && !configEqual(draft, baseline)) {
        try {
          await saveModelsConfigDraft(draft, {
            setConfig: (config) => ipcClient.invoke('pi.models.set', { config }),
            onWritten: invalidateAvailableModels,
            reload: () => load(true),
          })
          prefetchAvailableModels()
        } catch (error) {
          const message =
            error instanceof Error && error.message !== 'SAVE_FAILED'
              ? error.message
              : t('models.saveFailed')
          setSaveError(message)
          throw new Error(message)
        }
      }
      const currentVis = snapshotVisibility()
      if (!sameVisibility(visibilityBaselineRef.current, currentVis)) {
        await ipcClient.invoke('model.visibility.set', currentVis).catch(() => undefined)
        visibilityBaselineRef.current = currentVis
      }
      if (isSdkApiKeyDraftDirty()) {
        const currentRaw = await refreshAuthSnapshot() ?? authCurrentRef.current ?? ''
        try {
          const parsed = JSON.parse(currentRaw || '{}') as Record<string, { type?: string; key?: string }>
          for (const [pid, val] of Object.entries(sdkApiKeyDrafts)) {
            const original = authFileKeys[pid] ?? ''
            if ((val ?? '') === original) continue
            const trimmed = (val ?? '').trim()
            if (!trimmed) delete parsed[pid]
            else parsed[pid] = { ...(parsed[pid] || {}), type: 'api_key', key: trimmed }
          }
          await ipcClient.invoke('auth.restoreSnapshot', { raw: JSON.stringify(parsed, null, 2) })
          invalidateAvailableModels()
          prefetchAvailableModels()
        } catch { /* keep dirty if write failed */ }
        setSdkApiKeyDrafts({})
      }
      if (isAuthDirty() || isSdkApiKeyDraftDirty()) {
        const latest = await refreshAuthSnapshot()
        authBaselineRef.current = latest ?? authCurrentRef.current
      }
      setSdkApiKeyDrafts({})
      notifySettingsDirtyChanged()
    },
    discard: () => {
      setSdkApiKeyDrafts({})
      if (baseline) setDraft(cloneConfig(baseline))
      if (visibilityBaselineRef.current && !sameVisibility(visibilityBaselineRef.current, snapshotVisibility())) {
        useModelVisibility.getState().restoreVisibility(visibilityBaselineRef.current)
      }
      if (isAuthDirty()) {
        void ipcClient.invoke('auth.restoreSnapshot', { raw: authBaselineRef.current ?? '' }).then(async (res) => {
          if (res?.ok !== false) {
            invalidateAvailableModels()
            prefetchAvailableModels()
            await refreshAuthSnapshot()
            void load(true).catch(() => {})
          }
          notifySettingsDirtyChanged()
        }).catch(() => notifySettingsDirtyChanged())
      }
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

  // Custom providers from models.json are managed in the custom section above;
  // the SDK sections (subscriptions / API key) only list built-in vendors, plus
  // any provider that genuinely carries SDK-only catalog models.
  const isBuiltinOverrideOnly = (id: string, p: PiModelsProviderConfig | undefined): boolean => {
    if (!p || !sdkProviderIds.includes(id)) return false
    return !p.baseUrl && !p.apiKey && !p.api && !(p.models && p.models.length > 0) && !!p.modelOverrides && Object.keys(p.modelOverrides).length > 0
  }

  const isCustomProviderEntry = useCallback(
    (id: string, p: PiModelsProviderConfig | undefined): boolean => {
      if (!p) return false
      if (!sdkProviderIds.includes(id)) return true
      // A models.json entry that only carries modelOverrides is an override layer
      // for the built-in provider, not a custom provider.
      return Boolean(p.baseUrl || p.apiKey || p.api || (p.models && p.models.length > 0))
    },
    [sdkProviderIds],
  )

  const providerIds = useMemo(
    () => Object.keys(draft?.providers || {}).sort((a, b) => a.localeCompare(b)),
    [draft],
  )
  const customProviderIds = useMemo(
    () => providerIds.filter((id) => isCustomProviderEntry(id, draft?.providers?.[id])),
    [providerIds, draft, isCustomProviderEntry],
  )
  const sdkAuthOverrides = useMemo(() => {
    const out: Record<string, { supported: boolean; configured: boolean; type: 'api_key' | 'oauth'; source: string }> = {}
    try {
      const parsed = JSON.parse(authRawState || '{}') as Record<string, { type?: string; key?: string; access?: string }>
      for (const [pid, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry !== 'object') continue
        const hasCredential = typeof entry.key === 'string' || typeof entry.access === 'string'
        if (!hasCredential) continue
        out[pid] = {
          supported: true,
          configured: true,
          type: entry.type === 'oauth' ? 'oauth' : 'api_key',
          source: 'stored',
        }
      }
    } catch { /* ignore malformed snapshot */ }
    return out
  }, [authRawState])

  const sdkCatalogProviderIds = useMemo(
    () => [...new Set([...sdkProviderIds, ...Object.keys(sdkAuthOverrides)])].filter((id) => !customProviderIds.includes(id)),
    [sdkProviderIds, sdkAuthOverrides, customProviderIds],
  )

  const sdkModelsByProviderFull = useMemo(() => {
    const out: Record<string, ModelInfo[]> = { ...sdkModelsByProvider }
    for (const id of sdkCatalogProviderIds) if (!out[id]) out[id] = []
    return out
  }, [sdkModelsByProvider, sdkCatalogProviderIds])

  const handleConfirmAddProvider = (key: string, config: PiModelsProviderConfig) => {
    patchDraft((c) => {
      c.providers[key] = config
    })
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
  }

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

  const focusProvider = (targetPid: string) => {
    setExpanded((prev) => {
      const currentlyOnly = prev[targetPid] && Object.entries(prev).every(([k, v]) => k === targetPid || !v)
      if (currentlyOnly) return prev
      const next: Record<string, boolean> = {}
      for (const k of providerIds) next[k] = k === targetPid
      return next
    })
  }

  if (loading && !draft) {
    return (
      <div className="space-y-5">
        <SettingsPageHeader
          title={t('models.providerLabel')}
          description={t('models.description', { path: filePath || '~/.pi/agent/models.json' })}
        />
        <p className="text-sm text-muted-foreground">{t('models.loadingModels')}</p>
      </div>
    )
  }

  return (
    <div className="space-y-5">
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

      <ModelDefaultsSection />

      {(parseError || schemaError || saveError) && (
        <div className="rounded-md border border-amber-500/35 bg-amber-500/10 whitespace-pre-wrap px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
          {parseError && <div>{parseError}</div>}
          {schemaError && <div>{schemaError}</div>}
          {saveError && <div>{saveError}</div>}
        </div>
      )}

      {loadWarnings.length > 0 && !parseError && (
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
                  isBuiltInCollision={isBuiltInSdkProviderId(pid, sdkManagedProviderIds)}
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
          modelsByProvider={sdkModelsByProviderFull}
          authOverrides={sdkAuthOverrides}
          providerConfig={(id) => draft?.providers?.[id]}
          onUpdateProviderConfig={updateBuiltInProviderConfig}
          apiKeyValues={sdkApiKeyValues}
          onApiKeyChange={(providerId, value) => {
            setSdkApiKeyDrafts((prev) => ({ ...prev, [providerId]: value }))
            notifySettingsDirtyChanged()
          }}
        />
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

import { useState } from 'react'
import { AnimatedCollapse } from '@renderer/components/ui/animated-collapse'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Eye, EyeOff, Trash2 } from '@renderer/components/icons'
import { showAuth } from '@renderer/features/cli/cli-actions'
import { ipcClient } from '@renderer/lib/ipc-client'
import { toast } from 'sonner'
import { cn } from '@renderer/lib/utils'
import type { ModelInfo, PiModelsProviderConfig } from '@shared/ipc-contract'
import { btnCompact, btnDanger, inputCls } from './settings-controls'
import { ConfirmDialog } from './confirm-dialog'
import { ProviderUsageSummary } from './provider-usage-summary'
import { ProviderIcon } from './provider-icon'
import { ModelVisibilitySwitch } from './model-visibility-switch'
import { ModelEntryEditor, type LocalModelEntry } from './model-entry-editor'
import { ModelAutocompleteBar } from './model-autocomplete-bar'
import { ManualModelAddDialog } from './manual-model-add-dialog'
import {
  computeSpecFillPatch,
  resolveUpstreamModelSpec,
  type UpstreamCatalogSnapshot,
} from '@shared/models-dev-catalog'
import {
  ensureUpstreamCatalogLoaded,
  useUpstreamModelCatalogStore,
} from '@renderer/features/settings/upstream-model-catalog'
import { defaultModelEntry } from './models-settings-shared'
import { modelKey, useModelVisibility } from '@renderer/lib/model-visibility'

export interface SdkModelRename {
  providerId: string
  originId: string
  id: string
  wasDef: boolean
}

interface ModelsSdkProviderSectionProps {
  renames: SdkModelRename[]
  onRenamesChange: (renames: SdkModelRename[]) => void
  providerIds: string[]
  /** Providers already rendered as user-managed cards; never duplicate them here. */
  excludedProviderIds?: readonly string[]
  modelsByProvider: Record<string, ModelInfo[]>
  providerConfig?: (providerId: string) => PiModelsProviderConfig | undefined
  baselineProviderConfig?: (providerId: string) => PiModelsProviderConfig | undefined
  onUpdateProviderConfig?: (providerId: string, updater: (config: PiModelsProviderConfig) => void) => void
  onDeleteProvider?: (providerId: string) => void | Promise<void>
  apiKeyValues?: Record<string, string>
  onApiKeyChange?: (providerId: string, value: string) => void
  authOverrides?: Record<string, { supported: boolean; configured: boolean; type: 'api_key' | 'oauth'; source?: string }>
}

const fieldCls = 'settings-field h-[30px] py-0 text-[12.5px]'

const OVERRIDE_FIELDS = new Set([
  'name', 'reasoning', 'thinkingLevelMap', 'input', 'inputLimits', 'cost', 'promptCache',
  'contextWindow', 'maxTokens', 'samplingParams', 'samplingParamsByThinkingLevel', 'headers', 'compat',
])

function cleanOverridePatch(patch: Partial<LocalModelEntry>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (!OVERRIDE_FIELDS.has(k)) continue
    out[k] = v
  }
  return out
}

function sdkCatalogBaseEntry(id: string, sdkModel: ModelInfo | undefined): LocalModelEntry {
  const entry: LocalModelEntry = { id }
  if (!sdkModel) return entry
  if (sdkModel.name) entry.name = sdkModel.name
  if (sdkModel.api) entry.api = sdkModel.api
  if (sdkModel.baseUrl) entry.baseUrl = sdkModel.baseUrl
  if (sdkModel.contextWindow) entry.contextWindow = sdkModel.contextWindow
  if (sdkModel.maxOutput) entry.maxTokens = sdkModel.maxOutput
  if (sdkModel.reasoning !== undefined) entry.reasoning = sdkModel.reasoning
  if (sdkModel.input?.length) entry.input = sdkModel.input as LocalModelEntry['input']
  if (sdkModel.cost) entry.cost = sdkModel.cost
  if (sdkModel.thinkingLevelMap) entry.thinkingLevelMap = sdkModel.thinkingLevelMap
  return entry
}

const ADDED_SPEC_FIELDS = ['api', 'baseUrl', 'contextWindow', 'maxTokens', 'input', 'cost', 'thinkingLevelMap'] as const

type AddedModelOptions = {
  catalog: UpstreamCatalogSnapshot | null
  providerId: string
  sdkModel?: ModelInfo
  baseUrl?: string
  api?: string
}

function buildAddedLocalModel(id: string, opts: AddedModelOptions): LocalModelEntry {
  const { catalog, providerId, sdkModel, baseUrl, api } = opts
  const catalogEntry = sdkCatalogBaseEntry(id, sdkModel)
  const spec = resolveUpstreamModelSpec(catalog, id, { providerId, baseUrl })
  const merged: LocalModelEntry = spec
    ? { ...catalogEntry, ...computeSpecFillPatch(catalogEntry, spec, { overwriteExisting: false }) }
    : { ...defaultModelEntry(id, { catalog, providerId, baseUrl }), ...catalogEntry }
  if (api) merged.api = api
  if (baseUrl) merged.baseUrl = baseUrl
  merged.id = id
  return merged
}

/** Fill missing SDK/upstream specs on an existing local entry without overwriting user values. */
function fillExistingModelSpecs(existing: LocalModelEntry, id: string, opts: AddedModelOptions): LocalModelEntry {
  const { catalog, providerId, sdkModel, baseUrl, api } = opts
  const next: LocalModelEntry = { ...existing }
  const spec = resolveUpstreamModelSpec(catalog, id, { providerId, baseUrl })
  if (spec) Object.assign(next, computeSpecFillPatch(next, spec, { overwriteExisting: false }))
  const sdkBase = sdkCatalogBaseEntry(id, sdkModel)
  const target = next as Record<string, unknown>
  const source = sdkBase as Record<string, unknown>
  if ((!next.name || next.name === next.id) && sdkBase.name && sdkBase.name !== next.id) {
    next.name = sdkBase.name
  }
  for (const key of ADDED_SPEC_FIELDS) {
    if (target[key] == null && source[key] != null) target[key] = source[key]
  }
  if (next.reasoning === undefined && sdkBase.reasoning !== undefined) next.reasoning = sdkBase.reasoning
  if (target.api == null && api) target.api = api
  if (target.baseUrl == null && baseUrl) target.baseUrl = baseUrl
  return next
}

/** Built-in providers that have been added (configured OAuth or API key), shown as a flat list. */
export function ModelsSdkProviderSection({
  providerIds,
  excludedProviderIds,
  renames,
  onRenamesChange,
  modelsByProvider,
  providerConfig,
  baselineProviderConfig,
  onUpdateProviderConfig,
  onDeleteProvider,
  apiKeyValues,
  onApiKeyChange,
  authOverrides,
}: ModelsSdkProviderSectionProps) {
  const [apiKeyVisible, setApiKeyVisible] = useState<Record<string, boolean>>({})
  const { t } = useTranslation('settings')
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>({})
  const [openProviders, setOpenProviders] = useState<Record<string, boolean>>({})
  const [fetchingRemote, setFetchingRemote] = useState<string | null>(null)
  const [remoteCatalog, setRemoteCatalog] = useState<Record<string, { ids: string[]; error?: string; baseUrl?: string; api?: string }>>({})
  const [manualAddProviderId, setManualAddProviderId] = useState<string | null>(null)
  const catalogSnapshot = useUpstreamModelCatalogStore((st) => st.snapshot)
  const catalogLoading = useUpstreamModelCatalogStore((st) => st.loading)

  const visibility = useModelVisibility()
  const disabledProviders = visibility.disabledProviders
  const disabledModels = visibility.disabledModels
  const removedProviderModels = visibility.removedProviderModels || {}

  const hasLocalProviderConfig = (id: string): boolean => {
    const cfg = providerConfig?.(id)
    if (!cfg) return false
    return Boolean(
      cfg.baseUrl || cfg.apiKey || cfg.api || (Array.isArray(cfg.models) && cfg.models.length > 0),
    )
  }
  const authOf = (id: string) => authOverrides?.[id] ?? modelsByProvider[id]?.find((model) => model.auth)?.auth
  const authForDisplay = (id: string) => {
    const auth = authOf(id)
    if (auth) return auth
    if (!hasLocalProviderConfig(id)) return undefined
    const cfg = providerConfig?.(id)
    return {
      supported: true,
      configured: Boolean(cfg?.apiKey && cfg.apiKey.trim()),
      type: 'api_key' as const,
    }
  }
  const excluded = new Set(excludedProviderIds ?? [])
  const visibleProviderIds = providerIds
    .filter((id) => {
      if (excluded.has(id)) return false
      const auth = authOf(id)
      if (auth?.supported === false) return false
      if (auth?.configured) return true
      return hasLocalProviderConfig(id)
    })
    .sort((a, b) => (modelsByProvider[a]?.[0]?.name || a).localeCompare(modelsByProvider[b]?.[0]?.name || b))

  const ensureModelsAdded = (providerId: string, ids: string[]) => {
    const unique = [...new Set(ids.filter(Boolean))]
    if (!unique.length) return
    const providerModels = modelsByProvider[providerId] || []
    const providerCfg = providerConfig?.(providerId)
    const remoteInfo = remoteCatalog[providerId]
    const snap = useUpstreamModelCatalogStore.getState().snapshot
    visibility.ensureModelsAdded(providerId, unique)
    const byId = new Map(providerModels.map((model) => [model.id, model]))
    const prepared = unique.map((id) => {
      const sdkModel = byId.get(id)
      const buildOpts: AddedModelOptions = {
        catalog: snap,
        providerId,
        sdkModel,
        baseUrl: sdkModel?.baseUrl || remoteInfo?.baseUrl || providerCfg?.baseUrl,
        api: sdkModel?.api || remoteInfo?.api || providerCfg?.api,
      }
      return { id, buildOpts, built: buildAddedLocalModel(id, buildOpts) }
    })
    // One draft update for the whole batch: per-model patchDraft clones freeze the UI when a
    // fetched provider returns hundreds or thousands of models and the user clicks Add All.
    onUpdateProviderConfig?.(providerId, (cfg) => {
      const models = [...((cfg.models || []) as LocalModelEntry[])]
      let mutated = false
      for (const { id, buildOpts, built } of prepared) {
        if (!cfg.baseUrl && buildOpts.baseUrl) {
          cfg.baseUrl = buildOpts.baseUrl
          mutated = true
        }
        if (!cfg.api && buildOpts.api) {
          cfg.api = buildOpts.api
          mutated = true
        }
        const existingIndex = models.findIndex((m) => m.id === id)
        if (existingIndex === -1) {
          models.push(built)
          mutated = true
          continue
        }
        const existing = models[existingIndex]
        const filled = fillExistingModelSpecs(existing, id, buildOpts)
        if (JSON.stringify(filled) !== JSON.stringify(existing)) {
          models[existingIndex] = filled
          mutated = true
        }
      }
      if (mutated) cfg.models = models
    })
  }
  const ensureModelAdded = (providerId: string, id: string) => ensureModelsAdded(providerId, [id])
  if (visibleProviderIds.length === 0) return null


  return (
    <>
      <div className="space-y-2" data-testid="added-sdk-provider-list">
        {visibleProviderIds.map((providerId) => {
          const models = modelsByProvider[providerId] || []
          const auth = authForDisplay(providerId)
          const isOAuth = auth?.type === 'oauth'
          const providerEnabled = !disabledProviders.includes(providerId)
          const config = providerConfig?.(providerId)
          const overrides = (config?.modelOverrides || {}) as Record<string, Record<string, unknown>>
          const addedDefs = (config?.models || []) as LocalModelEntry[]
          const catalogIds = new Set(models.map((m) => m.id))
          const catalogById = new Map(models.map((m) => [m.id, m]))
          const localModels = new Map(addedDefs.map((def) => [def.id, def]))
          const providerRenames = renames.filter((r) => r.providerId === providerId && localModels.has(r.id))
          const byId = new Map(providerRenames.map((r) => [r.id, r]))
          const originIdOf = (id: string) => byId.get(id)?.originId ?? id
          const defsByOrigin = new Map<string, LocalModelEntry>()
          for (const def of addedDefs) defsByOrigin.set(originIdOf(def.id), def)
          const removedSet = new Set(removedProviderModels[providerId] || [])
          const remoteInfo = remoteCatalog[providerId]
          const providerBaseUrl = remoteInfo?.baseUrl || config?.baseUrl
          const mergedModel = (sdkModel: ModelInfo | undefined, def: LocalModelEntry | undefined, id: string): ModelInfo => ({
            id,
            name: def?.name ?? sdkModel?.name ?? id,
            provider: providerId,
            providerName: sdkModel?.providerName,
            api: def?.api ?? config?.api ?? sdkModel?.api,
            baseUrl: def?.baseUrl ?? config?.baseUrl ?? sdkModel?.baseUrl,
            contextWindow: def?.contextWindow ?? sdkModel?.contextWindow ?? 0,
            maxOutput: def?.maxTokens ?? sdkModel?.maxOutput ?? 0,
            reasoning: def?.reasoning ?? sdkModel?.reasoning,
            input: (def?.input ?? sdkModel?.input) as ModelInfo['input'],
            cost: def?.cost ?? sdkModel?.cost,
            thinkingLevelMap: def?.thinkingLevelMap ?? sdkModel?.thinkingLevelMap,
            available: true,
          })
          // Adding a provider starts with no models. The SDK catalog only supplies specs and
          // autocomplete suggestions; models enter this card after the user clicks Fetch models
          // and explicitly adds them (or adds them through the manual/batch dialog).
          const activeModels: ModelInfo[] = []
          for (const def of addedDefs) {
            const origin = originIdOf(def.id)
            if (removedSet.has(origin) || removedSet.has(def.id)) continue
            const sdkModel = catalogById.get(origin) ?? catalogById.get(def.id)
            activeModels.push(mergedModel(sdkModel, def, def.id))
          }
          const localIds = new Set(activeModels.map((m) => m.id))
          const removeModel = (id: string) => {
            // Delete removes the model from this provider's list (catalog models are
            // tracked as removed locally and can be re-added via search/fetch).
            onUpdateProviderConfig?.(providerId, (cfg) => {
              if (cfg.models) {
                const next = (cfg.models || []).filter((m) => m.id !== id)
                if (next.length) cfg.models = next
                else delete cfg.models
              }
              if (cfg.modelOverrides) {
                const ov = { ...(cfg.modelOverrides as Record<string, unknown>) }
                if (id in ov) {
                  delete ov[id]
                  if (Object.keys(ov).length) cfg.modelOverrides = ov as never
                  else delete cfg.modelOverrides
                }
              }
            })
            const rename = byId.get(id)
            if (rename) onRenamesChange(renames.filter((r) => r !== rename))
            // Model removal is persisted from models.json; no visibility tombstone is needed now
            // that SDK provider cards expose only explicitly added models.
          }
          const renameModel = (oldId: string, nextId: string): boolean => {
            if (!nextId || /\s/.test(nextId)) return false
            if (nextId === oldId) return true
            const current = byId.get(oldId)
            const originId = current?.originId ?? oldId
            const wasDef = current?.wasDef ?? localModels.has(oldId)
            const isRevert = nextId === originId
            if ((!isRevert && catalogIds.has(nextId)) || localModels.has(nextId) || (!isRevert && Object.hasOwn(overrides, nextId))) return false

            let newDef: LocalModelEntry | undefined
            if (!localModels.has(oldId)) {
              const catalogModel = models.find((m) => m.id === oldId)
              if (!catalogModel) return false
              const baseUrl = catalogModel.baseUrl || remoteInfo?.baseUrl || config?.baseUrl
              const api = catalogModel.api || remoteInfo?.api || config?.api
              if (!baseUrl) {
                toast.error(t('models.renameModelNeedBaseUrl'))
                return false
              }
              const override = overrides[oldId] || {}
              newDef = {
                ...override,
                id: nextId,
                name: (override.name as string | undefined) || catalogModel.name,
                api: api || catalogModel.api,
                baseUrl,
                reasoning: (override.reasoning as boolean | undefined) ?? catalogModel.reasoning,
                input: (override.input as LocalModelEntry['input'] | undefined) ?? (catalogModel.input as LocalModelEntry['input'] | undefined),
                contextWindow: (override.contextWindow as number | undefined) ?? (catalogModel.contextWindow || undefined),
                maxTokens: (override.maxTokens as number | undefined) ?? (catalogModel.maxOutput || undefined),
              } as LocalModelEntry
            }
            onUpdateProviderConfig?.(providerId, (cfg) => {
              if (newDef) {
                cfg.models = [...(cfg.models || []), newDef]
              } else if (isRevert && !wasDef) {
                cfg.models = cfg.models?.filter((m) => m.id !== oldId)
                if (!cfg.models?.length) delete cfg.models
              } else {
                cfg.models = cfg.models?.map((m) => m.id === oldId ? { ...m, id: nextId } : m)
              }
              if (cfg.modelOverrides && Object.hasOwn(cfg.modelOverrides, oldId)) {
                // Preserve key order: the draft comparison uses JSON.stringify.
                cfg.modelOverrides = Object.fromEntries(Object.entries(cfg.modelOverrides).map(
                  ([id, value]) => [id === oldId ? nextId : id, value],
                ))
              }
            })
            const next = renames.filter((r) => r !== current)
            if (!isRevert) next.push({ providerId, originId, id: nextId, wasDef })
            onRenamesChange(next)
            return true
          }
          const fetchRemote = () => {
            // Explicit Fetch models click: warm the optional upstream spec catalog off the add path.
            void ensureUpstreamCatalogLoaded()
            setFetchingRemote(providerId)
            setRemoteCatalog((prev) => ({ ...prev, [providerId]: { ...(prev[providerId] || { ids: [] }) } }))
            void ipcClient
              .invoke('pi.models.fetchForProvider', { providerId })
              .then((res) => {
                if (!res?.ok) {
                  setRemoteCatalog((prev) => ({ ...prev, [providerId]: { ids: [], error: res?.error || t('models.fetchFailed') } }))
                  toast.error(res?.error || t('models.fetchFailed'))
                  return
                }
                setRemoteCatalog((prev) => ({ ...prev, [providerId]: { ids: res.ids || [], baseUrl: res.baseUrl, api: res.api } }))
                toast.success(t('models.loadedModels', { count: (res.ids || []).length }))
              })
              .catch((e: unknown) => {
                setRemoteCatalog((prev) => ({ ...prev, [providerId]: { ids: [], error: e instanceof Error ? e.message : String(e) } }))
                toast.error(t('models.fetchFailed'))
              })
              .finally(() => setFetchingRemote(null))
          }
          const addAllRemote = () => {
            const ids = remoteCatalog[providerId]?.ids || []
            const missing = ids.filter((id) => !localIds.has(id))
            if (missing.length === 0) {
              toast.message(t('models.noNewModels'))
              return
            }
            ensureModelsAdded(providerId, missing)
            toast.success(t('models.addedModels', { count: missing.length }))
          }
          return (
            <div
              key={providerId}
              className={cn('settings-provider-card settings-card', !providerEnabled && 'opacity-70')}
              data-sdk-provider={providerId}
              data-open={openProviders[providerId] ? 'true' : 'false'}
            >
              <div
                role="button"
                tabIndex={0}
                aria-expanded={!!openProviders[providerId]}
                className="settings-provider-header interactive-row flex w-full items-center gap-3 px-3 py-2.5 text-left"
                onClick={() => setOpenProviders((prev) => ({ ...prev, [providerId]: !prev[providerId] }))}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' && e.key !== ' ') return
                  e.preventDefault()
                  setOpenProviders((prev) => ({ ...prev, [providerId]: !prev[providerId] }))
                }}
              >
                <ChevronRight className="settings-chevron h-3 w-3 shrink-0 text-muted-foreground" strokeWidth={2} data-open={openProviders[providerId] ? 'true' : 'false'} />
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted/40">
                  <ProviderIcon id={providerId} size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate font-mono text-[13.5px] font-medium text-foreground">{providerId}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[11.5px] text-foreground-secondary">
                    {[isOAuth ? t('models.authTypeOAuth') : t('models.authTypeApiKey'), auth?.source || null].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <span className="shrink-0 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] tabular-nums text-foreground-secondary">
                  {t('models.modelCount', { count: activeModels.length })}
                </span>
                <ModelVisibilitySwitch
                  checked={providerEnabled}
                  onChange={(next) => visibility.setProviderEnabled(providerId, next)}
                  label={t('models.toggleProviderLabel', { name: providerId })}
                  testId={`provider-enabled-${providerId}`}
                />
              </div>
              <AnimatedCollapse open={!!openProviders[providerId]} className="settings-flush">
              <div className="settings-expand-content space-y-3.5 border-t border-border/40 px-4 py-3.5">
                <div className="space-y-2.5 border-b border-[var(--settings-divider)] pb-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-[12px] font-medium text-foreground">
                      {t('models.localCount', { count: activeModels.length })}
                    </h4>
                    <div className="flex items-center gap-2">
                      {auth?.supported !== false && isOAuth ? (
                        <button
                          type="button"
                          data-testid={`oauth-provider-auth-btn-${providerId}`}
                          className={cn(btnCompact, 'shrink-0')}
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            showAuth('login', providerId, 'oauth')
                          }}
                        >
                          {t('models.sdkReloginOAuth')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        data-testid={`provider-delete-btn-${providerId}`}
                        className={cn(btnDanger, 'h-[26px] shrink-0 px-2 text-[11.5px] inline-flex items-center gap-1')}
                        title={t('models.deleteProvider')}
                        aria-label={t('models.deleteProvider')}
                        onClick={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          setDeleteTarget(providerId)
                        }}
                      >
                        <Trash2 className="h-3 w-3" strokeWidth={2} />
                        {t('models.deleteBtn')}
                      </button>
                    </div>
                  </div>
                </div>
                {!isOAuth ? (
                  <div className="space-y-1.5">
                    <label className="mb-1 block text-[11.5px] text-foreground-secondary">{t('models.labelApiKey')}</label>
                    <div className="relative">
                      <input
                        data-testid={`api-key-input-${providerId}`}
                        className={cn(inputCls, fieldCls, 'pr-8 font-mono text-[12px]')}
                        type={apiKeyVisible[providerId] ? 'text' : 'password'}
                        value={apiKeyValues?.[providerId] ?? ''}
                        placeholder="sk-... / $API_KEY"
                        onChange={(e) => onApiKeyChange?.(providerId, e.target.value)}
                      />
                      <button
                        type="button"
                        className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                        onClick={() => setApiKeyVisible((prev) => ({ ...prev, [providerId]: !prev[providerId] }))}
                        aria-label={apiKeyVisible[providerId] ? t('models.hideKeyLabel') : t('models.showKeyLabel')}
                      >
                        {apiKeyVisible[providerId] ? <EyeOff className="h-3 w-3" strokeWidth={2} /> : <Eye className="h-3 w-3" strokeWidth={2} />}
                      </button>
                    </div>
                  </div>
                ) : null}
                <ModelAutocompleteBar
                  providerId={providerId}
                  baseUrl={remoteInfo?.baseUrl}
                  catalog={catalogSnapshot}
                  catalogLoading={catalogLoading}
                  remoteIds={remoteInfo?.ids || []}
                  remoteError={remoteInfo?.error}
                  fetchingRemote={fetchingRemote === providerId}
                  sdkModels={models}
                  localIds={localIds}
                  onAddModel={(id) => ensureModelAdded(providerId, id)}
                  onAddAllRemote={addAllRemote}
                  onFetchRemote={fetchRemote}
                  onOpenBatchAdd={() => setManualAddProviderId(providerId)}
                />
                <ProviderUsageSummary providerId={providerId} enabled />
                {activeModels.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-[var(--border-base)] px-3 py-4 text-center text-[12px] text-foreground-secondary">
                    {t('models.autocompleteEmptyHint')}
                  </p>
                ) : null}
                <div className="space-y-1.5">
                  {activeModels.map((model) => {
                    const rowKey = modelKey(providerId, byId.get(model.id)?.originId ?? model.id)
                    const rowExpanded = expandedModels[rowKey] === true
                    const override = overrides[model.id] || {}
                    const matchedSpec =
                      resolveUpstreamModelSpec(catalogSnapshot, model.id, { providerId, baseUrl: providerBaseUrl }) ??
                      resolveUpstreamModelSpec(catalogSnapshot, originIdOf(model.id), { providerId, baseUrl: providerBaseUrl })
                    const baseEntry = {
                      ...model,
                      ...override,
                      id: model.id,
                      ...(override.api as string | undefined ?? model.api ? { api: (override.api as string | undefined) ?? model.api } : {}),
                      ...(override.baseUrl as string | undefined ?? model.baseUrl ? { baseUrl: (override.baseUrl as string | undefined) ?? model.baseUrl } : {}),
                      name: (override.name as string | undefined) ?? model.name ?? model.id,
                      reasoning: (override.reasoning as boolean | undefined) ?? model.reasoning,
                      input: (override.input as LocalModelEntry['input'] | undefined) ?? (model.input as LocalModelEntry['input'] | undefined),
                      contextWindow: (override.contextWindow as number | undefined) ?? (model.contextWindow || undefined),
                      maxTokens: (override.maxTokens as number | undefined) ?? (model.maxOutput || undefined),
                    } as LocalModelEntry
                    const specPatch = matchedSpec ? computeSpecFillPatch(baseEntry, matchedSpec, { overwriteExisting: false }) : {}
                    const matchedInput = (specPatch.input as LocalModelEntry['input'] | undefined) ?? baseEntry.input
                    const entry = {
                      ...baseEntry,
                      ...specPatch,
                      reasoning: baseEntry.reasoning ?? (specPatch.reasoning as boolean | undefined) ?? false,
                      input: matchedInput ?? ['text'],
                    } as LocalModelEntry
                    const originId = originIdOf(model.id)
                    const modelEnabled = !disabledModels.includes(modelKey(providerId, originId))
                    const effective = providerEnabled && modelEnabled
                    return (
                      <div key={rowKey} className={rowExpanded ? undefined : 'settings-virtual-row settings-virtual-row-sm'}>
                        <ModelEntryEditor
                          model={entry}
                          expanded={rowExpanded}
                          onToggleExpand={() => setExpandedModels((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }))}
                          onChange={(patch) => {
                            onUpdateProviderConfig?.(providerId, (cfg) => {
                              const map = { ...(cfg.modelOverrides || {}) } as Record<string, Record<string, unknown>>
                              const next = { ...(map[model.id] || {}) }
                              // Typing an inherited limit back should undo, not create, an override.
                              const original = baselineProviderConfig?.(providerId)?.modelOverrides?.[originId]
                              for (const [k, v] of Object.entries(cleanOverridePatch(patch))) {
                                const inherited = k === 'contextWindow' ? model.contextWindow : k === 'maxTokens' ? model.maxOutput : undefined
                                if (v === undefined || (v === inherited && (!original || !Object.hasOwn(original, k)))) delete next[k]
                                else next[k] = v
                              }
                              if (Object.keys(next).length === 0) delete map[model.id]
                              else map[model.id] = next
                              if (Object.keys(map).length === 0) delete cfg.modelOverrides
                              else cfg.modelOverrides = map as never
                            })
                          }}
                          matchedSpec={matchedSpec}
                          onApplySpec={
                            matchedSpec
                              ? () => {
                                  onUpdateProviderConfig?.(providerId, (cfg) => {
                                    const map = { ...(cfg.modelOverrides || {}) } as Record<string, Record<string, unknown>>
                                    const next = { ...(map[model.id] || {}) }
                                    const patch = computeSpecFillPatch(entry, matchedSpec, { overwriteExisting: true })
                                    for (const [k, v] of Object.entries(cleanOverridePatch(patch))) {
                                      if (v === undefined) delete next[k]
                                      else next[k] = v
                                    }
                                    if (Object.keys(next).length === 0) delete map[model.id]
                                    else map[model.id] = next
                                    if (Object.keys(map).length === 0) delete cfg.modelOverrides
                                    else cfg.modelOverrides = map as never
                                  })
                                }
                              : undefined
                          }
                          onRemove={() => removeModel(model.id)}
                          onRename={(nextId) => renameModel(model.id, nextId)}
                          enabled={effective}
                          enabledDisabled={!providerEnabled}
                          onToggleEnabled={(next) => visibility.setModelEnabled(providerId, originId, next)}
                        />
                      </div>
                    )
                  })}
                </div>
              </div>
              </AnimatedCollapse>
            </div>
          )
        })}
      </div>
      <ManualModelAddDialog
        open={!!manualAddProviderId}
        providerLabel={manualAddProviderId || ''}
        existingIds={new Set(manualAddProviderId ? [
          ...(((providerConfig?.(manualAddProviderId)?.models || []) as LocalModelEntry[]).map((m) => m.id)),
        ] : [])}
        onConfirm={(ids) => {
          const pid = manualAddProviderId
          setManualAddProviderId(null)
          if (!pid) return
          ensureModelsAdded(pid, ids)
        }}
        onCancel={() => setManualAddProviderId(null)}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        title={t('models.deleteProvider')}
        message={t('models.deleteProviderConfirm', { name: deleteTarget || '', id: deleteTarget || '' })}
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget
          setDeleteTarget(null)
          if (!target) return
          // Panel persists the config removal and auth logout together; keeping both immediate
          // avoids a half-deleted state if the user discards unrelated draft edits afterwards.
          void Promise.resolve(onDeleteProvider?.(target))
        }}
      />
    </>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Eye, EyeOff, Trash2 } from '@renderer/components/icons'
import { notifyProviderAuthChanged, showAuth } from '@renderer/features/cli/cli-actions'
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
  type UpstreamCatalogModel,
} from '@shared/models-dev-catalog'
import {
  ensureUpstreamCatalogLoaded,
  useUpstreamModelCatalogStore,
} from '@renderer/features/settings/upstream-model-catalog'
import { defaultModelEntry } from './models-settings-shared'
import { modelKey, useModelVisibility } from '@renderer/lib/model-visibility'

interface ModelsSdkProviderSectionProps {
  providerIds: string[]
  modelsByProvider: Record<string, ModelInfo[]>
  providerConfig?: (providerId: string) => PiModelsProviderConfig | undefined
  onUpdateProviderConfig?: (providerId: string, updater: (config: PiModelsProviderConfig) => void) => void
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

/** Built-in providers that have been added (configured OAuth or API key), shown as a flat list. */
export function ModelsSdkProviderSection({
  providerIds,
  modelsByProvider,
  providerConfig,
  onUpdateProviderConfig,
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

  useEffect(() => {
    void ensureUpstreamCatalogLoaded()
  }, [])

  const visibility = useModelVisibility()
  const disabledProviders = visibility.disabledProviders
  const disabledModels = visibility.disabledModels
  const removedProviderModels = visibility.removedProviderModels || {}
  const addedProviderModels = visibility.addedProviderModels
  const renameStateRef = useRef<Record<string, Record<string, { originId: string; wasDef: boolean }>>>({})
  const rowOrderRef = useRef<Record<string, Record<string, number>>>({})

  const authOf = (id: string) => authOverrides?.[id] ?? modelsByProvider[id]?.find((model) => model.auth)?.auth
  const configuredIds = useMemo(
    () => providerIds
      .filter((id) => {
        const auth = authOf(id)
        return !!auth?.supported && !!auth?.configured
      })
      .sort((a, b) => (modelsByProvider[a]?.[0]?.name || a).localeCompare(modelsByProvider[b]?.[0]?.name || b)),
    [providerIds, modelsByProvider, authOverrides],
  )


  if (configuredIds.length === 0) return null


  return (
    <>
      <div className="space-y-2" data-testid="added-sdk-provider-list">
        {configuredIds.map((providerId) => {
          const models = modelsByProvider[providerId] || []
          const auth = authOf(providerId)
          const isOAuth = auth?.type === 'oauth'
          const providerEnabled = !disabledProviders.includes(providerId)
          const config = providerConfig?.(providerId)
          const overrides = (config?.modelOverrides || {}) as Record<string, Record<string, unknown>>
          const addedDefs = (config?.models || []) as LocalModelEntry[]
          const catalogIds = new Set(models.map((m) => m.id))
          const combined = [
            ...models.map((m) => ({ ...m, provider: providerId, _fromCatalog: true }) as ModelInfo & { _fromCatalog?: boolean }),
            ...addedDefs
              .filter((def) => !catalogIds.has(def.id))
              .map((def) => ({
                ...def,
                provider: providerId,
                contextWindow: def.contextWindow ?? 0,
                maxOutput: def.maxTokens ?? 0,
                available: true,
                _fromCatalog: false,
              }) as unknown as ModelInfo & { _fromCatalog?: boolean }),
          ]
          const providerOrder = (rowOrderRef.current[providerId] ||= {})
          combined.forEach((m, i) => {
            if (providerOrder[m.id] === undefined) providerOrder[m.id] = i
          })
          const removedSet = new Set(removedProviderModels[providerId] || [])
          const activeModels = combined
            .filter((m) => !removedSet.has(m.id))
            .slice()
            .sort((a, b) => (providerOrder[a.id] ?? 9999) - (providerOrder[b.id] ?? 9999))
          const localIds = new Set(activeModels.map((m) => m.id))
          const remoteInfo = remoteCatalog[providerId]
          const snap = useUpstreamModelCatalogStore.getState().snapshot
          const ensureModelAdded = (id: string) => {
            visibility.restoreRemovedModel(providerId, id)
            const existingCatalog = models.some((m) => m.id === id)
            const existingDef = addedDefs.some((m) => m.id === id)
            if (existingCatalog || existingDef) {
              visibility.setModelEnabled(providerId, id, true)
              return
            }
            const built = defaultModelEntry(id, { catalog: snap, providerId, baseUrl: remoteInfo?.baseUrl })
            onUpdateProviderConfig?.(providerId, (cfg) => {
              if (!cfg.baseUrl && remoteInfo?.baseUrl) cfg.baseUrl = remoteInfo.baseUrl
              if (!cfg.api && remoteInfo?.api) cfg.api = remoteInfo.api
              cfg.models = [...(cfg.models || []), built]
            })
            visibility.setModelEnabled(providerId, id, true)
          }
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
            visibility.deleteModel(providerId, id)
          }
          const renameModel = (oldId: string, nextId: string): boolean => {
            if (!nextId || /\s/.test(nextId)) return false
            if (nextId === oldId) return true
            const modelsByProv = modelsByProvider[providerId] || []
            const prevDefs = (config?.models || []) as LocalModelEntry[]
            const originMap = (renameStateRef.current[providerId] ||= {})
            const orderMap = (rowOrderRef.current[providerId] ||= {})
            const currentMeta = originMap[oldId]
            const oldDef = prevDefs.find((m) => m.id === oldId)
            const oldCatalog = modelsByProv.find((m) => m.id === oldId)
            const originId = currentMeta?.originId || oldId
            const wasDef = currentMeta?.wasDef ?? Boolean(oldDef)

            // Duplicate check against all other catalog / local definitions (allow reverting to origin).
            const collides = (id: string) =>
              (id === oldId ? false : (
                modelsByProv.some((m) => m.id === id) && id !== originId ||
                prevDefs.some((m) => m.id === id && m.id !== oldId && m.id !== originId)
              ))
            if (collides(nextId)) return false

            const moveDefId = (fromId: string, toId: string, cfg: PiModelsProviderConfig) => {
              if (!fromId || fromId === toId) return
              if (cfg.models) {
                cfg.models = cfg.models.map((m) => (m.id === fromId ? { ...m, id: toId } : m))
              }
              const ov = { ...(cfg.modelOverrides || {}) } as Record<string, unknown>
              if (ov[fromId] !== undefined) {
                ov[toId] = ov[fromId]
                delete ov[fromId]
                cfg.modelOverrides = ov as never
              }
            }

            const isRevert = nextId === originId
            if (isRevert && !wasDef) {
              // Original was a catalog model: remove the temporary renamed definition and restore added list.
              onUpdateProviderConfig?.(providerId, (cfg) => {
                if (cfg.models) {
                  const next = (cfg.models as LocalModelEntry[]).filter((m) => m.id !== oldId)
                  if (next.length) cfg.models = next
                  else delete cfg.models
                }
                const ov = { ...(cfg.modelOverrides || {}) } as Record<string, unknown>
                if (ov[oldId] !== undefined) {
                  ov[originId] = ov[oldId]
                  delete ov[oldId]
                  cfg.modelOverrides = ov as never
                }
              })
              delete originMap[oldId]
              delete orderMap[oldId]
              return true
            }

            if (oldDef || wasDef) {
              // Local definition: rename it in place.
              onUpdateProviderConfig?.(providerId, (cfg) => moveDefId(oldId, nextId, cfg))
            } else {
              const catalogModel = oldCatalog || activeModels.find((m) => m.id === oldId)
              if (!catalogModel) return false
              const baseUrl = catalogModel.baseUrl || remoteInfo?.baseUrl || config?.baseUrl
              const api = catalogModel.api || remoteInfo?.api || config?.api
              if (!baseUrl) {
                toast.error(t('models.renameModelNeedBaseUrl'))
                return false
              }
              const override = overrides[oldId] || {}
              const newDef = {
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
              onUpdateProviderConfig?.(providerId, (cfg) => {
                cfg.models = [...(cfg.models || []), newDef]
                const ov = { ...(cfg.modelOverrides || {}) } as Record<string, unknown>
                if (ov[oldId] !== undefined) { ov[nextId] = ov[oldId]; delete ov[oldId]; cfg.modelOverrides = ov as never }
              })
            }
            // Preserve the row's display position so typing doesn't move/unmount the input.
            if (orderMap[oldId] !== undefined) orderMap[nextId] = orderMap[oldId]
            delete orderMap[oldId]
            if (!isRevert) originMap[nextId] = { originId, wasDef }
            delete originMap[oldId]
            return true
          }
          const fetchRemote = () => {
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
            for (const id of missing) ensureModelAdded(id)
            toast.success(t('models.addedModels', { count: missing.length }))
          }
          return (
            <details
              key={providerId}
              className={cn('settings-provider-card settings-card group', !providerEnabled && 'opacity-70')}
              data-sdk-provider={providerId}
              open={!!openProviders[providerId]}
              onToggle={(e) => {
                const isOpen = (e.currentTarget as HTMLDetailsElement).open
                setOpenProviders((prev) => ({ ...prev, [providerId]: isOpen }))
              }}
            >
              <summary className="settings-provider-header interactive-row flex w-full list-none items-center gap-3 px-3 py-2.5 text-left">
                <ChevronRight className="settings-chevron h-3 w-3 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" strokeWidth={2} />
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
                  {t('models.modelCount', { count: models.length })}
                </span>
                <ModelVisibilitySwitch
                  checked={providerEnabled}
                  onChange={(next) => visibility.setProviderEnabled(providerId, next)}
                  label={t('models.toggleProviderLabel', { name: providerId })}
                  testId={`provider-enabled-${providerId}`}
                />
              </summary>
              {openProviders[providerId] ? (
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
                  onEnsureCatalog={() => void ensureUpstreamCatalogLoaded()}
                  onAddModel={(id) => ensureModelAdded(id)}
                  onAddAllRemote={addAllRemote}
                  onFetchRemote={fetchRemote}
                  onOpenBatchAdd={() => setManualAddProviderId(providerId)}
                />
                <ProviderUsageSummary providerId={providerId} enabled />
                <div className="space-y-1.5">
                  {activeModels.map((model, modelIndex) => {
                    const rowKey = `${providerId}\u0000#${modelIndex}`
                    const rowExpanded = expandedModels[rowKey] === true
                    const override = overrides[model.id] || {}
                    const matchedSpec = resolveUpstreamModelSpec(catalogSnapshot, model.id, { providerId, baseUrl: remoteInfo?.baseUrl })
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
                    const modelEnabled = !disabledModels.includes(modelKey(providerId, model.id))
                    const effective = providerEnabled && modelEnabled
                    return (
                      <div key={`${providerId}-${modelIndex}`} className={rowExpanded ? undefined : 'settings-virtual-row settings-virtual-row-sm'}>
                        <ModelEntryEditor
                          model={entry}
                          expanded={rowExpanded}
                          onToggleExpand={() => setExpandedModels((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }))}
                          onChange={(patch) => {
                            onUpdateProviderConfig?.(providerId, (cfg) => {
                              const map = { ...(cfg.modelOverrides || {}) } as Record<string, Record<string, unknown>>
                              const next = { ...(map[model.id] || {}) }
                              for (const [k, v] of Object.entries(cleanOverridePatch(patch))) {
                                if (v === undefined) delete next[k]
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
                          onToggleEnabled={(next) => visibility.setModelEnabled(providerId, model.id, next)}
                        />
                      </div>
                    )
                  })}
                </div>
              </div>
              ) : null}
            </details>
          )
        })}
      </div>
      <ManualModelAddDialog
        open={!!manualAddProviderId}
        providerLabel={manualAddProviderId || ''}
        existingIds={new Set(manualAddProviderId ? [
          ...(modelsByProvider[manualAddProviderId] || []).map((m) => m.id),
          ...(((providerConfig?.(manualAddProviderId)?.models || []) as LocalModelEntry[]).map((m) => m.id)),
        ] : [])}
        onConfirm={(ids) => {
          const pid = manualAddProviderId
          setManualAddProviderId(null)
          if (!pid) return
          for (const id of ids) {
            const existingCatalog = (modelsByProvider[pid] || []).some((m) => m.id === id)
            const existingDef = ((providerConfig?.(pid)?.models || []) as LocalModelEntry[]).some((m) => m.id === id)
            if (existingCatalog || existingDef) {
              visibility.setModelEnabled(pid, id, true)
              continue
            }
            const snap = useUpstreamModelCatalogStore.getState().snapshot
            const built = defaultModelEntry(id, { catalog: snap, providerId: pid, baseUrl: remoteCatalog[pid]?.baseUrl })
            onUpdateProviderConfig?.(pid, (cfg) => {
              if (!cfg.baseUrl && remoteCatalog[pid]?.baseUrl) cfg.baseUrl = remoteCatalog[pid].baseUrl
              if (!cfg.api && remoteCatalog[pid]?.api) cfg.api = remoteCatalog[pid].api
              cfg.models = [...(cfg.models || []), built]
            })
            visibility.setModelEnabled(pid, id, true)
          }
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
          void ipcClient
            .invoke('auth.logout', { providerId: target })
            .then((res) => {
              if (res?.ok === false) toast.error(t('composer:cli.auth.logoutFailed'), { description: res.error })
              else {
                toast.success(t('composer:cli.auth.loggedOut', { provider: target }))
                notifyProviderAuthChanged()
              }
            })
            .catch((e: unknown) => toast.error(t('composer:cli.auth.logoutFailed'), { description: e instanceof Error ? e.message : String(e) }))
        }}
      />
    </>
  )
}

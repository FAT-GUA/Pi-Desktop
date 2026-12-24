import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, RefreshCw, Trash2 } from '@renderer/components/icons'
import { notifyProviderAuthChanged, showAuth } from '@renderer/features/cli/cli-actions'
import { ipcClient } from '@renderer/lib/ipc-client'
import { toast } from 'sonner'
import { cn } from '@renderer/lib/utils'
import type { ModelInfo, PiModelsProviderConfig } from '@shared/ipc-contract'
import { btnCompact, btnDanger } from './settings-controls'
import { ConfirmDialog } from './confirm-dialog'
import { ProviderUsageSummary } from './provider-usage-summary'
import { ProviderIcon } from './provider-icon'
import { ModelVisibilitySwitch } from './model-visibility-switch'
import { ModelEntryEditor, type LocalModelEntry } from './model-entry-editor'
import { modelKey, useModelVisibility } from '@renderer/lib/model-visibility'

interface ModelsSdkProviderSectionProps {
  providerIds: string[]
  modelsByProvider: Record<string, ModelInfo[]>
  providerConfig?: (providerId: string) => PiModelsProviderConfig | undefined
  onUpdateProviderConfig?: (providerId: string, updater: (config: PiModelsProviderConfig) => void) => void
}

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
}: ModelsSdkProviderSectionProps) {
  const { t } = useTranslation('settings')
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>({})
  const [openProviders, setOpenProviders] = useState<Record<string, boolean>>({})
  const [refreshing, setRefreshing] = useState<string | null>(null)
  const visibility = useModelVisibility()
  const disabledProviders = visibility.disabledProviders
  const disabledModels = visibility.disabledModels

  const authOf = (id: string) => modelsByProvider[id]?.find((model) => model.auth)?.auth
  const configuredIds = useMemo(
    () => providerIds
      .filter((id) => {
        const auth = authOf(id)
        return !!auth?.supported && !!auth?.configured
      })
      .sort((a, b) => (modelsByProvider[a]?.[0]?.name || a).localeCompare(modelsByProvider[b]?.[0]?.name || b)),
    [providerIds, modelsByProvider],
  )
  if (configuredIds.length === 0) return null

  const refreshModels = (providerId: string) => {
    setRefreshing(providerId)
    void ipcClient
      .invoke('model.refreshCatalog', { provider: providerId })
      .catch(() => null)
      .finally(() => setRefreshing(null))
  }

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
                      {t('models.localCount', { count: models.length })}
                    </h4>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className={cn(btnCompact, 'inline-flex items-center gap-1')}
                        disabled={refreshing === providerId}
                        onClick={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          refreshModels(providerId)
                        }}
                      >
                        <RefreshCw className={cn('h-3 w-3', refreshing === providerId && 'animate-spin')} />
                        {t('models.refreshModelsBtn')}
                      </button>
                      {auth?.supported !== false ? (
                        <button
                          type="button"
                          data-testid={`${isOAuth ? 'oauth' : 'api_key'}-provider-auth-btn-${providerId}`}
                          className={cn(btnCompact, 'shrink-0')}
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            showAuth('login', providerId, isOAuth ? 'oauth' : 'api_key')
                          }}
                        >
                          {isOAuth ? t('models.sdkReloginOAuth') : t('models.sdkReplaceApiKey')}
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
                <ProviderUsageSummary providerId={providerId} enabled />
                <div className="space-y-1.5">
                  {models.map((model) => {
                    const rowKey = `${providerId}\u0000${model.id}`
                    const rowExpanded = expandedModels[rowKey] === true
                    const override = overrides[model.id] || {}
                    const entry = {
                      ...model,
                      ...override,
                      id: model.id,
                      name: (override.name as string | undefined) ?? model.name ?? model.id,
                      reasoning: (override.reasoning as boolean | undefined) ?? model.reasoning ?? false,
                      input: (override.input as LocalModelEntry['input'] | undefined) ?? (model.input as LocalModelEntry['input'] | undefined) ?? ['text'],
                      contextWindow: (override.contextWindow as number | undefined) ?? (model.contextWindow || undefined),
                      maxTokens: (override.maxTokens as number | undefined) ?? (model.maxOutput || undefined),
                    } as LocalModelEntry
                    const modelEnabled = !disabledModels.includes(modelKey(providerId, model.id))
                    const effective = providerEnabled && modelEnabled
                    return (
                      <div key={model.id} className={rowExpanded ? undefined : 'settings-virtual-row settings-virtual-row-sm'}>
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
                          onRemove={() => visibility.setModelEnabled(providerId, model.id, false)}
                          showRemove={false}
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

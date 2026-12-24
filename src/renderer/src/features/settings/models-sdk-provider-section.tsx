import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Trash2 } from '@renderer/components/icons'
import { notifyProviderAuthChanged, showAuth } from '@renderer/features/cli/cli-actions'
import { ipcClient } from '@renderer/lib/ipc-client'
import { toast } from 'sonner'
import { ConfirmDialog } from './confirm-dialog'
import type { ModelInfo } from '@shared/ipc-contract'
import { cn } from '@renderer/lib/utils'
import { btnCompact } from './settings-controls'
import { ProviderUsageSummary } from './provider-usage-summary'
import { ProviderIcon } from './provider-icon'
import { ModelVisibilitySwitch } from './model-visibility-switch'
import { modelKey, useModelVisibility } from '@renderer/lib/model-visibility'

interface ModelsSdkProviderSectionProps {
  providerIds: string[]
  modelsByProvider: Record<string, ModelInfo[]>
}

/** Built-in providers that have been added (configured OAuth or API key), shown as a flat list. */
export function ModelsSdkProviderSection({ providerIds, modelsByProvider }: ModelsSdkProviderSectionProps) {
  const { t } = useTranslation('settings')
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const visibility = useModelVisibility()
  const disabledProviders = visibility.disabledProviders
  const disabledModels = visibility.disabledModels
  const authOf = (id: string) => modelsByProvider[id]?.find((model) => model.auth)?.auth
  const isConfigured = (id: string) => {
    const auth = authOf(id)
    return !!auth?.supported && !!auth?.configured
  }
  const configuredIds = providerIds
    .filter(isConfigured)
    .sort((a, b) => (modelsByProvider[a]?.[0]?.name || a).localeCompare(modelsByProvider[b]?.[0]?.name || b))
  if (configuredIds.length === 0) return null

  return (
    <>
    <div className="space-y-2" data-testid="added-sdk-provider-list">
      {configuredIds.map((providerId) => {
        const models = modelsByProvider[providerId] || []
        const auth = authOf(providerId)
        const isOAuth = auth?.type === 'oauth'
        const providerEnabled = !disabledProviders.includes(providerId)
        return (
          <details
            key={providerId}
            className={cn('settings-provider-card settings-card group', !providerEnabled && 'opacity-70')}
            data-sdk-provider={providerId}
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
                {t('models.sdkAvailableModelCount', { count: models.length })}
              </span>
              <ModelVisibilitySwitch
                checked={providerEnabled}
                onChange={(next) => visibility.setProviderEnabled(providerId, next)}
                label={t('models.toggleProviderLabel', { name: providerId })}
                testId={`provider-enabled-${providerId}`}
              />
            </summary>
            <div className="settings-expand-content space-y-3.5 border-t border-border/40 px-4 py-3.5">
              <ProviderUsageSummary providerId={providerId} enabled />
              <ul className="space-y-0.5">
                {models.map((model) => {
                  const modelEnabled = !disabledModels.includes(modelKey(providerId, model.id))
                  const effective = providerEnabled && modelEnabled
                  return (
                    <li key={model.id} className={cn('flex items-center gap-2 py-0.5', !effective && 'opacity-55')}>
                      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground-secondary" title={model.id}>
                        {model.id}
                      </span>
                      <ModelVisibilitySwitch
                        checked={effective}
                        disabled={!providerEnabled}
                        onChange={(next) => visibility.setModelEnabled(providerId, model.id, next)}
                        label={t('models.toggleModelLabel', { id: model.id })}
                        testId={`model-enabled-${providerId}-${model.id}`}
                      />
                    </li>
                  )
                })}
              </ul>
              <div className="flex items-center justify-between gap-2">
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
                ) : <span />}
                <button
                  type="button"
                  data-testid={`provider-delete-btn-${providerId}`}
                  className={cn(btnCompact, 'shrink-0 text-destructive hover:bg-destructive/10 inline-flex items-center gap-1')}
                  title={t('models.deleteProvider')}
                  aria-label={t('models.deleteProvider')}
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setDeleteTarget(providerId)
                  }}
                >
                  <Trash2 className="h-3 w-3" strokeWidth={2} />
                  {t('models.deleteProvider')}
                </button>
              </div>
            </div>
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

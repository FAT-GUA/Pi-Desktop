import { useTranslation } from 'react-i18next'
import { ChevronRight } from '@renderer/components/icons'
import { showAuth } from '@renderer/features/cli/cli-actions'
import type { ModelInfo } from '@shared/ipc-contract'
import { cn } from '@renderer/lib/utils'
import { btnCompact } from './settings-controls'
import { ProviderUsageSummary } from './provider-usage-summary'
import { ProviderIcon } from './provider-icon'

interface ModelsSdkProviderSectionProps {
  providerIds: string[]
  modelsByProvider: Record<string, ModelInfo[]>
}

/** Built-in providers that have been added (configured OAuth or API key), shown as a flat list. */
export function ModelsSdkProviderSection({ providerIds, modelsByProvider }: ModelsSdkProviderSectionProps) {
  const { t } = useTranslation('settings')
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
    <div className="space-y-2" data-testid="added-sdk-provider-list">
      {configuredIds.map((providerId) => {
        const models = modelsByProvider[providerId] || []
        const auth = authOf(providerId)
        const isOAuth = auth?.type === 'oauth'
        return (
          <details key={providerId} className="group settings-flush rounded-lg border border-border/60" data-sdk-provider={providerId}>
            <summary className="flex cursor-pointer list-none items-center gap-2.5 px-4 py-2 hover:bg-[var(--bg-hover)]/40">
              <ChevronRight className="h-3 w-3 shrink-0 text-foreground-secondary transition-transform group-open:rotate-90" strokeWidth={2} />
              <ProviderIcon id={providerId} size={16} />
              <span className="min-w-0 truncate font-mono text-[12.5px] text-foreground">{providerId}</span>
              <span className="shrink-0 text-[12px] tabular-nums text-foreground-secondary">
                {t('models.sdkAvailableModelCount', { count: models.length })}
              </span>
              <span className="ml-auto shrink-0 truncate text-[12px] text-foreground-secondary">
                {[isOAuth ? t('models.authTypeOAuth') : t('models.authTypeApiKey'), auth?.source || null].filter(Boolean).join(' · ')}
              </span>
              {auth?.supported !== false ? (
                <button
                  type="button"
                  data-testid={`${isOAuth ? 'oauth' : 'api_key'}-provider-auth-btn-${providerId}`}
                  className={cn(btnCompact, 'ml-1 shrink-0')}
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    showAuth('login', providerId, isOAuth ? 'oauth' : 'api_key')
                  }}
                >
                  {isOAuth ? t('models.sdkReloginOAuth') : t('models.sdkReplaceApiKey')}
                </button>
              ) : null}
            </summary>
            <div className="px-4 pb-3 pl-[54px]">
              <ProviderUsageSummary providerId={providerId} enabled />
              <ul className="grid max-h-[min(260px,40vh)] gap-x-4 gap-y-0.5 overflow-y-auto sm:grid-cols-2">
                {models.map((model) => (
                  <li key={model.id} className="truncate font-mono text-[11.5px] text-foreground-secondary" title={model.id}>
                    {model.id}
                  </li>
                ))}
              </ul>
            </div>
          </details>
        )
      })}
    </div>
  )
}

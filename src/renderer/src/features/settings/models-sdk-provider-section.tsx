import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, KeyRound, Search } from '@renderer/components/icons'
import { showAuth } from '@renderer/features/cli/cli-actions'
import type { ModelInfo } from '@shared/ipc-contract'
import { cn } from '@renderer/lib/utils'
import { btnCompact, btnOutline } from './settings-controls'
import { ProviderUsageSummary } from './provider-usage-summary'
import { ProviderIcon } from './provider-icon'

interface ModelsSdkProviderSectionProps {
  providerIds: string[]
  modelsByProvider: Record<string, ModelInfo[]>
}

const SUBSCRIPTION_PRIORITY = ['google-ai-ultra', 'openai-codex', 'anthropic', 'github-copilot', 'xai', 'kimi-coding', 'openai', 'openrouter', 'meta', 'radius']
const OAUTH_PROVIDER_IDS = new Set(SUBSCRIPTION_PRIORITY)
// OAuth-only providers never appear in the API Key section.
const OAUTH_ONLY_IDS = new Set(['google-ai-ultra', 'openai-codex'])

/** Built-in SDK providers: OAuth subscriptions (login button) and API key providers. */
export function ModelsSdkProviderSection({ providerIds, modelsByProvider }: ModelsSdkProviderSectionProps) {
  const { t } = useTranslation('settings')
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const authOf = (id: string) => modelsByProvider[id]?.find((model) => model.auth)?.auth
  const isOAuthProvider = (id: string) => OAUTH_PROVIDER_IDS.has(id) || authOf(id)?.type === 'oauth'

  const isConfigured = (id: string) => {
    const fromModels = authOf(id)
    return !!fromModels?.supported && !!fromModels?.configured
  }

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const all = providerIds.filter((pid) => {
      if (!q) return true
      return (
        pid.toLowerCase().includes(q) ||
        (modelsByProvider[pid] || []).some((m) => m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q))
      )
    })
    const sortRows = (ids: string[]) =>
      [...ids].sort((a, b) => {
        const aC = Number(isConfigured(a)) - Number(isConfigured(b))
        if (aC !== 0) return -aC
        const aP = SUBSCRIPTION_PRIORITY.indexOf(a)
        const bP = SUBSCRIPTION_PRIORITY.indexOf(b)
        if (aP !== -1 || bP !== -1) {
          if (aP === -1) return 1
          if (bP === -1) return -1
          return aP - bP
        }
        return a.localeCompare(b)
      })
    const subscriptions = sortRows(all.filter(isOAuthProvider))
    // Like abcwyc: providers that accept both OAuth and API key appear in both
    // sections; each section only offers its own auth method.
    const apiKeys = sortRows(all.filter((pid) => !OAUTH_ONLY_IDS.has(pid)))
    return { subscriptions, apiKeys }
  }, [providerIds, query, modelsByProvider])

  const renderRow = (providerId: string, sectionType: 'oauth' | 'api_key') => {
    const models = modelsByProvider[providerId] || []
    const auth = authOf(providerId)
    const configured = isConfigured(providerId)
    const authDetail = auth?.supported
      ? auth.configured
        ? [auth.type === 'oauth' ? t('models.authTypeOAuth') : auth.type === 'api_key' ? t('models.authTypeApiKey') : null, auth.source || null]
            .filter(Boolean)
            .join(' · ')
        : t('models.authNotConfigured')
      : isOAuthProvider(providerId)
        ? t('models.authTypeOAuth')
        : t('models.authUnavailable')
    return (
      <details key={providerId} className="group settings-flush" data-sdk-provider={providerId}>
        <summary className="flex cursor-pointer list-none items-center gap-2.5 px-4 py-2 hover:bg-[var(--bg-hover)]/40">
          <ChevronRight className="h-3 w-3 shrink-0 text-foreground-secondary transition-transform group-open:rotate-90" strokeWidth={2} />
          <ProviderIcon id={providerId} size={16} />
          <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', configured ? 'bg-emerald-500/80' : 'bg-foreground/15')} />
          <span className="min-w-0 truncate font-mono text-[12.5px] text-foreground">{providerId}</span>
          <span className="shrink-0 text-[12px] tabular-nums text-foreground-secondary">
            {t('models.sdkAvailableModelCount', { count: models.length })}
          </span>
          <span className={cn('ml-auto shrink-0 truncate text-[12px]', configured ? 'text-foreground' : 'text-foreground-secondary')}>
            {authDetail}
          </span>
          {auth?.supported !== false ? (
            <button
              type="button"
              data-testid={`${sectionType}-provider-auth-btn-${providerId}`}
              className={cn(btnCompact, 'ml-1 shrink-0')}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                showAuth('login', providerId, sectionType)
              }}
            >
              {sectionType === 'oauth'
                ? configured ? t('models.sdkReloginOAuth') : t('models.sdkSignInOAuth')
                : configured ? t('models.sdkReplaceApiKey') : t('models.sdkSetApiKey')}
            </button>
          ) : null}
        </summary>
        <div className="px-4 pb-3 pl-[54px]">
          <ProviderUsageSummary providerId={providerId} enabled={configured} />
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
  }

  const tray = (titleKey: string, descKey: string, ids: string[], testId: string, empty: string, sectionType: 'oauth' | 'api_key') => (
    <section className="settings-section" data-testid={testId}>
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[13px] font-semibold leading-5 tracking-[-0.01em] text-foreground">{t(titleKey)}</h3>
            <span className="rounded-full border border-border/70 bg-muted/30 px-1.5 py-0.5 text-[10.5px] text-foreground-secondary">{ids.length}</span>
          </div>
          <p className="mt-0.5 text-[12px] leading-[1.55] text-foreground-secondary/85">{t(descKey)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        </div>
      </div>
      {ids.length === 0 ? (
        <p className="rounded-md border border-dashed border-border/50 px-3 py-3 text-[12px] text-muted-foreground">{t(empty)}</p>
      ) : (
        <div className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60">
          {ids.map((id) => renderRow(id, sectionType))}
        </div>
      )}
    </section>
  )

  return (
    <section className="space-y-5" data-testid="sdk-provider-section">
      <div className="mb-2 flex flex-wrap items-center justify-end gap-2 px-1">
        <button
          type="button"
          data-testid="sdk-provider-manage-auth-btn"
          className={cn(btnOutline, 'inline-flex items-center gap-1.5')}
          onClick={() => showAuth('login')}
        >
          <KeyRound className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span>{t('models.manageSignIns')}</span>
        </button>
        <div className="sdk-provider-filter" role="group" aria-label={t('models.sdkProvidersTitle')}>
          <button type="button" aria-pressed={!showAll} onClick={() => setShowAll(false)}>{t('models.sdkFilterConfigured', { count: groups.subscriptions.length + groups.apiKeys.length })}</button>
          <button type="button" aria-pressed={showAll} onClick={() => setShowAll(true)}>{t('models.sdkFilterAll', { count: providerIds.length })}</button>
        </div>
        <div className="relative w-48">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground/60" />
          <input
            className="settings-field h-[28px] w-full rounded-md border border-border/65 bg-background pl-7 pr-2 text-[12px] outline-none focus:border-primary/50"
            placeholder={t('models.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      {tray('models.subscriptionsTitle', 'models.subscriptionsDescription', groups.subscriptions, 'subscription-provider-section', 'models.subscriptionsEmpty', 'oauth')}
      {tray('models.apiKeyProvidersTitle', 'models.apiKeyProvidersDescription', groups.apiKeys, 'apikey-provider-section', 'models.apiKeyProvidersEmpty', 'api_key')}
    </section>
  )
}

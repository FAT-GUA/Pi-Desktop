import { useEffect, useRef, useState } from 'react'
import { ipcClient } from '@renderer/lib/ipc-client'
import { showAuth } from '@renderer/features/cli/cli-actions'
import { ProviderIcon } from './provider-icon'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Eye, EyeOff, Plus, X } from '@renderer/components/icons'
import { OverlayScrollHost } from '@renderer/components/ui/overlay-scrollbar'
import type { PiModelsProviderConfig } from '@shared/ipc-contract'
import {
  PROVIDER_PRESETS,
  allocateProviderKey,
  clonePresetConfig,
  isBuiltInSdkProviderId,
  validateProviderKey,
  type ProviderPresetCategory,
} from './model-provider-presets'
import { API_OPTS, btnOutline, btnPrimary, inputCls, selectCls } from './models-settings-shared'
import { Seg } from './settings-page-shared'
import { segCompact } from './settings-controls'
import { cn } from '@renderer/lib/utils'

const initialPreset = PROVIDER_PRESETS[0]

const fieldCls = 'settings-field h-[32px] py-0 text-[12.5px]'

/**
 * Clean, zero-pollution "Add Channel / Provider" modal:
 * - Lets user explicitly name the Provider ID (e.g. `cpa`, `newapi`, `my-relay`) + optional Display Name
 * - Starts with 0 models (never stuffs unrequested starterModels)
 * - Detects collision with built-in Pi SDK provider IDs (`openai`, `anthropic`, `google`, `openrouter`...)
 *   and offers 1-click switch to an isolated ID so built-in default models never pollute the picker
 */
export function ProviderAddDialog({
  open,
  existingProviders,
  runtimeSdkProviderIds,
  onConfirm,
  onClose,
}: {
  open: boolean
  existingProviders: Record<string, PiModelsProviderConfig>
  runtimeSdkProviderIds?: string[]
  onConfirm: (key: string, config: PiModelsProviderConfig) => void
  onClose: () => void
}) {
  const { t } = useTranslation('settings')
  const [category, setCategory] = useState<ProviderPresetCategory>('custom')
  const [providerKey, setProviderKey] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [api, setApi] = useState<NonNullable<PiModelsProviderConfig['api']>>('openai-responses')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [authRows, setAuthRows] = useState<Array<{ id: string; name?: string; apiKey?: string | null; oauth?: string | null; configured?: boolean; source?: string | null }>>([])
  const [authLoading, setAuthLoading] = useState(true)
  const keyInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setCategory('custom')
    setProviderKey('')
    setDisplayName('')
    setApi(initialPreset.config.api || 'openai-responses')
    setBaseUrl(initialPreset.config.baseUrl || '')
    setApiKey(initialPreset.config.apiKey || '')
    setShowKey(false)
    setAuthRows([])
    setAuthLoading(true)
    const timer = window.setTimeout(() => keyInputRef.current?.focus(), 20)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (!open || category === 'custom') return
    let alive = true
    setAuthLoading(true)
    void Promise.resolve(ipcClient.invoke('auth.providers'))
      .then((res: { providers?: Array<{ id: string; name?: string; apiKey?: string | null; oauth?: string | null; configured?: boolean; source?: string | null }> }) => {
        if (!alive) return
        if (Array.isArray(res?.providers)) setAuthRows(res.providers)
        setAuthLoading(false)
      })
      .catch(() => {
        if (alive) setAuthLoading(false)
      })
    return () => { alive = false }
  }, [open, category])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open || typeof document === 'undefined') return null

  const keyValidation = validateProviderKey(providerKey, existingProviders)
  const collidesBuiltIn =
    keyValidation.ok && isBuiltInSdkProviderId(keyValidation.key, runtimeSdkProviderIds)
  const suggestedIsolatedKey = collidesBuiltIn
    ? allocateProviderKey(existingProviders, `${keyValidation.key}-custom`)
    : ''
  const missingBaseUrl = !baseUrl.trim()
  const visibleAuthRows =
    category === 'custom'
      ? []
      : authRows
          .filter((row) => {
            if (existingProviders[row.id] || row.configured) return false
            return category === 'subscription' ? !!row.oauth : !!row.apiKey
          })
          .slice()
          .sort((a, b) => Number(!!b.configured) - Number(!!a.configured) || (a.name || a.id).localeCompare(b.name || b.id))
  const authEmptyText = authLoading
    ? t('models.authProvidersLoading')
    : category === 'subscription'
      ? t('models.subscriptionsEmpty')
      : t('models.apiKeyProvidersEmpty')

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!keyValidation.ok || missingBaseUrl) return
    const skeleton = clonePresetConfig(initialPreset)
    const finalConfig: PiModelsProviderConfig = {
      ...skeleton,
      api,
      baseUrl: baseUrl.trim(),
      ...(displayName.trim() ? { name: displayName.trim() } : {}),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      models: [],
    }
    onConfirm(keyValidation.key, finalConfig)
  }

  const keyErrorText =
    providerKey.trim().length > 0 && !keyValidation.ok
      ? keyValidation.reason === 'duplicate'
        ? t('models.providerKeyDuplicate', { key: providerKey.trim() })
        : t('models.providerKeyInvalid')
      : null

  const handleCategoryChange = (next: ProviderPresetCategory) => {
    setCategory(next)
    if (next !== 'custom') {
      setAuthLoading(true)
      setAuthRows([])
    }
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('models.addProviderBtn')}
      className="overlay-backdrop fixed inset-0 z-[130] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <form
        data-testid="provider-add-form"
        onSubmit={handleSubmit}
        onMouseDown={(e) => e.stopPropagation()}
        className="overlay-panel flex max-h-[min(86vh,520px)] w-full max-w-[540px] flex-col overflow-hidden rounded-xl border border-border/85 bg-background shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border/60 px-4 py-3">
          <div>
            <h3 className="text-[14px] font-semibold text-foreground">{t('models.addDialogTitle')}</h3>
            <p className="mt-0.5 text-[11.5px] text-muted-foreground">{t('models.addDialogSubtitle')}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('models.close')}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-[var(--bg-hover)] hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          data-testid="provider-add-body"
          className="flex h-[322px] min-h-0 shrink flex-col"
        >
          <div
            data-testid="provider-add-tabs"
            className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3 pb-1.5"
          >
            <span className="text-[11.5px] font-medium text-foreground-secondary">
              {t('models.addProviderTypeLabel')}
            </span>
            <Seg<ProviderPresetCategory>
              className={segCompact}
              label={t('models.addProviderTypeLabel')}
              value={category}
              onChange={handleCategoryChange}
              options={(['custom', 'subscription', 'apikey'] as const).map((id) => ({
                id,
                label: t(`models.presetCategory.${id}`),
              }))}
            />
          </div>

          <OverlayScrollHost
            className="flex min-h-0 flex-1 flex-col"
            scrollClassName="min-h-0 space-y-3 px-4 py-2"
          >
            {category !== 'custom' ? (
              // Keep the rail hit area inside each row's px-2.5 padding, clear of the action button.
              <OverlayScrollHost
                className="[--scrollbar-rail-hit:0.625rem]"
                scrollClassName="min-h-[260px] max-h-[260px] space-y-1"
              >
                {authLoading || visibleAuthRows.length === 0 ? (
                  <div
                    data-testid="provider-auth-empty"
                    className="flex min-h-[260px] flex-col items-center justify-center px-2 py-4 text-center text-[12px] text-muted-foreground"
                  >
                    {authEmptyText}
                  </div>
                ) : (
                  visibleAuthRows.map((row) => (
                    <div key={row.id} className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-1.5">
                      <ProviderIcon id={row.id} size={20} />
                      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', row.configured ? 'bg-emerald-500/80' : 'bg-foreground/15')} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[12.5px] text-foreground">{row.name || row.id}</span>
                          <span className="shrink-0 font-mono text-[10.5px] text-foreground-secondary/70">{row.id}</span>
                        </div>
                        <div className="truncate text-[11px] text-foreground-secondary/75">
                          {row.configured ? row.source || t('models.authConfiguredLabel') : category === 'subscription' ? row.oauth : row.apiKey}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={cn(btnOutline, 'shrink-0')}
                        onClick={() => {
                          onClose()
                          showAuth('login', row.id, category === 'subscription' ? 'oauth' : 'api_key')
                        }}
                      >
                        {category === 'subscription' ? t('models.sdkSignInOAuth') : t('models.sdkAddProvider')}
                      </button>
                    </div>
                  ))
                )}
              </OverlayScrollHost>
            ) : (
          <>
          {/* Primary Identity Fields: Channel ID (Key) + Optional Display Name */}
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-foreground">
                {t('models.labelProviderKey')} <span className="text-destructive">*</span>
              </label>
              <input
                ref={keyInputRef}
                type="text"
                data-testid="new-provider-key-input"
                value={providerKey}
                onChange={(e) => setProviderKey(e.target.value)}
                placeholder={t('models.providerKeyPlaceholder')}
                className={cn(inputCls, fieldCls, 'font-mono text-[12.5px]')}
              />
              {keyErrorText ? (
                <p className="mt-1 text-[11px] text-destructive">{keyErrorText}</p>
              ) : (
                <p className="mt-1 text-[11px] text-muted-foreground">{t('models.providerKeyHint')}</p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-[11.5px] text-foreground-secondary">
                {t('models.labelDisplayNameOptional')}
              </label>
              <input
                type="text"
                data-testid="new-provider-name-input"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={t('models.displayNameOptionalPlaceholder')}
                className={cn(inputCls, fieldCls)}
              />
              <p className="mt-1 text-[11px] text-muted-foreground">{t('models.displayNameOptionalHint')}</p>
            </div>
          </div>

          {/* Built-in SDK Provider Collision Protection Banner */}
          {collidesBuiltIn && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/[0.08] px-3 py-2 text-[11.5px] leading-relaxed text-amber-800 dark:text-amber-200">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>{t('models.sdkCollisionWarning', { key: keyValidation.key })}</span>
              </div>
              <button
                type="button"
                onClick={() => setProviderKey(suggestedIsolatedKey)}
                className="shrink-0 rounded-md border border-amber-500/45 bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-[var(--bg-hover)]"
              >
                {t('models.useIsolatedKeyBtn', { key: suggestedIsolatedKey })}
              </button>
            </div>
          )}

          {/* Connection Fields */}
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11.5px] text-foreground-secondary">{t('models.labelApi')}</label>
              <select
                className={cn(selectCls, fieldCls, 'w-full')}
                value={api}
                onChange={(e) => setApi(e.target.value as NonNullable<PiModelsProviderConfig['api']>)}
              >
                {API_OPTS.map((o) => (
                  <option key={o.v} value={o.v}>
                    {o.l}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11.5px] text-foreground-secondary">
                {t('models.labelApiKey')}
              </label>
              <div className="relative">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={initialPreset.apiKeyPlaceholder || 'sk-... / $API_KEY'}
                  className={cn(inputCls, fieldCls, 'pr-8 font-mono text-[12px]')}
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  aria-label={showKey ? t('models.hideKeyLabel') : t('models.showKeyLabel')}
                  className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  {showKey ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                </button>
              </div>
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11.5px] font-medium text-foreground">
                {t('models.labelBaseUrl')} <span className="text-destructive">*</span>
              </label>
              <input
                type="text"
                data-testid="new-provider-baseurl-input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={initialPreset.baseUrlPlaceholder || 'https://api.example.com/v1'}
                className={cn(inputCls, fieldCls, 'font-mono text-[12px]')}
              />
            </div>
          </div>
          </>
            )}
          </OverlayScrollHost>

          {category === 'custom' ? (
            <div
              data-testid="provider-add-footer"
              className="flex items-center justify-between gap-2 border-t border-border/60 bg-[var(--bg-1)]/35 px-4 py-2.5"
            >
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{t('models.zeroPollutionHint')}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button type="button" className={btnOutline} onClick={onClose}>
                  {t('models.close')}
                </button>
                <button
                  type="submit"
                  data-testid="confirm-add-provider-btn"
                  disabled={!keyValidation.ok || missingBaseUrl}
                  className={cn(btnPrimary, 'disabled:opacity-45')}
                >
                  <Plus className="mr-1 inline h-3 w-3" strokeWidth={2} />
                  {t('models.confirmCreateProvider')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </form>
    </div>,
    document.body,
  )
}

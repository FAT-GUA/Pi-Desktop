import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc-client'
import { notifyProviderAuthChanged, showAuth } from '@renderer/features/cli/cli-actions'
import { ProviderIcon } from './provider-icon'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { AlertTriangle, Eye, EyeOff, Plus, X } from '@renderer/components/icons'
import { OverlayScrollHost } from '@renderer/components/ui/overlay-scrollbar'
import type { PiModelsProviderConfig } from '@shared/ipc-contract'
import {
  PROVIDER_PRESETS,
  clonePresetConfig,
  isSdkManagedProviderId,
  presetLabel,
  presetTagline,
  validateProviderKey,
  type ProviderPreset,
  type ProviderPresetCategory,
} from './model-provider-presets'
import { parseModelAuthSnapshot, withApiKeys } from './model-auth-snapshot'
import { API_OPTS, btnOutline, btnPrimary, inputCls, selectCls } from './models-settings-shared'
import { Seg } from './settings-page-shared'
import { segCompact } from './settings-controls'
import { cn } from '@renderer/lib/utils'

const initialPreset = PROVIDER_PRESETS[0]

const fieldCls = 'settings-field h-[32px] py-0 text-[12.5px]'

type AuthProviderRow = {
  id: string
  name?: string
  apiKey?: string | null
  oauth?: string | null
  configured?: boolean
  source?: string | null
}

type ApiKeyTarget = {
  /** Canonical provider ID written to auth.json or models.json. */
  id: string
  name: string
  description?: string
  placeholder?: string
  source: 'sdk' | 'preset'
  preset?: ProviderPreset
}

function normalizeProviderId(id: string): string {
  return id.trim().toLowerCase()
}

/**
 * One entry per provider in the API Key picker: SDK API-key auth rows first, then
 * API-key presets (e.g. Ollama, which has no SDK auth provider) only when absent.
 * Existing models.json entries and configured credentials are never offered again.
 */
function buildApiKeyTargets(
  authRows: AuthProviderRow[],
  existingProviders: Record<string, PiModelsProviderConfig>,
  t: TFunction,
): ApiKeyTarget[] {
  const blocked = new Set(Object.keys(existingProviders).map(normalizeProviderId))
  const seen = new Set<string>()
  const targets: ApiKeyTarget[] = []
  for (const row of authRows) {
    if (row.configured || !row.apiKey) continue
    const key = normalizeProviderId(row.id)
    if (!key || blocked.has(key) || seen.has(key)) continue
    seen.add(key)
    targets.push({
      id: row.id,
      name: row.name || row.id,
      description: row.apiKey,
      placeholder: 'sk-...',
      source: 'sdk',
    })
  }
  for (const row of authRows) {
    if (!row.configured) continue
    const key = normalizeProviderId(row.id)
    if (key) blocked.add(key)
  }
  for (const preset of PROVIDER_PRESETS) {
    if (preset.category !== 'apikey') continue
    const candidateIds = [preset.sdkBuiltInKey, preset.defaultKey]
      .filter((value): value is string => !!value)
      .map(normalizeProviderId)
    if (candidateIds.some((key) => blocked.has(key) || seen.has(key))) continue
    candidateIds.forEach((key) => seen.add(key))
    targets.push({
      id: preset.sdkBuiltInKey || preset.defaultKey,
      name: presetLabel(preset, t),
      description: presetTagline(preset, t),
      placeholder: preset.apiKeyPlaceholder || 'sk-...',
      source: 'preset',
      preset,
    })
  }
  return targets.sort((a, b) => a.name.localeCompare(b.name))
}

function buildSubscriptionRows(
  authRows: AuthProviderRow[],
  existingProviders: Record<string, PiModelsProviderConfig>,
): AuthProviderRow[] {
  const blocked = new Set(Object.keys(existingProviders).map(normalizeProviderId))
  const seen = new Set<string>()
  return authRows
    .filter((row) => {
      if (row.configured || !row.oauth) return false
      const key = normalizeProviderId(row.id)
      if (!key || blocked.has(key) || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice()
    .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id))
}

/**
 * Clean, zero-pollution "Add Channel / Provider" modal:
 * - Lets user explicitly name the Provider ID (e.g. `cpa`, `newapi`, `my-relay`) + optional Display Name
 * - Starts with 0 models (never stuffs unrequested starterModels)
 * - Built-in Pi SDK provider IDs (`openai`, `anthropic`, `google`, `openrouter`...) merge directly
 *   into the built-in provider instead of forcing an isolated `-custom` ID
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
  const [authRows, setAuthRows] = useState<AuthProviderRow[]>([])
  const [authLoading, setAuthLoading] = useState(true)
  const [apiKeyTarget, setApiKeyTarget] = useState<ApiKeyTarget | null>(null)
  const [keyOnlyValue, setKeyOnlyValue] = useState('')
  const [keyOnlyError, setKeyOnlyError] = useState<string | null>(null)
  const [keyOnlySaving, setKeyOnlySaving] = useState(false)
  const [keyOnlyShow, setKeyOnlyShow] = useState(false)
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
    setApiKeyTarget(null)
    setKeyOnlyValue('')
    setKeyOnlyError(null)
    setKeyOnlySaving(false)
    setKeyOnlyShow(false)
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
      .then((res: { providers?: AuthProviderRow[] }) => {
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
  // Built-in SDK provider IDs are welcome here: the config merges into that built-in provider
  // (same auth/runtime identity, explicit models only) instead of asking for an isolated ID.
  const mergesBuiltIn =
    keyValidation.ok && isSdkManagedProviderId(keyValidation.key, runtimeSdkProviderIds)
  const missingBaseUrl = !baseUrl.trim() && !mergesBuiltIn
  const missingBuiltInCredential = mergesBuiltIn && !baseUrl.trim() && !apiKey.trim()
  const subscriptionRows =
    category === 'subscription' ? buildSubscriptionRows(authRows, existingProviders) : []
  const apiKeyTargets =
    category === 'apikey' ? buildApiKeyTargets(authRows, existingProviders, t) : []
  const visibleListCount = category === 'subscription' ? subscriptionRows.length : apiKeyTargets.length
  const authEmptyText = authLoading
    ? t('models.authProvidersLoading')
    : category === 'subscription'
      ? t('models.subscriptionsEmpty')
      : t('models.apiKeyProvidersEmpty')

  const selectApiKeyTarget = (target: ApiKeyTarget) => {
    setApiKeyTarget(target)
    setKeyOnlyValue('')
    setKeyOnlyError(null)
    setKeyOnlyShow(false)
  }

  const submitApiKey = async () => {
    const target = apiKeyTarget
    const key = keyOnlyValue.trim()
    if (!target || !key || keyOnlySaving) return
    if (target.source === 'preset' && target.preset) {
      onConfirm(target.id, { ...clonePresetConfig(target.preset), apiKey: key, models: [] })
      return
    }
    setKeyOnlySaving(true)
    setKeyOnlyError(null)
    try {
      const snapshot = parseModelAuthSnapshot(
        (await Promise.resolve(ipcClient.invoke('auth.snapshot'))) as { ok?: boolean; exists?: boolean; raw?: string },
      )
      const next = withApiKeys(snapshot, { [target.id]: key })
      const restored = (await Promise.resolve(
        ipcClient.invoke('auth.restoreSnapshot', { raw: next.raw }),
      )) as { ok?: boolean } | undefined
      if (restored?.ok !== true) throw new Error('AUTH_WRITE_FAILED')
      notifyProviderAuthChanged()
      toast.success(t('models.addedProviderToast', { label: target.name, key: target.id }))
      // Credential is persisted; refresh this provider's catalog in the background.
      void ipcClient
        .invoke('model.refreshCatalog', { provider: target.id })
        .catch(() => undefined)
        .finally(() => notifyProviderAuthChanged())
      setApiKeyTarget(null)
      setKeyOnlyValue('')
      onClose()
    } catch {
      setKeyOnlyError(t('models.saveFailed'))
    } finally {
      setKeyOnlySaving(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (category === 'apikey' && apiKeyTarget) {
      void submitApiKey()
      return
    }
    if (!keyValidation.ok || missingBaseUrl || missingBuiltInCredential) return
    const key = keyValidation.key
    // With a blank baseUrl on a built-in SDK provider, omit api/baseUrl so the built-in provider's
    // own endpoint and protocol stay in effect. A filled baseUrl overrides them (e.g. a relay).
    const useBuiltinDefaults = mergesBuiltIn && !baseUrl.trim()
    let localApiKey = apiKey.trim()
    if (mergesBuiltIn && localApiKey) {
      // Built-in SDK providers keep credentials in auth.json, same as the API Key tab.
      try {
        const snapshot = parseModelAuthSnapshot(
          (await Promise.resolve(ipcClient.invoke('auth.snapshot'))) as { ok?: boolean; exists?: boolean; raw?: string },
        )
        const next = withApiKeys(snapshot, { [key]: localApiKey })
        const restored = (await Promise.resolve(
          ipcClient.invoke('auth.restoreSnapshot', { raw: next.raw }),
        )) as { ok?: boolean } | undefined
        if (restored?.ok !== true) throw new Error('AUTH_WRITE_FAILED')
        notifyProviderAuthChanged()
        localApiKey = ''
      } catch {
        toast.error(t('models.saveFailed'))
        return
      }
    }
    const skeleton = clonePresetConfig(initialPreset)
    const finalConfig: PiModelsProviderConfig = {
      ...(useBuiltinDefaults ? {} : { ...skeleton, api, baseUrl: baseUrl.trim() }),
      ...(!useBuiltinDefaults && displayName.trim() ? { name: displayName.trim() } : {}),
      ...(localApiKey ? { apiKey: localApiKey } : {}),
      models: [],
    }
    onConfirm(key, finalConfig)
  }

  const keyErrorText =
    providerKey.trim().length > 0 && !keyValidation.ok
      ? keyValidation.reason === 'duplicate'
        ? t('models.providerKeyDuplicate', { key: providerKey.trim() })
        : t('models.providerKeyInvalid')
      : null

  const handleCategoryChange = (next: ProviderPresetCategory) => {
    setCategory(next)
    setApiKeyTarget(null)
    setKeyOnlyValue('')
    setKeyOnlyError(null)
    setKeyOnlySaving(false)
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
        onSubmit={(e) => { void handleSubmit(e) }}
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
              category === 'apikey' && apiKeyTarget ? (
                <div
                  data-testid="provider-api-key-form"
                  className="min-h-[260px] space-y-2.5"
                >
                  <div className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-2">
                    <ProviderIcon id={apiKeyTarget.id} size={20} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] text-foreground">{apiKeyTarget.name}</span>
                        <span className="shrink-0 font-mono text-[10.5px] text-foreground-secondary/70">{apiKeyTarget.id}</span>
                      </div>
                      {apiKeyTarget.description ? (
                        <div className="truncate text-[11px] text-foreground-secondary/75">{apiKeyTarget.description}</div>
                      ) : null}
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="provider-api-key-only-input"
                      className="mb-1 block text-[11.5px] font-medium text-foreground"
                    >
                      {t('models.labelApiKey')} <span className="text-destructive">*</span>
                    </label>
                    <div className="relative">
                      <input
                        id="provider-api-key-only-input"
                        autoFocus
                        type={keyOnlyShow ? 'text' : 'password'}
                        data-testid="provider-api-key-input"
                        value={keyOnlyValue}
                        onChange={(e) => setKeyOnlyValue(e.target.value)}
                        placeholder={apiKeyTarget.placeholder || 'sk-...'}
                        className={cn(inputCls, fieldCls, 'pr-8 font-mono text-[12px]')}
                      />
                      <button
                        type="button"
                        onClick={() => setKeyOnlyShow((v) => !v)}
                        aria-label={keyOnlyShow ? t('models.hideKeyLabel') : t('models.showKeyLabel')}
                        className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                      >
                        {keyOnlyShow ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      </button>
                    </div>
                    {keyOnlyError ? (
                      <p data-testid="provider-api-key-error" className="mt-1 text-[11px] text-destructive">
                        {keyOnlyError}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      className={btnOutline}
                      onClick={() => {
                        setApiKeyTarget(null)
                        setKeyOnlyValue('')
                        setKeyOnlyError(null)
                      }}
                    >
                      {t('models.close')}
                    </button>
                    <button
                      type="submit"
                      data-testid="confirm-api-key-btn"
                      disabled={!keyOnlyValue.trim() || keyOnlySaving}
                      className={cn(btnPrimary, 'disabled:opacity-45')}
                    >
                      <Plus className="mr-1 inline h-3 w-3" strokeWidth={2} />
                      {t('models.sdkAddProvider')}
                    </button>
                  </div>
                </div>
              ) : (
                // Keep the rail hit area inside each row's px-2.5 padding, clear of the action button.
                <OverlayScrollHost
                  className="[--scrollbar-rail-hit:0.625rem]"
                  scrollClassName="min-h-[260px] max-h-[260px] space-y-1"
                >
                  {authLoading || visibleListCount === 0 ? (
                    <div
                      data-testid="provider-auth-empty"
                      className="flex min-h-[260px] flex-col items-center justify-center px-2 py-4 text-center text-[12px] text-muted-foreground"
                    >
                      {authEmptyText}
                    </div>
                  ) : category === 'subscription' ? (
                    subscriptionRows.map((row) => (
                      <div key={row.id} className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-1.5">
                        <ProviderIcon id={row.id} size={20} />
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-foreground/15" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[12.5px] text-foreground">{row.name || row.id}</span>
                            <span className="shrink-0 font-mono text-[10.5px] text-foreground-secondary/70">{row.id}</span>
                          </div>
                          <div className="truncate text-[11px] text-foreground-secondary/75">{row.oauth}</div>
                        </div>
                        <button
                          type="button"
                          className={cn(btnOutline, 'shrink-0')}
                          onClick={() => {
                            onClose()
                            showAuth('login', row.id, 'oauth')
                          }}
                        >
                          {t('models.sdkSignInOAuth')}
                        </button>
                      </div>
                    ))
                  ) : (
                    apiKeyTargets.map((target) => (
                      <div
                        key={target.id}
                        data-testid={`api-key-provider-${target.id}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => selectApiKeyTarget(target)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            selectApiKeyTarget(target)
                          }
                        }}
                        className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/60 px-2.5 py-1.5 hover:bg-[var(--bg-hover)]"
                      >
                        <ProviderIcon id={target.id} size={20} />
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-foreground/15" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[12.5px] text-foreground">{target.name}</span>
                            <span className="shrink-0 font-mono text-[10.5px] text-foreground-secondary/70">{target.id}</span>
                          </div>
                          {target.description ? (
                            <div className="truncate text-[11px] text-foreground-secondary/75">{target.description}</div>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className={cn(btnOutline, 'shrink-0')}
                          onClick={(e) => {
                            e.stopPropagation()
                            selectApiKeyTarget(target)
                          }}
                        >
                          {t('models.sdkAddProvider')}
                        </button>
                      </div>
                    ))
                  )}
                </OverlayScrollHost>
              )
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

          {/* Built-in SDK provider merge notice (no isolated-ID detour). */}
          {mergesBuiltIn && (
            <div
              data-testid="provider-builtin-merge-notice"
              className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/[0.06] px-3 py-2 text-[11.5px] leading-relaxed text-foreground-secondary"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
              <span>{t('models.sdkMergeNotice', { key: keyValidation.key })}</span>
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
                {t('models.labelBaseUrl')} {!mergesBuiltIn ? <span className="text-destructive">*</span> : null}
              </label>
              <input
                type="text"
                data-testid="new-provider-baseurl-input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={initialPreset.baseUrlPlaceholder || 'https://api.example.com/v1'}
                className={cn(inputCls, fieldCls, 'font-mono text-[12px]')}
              />
              {missingBuiltInCredential ? (
                <p data-testid="builtin-credential-hint" className="mt-1 text-[11px] text-muted-foreground">
                  {t('models.builtinCredentialHint')}
                </p>
              ) : null}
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
                  disabled={!keyValidation.ok || missingBaseUrl || missingBuiltInCredential}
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

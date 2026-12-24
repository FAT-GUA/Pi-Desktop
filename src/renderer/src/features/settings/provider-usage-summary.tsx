import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { isProviderUsageId, type ProviderUsageResult, type UsageBucket, type UsageMetric } from '@shared/provider-usage'
import { btnCompact } from './settings-controls'

const STORAGE_PREFIX = 'pi-desktop:provider-usage:'

function formatBucket(bucket: UsageBucket, availableLabel: string): string {
  if (bucket.unit === 'percent') {
    const remaining = bucket.remaining ?? (bucket.used !== undefined ? 100 - bucket.used : undefined)
    if (remaining !== undefined) return `${Math.round(remaining)}% ${availableLabel}`
    return '—'
  }
  const currency = bucket.currency ? `${bucket.currency} ` : ''
  if (bucket.unit === 'currency') {
    const used = bucket.used ?? (bucket.limit !== undefined && bucket.remaining !== undefined ? bucket.limit - bucket.remaining : undefined)
    if (bucket.limit !== undefined) return `${used !== undefined ? used.toFixed(2) : '?'} / ${bucket.limit.toFixed(2)} ${bucket.currency ?? ''}`.trim()
    if (bucket.remaining !== undefined) return `${currency}${bucket.remaining.toFixed(2)} ${availableLabel}`
    return used !== undefined ? `${currency}${used.toFixed(2)}` : '—'
  }
  if (bucket.limit !== undefined) return `${bucket.used ?? 0} / ${bucket.limit}`
  if (bucket.remaining !== undefined) return `${bucket.remaining} ${availableLabel}`
  return '—'
}

function formatMetric(metric: UsageMetric): string {
  if (typeof metric.value === 'string') return metric.value
  if (metric.unit === 'currency') {
    const prefix = metric.currency ? `${metric.currency} ` : ''
    return `${prefix}${Number(metric.value).toFixed(2)}`
  }
  return String(metric.value)
}

const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** Provider subscription / balance usage panel (query on demand). */
export function ProviderUsageSummary({ providerId, enabled }: { providerId: string; enabled: boolean }) {
  if (!isProviderUsageId(providerId)) return null
  return <ProviderUsageContent providerId={providerId} enabled={enabled} />
}

function ProviderUsageContent({ providerId, enabled }: { providerId: string; enabled: boolean }) {
  const { t } = useTranslation('settings')
  const [snapshot, setSnapshot] = useState<ProviderUsageResult | null>(null)
  const [querying, setQuerying] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    try {
      const cached = localStorage.getItem(`${STORAGE_PREFIX}${providerId}`)
      if (cached) {
        const parsed = JSON.parse(cached) as ProviderUsageResult
        if (parsed?.status === 'ready' && parsed.report) setSnapshot(parsed)
      }
    } catch {
      /* ignore corrupted cache */
    }
  }, [providerId])

  const query = useCallback(async () => {
    setQuerying(true)
    setError(null)
    try {
      const result = await ipcClient.invoke('providerUsage.query', { providerId })
      if (result?.status === 'ready' && result.report) {
        setSnapshot(result)
        try {
          localStorage.setItem(`${STORAGE_PREFIX}${providerId}`, JSON.stringify(result))
        } catch { /* storage unavailable */ }
      } else if (result?.status === 'auth-unavailable') {
        setError(t('models.providerUsage.authUnavailable'))
      } else {
        setError(result?.message || t('models.providerUsage.queryFailed'))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('models.providerUsage.queryFailed'))
    } finally {
      setQuerying(false)
    }
  }, [providerId, t])

  const report = snapshot?.status === 'ready' ? snapshot.report : undefined

  return (
    <div className="mt-2 space-y-1.5 rounded-md border border-border/50 bg-[var(--bg-base)]/60 px-3 py-2 pl-[32px]" data-testid={`provider-usage-${providerId}`}>
      <div className="flex items-center gap-2">
        <span className="text-[12px] font-medium text-foreground">{t('models.providerUsage.title')}</span>
        <button
          type="button"
          className={`${btnCompact} inline-flex h-6 items-center gap-1 px-1.5`}
          onClick={() => void query()}
          disabled={!enabled || querying}
          title={querying ? t('models.providerUsage.refreshing') : t('models.providerUsage.refresh')}
        >
          <RefreshCw className={`h-3 w-3 ${querying ? 'animate-spin' : ''}`} />
          <span>{querying ? t('models.providerUsage.refreshing') : t('models.providerUsage.refresh')}</span>
        </button>
        {report ? (
          <span className="text-[10.5px] text-foreground-secondary/70">{t('models.providerUsage.updated', { time: fmtTime(report.capturedAt) })}</span>
        ) : null}
      </div>
      {!report && !error ? (
        <div className="text-[11.5px] text-foreground-secondary/70">{t('models.providerUsage.notQueried')}</div>
      ) : null}
      {error ? <div className="text-[11.5px] text-destructive">{error}</div> : null}
      {report ? (
        <div className="grid grid-cols-[minmax(90px,160px)_minmax(0,1fr)] gap-x-3 gap-y-1 text-[11.5px]">
          {report.buckets.map((bucket) => (
            <div key={bucket.id} className="contents">
              <span className="truncate font-mono text-foreground-secondary" title={bucket.label}>
                {bucket.groupLabel ? `${bucket.groupLabel} / ${bucket.label}` : bucket.label}
              </span>
              <span className="truncate font-mono text-foreground">{formatBucket(bucket, t('models.providerUsage.available'))}</span>
            </div>
          ))}
          {report.metrics.map((metric) => (
            <div key={metric.id} className="contents">
              <span className="truncate font-mono text-foreground-secondary" title={metric.label}>{metric.label}</span>
              <span className="truncate font-mono text-foreground">{formatMetric(metric)}</span>
            </div>
          ))}
        </div>
      ) : null}
      {report?.notes?.length ? (
        <div className="text-[10.5px] text-foreground-secondary/70">{report.notes.join(' ')}</div>
      ) : null}
    </div>
  )
}

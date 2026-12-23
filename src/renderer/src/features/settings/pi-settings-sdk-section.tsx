import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from '@renderer/components/icons'
import { versionAtLeast } from './pi-settings-form-sections'
import { cn } from '@renderer/lib/utils'
import { btnOutline, btnPrimary, selectCls } from './settings-controls'
import { type PiInfo, type SdkStatus } from './pi-settings-shared'

/**
 * 运行时：只保留终端安装的 Pi（~/.local 等用户级全局安装）。
 * 未检测到时可直接在应用内下载安装；已安装时可在应用内选择版本升级。
 */
export function PiSettingsSdkSection({
  sdkStatus,
  registry,
  selectedVersion,
  setSelectedVersion,
  installing,
  installOutput,
  onInstall,
  isWslRuntime = false,
}: {
  info?: PiInfo | null
  sdkStatus: SdkStatus | null
  registry: { versions: string[]; latest: string | null } | null
  envTarget?: 'builtin' | 'global'
  setEnvTarget?: (v: 'builtin' | 'global') => void
  selectedVersion: string
  setSelectedVersion: (v: string) => void
  installing: boolean
  switching?: boolean
  installOutput: string[]
  onSwitchEnv?: (target: 'builtin' | 'global') => void
  onInstall: () => void
  isWslRuntime?: boolean
}) {
  const { t } = useTranslation()
  const installedVersion = sdkStatus?.runtimeVersion || sdkStatus?.userVersion || null
  const latest = registry?.latest || null
  const outdated = !!latest && !!installedVersion && !versionAtLeast(installedVersion, latest)
  const [expanded, setExpanded] = useState(false)
  const busy = installing || installOutput.length > 0
  const open = expanded || busy || !installedVersion
  const chosen = selectedVersion || latest || ''

  return (
    <div className="pi-runtime">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="text-[13.5px] font-medium text-foreground">{t('settings:pi.runtimeVersions')}</div>
          <p className="mt-0.5 text-[12px] leading-[1.55] text-foreground-secondary">{t('settings:pi.runtimeVersionsDesc')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] text-foreground-secondary">
            {installedVersion ? (
              <>
                <span className="font-mono text-foreground">{installedVersion}</span>
              </>
            ) : (
              <span className="text-foreground-secondary/75">{t('settings:pi.notDetected')}</span>
            )}
          </span>
          {outdated ? (
            <span className="settings-badge" data-tone="warn">{t('settings:pi.updateAvailable', { version: latest })}</span>
          ) : latest && installedVersion ? (
            <span className="text-[11.5px] text-foreground-tertiary">{t('settings:pi.registryLatestValue', { version: latest })}</span>
          ) : null}
          <button
            type="button"
            className={cn(btnOutline, 'inline-flex items-center gap-1')}
            aria-expanded={open}
            disabled={busy}
            onClick={() => setExpanded((v) => !v)}
          >
            <ChevronRight className="chevron-expand h-3 w-3" data-open={open ? 'true' : 'false'} />
            {t('settings:pi.manageVersions')}
          </button>
        </div>
      </div>

      {open ? (
        <>
          {isWslRuntime ? (
            <div className="mt-2 text-xs text-sky-600 dark:text-sky-400">{t('settings:pi.wslModeHint')}</div>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select
                className={cn(selectCls, 'min-w-[9rem]')}
                aria-label={installedVersion ? t('settings:pi.upgradeEnv') : t('settings:pi.runtimeInstall')}
                value={chosen}
                disabled={installing}
                onChange={(e) => setSelectedVersion(e.target.value)}
              >
                <option value="">{t('settings:pi.selectVersion')}</option>
                {(registry?.versions || [])
                  .slice()
                  .reverse()
                  .map((v) => (
                    <option key={v} value={v}>
                      {v}
                      {v === registry?.latest ? ` ${t('settings:pi.latest')}` : ''}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className={btnPrimary}
                disabled={installing || !chosen}
                onClick={onInstall}
              >
                {installing
                  ? t('settings:pi.installing')
                  : !installedVersion
                    ? t('settings:pi.runtimeInstall')
                    : t('settings:pi.upgradeSwitch')}
              </button>
            </div>
          )}
          {(installing || installOutput.length > 0) && (
            <pre className="mt-3 max-h-40 overflow-auto rounded-lg bg-[var(--bg-2)] p-2.5 font-mono text-2xs whitespace-pre-wrap text-muted-foreground">
              {installOutput.join('\n')}
              {installing ? '\n…' : ''}
            </pre>
          )}
        </>
      ) : null}
    </div>
  )
}

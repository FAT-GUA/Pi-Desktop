import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { ConfirmDialog } from './confirm-dialog'
import { versionAtLeast } from './pi-settings-form-sections'
import { btnDanger, btnOutline, btnPrimary, selectCls } from './settings-controls'
import { type PiInfo, type SdkStatus } from './pi-settings-shared'

/**
 * Runtime + managed npm controls. npm is only installed from its explicit button; runtime
 * install/upgrade requires npm to be installed first, and uninstall is limited to app-managed
 * runtimes/npm.
 */
export function PiSettingsSdkSection({
  sdkStatus,
  registry,
  selectedVersion,
  setSelectedVersion,
  installing,
  switching = false,
  installOutput,
  onInstall,
  onInstallNpm,
  onUpgradeNpm,
  onUninstallNpm,
  onUninstallRuntime,
  installingNpm = false,
  upgradingNpm = false,
  uninstallingNpm = false,
  uninstallingRuntime = false,
  actionError = null,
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
  onInstallNpm?: () => void
  onUpgradeNpm?: () => void
  onUninstallNpm?: () => void
  onUninstallRuntime?: () => void
  installingNpm?: boolean
  upgradingNpm?: boolean
  uninstallingNpm?: boolean
  uninstallingRuntime?: boolean
  actionError?: string | null
  isWslRuntime?: boolean
}) {
  const { t } = useTranslation()
  const [confirm, setConfirm] = useState<'npm' | 'runtime' | null>(null)
  const installedVersion = sdkStatus?.runtimeVersion || sdkStatus?.userVersion || null
  const latest = registry?.latest || null
  const outdated = !!latest && !!installedVersion && !versionAtLeast(installedVersion, latest)
  const npmInstalled = sdkStatus?.npm?.installed ?? sdkStatus?.npmAvailable === true
  const npmVersion = sdkStatus?.npm?.version ?? sdkStatus?.npmVersion ?? null
  const npmManaged = sdkStatus?.npm?.managed ?? sdkStatus?.npmManaged ?? npmInstalled
  const canUpgradeNpm = npmInstalled && npmManaged
  const npmExternal = npmInstalled && !npmManaged
  const runtimeManaged = sdkStatus?.runtimeManaged
    ?? (sdkStatus?.active?.kind === 'user' && !!installedVersion)
  const chosen = selectedVersion || latest || ''
  const busy = installing || installingNpm || upgradingNpm || uninstallingNpm || uninstallingRuntime || switching
  const showRuntimeControls = !isWslRuntime && npmInstalled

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
              <span className="font-mono text-foreground">{installedVersion}</span>
            ) : (
              <span className="text-foreground-secondary/75">{t('settings:pi.notDetected')}</span>
            )}
          </span>
          {outdated ? (
            <span className="settings-badge" data-tone="warn">{t('settings:pi.updateAvailable', { version: latest })}</span>
          ) : latest && installedVersion ? (
            <span className="text-[11.5px] text-foreground-tertiary">{t('settings:pi.registryLatestValue', { version: latest })}</span>
          ) : null}
        </div>
      </div>

      {isWslRuntime ? (
        <div className="mt-2 text-xs text-sky-600 dark:text-sky-400">{t('settings:pi.wslModeHint')}</div>
      ) : (
        <>
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border border-border/50 bg-background/40 px-3 py-2"
            data-pi-slot="runtime-npm"
          >
            <div className="min-w-0">
              <div className="text-[12.5px] font-medium text-foreground">npm</div>
              <p className="mt-0.5 text-[12px] leading-[1.5] text-foreground-secondary">
                {npmInstalled
                  ? t('settings:pi.npmInstalledDesc', { version: npmVersion || '' })
                  : t('settings:pi.npmMissingDesc')}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {!npmInstalled ? (
                <button
                  type="button"
                  className={cn(btnPrimary, 'text-xs')}
                  disabled={busy}
                  onClick={() => onInstallNpm?.()}
                  data-pi-slot="runtime-npm-install"
                >
                  {installingNpm ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {installingNpm ? t('settings:pi.npmInstalling') : t('settings:pi.npmInstall')}
                </button>
              ) : canUpgradeNpm ? (
                <>
                  <button
                    type="button"
                    className={cn(btnOutline, 'text-xs')}
                    disabled={busy}
                    onClick={() => onUpgradeNpm?.()}
                    data-pi-slot="runtime-npm-upgrade"
                  >
                    {upgradingNpm ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    {upgradingNpm ? t('settings:pi.npmUpgrading') : t('settings:pi.npmUpgrade')}
                  </button>
                  <button
                    type="button"
                    className={cn(btnOutline, 'text-xs')}
                    disabled={busy}
                    onClick={() => setConfirm('npm')}
                    data-pi-slot="runtime-npm-uninstall"
                  >
                    {uninstallingNpm ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    {uninstallingNpm ? t('settings:pi.npmUninstalling') : t('settings:pi.npmUninstall')}
                  </button>
                </>
              ) : null}
            </div>
          </div>

          {!npmInstalled ? (
            <p className="mt-2 text-[11.5px] leading-[1.5] text-foreground-secondary/85" data-pi-slot="runtime-npm-required">
              {t('settings:pi.npmRequiredForRuntime')}
            </p>
          ) : null}

          {npmExternal ? (
            <p className="mt-2 text-[11.5px] leading-[1.5] text-foreground-secondary/85" data-pi-slot="runtime-npm-external-hint">
              {t('settings:pi.npmExternalHint')}
            </p>
          ) : null}

          {showRuntimeControls ? (
            <div className="mt-3 flex flex-wrap items-center gap-2" data-pi-slot="runtime-controls">
              <select
                className={cn(selectCls, 'min-w-[9rem]')}
                aria-label={installedVersion ? t('settings:pi.upgradeEnv') : t('settings:pi.runtimeInstall')}
                value={chosen}
                disabled={busy}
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
                disabled={busy || !chosen}
                onClick={onInstall}
                data-pi-slot="runtime-install"
              >
                {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {installing
                  ? t('settings:pi.installing')
                  : installedVersion
                    ? t('settings:pi.upgradeSwitch')
                    : t('settings:pi.runtimeInstall')}
              </button>
              {installedVersion ? (
                <button
                  type="button"
                  className={btnDanger}
                  disabled={busy || !runtimeManaged}
                  title={!runtimeManaged ? t('settings:pi.runtimeExternalHint') : undefined}
                  onClick={() => setConfirm('runtime')}
                  data-pi-slot="runtime-uninstall"
                >
                  {uninstallingRuntime ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  {uninstallingRuntime ? t('settings:pi.runtimeUninstalling') : t('settings:pi.runtimeUninstall')}
                </button>
              ) : null}
            </div>
          ) : null}

          {showRuntimeControls && installedVersion && !runtimeManaged ? (
            <p className="mt-2 text-[11.5px] leading-[1.5] text-foreground-secondary/85" data-pi-slot="runtime-external-hint">
              {t('settings:pi.runtimeExternalHint')}
            </p>
          ) : null}

          {actionError ? (
            <div
              role="alert"
              className="mt-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[12px] text-destructive"
              data-pi-slot="runtime-error"
            >
              {actionError}
            </div>
          ) : null}
        </>
      )}

      {(installing || installingNpm || upgradingNpm || installOutput.length > 0) && (
        <pre className="mt-3 max-h-40 overflow-auto rounded-lg bg-[var(--bg-2)] p-2.5 font-mono text-2xs whitespace-pre-wrap text-muted-foreground">
          {installOutput.join('\n')}
          {installing || installingNpm || upgradingNpm ? '\n…' : ''}
        </pre>
      )}

      <ConfirmDialog
        open={confirm === 'npm'}
        destructive
        title={t('settings:pi.npmUninstallConfirmTitle')}
        message={t('settings:pi.npmUninstallConfirmMessage')}
        confirmLabel={t('settings:pi.npmUninstall')}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null)
          onUninstallNpm?.()
        }}
      />
      <ConfirmDialog
        open={confirm === 'runtime'}
        destructive
        title={t('settings:pi.runtimeUninstallConfirmTitle')}
        message={t('settings:pi.runtimeUninstallConfirmMessage')}
        confirmLabel={t('settings:pi.runtimeUninstall')}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null)
          onUninstallRuntime?.()
        }}
      />
    </div>
  )
}

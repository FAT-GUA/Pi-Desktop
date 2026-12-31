import { NumberInput } from '@renderer/components/ui/number-input'
import { useState, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import { ipcClient } from '@renderer/lib/ipc-client'
import { isLinux, isWindows } from '@renderer/lib/platform'
import { showAppUpdateDialog } from '@renderer/lib/app-update-notify'

import { useSettingsDraft } from '@renderer/features/settings/settings-draft-context'
import { isSandboxPath } from '@renderer/features/workspace/project-sidebar-types'
import { PiSettingsPanel } from '@renderer/features/settings/pi-settings-panel'
import { RuntimeSettingsPanel } from '@renderer/features/settings/runtime-settings-panel'
import { SessionWorkersSection } from '@renderer/features/settings/session-workers-section'
import { SettingsPageHeader } from '@renderer/features/settings/settings-shell'
import { Seg, SettingRow, SettingsSection } from '@renderer/features/settings/settings-page-shared'
import { btnOutline, numberInputCls } from '@renderer/features/settings/settings-controls'
import { Switch } from '@renderer/components/ui/switch'
import { Folder, Sparkles } from '@renderer/components/icons'
import { formatShortcut, type ShortcutId } from '@renderer/lib/shortcut-bindings'

function ShortcutBindingsRow() {
  const { t } = useTranslation()
  const { draft: { shortcutBindings: bindings }, setShortcutBindings } = useSettingsDraft()
  const [listen, setListen] = useState<ShortcutId | null>(null)
  const ids: ShortcutId[] = ['commandPalette', 'shortcuts', 'completionNotification']
  return (
    <div className="space-y-2">
      {ids.map((id) => (
        <SettingRow
          key={id}
          label={t(`common:shortcuts.${id === 'shortcuts' ? 'thisSheet' : id}`)}
          description={t('common:shortcuts.navOnly')}
        >
          <button
            type="button"
            aria-label={t(`common:shortcuts.${id === 'shortcuts' ? 'thisSheet' : id}`)}
            aria-pressed={listen === id}
            className={`${btnOutline} min-w-[120px] font-mono text-xs`}
            onClick={() => setListen(id)}
            onBlur={() => setListen(null)}
            onKeyDown={(e) => {
              if (listen !== id) return
              e.preventDefault()
              e.stopPropagation()
              if (e.key === 'Escape') { setListen(null); return }
              if (['Control', 'Meta', 'Shift', 'Alt'].includes(e.key) || e.repeat) return
              const next = {
                ...bindings,
                [id]: {
                  key: e.key.toLowerCase(),
                  ctrl: e.ctrlKey || e.metaKey,
                  meta: e.ctrlKey || e.metaKey,
                  shift: e.shiftKey,
                  alt: e.altKey,
                },
              }
              setShortcutBindings(next)
              setListen(null)
            }}
          >
            {listen === id ? t('common:shortcuts.listen') : <kbd>{formatShortcut(bindings[id])}</kbd>}
          </button>
        </SettingRow>
      ))}
    </div>
  )
}

function CacheWarmingSetting() {
  const { t } = useTranslation()
  const { draft, setCacheWarming } = useSettingsDraft()
  return (
    <SettingsSection title={t('settings:pi.cacheWarming')} description={t('settings:pi.cacheWarmingDesc')}>
      <SettingRow label={t('settings:pi.cacheWarming')}>
        <Seg
          value={draft.cacheWarming}
          onChange={setCacheWarming}
          options={[
            { id: 'streaming', label: t('settings:pi.cacheWarmingStreaming') },
            { id: 'idle', label: t('settings:pi.cacheWarmingIdle') },
            { id: 'off', label: t('settings:pi.cacheWarmingOff') },
          ]}
        />
      </SettingRow>
    </SettingsSection>
  )
}

const DND_PRESETS = [
  { minutes: 3, key: '3m' },
  { minutes: 30, key: '30m' },
  { minutes: 60, key: '1h' },
] as const

export function GeneralSettings() {
  const { t } = useTranslation()
  const traySupported = isLinux || isWindows
  const {
    draft,
    setAutoOpenLastProject,
    setSleepBlockWhileRunning,
    setCloseToTray,
    setSidebarActiveSessionsDrawer,
    setRecentProjectsFixedOrder,
    setAutoCheckRegistryUpdates,
    setIncludePrereleaseUpdates,
    setLanguage,
    setAlertSoundEnabled,
    setAlertNotificationEnabled,
    setAlertOnExtensionUi,
    setAlertOnRunIdle,
    setAlertOnBackgroundRunIdle,
    setAlertOnRunFailed,
    setCompletionNotificationTimeoutSeconds,
    setCompletionNotificationPreview,
    setCompletionNotificationOnlyWhenUnfocused,
    setCompletionNotificationDndMinutes,
    setCompletionNotificationDelivery,
  } = useSettingsDraft()
  const dndUntil = draft.completionNotificationDndUntil
  const dndPreset = dndUntil
    ? DND_PRESETS.find(({ minutes }) => Math.abs(dndUntil - Date.now() - minutes * 60_000) < 5_000)
    : null
  const [recentProjects, setRecentProjects] = useState<string[]>([])
  const [updateCheck, setUpdateCheck] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [appVersion, setAppVersion] = useState('')
  useEffect(() => {
    let alive = true
    void ipcClient
      .invoke('desktop.appName')
      .then((res: { version?: string } | null) => {
        if (alive && res?.version) setAppVersion(res.version)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const [testingAlert, setTestingAlert] = useState(false)
  const [alertTestFeedback, setAlertTestFeedback] = useState<'sent' | 'failed' | null>(null)
  const updateCheckAttemptRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      updateCheckAttemptRef.current += 1
    }
  }, [])

  useEffect(() => {
    const loadRecentProjects = () => {
      ipcClient.invoke('settings.get', { key: 'recentProjects' }).then((res) => {
        if (!mountedRef.current) return
        if (Array.isArray(res?.settings?.recentProjects)) {
          setRecentProjects(res.settings.recentProjects.filter((p: string) => !isSandboxPath(p)))
        }
      })
    }
    loadRecentProjects()
    const onSettingsChanged = (event: Event) => {
      const detail = (event as CustomEvent).detail as { key?: string } | undefined
      if (!detail?.key || detail.key === 'recentProjects') {
        loadRecentProjects()
      }
    }
    window.addEventListener('pi-desktop:settings-changed', onSettingsChanged)
    return () => window.removeEventListener('pi-desktop:settings-changed', onSettingsChanged)
  }, [])

  const handleCheckUpdate = async () => {
    const attempt = ++updateCheckAttemptRef.current
    setCheckingUpdate(true)
    setUpdateCheck(null)

    try {
      const result = await ipcClient.invoke('app.checkUpdate', {})
      if (!mountedRef.current || attempt !== updateCheckAttemptRef.current) return

      if (result.status === 'available') {
        setUpdateCheck(
          t('settings:general.updateHasNew', {
            version: result.update.latestVersion,
            current: result.update.currentVersion,
          }),
        )
        showAppUpdateDialog(result.update)
      } else if (result.status === 'up-to-date') {
        setUpdateCheck(t('settings:general.updateLatest', { version: result.latestVersion }))
      } else {
        setUpdateCheck(t('settings:general.updateCheckFailed'))
      }
      setCheckingUpdate(false)
    } catch {
      if (!mountedRef.current || attempt !== updateCheckAttemptRef.current) return
      setUpdateCheck(t('settings:general.updateCheckFailed'))
      setCheckingUpdate(false)
    }
  }

  const handleTestAlert = async () => {
    setTestingAlert(true)
    setAlertTestFeedback(null)
    try {
      const result = await ipcClient.invoke('alerts.test', {})
      setAlertTestFeedback(result?.ok === false ? 'failed' : 'sent')
    } catch {
      setAlertTestFeedback('failed')
    } finally {
      setTestingAlert(false)
    }
  }

  return (
    <div className="space-y-8">
      <SettingsPageHeader title={t('settings:general.title')} description={t('settings:general.description')} />

      <SettingsSection title={t('settings:general.startup')}>
        <SettingRow label={t('settings:general.openLastProject')} description={t('settings:general.openLastProjectDesc')}>
          <Switch checked={draft.autoOpenLastProject} onCheckedChange={setAutoOpenLastProject} />
        </SettingRow>
        <SettingRow
          label={t('settings:general.preventSleepWhileRunning')}
          description={t('settings:general.preventSleepWhileRunningDesc')}
        >
          <Switch checked={draft.sleepBlockWhileRunning} onCheckedChange={setSleepBlockWhileRunning} />
        </SettingRow>
        <SettingRow label={t('settings:general.closeBehavior')} description={!traySupported ? t('settings:general.closeBehaviorUnsupported') : undefined}>
          <Seg
            value={draft.closeToTray ? 'tray' : 'close'}
            onChange={(id) => setCloseToTray(id === 'tray')}
            disabled={!traySupported}
            options={[
              { id: 'close', label: t('settings:general.closeApplication') },
              { id: 'tray', label: t('settings:general.minimizeToTray') },
            ]}
          />
        </SettingRow>
        <SettingRow
          label={t('settings:general.autoCheckUpdate')}
          description={t('settings:general.autoCheckUpdateDesc')}
        >
          <Switch checked={draft.autoCheckRegistryUpdates} onCheckedChange={setAutoCheckRegistryUpdates} />
        </SettingRow>
        <SettingRow
          label={t('settings:general.prerelease')}
          description={t('settings:general.prereleaseDesc')}
        >
          <Switch checked={draft.includePrereleaseUpdates} onCheckedChange={setIncludePrereleaseUpdates} />
        </SettingRow>
        <SettingRow label={t('settings:general.appVersion')} description={t('settings:general.appVersionDesc')}>
          <div className="flex flex-col items-start gap-1 sm:items-end">
            <div className="flex items-center gap-2">
              {appVersion ? (
                <span className="mr-1 font-mono text-[12px] tabular-nums text-foreground-secondary" data-testid="app-version">
                  v{appVersion}
                </span>
              ) : null}
              <button
                type="button"
                aria-busy={checkingUpdate}
                onClick={() => void handleCheckUpdate()}
                className={btnOutline}
              >
                {checkingUpdate ? t('settings:general.checking') : t('settings:general.checkUpdate')}
              </button>
              <button
                type="button"
                onClick={() =>
                  void ipcClient.invoke('app.openRelease', { url: 'https://github.com/FAT-GUA/Pi-Desktop' })
                }
                className={btnOutline}
                title={t('settings:general.openGitHub')}
              >
                {t('settings:general.openGitHub')}
              </button>
            </div>
            {updateCheck && (
              <span className="max-w-[220px] text-xs text-muted-foreground/70 sm:text-right">{updateCheck}</span>
            )}
          </div>
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title={t('settings:general.alert')}
        description={t('settings:general.alertSectionDesc')}
      >
        <SettingRow label={t('settings:general.alertSound')} description={t('settings:general.alertSoundDesc')}>
          <Switch checked={draft.alertSoundEnabled} onCheckedChange={setAlertSoundEnabled} />
        </SettingRow>
        <SettingRow label={t('settings:general.alertNotification')} description={t('settings:general.alertNotificationDesc')}>
          <Switch checked={draft.alertNotificationEnabled} onCheckedChange={setAlertNotificationEnabled} />
        </SettingRow>
        {typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? (
          <p className="px-1 pb-2 text-[11px] text-muted-foreground">{t('settings:general.macNotifyHint')}</p>
        ) : null}
        <SettingRow
          label={t('settings:general.alertOnExtensionUi')}
          description={t('settings:general.alertOnExtensionUiDesc')}
        >
          <Switch checked={draft.alertOnExtensionUi} onCheckedChange={setAlertOnExtensionUi} />
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title={t('settings:general.completionAlert')}
        description={t('settings:general.completionAlertDesc')}
      >
        <SettingRow label={t('settings:general.alertOnRunIdle')} description={t('settings:general.alertOnRunIdleDesc')}>
          <Switch checked={draft.alertOnRunIdle} onCheckedChange={setAlertOnRunIdle} />
        </SettingRow>
        <SettingRow
          label={t('settings:general.alertOnBackgroundRunIdle')}
          description={t('settings:general.alertOnBackgroundRunIdleDesc')}
        >
          <Switch checked={draft.alertOnBackgroundRunIdle} onCheckedChange={setAlertOnBackgroundRunIdle} />
        </SettingRow>
        <SettingRow label={t('settings:general.alertOnRunFailed')} description={t('settings:general.alertOnRunFailedDesc')}>
          <Switch checked={draft.alertOnRunFailed} onCheckedChange={setAlertOnRunFailed} />
        </SettingRow>
        <SettingRow
          label={t('settings:general.alertOnlyUnfocused')}
          description={t('settings:general.alertOnlyUnfocusedDesc')}
        >
          <Switch
            checked={draft.completionNotificationOnlyWhenUnfocused}
            onCheckedChange={setCompletionNotificationOnlyWhenUnfocused}
          />
        </SettingRow>
        <SettingRow label={t('settings:general.alertPreview.label')} description={t('settings:general.alertPreviewDesc')}>
          <Seg
            value={draft.completionNotificationPreview}
            onChange={setCompletionNotificationPreview}
            options={(['response', 'fixed'] as const).map((id) => ({
              id, label: t(`settings:general.alertPreview.${id}`),
            }))}
          />
        </SettingRow>
        <SettingRow label={t('settings:general.alertDelivery.label')} description={t('settings:general.alertDeliveryDesc')}>
          <Seg
            value={draft.completionNotificationDelivery}
            onChange={setCompletionNotificationDelivery}
            options={(['auto', 'custom', 'system'] as const).map((id) => ({
              id, label: t(`settings:general.alertDelivery.${id}`),
            }))}
          />
        </SettingRow>
        <SettingRow label={t('settings:general.alertTimeout')} description={t('settings:general.alertTimeoutDesc')}>
          <NumberInput
            min={5}
            max={60}
            step={1}
            value={draft.completionNotificationTimeoutSeconds}
            onChange={(e) => {
              const n = Number(e.target.value)
              if (!Number.isFinite(n)) return
              setCompletionNotificationTimeoutSeconds(n)
            }}
            className={numberInputCls}
          />
        </SettingRow>
        <SettingRow label={t('settings:general.alertDnd.label')} description={t('settings:general.alertDndDesc')}>
          <Seg
            value={dndUntil ? String(dndPreset?.minutes ?? '') : 'off'}
            onChange={(id) => setCompletionNotificationDndMinutes(id === 'off' ? null : Number(id))}
            options={[
              { id: 'off', label: t('settings:general.alertDnd.off') },
              ...DND_PRESETS.map(({ minutes, key }) => ({
                id: String(minutes), label: t(`settings:general.alertDnd.${key}`),
              })),
            ]}
          />
        </SettingRow>
        <SettingRow label={t('settings:general.alertTest')} description={t('settings:general.alertTestDesc')}>
          <div className="flex flex-col items-start gap-1.5 sm:items-end">
            <button
              type="button"
              className={cn(btnOutline, 'min-h-11')}
              aria-busy={testingAlert}
              disabled={testingAlert}
              onClick={() => void handleTestAlert()}
            >
              {testingAlert ? t('settings:general.alertTesting') : t('settings:general.alertTestAction')}
            </button>
            {alertTestFeedback ? (
              <span
                role="status"
                className={cn(
                  'text-xs',
                  alertTestFeedback === 'sent' ? 'text-[var(--success-semantic)]' : 'text-destructive',
                )}
              >
                {alertTestFeedback === 'sent'
                  ? t('settings:general.alertTestSent')
                  : t('settings:general.alertTestFailed')}
              </span>
            ) : null}
          </div>
        </SettingRow>
      </SettingsSection>

      <SessionWorkersSection />

      <CacheWarmingSetting />

      <SettingsSection title={t('settings:general.language')}>
        <SettingRow label={t('settings:general.language')} description={t('settings:general.languageDesc')}>
          <Seg
            value={draft.language}
            onChange={setLanguage}
            options={[
              { id: 'zh', label: t('settings:general.langZh') },
              { id: 'en', label: t('settings:general.langEn') },
              { id: 'ru', label: t('settings:general.langRu') },
              { id: 'ja', label: t('settings:general.langJa') },
            ]}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title={t('common:shortcuts.title')}>
        <ShortcutBindingsRow />
      </SettingsSection>


      <RuntimeSettingsPanel />

      <SettingsSection title={t('settings:general.recentProjects')}>
        <SettingRow
          label={t('settings:general.activeSessionsDrawer')}
          description={t('settings:general.activeSessionsDrawerDesc')}
        >
          <Switch checked={draft.sidebarActiveSessionsDrawer} onCheckedChange={setSidebarActiveSessionsDrawer} />
        </SettingRow>
        <SettingRow label={t('settings:general.fixedOrder')} description={t('settings:general.fixedOrderDesc')}>
          <Switch checked={draft.recentProjectsFixedOrder} onCheckedChange={setRecentProjectsFixedOrder} />
        </SettingRow>
        {recentProjects.length > 0 ? (
          <div className="max-h-64 space-y-1 overflow-y-auto py-3">
            {recentProjects.map((p) => (
              <div key={p} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-[var(--bg-hover)]">
                <Folder className="h-3 w-3 shrink-0 text-muted-foreground/50" strokeWidth={2} />
                <span className="truncate font-mono text-muted-foreground">{p}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-center py-6 text-center">
            <Sparkles className="h-4 w-4 text-muted-foreground/50" strokeWidth={1.5} />
            <p className="mt-2 text-sm text-muted-foreground/70">{t('settings:general.noRecentProjects')}</p>
            <p className="mt-0.5 text-xs text-muted-foreground/50">{t('settings:general.noRecentProjectsHint')}</p>
          </div>
        )}
      </SettingsSection>
    </div>
  )
}

export { AppearanceSettings } from './appearance-settings'

export function PiSettings() {
  return <PiSettingsPanel />
}

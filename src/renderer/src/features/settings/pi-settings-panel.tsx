import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { ipcClient, onAppEvent } from '@renderer/lib/ipc-client'
import { PROVIDER_AUTH_CHANGED_EVENT } from '@renderer/features/cli/cli-actions'
import { useUIStore } from '@renderer/stores/ui-store'
import { refreshComposerRunDisplay } from '@renderer/lib/composer-run-display'
import { useSettingsDirtySlice } from '@renderer/features/settings/use-settings-dirty-slice'
import { notifySettingsDirtyChanged } from '@renderer/features/settings/settings-dirty-registry'
import { useSettingsDraft } from '@renderer/features/settings/settings-draft-context'
import {
  settingsEqual,
  type PiInfo,
  type PiSettingsSnapshot,
  type SdkStatus,
} from './pi-settings-shared'
import { SettingsSearchContext, SettingsSection } from './settings-page-shared'
import { SettingsPageHeader, useSettingsPageActiveRef } from './settings-shell'
import { PiSettingsSdkSection } from './pi-settings-sdk-section'
import { PiSettingsFormSections, type PiSettingsGroup } from './pi-settings-form-sections'
import { PiSettingsEnvAuthRows } from './pi-settings-env-auth-rows'
import { SessionWorkersSection } from './session-workers-section'
import { savePiSettingsDraft } from './save-pi-settings'
import { ensureAvailableModels } from '@renderer/lib/available-models-cache'

export type { PiSettingsSnapshot } from './pi-settings-shared'

/**
 * Only keys the user changed on this page. The Models page edits defaults / thinking bindings
 * through the same settings file, so re-sending the whole snapshot would overwrite them.
 */
export function changedPiSettings(
  draft: PiSettingsSnapshot,
  baseline: PiSettingsSnapshot | null,
): PiSettingsSnapshot {
  if (!baseline) return draft
  const patch: PiSettingsSnapshot = {}
  for (const key of Object.keys(draft)) {
    if (JSON.stringify(draft[key] ?? null) !== JSON.stringify(baseline[key] ?? null)) {
      patch[key] = draft[key] === undefined ? null : draft[key]
    }
  }
  return patch
}

const PI_TABS = ['env', 'conversation', 'request', 'tools'] as const
type PiTab = (typeof PI_TABS)[number]
// Survives leaving and re-entering the page within one window.
let lastPiTab: PiTab = 'env'

export function PiSettingsPanel({ active = true }: { active?: boolean }) {
  const [saving, setSaving] = useState(false)
  const [pendingReadback, setPendingReadback] = useState(false)
  const activeRef = useSettingsPageActiveRef(active)
  const searching = useContext(SettingsSearchContext).trim().length > 0
  const [tab, setTab] = useState<PiTab>(lastPiTab)
  // While searching, every tab shows so matching rows can be found.
  const show = (key: PiTab) => searching || tab === key
  const { t } = useTranslation()
  const [info, setInfo] = useState<PiInfo | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [baseline, setBaseline] = useState<PiSettingsSnapshot | null>(null)
  const [draft, setDraft] = useState<PiSettingsSnapshot | null>(null)
  const [formEpoch, setFormEpoch] = useState(0)
  const [sdkStatus, setSdkStatus] = useState<SdkStatus | null>(null)
  const [registry, setRegistry] = useState<{ versions: string[]; latest: string | null } | null>(null)
  const [selectedVersion, setSelectedVersion] = useState('')
  const [installing, setInstalling] = useState(false)
  const [installOutput, setInstallOutput] = useState<string[]>([])
  const [switching, setSwitching] = useState(false)
  const [installingNpm, setInstallingNpm] = useState(false)
  const [upgradingNpm, setUpgradingNpm] = useState(false)
  const [uninstallingNpm, setUninstallingNpm] = useState(false)
  const [uninstallingRuntime, setUninstallingRuntime] = useState(false)
  const [runtimeActionError, setRuntimeActionError] = useState<string | null>(null)
  const runtimeActionRef = useRef(false)
  const sdkReloadSeq = useRef(0)
  const [envTarget, setEnvTarget] = useState<'builtin' | 'global'>('builtin')
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const { draft: settingsDraft } = useSettingsDraft()
  const isWslRuntime = settingsDraft?.agentRuntime?.mode === 'wsl' && !!settingsDraft?.agentRuntime?.distro

  // Keeps the shared model cache warm (Models page / composer picker read it).
  const loadModelsForDropdown = useCallback(async () => {
    if (activeRef.current) await ensureAvailableModels().catch(() => {})
  }, [])

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const [infoRes, settingsRes] = await Promise.all([
        ipcClient.invoke('pi.getInfo'),
        ipcClient.invoke('pi.settings.get'),
        loadModelsForDropdown(),
      ])
      if (signal.aborted) return
      setInfo(infoRes as PiInfo)
      if (settingsRes?.error) setLoadError(settingsRes.error)
      const snap = settingsRes?.settings ?? null
      setBaseline(snap)
      setDraft(snap ? { ...snap } : null)
      setFormEpoch((n) => n + 1)
    } catch (e: unknown) {
      if (!signal.aborted) setLoadError(e instanceof Error ? e.message : '')
    }
  }, [loadModelsForDropdown])

  // Returning to a retained controller (or previewing a language) must not reload its draft.
  useEffect(() => {
    if (!activeRef.current) return
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  useEffect(() => {
    if (active) void loadModelsForDropdown()
  }, [active, currentWorkspace, loadModelsForDropdown])

  useEffect(() => {
    if (!active) return
    const onAuthChanged = () => {
      void ipcClient
        .invoke('pi.getInfo')
        .then((res) => setInfo(res as PiInfo))
        .catch(() => {})
    }
    window.addEventListener(PROVIDER_AUTH_CHANGED_EVENT, onAuthChanged)
    return () => window.removeEventListener(PROVIDER_AUTH_CHANGED_EVENT, onAuthChanged)
  }, [active])

  useEffect(() => {
    if (!active) return
    const onVis = () => {
      if (document.visibilityState === 'visible') void loadModelsForDropdown()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [active, loadModelsForDropdown])

  const reloadSdk = useCallback(async (opts?: { refresh?: boolean }) => {
    if (!activeRef.current) return
    const seq = ++sdkReloadSeq.current
    const refreshArg = opts?.refresh ? { refresh: true } : {}
    const status = await ipcClient.invoke('sdk.status', refreshArg)
    if (!activeRef.current || seq !== sdkReloadSeq.current) return
    setSdkStatus(status)
    setEnvTarget(status?.active?.kind === 'global' ? 'global' : 'builtin')
    const avail = await ipcClient.invoke('sdk.listAvailable', refreshArg)
    if (!activeRef.current || seq !== sdkReloadSeq.current) return
    setRegistry(avail)
    setSelectedVersion((cur) => cur || (avail?.latest ?? ''))
  }, [])

  useEffect(() => {
    if (active) void reloadSdk().catch((error) => console.error('sdk status load failed', error))
  }, [active, reloadSdk])

  useEffect(() => {
    if (!active) return
    return onAppEvent((event) => {
      if (event.type === 'sdk-runtime-changed') {
        void loadModelsForDropdown()
        void reloadSdk({ refresh: true }).catch((error) => console.error('sdk status reload failed', error))
        return
      }
      if (event.type !== 'sdk-install-progress') return
      if (event.line) setInstallOutput((prev) => [...prev, event.line!])
    })
  }, [active, loadModelsForDropdown])

  const runRuntimeAction = useCallback(async (setBusy: (busy: boolean) => void, task: () => Promise<void>) => {
    if (runtimeActionRef.current) return
    runtimeActionRef.current = true
    setRuntimeActionError(null)
    setBusy(true)
    try {
      await task()
    } finally {
      setBusy(false)
      runtimeActionRef.current = false
    }
  }, [])

  const onInstall = useCallback(async () => {
    if (!selectedVersion || runtimeActionRef.current) return
    await runRuntimeAction(setInstalling, async () => {
      setInstallOutput([])
      try {
        const res = await ipcClient.invoke('sdk.install', { version: selectedVersion })
        if (res?.ok === false) {
          const message = res.error || t('settings:pi.upgradeFailed')
          setRuntimeActionError(message)
          toast.error(message)
          return
        }
        setSdkStatus((current) => current ? { ...current, active: res.active } : current)
        setEnvTarget(res.active?.kind === 'global' ? 'global' : 'builtin')
        try {
          await Promise.all([
            reloadSdk({ refresh: true }),
            loadModelsForDropdown(),
          ])
        } catch (error) {
          console.error('sdk refresh after install failed', error)
        }
        toast.success(t('settings:pi.upgradeSuccess'))
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : t('settings:pi.upgradeFailed')
        setRuntimeActionError(message)
        toast.error(message)
      }
    })
  }, [loadModelsForDropdown, reloadSdk, runRuntimeAction, selectedVersion, t])

  const onInstallNpm = useCallback(async () => {
    await runRuntimeAction(setInstallingNpm, async () => {
      setInstallOutput([])
      try {
        const res = await ipcClient.invoke('sdk.installNpm')
        if (res?.ok === false) {
          const message = res.error || t('settings:pi.npmInstallFailed')
          setRuntimeActionError(message)
          toast.error(message)
          return
        }
        try {
          await reloadSdk({ refresh: true })
        } catch (error) {
          console.error('sdk refresh after npm install failed', error)
        }
        toast.success(t('settings:pi.npmInstallSuccess'))
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : t('settings:pi.npmInstallFailed')
        setRuntimeActionError(message)
        toast.error(message)
      }
    })
  }, [reloadSdk, runRuntimeAction, t])

  const onUpgradeNpm = useCallback(async () => {
    await runRuntimeAction(setUpgradingNpm, async () => {
      setInstallOutput([])
      try {
        const res = await ipcClient.invoke('sdk.upgradeNpm')
        if (res?.ok === false) {
          const message = res.error || t('settings:pi.npmUpgradeFailed')
          setRuntimeActionError(message)
          toast.error(message)
          return
        }
        try {
          await reloadSdk({ refresh: true })
        } catch (error) {
          console.error('sdk refresh after npm upgrade failed', error)
        }
        toast.success(
          res?.upgraded === false
            ? t('settings:pi.npmUpgradeAlreadyLatest')
            : t('settings:pi.npmUpgradeSuccess'),
        )
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : t('settings:pi.npmUpgradeFailed')
        setRuntimeActionError(message)
        toast.error(message)
      }
    })
  }, [reloadSdk, runRuntimeAction, t])

  const onUninstallNpm = useCallback(async () => {
    await runRuntimeAction(setUninstallingNpm, async () => {
      try {
        const res = await ipcClient.invoke('sdk.uninstallNpm')
        if (res?.ok === false) {
          const message = res.error || t('settings:pi.npmUninstallFailed')
          setRuntimeActionError(message)
          toast.error(message)
          return
        }
        try {
          await reloadSdk({ refresh: true })
        } catch (error) {
          console.error('sdk refresh after npm uninstall failed', error)
        }
        toast.success(t('settings:pi.npmUninstallSuccess'))
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : t('settings:pi.npmUninstallFailed')
        setRuntimeActionError(message)
        toast.error(message)
      }
    })
  }, [reloadSdk, runRuntimeAction, t])

  const onUninstallRuntime = useCallback(async () => {
    await runRuntimeAction(setUninstallingRuntime, async () => {
      try {
        const res = await ipcClient.invoke('sdk.uninstallRuntime')
        if (res?.ok === false) {
          const message = res.error || t('settings:pi.runtimeUninstallFailed')
          setRuntimeActionError(message)
          toast.error(message)
          return
        }
        if (res?.active) setSdkStatus((current) => current ? { ...current, active: res.active } : current)
        try {
          const [infoRes] = await Promise.all([
            ipcClient.invoke('pi.getInfo'),
            reloadSdk({ refresh: true }),
            loadModelsForDropdown(),
          ])
          setInfo(infoRes as PiInfo)
        } catch (error) {
          console.error('sdk refresh after runtime uninstall failed', error)
        }
        toast.success(t('settings:pi.runtimeUninstallSuccess'))
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : t('settings:pi.runtimeUninstallFailed')
        setRuntimeActionError(message)
        toast.error(message)
      }
    })
  }, [loadModelsForDropdown, reloadSdk, runRuntimeAction, t])

  const onSwitchEnv = useCallback(
    async (target: 'builtin' | 'global' | 'user') => {
      if (runtimeActionRef.current) return
      runtimeActionRef.current = true
      setRuntimeActionError(null)
      setSwitching(true)
      try {
        const res = await ipcClient.invoke('sdk.switch', { target })
        if (res?.ok === false) {
          const message = res.error || t('settings:pi.switchFailed')
          setRuntimeActionError(message)
          toast.error(message)
          return
        }
        setSdkStatus((current) => current ? { ...current, active: res.active } : current)
        setEnvTarget(res.active?.kind === 'global' ? 'global' : 'builtin')
        try {
          await Promise.all([
            reloadSdk({ refresh: true }),
            loadModelsForDropdown(),
          ])
        } catch (error) {
          console.error('sdk refresh after switch failed', error)
        }
        const activeKind = res.active.kind
        const label =
          activeKind === 'builtin'
            ? t('settings:pi.switchSuccessBuiltin')
            : activeKind === 'global'
              ? t('settings:pi.switchSuccessGlobal')
              : t('settings:pi.switchSuccessUser')
        toast.success(label)
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : t('settings:pi.switchFailed')
        setRuntimeActionError(message)
        toast.error(message)
      } finally {
        setSwitching(false)
        runtimeActionRef.current = false
      }
    },
    [loadModelsForDropdown, reloadSdk, t],
  )

  const queuePatch = useCallback((p: Record<string, unknown>) => {
    setDraft((prev) => ({ ...(prev || {}), ...p }))
    notifySettingsDirtyChanged()
  }, [])

  useSettingsDirtySlice({
    id: 'pi',
    setSaving,
    retainWhileClean: saving,
    label: t('settings:pi.title'),
    isDirty: () => pendingReadback || !settingsEqual(draft, baseline),
    commit: async () => {
      if (!draft) return
      try {
        await savePiSettingsDraft(changedPiSettings(draft, baseline), {
          setSettings: async (patch) => {
            if (!Object.keys(patch).length) return { ok: true }
            const result = await ipcClient.invoke('pi.settings.set', { patch })
            if (!result?.ok) throw new Error(result?.error || 'SAVE_FAILED')
            // If readback fails, discard/retry must still use the acknowledged values.
            setBaseline(draft)
            setPendingReadback(true)
            return result
          },
          reload: async () => {
            const result = await ipcClient.invoke('pi.settings.get')
            const saved = result?.settings
            if (!saved || result.error) throw new Error(result?.error || 'SAVE_FAILED')
            setBaseline(saved)
            // Rebase only edits made since submission, including a return to the old value.
            setDraft((latest) => latest === draft || !latest ? saved : { ...saved, ...changedPiSettings(latest, draft) })
          },
          refreshComposer: refreshComposerRunDisplay,
        })
        setPendingReadback(false)
      } catch (error) {
        if (error instanceof Error && error.message === 'SAVE_FAILED') {
          throw new Error(t('common:saveFailed'))
        }
        throw error
      }
    },
    discard: () => {
      setPendingReadback(false)
      setDraft(baseline)
      setFormEpoch((n) => n + 1)
    },
  })

  if (!active) return null
  const ui = draft

  const runtimeVersion = sdkStatus?.active?.version || sdkStatus?.builtinVersion || info?.sdkVersion

  if (!ui && loadError === null) {
    return <p className="text-base text-muted-foreground">{t('settings:pi.loading')}</p>
  }

  return (
    <div className="settings-page-enter space-y-8">
      <div>
        <SettingsPageHeader title={t('settings:pi.title')} description={t('settings:pi.description')} />
        {!searching ? (
          <div role="tablist" aria-label={t('settings:pi.title')} className="settings-tabs">
            {PI_TABS.map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => {
                  lastPiTab = key
                  setTab(key)
                }}
              >
                {t(`settings:pi.tabs.${key}`)}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {loadError !== null && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
          {loadError || t('settings:pi.loadError')} {t('settings:pi.loadErrorHint')}
        </div>
      )}

      {show('env') ? (
      <>
      <SettingsSection title={t('settings:pi.sectionEnvAuth')}>
        <PiSettingsSdkSection
          info={info}
          sdkStatus={sdkStatus}
          registry={registry}
          envTarget={envTarget}
          setEnvTarget={setEnvTarget}
          selectedVersion={selectedVersion}
          setSelectedVersion={setSelectedVersion}
          installing={installing}
          switching={switching}
          installOutput={installOutput}
          onSwitchEnv={onSwitchEnv}
          onInstall={onInstall}
          onInstallNpm={onInstallNpm}
          onUpgradeNpm={onUpgradeNpm}
          onUninstallNpm={onUninstallNpm}
          onUninstallRuntime={onUninstallRuntime}
          installingNpm={installingNpm}
          upgradingNpm={upgradingNpm}
          uninstallingNpm={uninstallingNpm}
          uninstallingRuntime={uninstallingRuntime}
          actionError={runtimeActionError}
          isWslRuntime={isWslRuntime}
        />
        {ui && <PiSettingsEnvAuthRows info={info} ui={ui} />}
      </SettingsSection>

      <SessionWorkersSection />
      </>
      ) : null}

      {ui && (
        <PiSettingsFormSections
          ui={ui}
          formEpoch={formEpoch}
          runtimeVersion={runtimeVersion}
          queuePatch={queuePatch}
          show={(group: PiSettingsGroup) => show(group)}
        />
      )}
    </div>
  )
}
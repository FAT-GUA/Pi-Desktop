import type { BackgroundSettings } from '@shared/background'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { ipcClient } from '@renderer/lib/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { invalidateRightPanelCatalog } from '@renderer/lib/right-panel-runtime'
import {
  commitSettingsDraft,
  draftSignature,
  loadSettingsDraftFromDisk,
  previewDraftUi,
  type AgentRuntimeChoice,
  type SettingsDraft,
  type ThemeChoice,
  type LanguageChoice,
} from '@renderer/features/settings/settings-draft'
import type { CompletionDeliveryMode, CompletionPreviewMode } from '@shared/completion-preview'
import type { IconTheme } from '@shared/icon-theme'
import { normalizeSessionAutoArchiveDays, type SessionAutoArchiveDays } from '@shared/session-archive'
import type { CustomCssOverride, CustomTheme } from '@shared/custom-theme'
import {
  normalizeTimelineMaxAutoExpandedTools,
  normalizeTimelineUserMessageStyle,
  normalizeTimelineVisibleTurns,
  type TimelineUserMessageStyle,
} from '@shared/timeline-settings'
import {
  normalizeUiCustomization,
  type UiCustomization,
} from '@shared/ui-customization'
import {
  defaultRightPanelPrefsForCatalog,
  normalizeRightPanelOrder,
  normalizeRightPanelPrefs,
  reorderPanelIds,
} from '@shared/right-panels'
import {
  anySettingsSliceDirty,
  commitAllSettingsSlices,
  discardAllSettingsSlices,
  getDirtySettingsSlices,
  notifySettingsDirtyChanged,
  registerSettingsDirtySlice,
  subscribeSettingsDirty,
} from '@renderer/features/settings/settings-dirty-registry'

type SettingsDraftContextValue = {
  draft: SettingsDraft
  dirty: boolean
  dirtySliceLabels: string[]
  loading: boolean
  saving: boolean
  setTheme: (t: ThemeChoice) => void
  setIconTheme: (theme: IconTheme) => void
  setCustomTheme: (t: CustomTheme) => void
  setCustomCssOverride: (override: CustomCssOverride) => void
  setBackground: (background: BackgroundSettings) => void
  setLanguage: (l: LanguageChoice) => void
  setAutoOpenLastProject: (v: boolean) => void
  setSleepBlockWhileRunning: (v: boolean) => void
  setCloseToTray: (v: boolean) => void
  setSidebarActiveSessionsDrawer: (v: boolean) => void
  setRecentProjectsFixedOrder: (v: boolean) => void
  setCacheWarming: (mode: SettingsDraft['cacheWarming']) => void
  setShortcutBindings: (bindings: SettingsDraft['shortcutBindings']) => void
  setSessionAutoArchiveDays: (days: SessionAutoArchiveDays) => void
  setSessionAutoArchivePinned: (v: boolean) => void
  setAutoCheckRegistryUpdates: (v: boolean) => void
  setIncludePrereleaseUpdates: (v: boolean) => void
  setAlertSoundEnabled: (v: boolean) => void
  setAlertNotificationEnabled: (v: boolean) => void
  setAlertOnExtensionUi: (v: boolean) => void
  setAlertOnRunIdle: (v: boolean) => void
  setAlertOnBackgroundRunIdle: (v: boolean) => void
  setAlertOnRunFailed: (v: boolean) => void
  setCompletionNotificationTimeoutSeconds: (n: number) => void
  setCompletionNotificationPreview: (v: CompletionPreviewMode) => void
  setCompletionNotificationOnlyWhenUnfocused: (v: boolean) => void
  setCompletionNotificationDndMinutes: (minutes: number | null) => void
  setCompletionNotificationDelivery: (v: CompletionDeliveryMode) => void
  setMaxSessionWorkers: (n: number) => void
  setSessionWorkerIdleTimeoutMinutes: (n: number) => void
  setTimelineMaxAutoExpandedTools: (n: number) => void
  setTimelineVisibleTurns: (n: number) => void
  setTimelineUserMessageStyle: (style: TimelineUserMessageStyle) => void
  setUiCustomization: (patch: Partial<UiCustomization>) => void
  setAgentRuntime: (r: AgentRuntimeChoice) => void
  setExtensionOverride: (id: string, enabled: boolean) => void
  setRightPanelPref: (id: string, on: boolean) => void
  reorderRightPanels: (fromId: string, toIndex: number) => void
  resetRightPanelsToDefault: () => void
  refreshRightPanelCatalog: () => Promise<void>
  discard: () => Promise<void>
  save: () => Promise<boolean>
}

let lastSaveError: unknown = null

/** The error behind the last failed save (consumed once), so the save bar can say why. */
export function takeLastSettingsSaveError(): unknown {
  const error = lastSaveError
  lastSaveError = null
  return error
}

const SettingsDraftContext = createContext<SettingsDraftContextValue | null>(null)

export function useSettingsDraft(): SettingsDraftContextValue {
  const ctx = useContext(SettingsDraftContext)
  if (!ctx) throw new Error('useSettingsDraft must be used within SettingsDraftProvider')
  return ctx
}

export function SettingsDraftProvider({ children }: { children: ReactNode }) {
  const { t, i18n } = useTranslation()
  const [draft, setDraft] = useState<SettingsDraft | null>(null)
  const [baselineSig, setBaselineSig] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [sliceDirtyTick, setSliceDirtyTick] = useState(0)
  const draftRef = useRef<SettingsDraft | null>(null)
  const baselineRef = useRef<{ draft: SettingsDraft; signature: string } | null>(null)
  const submittedDraftRef = useRef<SettingsDraft | null>(null)
  const saveInFlightRef = useRef<Promise<boolean> | null>(null)
  const discardingRef = useRef(false)
  const mountedRef = useRef(false)

  useLayoutEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const setBaseline = useCallback((d: SettingsDraft) => {
    baselineRef.current = { draft: d, signature: draftSignature(d) }
    setBaselineSig(baselineRef.current.signature)
  }, [])

  const applyLoadedDraft = useCallback((d: SettingsDraft) => {
    draftRef.current = d
    setDraft(d)
    previewDraftUi(d, i18n)
  }, [i18n])

  useEffect(() => {
    let active = true
    setLoading(true)
    void loadSettingsDraftFromDisk(i18n.language).catch(() => null).then((d) => {
      if (!active) return
      setLoading(false)
      if (!d) return // Offer a retry rather than previewing/saving defaults.
      setBaseline(d)
      applyLoadedDraft(d)
      useUIStore.getState().setTheme(d.theme)
    })
    return () => { active = false }
  }, [loadAttempt]) // Don't reload on a language preview.

  const draftDirty = draft ? draftSignature(draft) !== baselineSig : false

  const discard = useCallback(() => {
    const d = baselineRef.current?.draft
    if (!d || discardingRef.current) return
    applyLoadedDraft(d)
    useUIStore.getState().applyRightPanelRuntime(d.rightPanelCatalog, d.rightPanelPrefs, d.rightPanelOrder)
    notifySettingsDirtyChanged()
  }, [applyLoadedDraft])

  useEffect(() => {
    return subscribeSettingsDirty(() => setSliceDirtyTick((n) => n + 1))
  }, [])

  useEffect(() => {
    return registerSettingsDirtySlice({
      id: 'app',
      label: t('settings:general.appAndRightPanels'),
      isDirty: () => !!draftRef.current && draftSignature(draftRef.current) !== baselineRef.current?.signature,
      commit: async () => {
        const d = submittedDraftRef.current ?? draftRef.current
        if (!d) return
        const baseline = baselineRef.current
        if (!baseline || draftSignature(d) === baseline.signature) return
        // Only acknowledged writes advance the baseline, even if a later write fails.
        const saved = { ...baseline.draft }
        try {
          await commitSettingsDraft(d, i18n, baseline.draft, (patch) => Object.assign(saved, patch))
        } finally {
          if (mountedRef.current) {
            setBaseline(saved)
            const latest = draftRef.current
            if (latest && latest !== d) previewDraftUi(latest, i18n)
            notifySettingsDirtyChanged()
          }
        }
      },
      discard,
    })
  }, [discard, i18n, setBaseline, t])

  const sliceDirty = anySettingsSliceDirty()
  const dirty = draftDirty || sliceDirty
  const dirtySliceLabels = useMemo(() => {
    void sliceDirtyTick
    return getDirtySettingsSlices().map((s) => s.label || s.id)
  }, [sliceDirtyTick, draftDirty])

  const patch = useCallback((fn: (d: SettingsDraft) => SettingsDraft) => {
    // Keep the registry current even when React batches an edit and a save.
    const prev = draftRef.current
    if (!prev) return
    const next = fn(prev)
    draftRef.current = next
    setDraft(next)
    previewDraftUi(next, i18n, prev)
    notifySettingsDirtyChanged()
  }, [i18n])

  const save = useCallback((): Promise<boolean> => {
    if (saveInFlightRef.current) return saveInFlightRef.current
    if (!anySettingsSliceDirty()) return Promise.resolve(true)
    // Other slices may await IPC before the app slice gets its turn.
    submittedDraftRef.current = draftRef.current
    setSaving(true)
    const saving = commitAllSettingsSlices().then(() => {
      setSliceDirtyTick((n) => n + 1)
      notifySettingsDirtyChanged()
      return true
    }).catch((e: unknown) => {
      console.error('[settings] save failed', e)
      lastSaveError = e
      return false
    }).finally(() => {
      submittedDraftRef.current = null
      saveInFlightRef.current = null
      setSaving(false)
    })
    saveInFlightRef.current = saving
    return saving
  }, [])

  const discardAll = useCallback(async () => {
    if (discardingRef.current) return
    // Restore now, not after an earlier slice has awaited IPC and the user has edited again.
    discard()
    discardingRef.current = true
    try {
      await discardAllSettingsSlices()
      setSliceDirtyTick((n) => n + 1)
    } finally {
      discardingRef.current = false
    }
  }, [discard])

  const refreshRightPanelCatalog = useCallback(async () => {
    invalidateRightPanelCatalog()
    const res = await ipcClient.invoke('rightPanels.catalog')
    const cat = (res?.catalog as SettingsDraft['rightPanelCatalog']) || []
    patch((prev) => ({
      ...prev,
      rightPanelCatalog: cat,
      rightPanelPrefs: normalizeRightPanelPrefs(prev.rightPanelPrefs, cat),
      rightPanelOrder: normalizeRightPanelOrder(prev.rightPanelOrder, cat),
    }))
  }, [patch])

  const value = useMemo((): SettingsDraftContextValue | null => {
    if (!draft) return null
    return {
      draft,
      dirty,
      dirtySliceLabels,
      loading,
      saving,
      setTheme: (t) => patch((d) => ({ ...d, theme: t })),
      setIconTheme: (iconTheme) => patch((d) => ({ ...d, iconTheme })),
      setCustomTheme: (t) => patch((d) => ({ ...d, customTheme: t })),
      setCustomCssOverride: (override) => patch((d) => ({ ...d, customCssOverride: override })),
      setBackground: (background) => patch((d) => ({ ...d, background })),
      setLanguage: (l) => patch((d) => ({ ...d, language: l })),
      setAutoOpenLastProject: (v) => patch((d) => ({ ...d, autoOpenLastProject: v })),
      setSleepBlockWhileRunning: (v) => patch((d) => ({ ...d, sleepBlockWhileRunning: v })),
      setCloseToTray: (v) => patch((d) => ({ ...d, closeToTray: v })),
      setSidebarActiveSessionsDrawer: (v) => patch((d) => ({ ...d, sidebarActiveSessionsDrawer: v })),
      setRecentProjectsFixedOrder: (v) => patch((d) => ({ ...d, recentProjectsFixedOrder: v })),
      setCacheWarming: (cacheWarming) => patch((d) => ({ ...d, cacheWarming })),
      setShortcutBindings: (shortcutBindings) => patch((d) => ({ ...d, shortcutBindings })),
      setSessionAutoArchiveDays: (days) => patch((d) => ({ ...d, sessionAutoArchiveDays: normalizeSessionAutoArchiveDays(days) })),
      setSessionAutoArchivePinned: (v) => patch((d) => ({ ...d, sessionAutoArchivePinned: v })),
      setAutoCheckRegistryUpdates: (v) => patch((d) => ({ ...d, autoCheckRegistryUpdates: v })),
      setIncludePrereleaseUpdates: (v) => patch((d) => ({ ...d, includePrereleaseUpdates: v })),
      setAlertSoundEnabled: (v) => patch((d) => ({ ...d, alertSoundEnabled: v })),
      setAlertNotificationEnabled: (v) => patch((d) => ({ ...d, alertNotificationEnabled: v })),
      setAlertOnExtensionUi: (v) => patch((d) => ({ ...d, alertOnExtensionUi: v })),
      setAlertOnRunIdle: (v) => patch((d) => ({ ...d, alertOnRunIdle: v })),
      setAlertOnBackgroundRunIdle: (v) => patch((d) => ({ ...d, alertOnBackgroundRunIdle: v })),
      setAlertOnRunFailed: (v) => patch((d) => ({ ...d, alertOnRunFailed: v })),
      setCompletionNotificationTimeoutSeconds: (n) =>
        patch((d) => ({
          ...d,
          completionNotificationTimeoutSeconds: Number.isFinite(n) ? Math.min(60, Math.max(5, Math.round(n))) : d.completionNotificationTimeoutSeconds,
        })),
      setCompletionNotificationPreview: (v) => patch((d) => ({ ...d, completionNotificationPreview: v })),
      setCompletionNotificationOnlyWhenUnfocused: (v) =>
        patch((d) => ({ ...d, completionNotificationOnlyWhenUnfocused: v })),
      setCompletionNotificationDndMinutes: (minutes) =>
        patch((d) => ({
          ...d,
          completionNotificationDndUntil: minutes == null ? null : Date.now() + minutes * 60_000,
        })),
      setCompletionNotificationDelivery: (v) => patch((d) => ({ ...d, completionNotificationDelivery: v })),
      setMaxSessionWorkers: (n) =>
        patch((d) => ({
          ...d,
          maxSessionWorkers: Number.isFinite(n) && n >= 1 ? Math.floor(n) : d.maxSessionWorkers,
        })),
      setSessionWorkerIdleTimeoutMinutes: (n) =>
        patch((d) => ({
          ...d,
          sessionWorkerIdleTimeoutMinutes:
            Number.isFinite(n) && n >= 0 ? Math.floor(n) : d.sessionWorkerIdleTimeoutMinutes,
        })),
      setTimelineMaxAutoExpandedTools: (n) =>
        patch((d) => ({
          ...d,
          timelineMaxAutoExpandedTools: normalizeTimelineMaxAutoExpandedTools(n),
        })),
      setTimelineVisibleTurns: (n) => patch((d) => ({ ...d, timelineVisibleTurns: normalizeTimelineVisibleTurns(n) })),
      setTimelineUserMessageStyle: (style) =>
        patch((d) => ({ ...d, timelineUserMessageStyle: normalizeTimelineUserMessageStyle(style) })),
      setUiCustomization: (uiPatch) =>
        patch((d) => ({
          ...d,
          uiCustomization: normalizeUiCustomization({ ...d.uiCustomization, ...uiPatch }),
        })),
      setAgentRuntime: (r) => patch((d) => ({ ...d, agentRuntime: r })),
      setExtensionOverride: (id, enabled) =>
        patch((d) => ({
          ...d,
          extensionOverrides: { ...d.extensionOverrides, [id]: enabled },
        })),
      setRightPanelPref: (id, on) =>
        patch((d) => ({
          ...d,
          rightPanelPrefs: { ...d.rightPanelPrefs, [id]: on },
        })),
      reorderRightPanels: (fromId, toIndex) =>
        patch((d) => ({
          ...d,
          rightPanelOrder: reorderPanelIds(d.rightPanelOrder, fromId, toIndex),
        })),
      resetRightPanelsToDefault: () =>
        patch((d) => ({
          ...d,
          rightPanelPrefs: defaultRightPanelPrefsForCatalog(d.rightPanelCatalog, []),
          rightPanelOrder: normalizeRightPanelOrder([], d.rightPanelCatalog),
        })),
      refreshRightPanelCatalog,
      discard: discardAll,
      save,
    }
  }, [draft, dirty, dirtySliceLabels, loading, saving, patch, discardAll, save, refreshRightPanelCatalog])

  if (!value) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        {loading ? t('common:loadingSettings') : (
          <>
            {t('settings:pi.loadError')}
            <button type="button" className="underline" onClick={() => setLoadAttempt((n) => n + 1)}>
              {t('common:retry')}
            </button>
          </>
        )}
      </div>
    )
  }

  return <SettingsDraftContext.Provider value={value}>{children}</SettingsDraftContext.Provider>
}
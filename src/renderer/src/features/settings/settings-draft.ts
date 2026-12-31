import type { i18n as I18n } from 'i18next'
import { normalizeBackground, type BackgroundSettings } from '@shared/background'
import { applyBackground } from '@renderer/lib/theme/background-layer'
import { ipcClient } from '@renderer/lib/ipc-client'
import { refreshAfterArchivePolicySave } from '@renderer/lib/session-archive'
import { applyIconTheme } from '@renderer/components/icons'
import { useUIStore } from '@renderer/stores/ui-store'
import { normalizeIconTheme, type IconTheme } from '@shared/icon-theme'
import {
  type CustomCssOverride,
  type CustomTheme,
  normalizeCustomCssOverride,
  normalizeCustomTheme,
} from '@shared/custom-theme'
import { injectCustomCssOverride } from '@renderer/lib/theme/inject-custom-css'
import { applyCustomTheme } from '@renderer/lib/theme/inject-theme'
import {
  normalizeCompletionDelivery,
  normalizeCompletionPreviewMode,
  normalizeCompletionTimeoutSeconds,
  normalizeDndUntil,
  type CompletionDeliveryMode,
  type CompletionPreviewMode,
} from '@shared/completion-preview'
import {
  normalizeTimelineMaxAutoExpandedTools,
  normalizeTimelineUserMessageStyle,
  normalizeTimelineVisibleTurns,
  type TimelineUserMessageStyle,
} from '@shared/timeline-settings'
import {
  DEFAULT_UI_CUSTOMIZATION,
  normalizeUiCustomization,
  type UiCustomization,
} from '@shared/ui-customization'
import { applyUiCustomizationToDocument } from '@renderer/lib/theme/apply-ui-customization'
import {
  normalizeRightPanelOrder,
  normalizeRightPanelPrefs,
  type RightPanelCatalogItem,
  type RightPanelPrefs,
} from '@shared/right-panels'
import { isLinux, isWindows } from '@renderer/lib/platform'
import { readShortcutBindings, writeShortcutBindings, type ShortcutBinding, type ShortcutId } from '@renderer/lib/shortcut-bindings'
import { normalizeSessionAutoArchiveDays, type SessionAutoArchiveDays } from '@shared/session-archive'

export type ThemeChoice = 'light' | 'dark' | 'system'
export type LanguageChoice = 'zh' | 'en' | 'ru' | 'ja'

export type AgentRuntimeChoice = { mode: 'host' | 'wsl'; distro: string | null }

export type SettingsDraft = {
  theme: ThemeChoice
  iconTheme: IconTheme
  customTheme: CustomTheme
  customCssOverride: CustomCssOverride
  background: BackgroundSettings
  language: LanguageChoice
  autoOpenLastProject: boolean
  sleepBlockWhileRunning: boolean
  closeToTray: boolean
  sidebarActiveSessionsDrawer: boolean
  recentProjectsFixedOrder: boolean
  cacheWarming: 'off' | 'streaming' | 'idle'
  shortcutBindings: Record<ShortcutId, ShortcutBinding>
  sessionAutoArchiveDays: SessionAutoArchiveDays
  sessionAutoArchivePinned: boolean
  autoCheckRegistryUpdates: boolean
  includePrereleaseUpdates: boolean
  alertSoundEnabled: boolean
  alertNotificationEnabled: boolean
  alertOnExtensionUi: boolean
  alertOnRunIdle: boolean
  alertOnBackgroundRunIdle: boolean
  alertOnRunFailed: boolean
  completionNotificationTimeoutSeconds: number
  completionNotificationPreview: CompletionPreviewMode
  completionNotificationOnlyWhenUnfocused: boolean
  completionNotificationDndUntil: number | null
  completionNotificationDelivery: CompletionDeliveryMode
  maxSessionWorkers: number
  sessionWorkerIdleTimeoutMinutes: number
  timelineMaxAutoExpandedTools: number
  timelineVisibleTurns: number
  timelineUserMessageStyle: TimelineUserMessageStyle
  uiCustomization: UiCustomization
  extensionOverrides: Record<string, boolean>
  rightPanelCatalog: RightPanelCatalogItem[]
  rightPanelPrefs: RightPanelPrefs
  rightPanelOrder: string[]
  agentRuntime: AgentRuntimeChoice
}

function normalizeLanguage(raw: unknown, fallback: LanguageChoice): LanguageChoice {
  const s = String(raw || '').toLowerCase()
  if (s.startsWith('zh')) return 'zh'
  if (s.startsWith('en')) return 'en'
  if (s.startsWith('ru')) return 'ru'
  if (s.startsWith('ja')) return 'ja'
  return fallback
}

export function normalizeAgentRuntime(raw: unknown): AgentRuntimeChoice {
  const r = (raw || {}) as { mode?: unknown; distro?: unknown }
  if (r.mode === 'wsl') {
    const distro = typeof r.distro === 'string' && r.distro.trim() ? r.distro.trim() : null
    return { mode: 'wsl', distro }
  }
  return { mode: 'host', distro: null }
}

// Ordinary settings.set values in commit order; grouped and local writes are handled separately.
function appSettings(d: SettingsDraft) {
  return {
    theme: d.theme,
    iconTheme: d.iconTheme,
    customTheme: d.customTheme.light || d.customTheme.dark ? d.customTheme : null,
    customCssOverride: d.customCssOverride,
    background: d.background,
    language: d.language,
    autoOpenLastProject: d.autoOpenLastProject,
    sleepBlockWhileRunning: d.sleepBlockWhileRunning,
    closeToTray: d.closeToTray,
    autoCheckRegistryUpdates: d.autoCheckRegistryUpdates,
    includePrereleaseUpdates: d.includePrereleaseUpdates,
    alertSoundEnabled: d.alertSoundEnabled,
    alertNotificationEnabled: d.alertNotificationEnabled,
    alertOnExtensionUi: d.alertOnExtensionUi,
    alertOnRunIdle: d.alertOnRunIdle,
    alertOnBackgroundRunIdle: d.alertOnBackgroundRunIdle,
    alertOnRunFailed: d.alertOnRunFailed,
    completionNotificationTimeoutSeconds: normalizeCompletionTimeoutSeconds(d.completionNotificationTimeoutSeconds),
    completionNotificationPreview: d.completionNotificationPreview,
    completionNotificationOnlyWhenUnfocused: d.completionNotificationOnlyWhenUnfocused,
    completionNotificationDndUntil: d.completionNotificationDndUntil,
    completionNotificationDelivery: d.completionNotificationDelivery,
    maxSessionWorkers: normalizeMaxSessionWorkersUi(d.maxSessionWorkers),
    sessionWorkerIdleTimeoutMinutes: normalizeIdleTimeoutMinutesUi(d.sessionWorkerIdleTimeoutMinutes),
    timelineMaxAutoExpandedTools: d.timelineMaxAutoExpandedTools,
    timelineVisibleTurns: normalizeTimelineVisibleTurns(d.timelineVisibleTurns),
    timelineUserMessageStyle: normalizeTimelineUserMessageStyle(d.timelineUserMessageStyle),
    uiCustomization: normalizeUiCustomization(d.uiCustomization),
    extensionOverrides: d.extensionOverrides,
  }
}

export function draftSignature(d: SettingsDraft): string {
  return JSON.stringify({
    ...appSettings(d),
    sidebarActiveSessionsDrawer: d.sidebarActiveSessionsDrawer,
    recentProjectsFixedOrder: d.recentProjectsFixedOrder,
    cacheWarming: d.cacheWarming,
    shortcutBindings: d.shortcutBindings,
    sessionAutoArchiveDays: d.sessionAutoArchiveDays,
    sessionAutoArchivePinned: d.sessionAutoArchivePinned,
    rightPanelPrefs: d.rightPanelPrefs,
    rightPanelOrder: d.rightPanelOrder,
    agentRuntime: d.agentRuntime,
  })
}

export async function loadSettingsDraftFromDisk(i18nLanguage: string): Promise<SettingsDraft> {
  const [settingsRes, rpRes, piRes] = await Promise.all([
    ipcClient.invoke('settings.get', {}),
    ipcClient.invoke('rightPanels.catalog').catch(() => null),
    ipcClient.invoke('pi.settings.get').catch(() => null),
  ])
  const s = settingsRes?.settings
  if (settingsRes?.ok === false || !s || typeof s !== 'object' || Array.isArray(s)) throw new Error('SETTINGS_LOAD_FAILED')
  const cacheWarming = piRes?.settings?.cacheWarming
  const cat = (rpRes?.catalog as RightPanelCatalogItem[]) || []
  const prefs = normalizeRightPanelPrefs(s.rightPanelPrefs ?? rpRes?.prefs, cat)
  const order = normalizeRightPanelOrder(s.rightPanelOrder ?? rpRes?.order, cat)

  return {
    theme: normalizeThemeChoice(s.theme),
    iconTheme: normalizeIconTheme(s.iconTheme),
    customTheme: normalizeCustomTheme(s.customTheme),
    customCssOverride: normalizeCustomCssOverride(s.customCssOverride),
    background: normalizeBackground(s.background),
    language: normalizeLanguage(s.language, normalizeLanguage(i18nLanguage, 'zh')),
    autoOpenLastProject: s.autoOpenLastProject === true,
    sleepBlockWhileRunning: s.sleepBlockWhileRunning !== false,
    closeToTray: typeof s.closeToTray === 'boolean' ? s.closeToTray : isLinux || isWindows,
    sidebarActiveSessionsDrawer: useUIStore.getState().sidebarActiveSessionsDrawer,
    recentProjectsFixedOrder: s.recentProjectsFixedOrder === true,
    cacheWarming: cacheWarming === 'off' || cacheWarming === 'idle' ? cacheWarming : 'streaming',
    shortcutBindings: readShortcutBindings(),
    sessionAutoArchiveDays: normalizeSessionAutoArchiveDays(s.sessionAutoArchiveDays),
    sessionAutoArchivePinned: s.sessionAutoArchivePinned === true,
    autoCheckRegistryUpdates: s.autoCheckRegistryUpdates !== false,
    includePrereleaseUpdates: s.includePrereleaseUpdates === true,
    alertSoundEnabled: s.alertSoundEnabled !== false,
    alertNotificationEnabled: s.alertNotificationEnabled !== false,
    alertOnExtensionUi: s.alertOnExtensionUi === true,
    alertOnRunIdle: s.alertOnRunIdle !== false,
    alertOnBackgroundRunIdle: s.alertOnBackgroundRunIdle === true,
    alertOnRunFailed: s.alertOnRunFailed !== false,
    completionNotificationTimeoutSeconds: normalizeCompletionTimeoutSeconds(s.completionNotificationTimeoutSeconds),
    completionNotificationPreview: normalizeCompletionPreviewMode(s.completionNotificationPreview),
    completionNotificationOnlyWhenUnfocused: s.completionNotificationOnlyWhenUnfocused !== false,
    completionNotificationDndUntil: normalizeDndUntil(s.completionNotificationDndUntil),
    completionNotificationDelivery: normalizeCompletionDelivery(s.completionNotificationDelivery),
    maxSessionWorkers: normalizeMaxSessionWorkersUi(s.maxSessionWorkers),
    sessionWorkerIdleTimeoutMinutes: normalizeIdleTimeoutMinutesUi(s.sessionWorkerIdleTimeoutMinutes),
    timelineMaxAutoExpandedTools: normalizeTimelineMaxAutoExpandedTools(s.timelineMaxAutoExpandedTools),
    timelineVisibleTurns: normalizeTimelineVisibleTurns(s.timelineVisibleTurns),
    timelineUserMessageStyle: normalizeTimelineUserMessageStyle(s.timelineUserMessageStyle),
    uiCustomization: normalizeUiCustomization(s.uiCustomization ?? DEFAULT_UI_CUSTOMIZATION),
    extensionOverrides: { ...(s.extensionOverrides || {}) },
    rightPanelCatalog: cat,
    rightPanelPrefs: prefs,
    rightPanelOrder: order,
    agentRuntime: normalizeAgentRuntime(s.agentRuntime),
  }
}

let appliedThemeChoice: ThemeChoice = 'system'

export function applyThemeToDocument(theme: ThemeChoice): void {
  appliedThemeChoice = theme
  if (theme === 'dark') document.documentElement.classList.add('dark')
  else if (theme === 'light') document.documentElement.classList.remove('dark')
  else {
    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    document.documentElement.classList.toggle('dark', isDark)
  }
}

function normalizeThemeChoice(raw: unknown): ThemeChoice {
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  return 'system'
}

export function normalizeMaxSessionWorkersUi(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) return 4
  if (n > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER
  return n
}

export function normalizeIdleTimeoutMinutesUi(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return 15
  if (n > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER
  return n
}

/**
 * Load theme from electron-store (settings) and apply to document + ui-store.
 * Source of truth is settings; localStorage (pi-desktop-ui) is only an anti-FOUC cache.
 */
export async function hydrateThemeFromSettings(): Promise<void> {
  const res = await ipcClient.invoke('settings.get', { key: 'theme' }).catch(() => ({ settings: {} }))
  const theme = normalizeThemeChoice(res?.settings?.theme)
  useUIStore.getState().setTheme(theme)
  applyThemeToDocument(theme)
}

/**
 * 自定义主题水合：electron-store 是真源，localStorage 镜像只服务首帧脚本。
 * 缓存与真源不一致时以真源重算覆盖。
 */
export async function hydrateCustomThemeFromSettings(): Promise<void> {
  const res = await ipcClient
    .invoke('settings.get', { key: 'customTheme' })
    .catch(() => ({ settings: {} }))
  applyCustomTheme(normalizeCustomTheme(res?.settings?.customTheme))
}

export async function hydrateCustomCssOverrideFromSettings(): Promise<void> {
  const res = await ipcClient
    .invoke('settings.get', { key: 'customCssOverride' })
    .catch(() => ({ settings: {} }))
  injectCustomCssOverride(normalizeCustomCssOverride(res?.settings?.customCssOverride))
}

/** system 模式下跟随 OS 明暗切换；返回取消订阅 */
export function watchSystemTheme(): () => void {
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const onChange = () => {
    if (appliedThemeChoice === 'system') {
      document.documentElement.classList.toggle('dark', mq.matches)
    }
  }
  mq.addEventListener('change', onChange)
  return () => mq.removeEventListener('change', onChange)
}

export function applyUserMessageStyleToDocument(style: TimelineUserMessageStyle): void {
  if (typeof document === 'undefined' || !document.documentElement) return
  if (style === 'prompt-card') {
    document.documentElement.setAttribute('data-user-msg-style', 'prompt-card')
  } else {
    document.documentElement.removeAttribute?.('data-user-msg-style')
  }
}

function applyDraftAppearance(draft: SettingsDraft, previous?: SettingsDraft): void {
  if (draft.theme !== previous?.theme) applyThemeToDocument(draft.theme)
  if (draft.iconTheme !== previous?.iconTheme) applyIconTheme(draft.iconTheme)
  if (draft.customTheme !== previous?.customTheme) applyCustomTheme(draft.customTheme)
  if (draft.customCssOverride !== previous?.customCssOverride) injectCustomCssOverride(draft.customCssOverride)
  if (draft.background !== previous?.background) applyBackground(draft.background)
  if (draft.timelineUserMessageStyle !== previous?.timelineUserMessageStyle) {
    applyUserMessageStyleToDocument(draft.timelineUserMessageStyle)
    useUIStore.getState().setTimelineUserMessageStyle?.(draft.timelineUserMessageStyle)
  }
  if (draft.uiCustomization !== previous?.uiCustomization) {
    applyUiCustomizationToDocument(draft.uiCustomization)
    useUIStore.getState().setUiCustomization?.(draft.uiCustomization)
  }
}

/** 仅界面预览，不写盘 */
export function previewDraftUi(draft: SettingsDraft, i18n: I18n, previous?: SettingsDraft): void {
  applyDraftAppearance(draft, previous)
  if (draft.language !== previous?.language && i18n.language !== draft.language) void i18n.changeLanguage(draft.language)
}

function checkSaveResult(result: { ok?: boolean; error?: string } | undefined): void {
  if (result?.ok === false) throw new Error(result.error || 'SAVE_FAILED')
}

export async function commitSettingsDraft(
  draft: SettingsDraft,
  i18n: I18n,
  baseline?: SettingsDraft,
  onSaved?: (patch: Partial<SettingsDraft>) => void,
): Promise<void> {
  const next = appSettings(draft)
  const previous = baseline && appSettings(baseline)
  for (const key of Object.keys(next) as (keyof typeof next)[]) {
    if (previous && JSON.stringify(next[key]) === JSON.stringify(previous[key])) continue
    checkSaveResult(await ipcClient.invoke('settings.set', { key, value: next[key] }))
    onSaved?.({ [key]: draft[key] })
    if (key === 'sleepBlockWhileRunning') {
      window.dispatchEvent(new CustomEvent('pi-desktop:settings-changed', { detail: { key } }))
    }
    if (key === 'theme') useUIStore.getState().setTheme(draft.theme)
    if (key === 'timelineMaxAutoExpandedTools') {
      useUIStore.getState().setTimelineMaxAutoExpandedTools(draft.timelineMaxAutoExpandedTools)
    }
    if (key === 'timelineVisibleTurns') useUIStore.getState().setTimelineVisibleTurns(next.timelineVisibleTurns)
  }

  const { rightPanelCatalog, rightPanelPrefs, rightPanelOrder } = draft
  if (
    JSON.stringify(rightPanelPrefs) !== JSON.stringify(baseline?.rightPanelPrefs) ||
    JSON.stringify(rightPanelOrder) !== JSON.stringify(baseline?.rightPanelOrder)
  ) {
    checkSaveResult(await ipcClient.invoke('rightPanels.saveLayout', { prefs: rightPanelPrefs, order: rightPanelOrder }))
    onSaved?.({ rightPanelCatalog, rightPanelPrefs, rightPanelOrder })
    useUIStore.getState().applyRightPanelRuntime(rightPanelCatalog, rightPanelPrefs, rightPanelOrder)
  }
  if (JSON.stringify(draft.agentRuntime) !== JSON.stringify(baseline?.agentRuntime)) {
    checkSaveResult(await ipcClient.invoke('settings.set', { key: 'agentRuntime', value: draft.agentRuntime }))
    onSaved?.({ agentRuntime: draft.agentRuntime })
  }
  if (draft.cacheWarming !== baseline?.cacheWarming) {
    const patch = { cacheWarming: draft.cacheWarming }
    checkSaveResult(await ipcClient.invoke('pi.settings.set', { patch }))
    onSaved?.(patch)
  }
  if (draft.recentProjectsFixedOrder !== baseline?.recentProjectsFixedOrder) {
    const key = 'recentProjectsFixedOrder'
    checkSaveResult(await ipcClient.invoke('settings.set', { key, value: draft.recentProjectsFixedOrder }))
    onSaved?.({ recentProjectsFixedOrder: draft.recentProjectsFixedOrder })
    window.dispatchEvent(new CustomEvent('pi-desktop:settings-changed', { detail: { key } }))
  }
  // A policy write can start a scan. Never apply a new threshold with stale pinning.
  const { sessionAutoArchiveDays, sessionAutoArchivePinned } = draft
  if (
    sessionAutoArchiveDays !== baseline?.sessionAutoArchiveDays ||
    sessionAutoArchivePinned !== baseline?.sessionAutoArchivePinned
  ) {
    checkSaveResult(await ipcClient.invoke('settings.set', {
      key: 'sessionAutoArchivePolicy',
      value: { days: sessionAutoArchiveDays, includePinned: sessionAutoArchivePinned },
    }))
    onSaved?.({ sessionAutoArchiveDays, sessionAutoArchivePinned })
    await refreshAfterArchivePolicySave()
  }

  applyDraftAppearance(draft, baseline)
  if (draft.language !== baseline?.language && i18n.language !== draft.language) await i18n.changeLanguage(draft.language)
  if (JSON.stringify(draft.shortcutBindings) !== JSON.stringify(baseline?.shortcutBindings)) {
    writeShortcutBindings(draft.shortcutBindings)
    onSaved?.({ shortcutBindings: draft.shortcutBindings })
  }
  if (draft.sidebarActiveSessionsDrawer !== baseline?.sidebarActiveSessionsDrawer) {
    useUIStore.getState().setSidebarActiveSessionsDrawer(draft.sidebarActiveSessionsDrawer)
    onSaved?.({ sidebarActiveSessionsDrawer: draft.sidebarActiveSessionsDrawer })
  }
}
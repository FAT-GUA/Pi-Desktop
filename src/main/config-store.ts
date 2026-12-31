import { statSync } from 'node:fs'
import Store from 'electron-store'
import type { BackgroundSettings } from '@shared/background'
import type { CustomCssOverride, CustomTheme } from '@shared/custom-theme'
import { DEFAULT_ICON_THEME, type IconTheme } from '@shared/icon-theme'
import {
  DEFAULT_TIMELINE_MAX_AUTO_EXPANDED_TOOLS,
  DEFAULT_TIMELINE_USER_MESSAGE_STYLE,
  DEFAULT_TIMELINE_VISIBLE_TURNS,
  type TimelineUserMessageStyle,
} from '@shared/timeline-settings'
import {
  DEFAULT_UI_CUSTOMIZATION,
  type UiCustomization,
} from '@shared/ui-customization'
import { projectDisplayNameKey, uniqueWorkspacePaths, workspacePathsEqual } from '@shared/workspace-path'
import { sshDistroHost } from '@shared/wsl-path'
import { bindSshPersistence } from './ssh/ssh-config'
import { nextRecentProjects, workspaceRealPathsEqual } from './recent-projects'
import { defaultAppLanguage } from './default-language'
import { DEFAULT_SESSION_AUTO_ARCHIVE_PINNED } from '@shared/session-archive'
import type { ArchivedSessionMeta, SessionAutoArchiveDays } from '@shared/session-archive'

export interface StoreSchema {
  recentProjects: string[]
  /** 侧栏项目列表固定顺序（不随打开而置顶）；false = 最近使用排序（默认） */
  recentProjectsFixedOrder: boolean
  currentProject: string | null
  windowBounds: { width: number; height: number; x?: number; y?: number } | null
  theme: 'light' | 'dark' | 'system'
  iconTheme: IconTheme
  /** 自定义主题（浅/深各一槽，槽位缺省 = 未定制）；null = 完全未定制 */
  customTheme: CustomTheme | null
  /** 结构化主题之后的自由 CSS 覆盖层 */
  customCssOverride: CustomCssOverride
  /** Background image(s) behind the window; files live in <userData>/backgrounds/ */
  background: BackgroundSettings
  panelWidths: { sidebar: number; right: number } | null
  extensionOverrides: Record<string, boolean>
  /** Skill 启用：key 为 skillStorageKey，false=禁用，缺省=启用 */
  skillOverrides: Record<string, boolean>
  /** Desktop-only skill alias/icon, keyed by skillCatalogKey */
  skillPresentation: Record<string, { alias?: string; icon?: string }>
  extensionConfigs: Record<string, Record<string, unknown>>
  /** 右侧栏 Tab 显示开关 */
  rightPanelPrefs: Record<string, boolean>
  /** 右侧栏 Tab 顺序（panel id 列表） */
  rightPanelOrder: string[]
  /** 界面语言（设置保存后写入） */
  language: 'zh' | 'en' | 'ru' | 'ja'
  /** 关闭主窗口时隐藏到系统托盘（Windows/Linux 默认开启） */
  closeToTray: boolean
  /** 启动时打开上次项目 */
  autoOpenLastProject: boolean
  /** 会话运行期间阻止系统进入睡眠（默认开启） */
  sleepBlockWhileRunning: boolean
  /** 启动时检查 GitHub Releases 是否有新版本 */
  autoCheckRegistryUpdates: boolean
  /** 检查更新时包含预发布 */
  includePrereleaseUpdates: boolean
  /** 上次自动更新检查时间戳（毫秒）；0 = 从未检查。用于避免每次启动都打 GitHub */
  lastUpdateCheckAt: number
  /** 用户选择「忽略本版本」的 semver（无 v 前缀）；空字符串 = 未忽略 */
  ignoredUpdateVersion: string
  /** 全局：用户提醒是否播放提示音 */
  alertSoundEnabled: boolean
  /** 全局：用户提醒是否使用系统通知 */
  alertNotificationEnabled: boolean
  /** 扩展弹窗需用户作答时提醒 */
  alertOnExtensionUi: boolean
  /** Agent 一轮结束（空闲）时提醒 */
  alertOnRunIdle: boolean
  /** 后台会话（非前台）run 结束时也提醒 */
  alertOnBackgroundRunIdle: boolean
  /** Agent 失败时提醒 */
  alertOnRunFailed: boolean
  completionNotificationTimeoutSeconds: number
  completionNotificationPreview: 'response' | 'fixed'
  completionNotificationOnlyWhenUnfocused: boolean
  completionNotificationDndUntil: number | null
  completionNotificationDelivery: 'auto' | 'custom' | 'system'
  /** 同时保留的会话/工作区 worker 进程上限 */
  maxSessionWorkers: number
  /** 空闲 worker 回收时间（分钟）；0 = 不因超时回收 */
  sessionWorkerIdleTimeoutMinutes: number
  /** 时间线当前 run 内同时自动展开的工具详情数量上限 */
  timelineMaxAutoExpandedTools: number
  timelineVisibleTurns: number
  timelineUserMessageStyle: TimelineUserMessageStyle
  uiCustomization: UiCustomization
  /** 侧栏会话显示名，键为规范化后的 sessionFile 绝对路径 */
  sessionDisplayNames: Record<string, string>
  /** 侧栏项目/目录自定义显示名，键为 projectDisplayNameKey(path, isRepositoryGroup) */
  projectDisplayNames: Record<string, string>
  /** 侧栏收藏置顶的会话文件列表 */
  pinnedSessions: string[]
  /** 收藏置顶会话的元数据快照（防跨项目/冷启动消失） */
  pinnedSessionMeta: Record<
    string,
    {
      sessionFile: string
      sessionId: string
      workspacePath: string
      title: string
      kind: 'project' | 'sandbox'
      pinnedAt: number
    }
  >
  /** 已归档会话文件列表 */
  archivedSessions: string[]
  /** 归档会话元数据快照（支持跨项目查看、搜索、恢复和清理） */
  archivedSessionMeta: Record<string, ArchivedSessionMeta>
  /** Manual restore times: auto-archive waits a full N-day grace period after a restore. */
  sessionArchiveRestoredAt: Record<string, number>
  /** 自动归档阈值（天）；0 = 关闭 */
  sessionAutoArchiveDays: SessionAutoArchiveDays
  /** 自动归档是否包含置顶会话；关闭时置顶会话始终受保护 */
  sessionAutoArchivePinned: boolean
  oauthDeviceId: string
  disabledProviders: string[]
  disabledModels: string[]
  addedProviderModels: Record<string, string[]>
  removedProviderModels: Record<string, string[]>
  /** 从侧栏列表中移除/隐藏的 Git worktree 路径 */
  hiddenWorktrees: string[]
  /** Agent 运行时：host = Windows 宿主，wsl = 在 WSL 发行版内运行 */
  agentRuntime: { mode: 'host' | 'wsl'; distro: string | null }
  /** Mobile remote gateway (off unless the user enables it in Settings → 手机连接). */
  remote?: import('./remote/auth-store').RemoteStoredConfig
  /** 每个 WSL 发行版解析出的用户环境（home / PATH / node …），见 wsl/wsl-env.ts */
  wslEnvCache?: Record<string, import('./wsl/wsl-env').WslEnv>
  /** 每个 WSL 发行版内解析到的 pi SDK（启动时先用，后台再校验） */
  wslSdkCache?: Record<string, { at: number; value: import('./wsl/sdk-resolve').WslSdkResolution | null }>
  /** 用户自定义或保存的 SSH 远程主机配置 */
  sshHosts?: import('./ssh/ssh-config').SshHostStoredEntry[]
}

export function defaultCloseToTray(platform = process.platform): boolean {
  return platform === 'win32' || platform === 'linux'
}

const store = new Store<StoreSchema>({
  name: 'pi-desktop',
  defaults: {
    recentProjects: [],
    recentProjectsFixedOrder: false,
    currentProject: null,
    windowBounds: null,
    theme: 'system',
    iconTheme: DEFAULT_ICON_THEME,
    customTheme: null,
    customCssOverride: { enabled: false, css: '' },
    background: { shared: true },
    panelWidths: null,
    extensionOverrides: {},
    skillOverrides: {},
    skillPresentation: {},
    extensionConfigs: {},
    rightPanelPrefs: {
      run: true,
      context: true,
      tree: true,
      files: true,
      ssh: false,
    },
    rightPanelOrder: [],
    language: defaultAppLanguage(),
    closeToTray: defaultCloseToTray(),
    autoOpenLastProject: false,
    sleepBlockWhileRunning: true,
    autoCheckRegistryUpdates: true,
    includePrereleaseUpdates: false,
    lastUpdateCheckAt: 0,
    ignoredUpdateVersion: '',
    alertSoundEnabled: true,
    alertNotificationEnabled: true,
    alertOnExtensionUi: false,
    alertOnRunIdle: true,
    alertOnBackgroundRunIdle: false,
    alertOnRunFailed: true,
    completionNotificationTimeoutSeconds: 15,
    completionNotificationPreview: 'response',
    completionNotificationOnlyWhenUnfocused: true,
    completionNotificationDndUntil: null,
    completionNotificationDelivery: 'system',
    maxSessionWorkers: 4,
    sessionWorkerIdleTimeoutMinutes: 15,
    timelineMaxAutoExpandedTools: DEFAULT_TIMELINE_MAX_AUTO_EXPANDED_TOOLS,
    timelineVisibleTurns: DEFAULT_TIMELINE_VISIBLE_TURNS,
    timelineUserMessageStyle: DEFAULT_TIMELINE_USER_MESSAGE_STYLE,
    uiCustomization: DEFAULT_UI_CUSTOMIZATION,
    sessionDisplayNames: {},
    projectDisplayNames: {},
    pinnedSessions: [],
    pinnedSessionMeta: {},
    archivedSessions: [],
    archivedSessionMeta: {},
    sessionArchiveRestoredAt: {},
    sessionAutoArchiveDays: 0,
    sessionAutoArchivePinned: DEFAULT_SESSION_AUTO_ARCHIVE_PINNED,
    oauthDeviceId: '',
    disabledProviders: [],
    disabledModels: [],
    addedProviderModels: {},
    removedProviderModels: {},
    hiddenWorktrees: [],
    agentRuntime: { mode: 'host', distro: null },
  },
})

// conf's `store` getter re-reads and re-parses the whole JSON file on every `get()` call;
// with a multi-hundred-KB config that costs ~2ms per read and throttled the whole main
// process. Keep an in-memory snapshot validated by the file's stat stamp.
let snapshotCache: { mtimeMs: number; size: number; data: StoreSchema } | null = null

function readSnapshot(): StoreSchema {
  try {
    const st = statSync(store.path)
    if (snapshotCache && snapshotCache.mtimeMs === st.mtimeMs && snapshotCache.size === st.size) {
      return snapshotCache.data
    }
  } catch {
    /* file missing: fall through */
  }
  const data = store.store as StoreSchema
  try {
    const st = statSync(store.path)
    snapshotCache = { mtimeMs: st.mtimeMs, size: st.size, data }
  } catch {
    snapshotCache = null
  }
  return data
}

function invalidateSnapshot(): void {
  snapshotCache = null
}

function cfgGet<K extends keyof StoreSchema>(key: K): StoreSchema[K] {
  return structuredClone(readSnapshot()[key])
}

function cfgSet<K extends keyof StoreSchema>(key: K, value: StoreSchema[K]): void {
  store.set(key, value)
  invalidateSnapshot()
}

// Voice input was removed: drop its leftover settings and the encrypted Codex token.
for (const legacyKey of ['asrConfig', 'codexAccessTokenEnc'] as const) {
  const legacy = store as unknown as { has: (k: string) => boolean; delete: (k: string) => void }
  if (legacy.has(legacyKey)) legacy.delete(legacyKey)
}

export const configStore = {
  get<K extends keyof StoreSchema>(key: K): StoreSchema[K] {
    return cfgGet(key)
  },

  getAll(): Partial<StoreSchema> {
    return readSnapshot()
  },

  set<K extends keyof StoreSchema>(key: K, value: StoreSchema[K]): void {
    cfgSet(key, value)
  },

  setSessionAutoArchivePolicy(days: SessionAutoArchiveDays, includePinned: boolean): void {
    store.set({ sessionAutoArchiveDays: days, sessionAutoArchivePinned: includePinned })
    invalidateSnapshot()
  },

  addRecentProject(path: string): void {
    cfgSet(
      'recentProjects',
      nextRecentProjects(cfgGet('recentProjects'), path, cfgGet('recentProjectsFixedOrder')),
    )
    const hidden = cfgGet('hiddenWorktrees') || []
    if (hidden.some((p: string) => workspacePathsEqual(p, path))) {
      cfgSet('hiddenWorktrees', hidden.filter((p: string) => !workspacePathsEqual(p, path)))
    }
  },

  removeRecentProject(path: string): void {
    const recent = (cfgGet('recentProjects') || []).filter((p: string) => !workspaceRealPathsEqual(p, path))
    cfgSet('recentProjects', recent)
  },

  hideWorktree(path: string): void {
    const hidden = cfgGet('hiddenWorktrees') || []
    if (!hidden.some((p: string) => workspacePathsEqual(p, path))) {
      cfgSet('hiddenWorktrees', uniqueWorkspacePaths([...hidden, path]))
    }
  },

  setProjectDisplayName(path: string, name: string, isRepositoryGroup = false): void {
    const key = projectDisplayNameKey(path, isRepositoryGroup)
    if (!key) return
    const names = { ...(cfgGet('projectDisplayNames') || {}) }
    const trimmed = name.trim()
    if (trimmed) names[key] = trimmed
    else delete names[key]
    cfgSet('projectDisplayNames', names)
  },

  setExtensionOverride(extensionId: string, enabled: boolean): void {
    const overrides = cfgGet('extensionOverrides')
    overrides[extensionId] = enabled
    cfgSet('extensionOverrides', overrides)
  },

  setSkillOverride(key: string, enabled: boolean): void {
    const overrides = { ...cfgGet('skillOverrides') }
    if (enabled) delete overrides[key]
    else overrides[key] = false
    cfgSet('skillOverrides', overrides)
  },

  getSkillOverrides(): Record<string, boolean> {
    return cfgGet('skillOverrides') || {}
  },

  getExtensionConfig(workspaceId: string, extensionId: string): Record<string, unknown> | undefined {
    const key = `${workspaceId}:${extensionId}`
    return cfgGet('extensionConfigs')[key]
  },

  setExtensionConfig(workspaceId: string, extensionId: string, config: Record<string, unknown>): void {
    const configs = cfgGet('extensionConfigs')
    configs[`${workspaceId}:${extensionId}`] = config
    cfgSet('extensionConfigs', configs)
  },

  /** 右侧栏开关与排序一次写入，避免分两次 set 导致只持久化一半 */
  setRightPanelLayout(prefs: Record<string, boolean>, order: string[]): void {
    cfgSet('rightPanelPrefs', prefs)
    cfgSet('rightPanelOrder', order)
  },
}

bindSshPersistence({
  readHosts: () => configStore.get('sshHosts'),
  writeHosts: (hosts) => configStore.set('sshHosts', hosts),
  activeHost: () => {
    const runtime = configStore.get('agentRuntime')
    return runtime?.mode === 'wsl' ? sshDistroHost(runtime.distro) : null
  },
})

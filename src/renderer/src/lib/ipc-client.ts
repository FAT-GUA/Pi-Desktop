import type { AppEvent } from '@shared/app-events'
import type { AppUpdateAvailableInfo, AppUpdateDownloadProgress } from '@shared/app-update'
import type { WorkerExitInfo } from '@renderer/lib/worker-exit-runtime'

declare global {
  interface Window {
    piDesktop?: {
      readonly customThemeDisabled?: boolean
      readonly systemPrefersDark?: boolean
      readonly platform?: string
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      invoke: (channel: string, request?: any) => Promise<any>
      getPathForFile: (file: File) => string
      onEvent: (callback: (event: AppEvent) => void) => () => void
      onWorkerExit: (callback: (info: WorkerExitInfo) => void) => () => void
      onAutoOpened: (callback: (info: { workspaceId: string }) => void) => () => void
      onExtensionUIRequest: (callback: (request: unknown) => void) => () => void
      onExtensionUIDismiss: (callback: (payload: { type: string; id?: string; reason?: string }) => void) => () => void
      onAppUpdateAvailable: (callback: (info: AppUpdateAvailableInfo) => void) => () => void
      onAppUpdateDownloadProgress?: (callback: (info: AppUpdateDownloadProgress) => void) => () => void
      onGitWorkspaceChanged: (callback: (payload: { cwd: string }) => void) => () => void
      onCloseRequested?: (callback: (info: { isStreaming: boolean; terminals?: number }) => void) => () => void
      onNotificationOpenSession?: (
        callback: (payload: {
          ok: boolean
          reason?: string
          workspaceId?: string
          sessionId?: string
          sessionFile?: string
        }) => void,
      ) => () => void
      terminalWrite?: (id: string, data: string) => void
      onTerminalData?: (callback: (payload: { id: string; data: string }) => void) => () => void
      onTerminalExit?: (callback: (payload: { id: string; code: number }) => void) => () => void
      ping: () => string
    }
  }
}

const PREFETCHABLE_SETTINGS_METHODS = new Set([
  'usage.summary',
  'skills.list',
  'prompts.list',
  'extensions.list',
  'extensions.missingRuntimePackages',
  'mcp.config.get',
  'session.archived.list',
  'pi.getInfo',
  'pi.settings.get',
  'sdk.status',
  'sdk.listAvailable',
  'settings.get',
])

const PREFETCH_TTL_MS = 20_000
const prefetchCache = new Map<string, { at: number; data: unknown; archiveRevision?: number }>()
const prefetchInflight = new Map<string, Promise<unknown>>()

// skills.list has no request arguments: both entry points read the foreground workspace.
const skillsKey = 'skills.list'
let skillsWorkspace: string | undefined
let latestSkillsRead: { startedAt: number } | undefined

function invalidateSkills(): void {
  latestSkillsRead = undefined
  prefetchCache.delete(skillsKey)
  prefetchInflight.delete(skillsKey)
}

function beginSkillsRead() {
  // An ordinary read can supersede a pending prefetch even within the same millisecond.
  prefetchInflight.delete(skillsKey)
  latestSkillsRead = { startedAt: Date.now() }
  return latestSkillsRead
}

function skillsReadIsFresh(): boolean {
  return !!latestSkillsRead && Date.now() - latestSkillsRead.startedAt < PREFETCH_TTL_MS
}

function canCacheSkills(read: { startedAt: number }, data: unknown): boolean {
  return read === latestSkillsRead && skillsReadIsFresh() &&
    (data as { complete?: boolean } | null)?.complete === true
}

// Only reads that contain archive state depend on this revision. Older in-flight
// reads (including the settings prefetch) must not republish stale data.
let archiveRevision = 0
let archiveListRevision = 0
let projectRefresh = 0
const archiveSettings = new Set([
  'recentProjects', 'currentProject', 'hiddenWorktrees', 'archivedSessions', 'archivedSessionMeta',
  'sessionArchiveRestoredAt', 'pinnedSessions', 'pinnedSessionMeta',
])

function archiveReadRevision(method: string, request?: { key?: string }): number | undefined {
  if (method === 'session.archived.list') return archiveListRevision
  if (method === 'settings.get' && (!request?.key || archiveSettings.has(request.key))) {
    return archiveRevision
  }
}

function ipcCacheKey(method: string, request: unknown): string {
  if (method === skillsKey) return skillsKey
  try {
    return `${method}:${JSON.stringify(request ?? null)}`
  } catch {
    return `${method}:?`
  }
}

function isWriteLikeMethod(method: string): boolean {
  return /(?:^|\.)(set|save|delete|remove|patch|apply|write|install|installNpm|upgradeNpm|uninstall|uninstallNpm|uninstallRuntime|switch|import|logout|login|clear|rename|create|update)(?:$|\.)/i.test(method)
    || method.endsWith('.set')
    || method.endsWith('.delete')
    || method.endsWith('.save')
    || method.endsWith('.patch')
    || method.endsWith('.remove')
    || method.endsWith('.apply')
    || method.endsWith('.write')
    || method.endsWith('.logout')
    || method.endsWith('.login')
}

async function invokeRaw(method: string, request?: unknown): Promise<unknown> {
  if (!window.piDesktop) {
    console.warn(`[IPC] piDesktop not available, stubbing ${method}`)
    return {}
  }
  return window.piDesktop.invoke(`ipc:${method}`, request)
}

/** Warm read-only settings data off the click path so panels open without waiting on IPC. */
export async function prefetchSettingsData(workspaceId?: string): Promise<void> {
  if (workspaceId !== skillsWorkspace) {
    skillsWorkspace = workspaceId
    invalidateSkills()
  }
  const tasks: Array<[string, unknown]> = [
    ['usage.summary', { days: 7 }],
    ['usage.summary', { days: 30 }],
    ['skills.list', undefined],
    ['prompts.list', undefined],
    ['extensions.list', { workspaceId }],
    ['extensions.missingRuntimePackages', undefined],
    ['mcp.config.get', undefined],
    ['session.archived.list', {}],
    ['pi.getInfo', undefined],
    ['pi.settings.get', undefined],
    ['sdk.status', {}],
    ['sdk.listAvailable', undefined],
  ]
  await Promise.all(tasks.map(async ([method, request]) => {
    if (!window.piDesktop) return
    const revision = archiveReadRevision(method)
    const key = ipcCacheKey(method, request)
    const cached = prefetchCache.get(key)
    if (cached && cached.archiveRevision === revision && Date.now() - cached.at < PREFETCH_TTL_MS) return
    const pending = prefetchInflight.get(key)
    if (pending && (method !== skillsKey || skillsReadIsFresh())) return pending
    const skillsRead = method === skillsKey ? beginSkillsRead() : undefined
    const p = invokeRaw(method, request)
      .then((data) => {
        if (skillsRead !== undefined && !canCacheSkills(skillsRead, data)) return
        if (revision === archiveReadRevision(method)) {
          prefetchCache.set(key, { at: Date.now(), data, archiveRevision: revision })
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (prefetchInflight.get(key) === p) prefetchInflight.delete(key)
      })
    prefetchInflight.set(key, p)
    await p
  }))
}

export function invalidateSettingsPrefetchCache(): void {
  prefetchCache.clear()
  invalidateSkills()
}

class IpcClientImpl {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async invoke<M extends string>(method: M, request?: any): Promise<any> {
    if (!window.piDesktop) {
      console.warn(`[IPC] piDesktop not available, stubbing ${method}`)
      return {}
    }
    if (method !== 'session.archived.delete' && isWriteLikeMethod(method)) {
      invalidateSettingsPrefetchCache()
    } else if (
      method === 'workspace.open' || method === 'workspace.ensureWorker' ||
      (method.startsWith('skills.') && method !== skillsKey)
    ) {
      invalidateSkills()
    }
    // Renderer-only refresh: replace the ordinary list cache, not a separate
    // refresh:true entry, and ignore older in-flight list prefetches.
    if (method === 'session.archived.list' && request?.refresh === true) {
      archiveListRevision++
      request = request.query === undefined ? {} : { query: request.query }
    }
    const cacheable = PREFETCHABLE_SETTINGS_METHODS.has(method)
    const recent = method === 'settings.get' && request?.key === 'recentProjects'
    const refresh = recent && request.refresh === true
    const key = cacheable ? ipcCacheKey(method, recent ? { key: 'recentProjects' } : request) : ''
    if (refresh) {
      projectRefresh++
      prefetchCache.delete(key)
    }
    const snapshot = projectRefresh
    const revision = archiveReadRevision(method, request)
    if (cacheable) {
      const cached = prefetchCache.get(key)
      if (cached && cached.archiveRevision === revision && Date.now() - cached.at < PREFETCH_TTL_MS) {
        try {
          return structuredClone(cached.data)
        } catch {
          return cached.data
        }
      }
    }
    const skillsRead = method === skillsKey ? beginSkillsRead() : undefined
    const result = await ipcClient.invokeRawPublic(method, request)
    if (
      (method === 'settings.set' && result?.key === 'sessionAutoArchivePolicy') ||
      (method === 'session.archive' && result?.ok) ||
      (method === 'session.restore' && result?.restored) ||
      (method === 'session.restoreBatch' && result?.changed) ||
      (method === 'session.archived.scan' && result?.entries?.length) ||
      (method === 'session.archived.delete' && result?.deleted?.length)
    ) {
      archiveRevision++
      archiveListRevision++
    }
    if (cacheable) {
      if (skillsRead !== undefined && !canCacheSkills(skillsRead, result)) return result
      if (revision !== archiveReadRevision(method, request)) return this.invoke(method, request)
      if (!recent || snapshot === projectRefresh) {
        prefetchCache.set(key, { at: Date.now(), data: result, archiveRevision: revision })
      }
    }
    return result
  }

  // Kept as a method so tests can stub `window.piDesktop.invoke` without touching the cache.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async invokeRawPublic(method: string, request?: any): Promise<any> {
    return invokeRaw(method, request)
  }
}

export const ipcClient = new IpcClientImpl()

export function onAppEvent(callback: (event: AppEvent) => void): () => void {
  if (!window.piDesktop) {
    console.warn('[IPC] piDesktop not available, event subscription disabled')
    return () => {}
  }
  return window.piDesktop.onEvent(callback)
}



export function onWorkerExit(callback: (info: WorkerExitInfo) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onWorkerExit(callback)
}

export function onAutoOpened(callback: (info: { workspaceId: string }) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onAutoOpened(callback)
}

export function onExtensionUIRequest(callback: (request: unknown) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onExtensionUIRequest(callback)
}

export function onExtensionUIDismiss(
  callback: (payload: { type: string; id?: string; reason?: string }) => void,
): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onExtensionUIDismiss(callback)
}

export function onAppUpdateAvailable(callback: (info: AppUpdateAvailableInfo) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onAppUpdateAvailable(callback)
}

export function onAppUpdateDownloadProgress(
  callback: (info: AppUpdateDownloadProgress) => void,
): () => void {
  if (!window.piDesktop?.onAppUpdateDownloadProgress) return () => {}
  return window.piDesktop.onAppUpdateDownloadProgress(callback)
}

export function onGitWorkspaceChanged(callback: (payload: { cwd: string }) => void): () => void {
  if (!window.piDesktop) return () => {}
  return window.piDesktop.onGitWorkspaceChanged(callback)
}

export function onCloseRequested(
  callback: (info: { isStreaming: boolean; terminals?: number }) => void,
): () => void {
  if (!window.piDesktop?.onCloseRequested) return () => {}
  return window.piDesktop.onCloseRequested(callback)
}

export function onNotificationOpenSession(
  callback: (payload: {
    ok: boolean
    reason?: string
    workspaceId?: string
    sessionId?: string
    sessionFile?: string
  }) => void,
): () => void {
  if (!window.piDesktop?.onNotificationOpenSession) return () => {}
  return window.piDesktop.onNotificationOpenSession(callback)
}

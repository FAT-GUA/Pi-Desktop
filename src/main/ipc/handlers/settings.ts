import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { shell, BrowserWindow } from 'electron'
import type { AppUpdateAvailableInfo } from '@shared/app-update'
import { configStore, type StoreSchema } from '../../config-store'
import { getMainWindow } from '../../window'
import { invalidateAdapterCatalog } from '../../../extension-compat/adapter-loader'
import { workerManager } from '../../worker-manager'
import { invalidateSdkManagerCaches } from '../../sdk-manager'
import { sessionPreviewProcess } from '../../session-preview-process'
import { registerHandler, registerHandlerWithSchema, sendEvent } from '../registry'
import { settingsSetSchema } from '../schemas'
import { isSandboxWorkspacePath } from '../../sandbox-workspaces'
import { resolveUiLanguage } from '../../ui-language'
import { refreshAppTrayMenu } from '../../tray'
import { refreshSleepBlockSetting } from '../../sleep-blocker'
import { discoverSessionProjects } from '../../session-project-discovery'
import { sessionProjectVisibility } from '../../session-project-visibility'
import { workspacePathKey, workspacePathsEqual } from '@shared/workspace-path'
import { isWslWindowsPath, windowsPathToWsl } from '@shared/wsl-path'
import { getAgentRuntimeConfig } from '../../wsl/runtime-config'
import { awaitWslVm } from '../../wsl/wsl-env'
import { normalizeWorkspaceCwd } from '../../wsl/workspace-path'
import { normalizeSessionAutoArchiveDays } from '@shared/session-archive'
import { scanAutoArchive } from '../../session-archive'
import { isWebLink } from '../../link-preview'

let autoArchiveScanTimer: ReturnType<typeof setTimeout> | null = null

async function scanSavedArchivePolicy(): Promise<void> {
  try {
    if (!normalizeSessionAutoArchiveDays(configStore.get('sessionAutoArchiveDays'))) return
    await scanAutoArchive({ refresh: true })
  } catch (error) {
    console.error('[settings] automatic session archive scan failed', error)
  }
}

function scheduleAutoArchiveScan(): void {
  if (autoArchiveScanTimer !== null) return
  autoArchiveScanTimer = setTimeout(() => {
    autoArchiveScanTimer = null
    void scanSavedArchivePolicy()
  }, 0)
}

function isSandboxPathSafe(path: string): boolean {
  try {
    return isSandboxWorkspacePath(path)
  } catch {
    return path.replace(/\\/g, '/').includes('sandbox-workspaces/')
  }
}

async function readCleanRecentProjects(refresh = false) {
  const raw = configStore.get('recentProjects') || []
  const cleaned = raw.filter((p) => typeof p === 'string' && !!p.trim() && !isSandboxPathSafe(p))
  if (cleaned.length !== raw.length) {
    configStore.set('recentProjects', cleaned)
  }
  // Auto-include project folders that already have sessions in ~/.pi/agent/sessions,
  // so users do not have to add each folder manually before its sessions appear.
  const discovered = (await discoverSessionProjects(refresh)).filter(
    (p) => !cleaned.some((existing) => workspacePathsEqual(existing, p)),
  )
  const { visible: merged, allArchivedWorkspaceKeys } = sessionProjectVisibility(discovered.length > 0 ? [...cleaned, ...discovered] : cleaned)
  // Drop projects whose sessions are all archived (restoring a session brings it back
  // through discovery/filtering automatically).
  if (merged.length !== cleaned.length) {
    const saved = (configStore.get('recentProjects') || []).filter((p) =>
      merged.some((m) => workspacePathsEqual(m, p)),
    )
    if (saved.length !== (configStore.get('recentProjects') || []).length) {
      configStore.set('recentProjects', saved)
    }
  }
  return { recentProjects: merged, allArchivedWorkspaceKeys: [...allArchivedWorkspaceKeys] }
}

/** Only a refreshed currentProject read (cold boot) needs disk and archive validation. */
async function readStartupProject(): Promise<string | null> {
  if (configStore.get('autoOpenLastProject') !== true) return null
  const saved = configStore.get('currentProject')
  if (typeof saved !== 'string' || !saved.trim() || saved.includes('\0')) return null
  const path = normalizeWorkspaceCwd(saved)
  if (!isAbsolute(path) && !isWslWindowsPath(path)) return null
  const runtime = getAgentRuntimeConfig()
  if (runtime.mode === 'wsl') await awaitWslVm()
  if (isSandboxPathSafe(path) || !(await stat(path).catch(() => null))?.isDirectory()) return null
  if (configStore.get('currentProject') !== saved || configStore.get('autoOpenLastProject') !== true) return null

  // The async stat above checked the host path. WSL session headers can instead use a native cwd.
  const { allArchivedWorkspaceKeys } = sessionProjectVisibility([])
  if (allArchivedWorkspaceKeys.has(workspacePathKey(path))) return null
  if (runtime.mode === 'wsl' && runtime.distro &&
      allArchivedWorkspaceKeys.has(workspacePathKey(windowsPathToWsl(runtime.distro, path)))) return null
  return path
}

export function registerSettingsHandlers(): void {
  registerHandler('ipc:settings.get', async (req) => {
    if (req.key) {
      const key = req.key as keyof StoreSchema
      if (key === 'currentProject' && req.refresh === true) {
        return { settings: { currentProject: await readStartupProject() } }
      }
      if (key === 'recentProjects') {
        const { recentProjects, allArchivedWorkspaceKeys } = await readCleanRecentProjects(req.refresh === true)
        return { settings: { recentProjects }, allArchivedWorkspaceKeys }
      }
      return { settings: { [req.key]: configStore.get(key) } }
    }
    const all = { ...configStore.getAll() }
    all.recentProjects = (await readCleanRecentProjects()).recentProjects
    return { settings: all }
  })

  registerHandlerWithSchema('ipc:settings.set', settingsSetSchema, async (req) => {
    if (req.key === 'sessionAutoArchivePolicy') {
      const { days, includePinned } = req.value as { days: StoreSchema['sessionAutoArchiveDays']; includePinned: boolean }
      const changed = normalizeSessionAutoArchiveDays(configStore.get('sessionAutoArchiveDays')) !== days ||
        (configStore.get('sessionAutoArchivePinned') === true) !== includePinned
      if (changed) configStore.setSessionAutoArchivePolicy(days, includePinned)
      // Fold any queued single-key refresh into this save. The reply is the renderer's refresh barrier.
      if (changed || autoArchiveScanTimer !== null) {
        if (autoArchiveScanTimer !== null) clearTimeout(autoArchiveScanTimer)
        autoArchiveScanTimer = null
        await scanSavedArchivePolicy()
      }
      return { key: req.key, value: req.value }
    }
    const key = req.key as keyof StoreSchema
    if (key === 'agentRuntime') {
      const current = configStore.get('agentRuntime')
      const next = req.value as StoreSchema['agentRuntime']
      const changed = current?.mode !== next.mode || current?.distro !== next.distro
      if (changed) {
        if (workerManager.hasActiveTurns) throw new Error('AGENT_RUNTIME_BUSY')
        // Capture the distro's environment before switching (async — the UI shows progress): the
        // WSL-aware dir lookups that follow are then served from cache instead of a synchronous
        // wsl.exe call (seconds while the distro VM boots) on the UI thread.
        if (next.mode === 'wsl' && next.distro) {
          const { resolveWslEnv } = await import('../../wsl/wsl-env')
          const env = await resolveWslEnv(next.distro, { force: true })
          if (!env) throw new Error('WSL_ENV_UNAVAILABLE')
        }
        await workerManager.stop()
        sessionPreviewProcess.stop()
      }
      configStore.set(key, next)
      if (changed) {
        invalidateAdapterCatalog()
        invalidateSdkManagerCaches()
        // Switching into WSL: capture that distro's environment and boot its preview now, so the
        // first project open does not wait on it.
        if (next.mode === 'wsl' && next.distro) {
          const distro = next.distro
          void import('../../startup-warmup').then((m) => m.warmWslRuntime(distro))
        }
        for (const win of BrowserWindow.getAllWindows()) {
          sendEvent(win, { type: 'sdk-runtime-changed' })
        }
      }
      return { key: req.key, value: next }
    }
    const previous = key === 'sessionAutoArchiveDays'
      ? normalizeSessionAutoArchiveDays(configStore.get(key))
      : key === 'sessionAutoArchivePinned'
        ? configStore.get(key) === true
        : configStore.get(key)
    configStore.set(key, req.value as StoreSchema[typeof key])
    if (key === 'sleepBlockWhileRunning') refreshSleepBlockSetting()
    if (key === 'language') {
      const language = resolveUiLanguage()
      if (!Object.is(previous, req.value)) refreshAppTrayMenu(language)
    }
    if (
      (key === 'sessionAutoArchiveDays' || key === 'sessionAutoArchivePinned') &&
      !Object.is(previous, req.value)
    ) {
      scheduleAutoArchiveScan()
    }
    return { key: req.key, value: req.value }
  })

  registerHandler('ipc:app.checkUpdate', async () => {
    const { checkGitHubReleaseUpdate } = await import('../../github-release-check')

    try {
      const result = await checkGitHubReleaseUpdate()
      if (!result.ok) return { status: 'error' }
      if (!result.hasUpdate || !result.latestVersion) {
        return {
          status: 'up-to-date',
          currentVersion: result.currentVersion,
          latestVersion: result.latestVersion ?? result.currentVersion,
        }
      }

      const update: AppUpdateAvailableInfo = {
        currentVersion: result.currentVersion,
        latestVersion: result.latestVersion.replace(/^v/i, ''),
        releaseUrl: result.releaseUrl,
        releaseNotes: result.releaseNotes,
        downloadUrl: result.downloadUrl,
        downloadName: result.downloadName,
        assets: result.assets,
      }
      return { status: 'available', update }
    } catch {
      return { status: 'error' }
    }
  })

  registerHandler('ipc:app.getPendingUpdate', async () => {
    const { getPendingAppUpdate } = await import('../../updater')
    return { update: getPendingAppUpdate() }
  })

  registerHandler('ipc:app.dismissUpdatePrompt', async () => {
    const { clearPendingAppUpdate } = await import('../../updater')
    clearPendingAppUpdate()
    return { ok: true }
  })

  registerHandler('ipc:app.openRelease', async (req) => {
    const slug = (process.env.PI_DESKTOP_GITHUB_REPO || 'FAT-GUA/Pi-Desktop').trim()
    const url = (req.url && String(req.url).trim()) || `https://github.com/${slug}/releases`
    if (!isWebLink(url)) return { ok: false, error: 'invalid_url' }
    await shell.openExternal(url)
    return { ok: true }
  })

  registerHandler('ipc:app.ignoreUpdateVersion', async (req) => {
    const version = String(req.version || '')
      .trim()
      .replace(/^v/i, '')
    configStore.set('ignoredUpdateVersion', version)
    const { clearPendingAppUpdate } = await import('../../updater')
    clearPendingAppUpdate()
    return { ok: true }
  })

  registerHandler('ipc:app.downloadUpdate', async (req) => {
    const { downloadAndLaunchUpdate } = await import('../../app-update-download')
    return downloadAndLaunchUpdate({
      url: String(req.url || ''),
      fileName: String(req.fileName || 'update.bin'),
    })
  })

  registerHandler('ipc:alerts.signal', async (req) => {
    const { traceAudio } = await import('../../audio-trace')
    traceAudio('ipc.alerts.signal', {
      kind: req.kind,
      title: req.title,
      body: String(req.body || '').slice(0, 80),
    })
    const { deliverDesktopAlert } = await import('../../desktop-alerts')
    const win = getMainWindow()
    const kind = req.kind === 'run_idle' ? 'run_idle' : 'extension_ui'
    deliverDesktopAlert(win, {
      kind,
      title: String(req.title || 'Pi'),
      body: String(req.body || ''),
      background: req.background === true,
    })
    return { ok: true }
  })

  registerHandler('ipc:alerts.test', async () => {
    const { deliverTestCompletionNotification } = await import('../../completion-notification')
    deliverTestCompletionNotification()
    return { ok: true }
  })
}
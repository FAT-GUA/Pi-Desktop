import { app, net, shell } from 'electron'
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { chmod, mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import log from 'electron-log'
import { errorMessage } from '@shared/error-message'
import type { AppUpdateDownloadProgress } from '@shared/app-update'
import { getMainWindow } from './window'
import { allowQuitForAppUpdate } from './window-close-guard'

export const APP_UPDATE_DOWNLOAD_PROGRESS_CHANNEL = 'ipc:app-update-download-progress'

const PKEXEC_PATH = '/usr/bin/pkexec'
const DNF_PATH = '/usr/bin/dnf'
/** Installed RPM entry points, current and legacy; differs from the dev/AppImage binary. */
const RPM_APP_EXEC_PATHS = [
  '/opt/Pi/pi-desktop-humanities',
  '/opt/pi-desktop-humanities/pi-desktop-humanities',
]
const STDERR_TAIL_LIMIT = 300
const APP_UPDATE_RELAUNCH_DELAY_MS = 200

let downloadInFlight = false

function sendProgress(payload: AppUpdateDownloadProgress): void {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(APP_UPDATE_DOWNLOAD_PROGRESS_CHANNEL, payload)
}

function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[^\w.\-()+\s[\]]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 180)
  return cleaned || 'update.bin'
}

function isLinuxRpmUpdate(fileName: string): boolean {
  return process.platform === 'linux' && fileName.toLowerCase().endsWith('.rpm')
}

function sanitizeStderrTail(value: string): string {
  return value
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-STDERR_TAIL_LIMIT)
}

function withDetail(code: string, detail: string): string {
  return detail ? `${code}: ${detail}` : code
}

type InstallResult = { ok: true } | { ok: false; error: string }

/**
 * Install a downloaded RPM through polkit + dnf. Resolves only after the child
 * exits: only exit code 0 counts as success, so the renderer never restarts the
 * app while the package was not actually installed.
 */
function installRpmUpdate(dest: string): Promise<InstallResult> {
  log.info('[Updater] installing rpm via pkexec dnf:', dest)
  return new Promise((resolve) => {
    let settled = false
    let stderrTail = ''
    const finish = (result: InstallResult): void => {
      if (settled) return
      settled = true
      resolve(result)
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(PKEXEC_PATH, [DNF_PATH, 'install', '-y', '--nogpgcheck', dest], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error: unknown) {
      finish({ ok: false, error: `pkexec_unavailable: ${errorMessage(error)}` })
      return
    }

    // Drain stdout so a chatty installer cannot block on a full pipe.
    child.stdout?.resume?.()
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-STDERR_TAIL_LIMIT)
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'EACCES') {
        finish({ ok: false, error: 'pkexec_unavailable' })
        return
      }
      finish({ ok: false, error: `installer_spawn_failed: ${errorMessage(error)}` })
    })
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0) {
        finish({ ok: true })
        return
      }
      const tail = sanitizeStderrTail(stderrTail)
      if (code === 126) {
        finish({ ok: false, error: withDetail('pkexec_authorization_cancelled', tail) })
        return
      }
      if (code === 127) {
        finish({ ok: false, error: withDetail('pkexec_unavailable', tail) })
        return
      }
      const status = code === null ? `signal_${signal ?? 'unknown'}` : String(code)
      finish({ ok: false, error: withDetail(`installer_failed_${status}`, tail) })
    })
  })
}

/**
 * Restart into the freshly installed RPM. The current process may be an older
 * user-version binary, so relaunching the current executable would reopen the
 * old version; prefer the fixed RPM entry point and fall back to Electron's
 * default relaunch if that binary is not present.
 */
function scheduleAppRelaunch(): void {
  setTimeout(() => {
    try {
      const execPath = RPM_APP_EXEC_PATHS.find((candidate) => existsSync(candidate))
      if (execPath) {
        log.info('[Updater] relaunching installed rpm:', execPath)
        app.relaunch({ execPath, args: process.argv.slice(1) })
      } else {
        log.warn('[Updater] installed rpm binary missing, relaunching current executable')
        app.relaunch()
      }
      allowQuitForAppUpdate()
      app.quit()
    } catch (error: unknown) {
      log.warn('[Updater] relaunch failed:', errorMessage(error))
    }
  }, APP_UPDATE_RELAUNCH_DELAY_MS)
}

/**
 * Download release asset to temp and open it with the OS (starts installer / AppImage).
 * On Linux, RPM updates are installed in-process through pkexec + dnf and then the
 * app restarts into the installed binary. Non-blocking for UI via progress events;
 * fails quietly if caller swallows errors.
 */
export async function downloadAndLaunchUpdate(opts: {
  url: string
  fileName: string
}): Promise<{ ok: boolean; path?: string; error?: string }> {
  if (downloadInFlight) {
    return { ok: false, error: 'download_in_progress' }
  }
  const url = String(opts.url || '').trim()
  const fileName = safeFileName(String(opts.fileName || 'update.bin'))
  if (!url.startsWith('https://')) {
    return { ok: false, error: 'invalid_url' }
  }

  downloadInFlight = true
  const dir = join(app.getPath('temp'), 'pi-desktop-updates')
  const dest = join(dir, fileName)

  try {
    await mkdir(dir, { recursive: true })
    try {
      await unlink(dest)
    } catch {
      /* ok */
    }

    sendProgress({
      phase: 'downloading',
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      fileName,
    })

    const response = await net.fetch(url, {
      headers: { 'User-Agent': 'pi-desktop', Accept: 'application/octet-stream' },
      redirect: 'follow',
    })
    if (!response.ok || !response.body) {
      throw new Error(`download_http_${response.status}`)
    }

    const totalHeader = response.headers.get('content-length')
    const totalBytes = totalHeader ? Number(totalHeader) || 0 : 0
    let receivedBytes = 0

    const nodeStream = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
    nodeStream.on('data', (chunk: Buffer | string) => {
      const size = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
      receivedBytes += size
      const percent =
        totalBytes > 0 ? Math.min(100, Math.floor((receivedBytes / totalBytes) * 100)) : -1
      sendProgress({
        phase: 'downloading',
        receivedBytes,
        totalBytes,
        percent,
        fileName,
      })
    })

    await pipeline(nodeStream, createWriteStream(dest))

    const completeProgress = {
      receivedBytes,
      totalBytes: totalBytes || receivedBytes,
      percent: 100,
      fileName,
    }

    if (isLinuxRpmUpdate(fileName)) {
      sendProgress({ phase: 'installing', ...completeProgress })
      const installed = await installRpmUpdate(dest)
      if (!installed.ok) {
        throw new Error(installed.error)
      }
      sendProgress({ phase: 'launching', ...completeProgress })
      sendProgress({ phase: 'done', ...completeProgress })
      log.info('[Updater] installed rpm update:', dest)
      scheduleAppRelaunch()
      return { ok: true, path: dest }
    }

    sendProgress({ phase: 'launching', ...completeProgress })

    if (fileName.toLowerCase().endsWith('.appimage')) {
      // Downloaded files are not executable by default; xdg-open needs +x to launch an AppImage.
      await chmod(dest, 0o755)
    }
    const openError = await shell.openPath(dest)
    if (openError) {
      throw new Error(openError)
    }

    sendProgress({ phase: 'done', ...completeProgress })
    log.info('[Updater] launched installer:', dest)
    return { ok: true, path: dest }
  } catch (error: unknown) {
    const message = error instanceof Error ? errorMessage(error) : errorMessage(error)
    log.warn('[Updater] download/launch failed:', message)
    sendProgress({
      phase: 'error',
      receivedBytes: 0,
      totalBytes: 0,
      percent: -1,
      fileName,
      error: message,
    })
    return { ok: false, error: message }
  } finally {
    downloadInFlight = false
  }
}

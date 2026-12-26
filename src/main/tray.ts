import { app, Menu, Tray } from 'electron'
import type { CompletionUiLanguage } from '@shared/completion-preview'
import { resolveAppIcon } from './app-icon'
import { resolveUiLanguage } from './ui-language'
import { getMainWindow } from './window'

let appTray: { tray: Tray; platform: 'win32' | 'linux' } | null = null

export function isAppTrayAvailable(): boolean {
  return appTray !== null && !appTray.tray.isDestroyed()
}

export function focusMainWindow(): void {
  const window = getMainWindow()
  if (!window) return
  if (window.isMinimized()) window.restore()
  if (!window.isVisible()) window.show()
  window.focus()
}

function buildTrayMenu(language = resolveUiLanguage()): Menu {
  const label = (zh: string, en: string, ru: string, ja: string) => ({ zh, en, ru, ja })[language]
  const template: Electron.MenuItemConstructorOptions[] = [
    { label: label('显示 Pi', 'Show Pi', 'Показать Pi', 'Pi を表示'), click: focusMainWindow },
    { type: 'separator' },
    { label: label('退出 Pi', 'Quit Pi', 'Выйти из Pi', 'Pi を終了'), click: () => app.quit() },
  ]
  return Menu.buildFromTemplate(template)
}

export function refreshAppTrayMenu(language: CompletionUiLanguage): void {
  try {
    if (appTray?.platform !== 'linux' || !isAppTrayAvailable()) return
    appTray.tray.setContextMenu(buildTrayMenu(language))
  } catch (error) {
    console.warn('[Tray] Failed to refresh menu:', error)
  }
}

function toggleMainWindow(): void {
  const window = getMainWindow()
  if (window?.isVisible()) window.hide()
  else focusMainWindow()
}

export function ensureAppTray(platform = process.platform): Tray | null {
  if (platform !== 'win32' && platform !== 'linux') return null
  if (appTray && isAppTrayAvailable()) return appTray.tray

  let tray: Tray | undefined
  try {
    const icon = resolveAppIcon()
    if (!icon) {
      console.warn('[Tray] App icon is unavailable')
      return null
    }

    tray = new Tray(icon)
    tray.setToolTip('Pi')
    tray.on('click', toggleMainWindow)
    // Linux tray hosts expose the native context menu, not Electron's right-click event.
    if (platform === 'linux') tray.setContextMenu(buildTrayMenu())
    else tray.on('right-click', () => buildTrayMenu().popup())
    appTray = { tray, platform }
    return tray
  } catch (error) {
    tray?.destroy()
    console.warn('[Tray] Failed to create tray:', error)
    return null
  }
}

export function destroyAppTray(): void {
  appTray?.tray.destroy()
  appTray = null
}

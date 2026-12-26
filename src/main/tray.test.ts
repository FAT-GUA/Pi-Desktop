import { beforeEach, describe, expect, it, vi } from 'vitest'

type FakeMenuItem = { label?: string; type?: string; click?: () => void }
type TrayFailure = 'constructor' | 'setToolTip' | 'setContextMenu' | null

const electron = vi.hoisted(() => {
  const trays: FakeTray[] = []
  const windows: FakeWindow[] = []
  const menuTemplates: FakeMenuItem[][] = []
  const popup = vi.fn()
  const quit = vi.fn()
  let trayFailure: TrayFailure = null

  class FakeTray {
    tooltip = ''
    contextMenu: { items: FakeMenuItem[] } | null = null
    destroyed = false
    listeners = new Map<string, () => void>()

    constructor(readonly image: unknown) {
      if (trayFailure === 'constructor') throw new Error('tray constructor failed')
      trays.push(this)
    }

    setToolTip(value: string): void {
      if (trayFailure === 'setToolTip') throw new Error('tray initialization failed')
      this.tooltip = value
    }

    setContextMenu(menu: { items: FakeMenuItem[] }): void {
      if (trayFailure === 'setContextMenu') throw new Error('native tray menu failed')
      this.contextMenu = menu
    }

    on(event: string, listener: () => void): void {
      this.listeners.set(event, listener)
    }

    destroy(): void {
      this.destroyed = true
    }

    isDestroyed(): boolean {
      return this.destroyed
    }
  }

  class FakeWindow {
    minimized = true
    visible = false
    destroyed = false
    on = vi.fn((_event: string, _listener: (event: { preventDefault: () => void }) => void) => undefined)
    close = vi.fn()
    restore = vi.fn(() => { this.minimized = false })
    show = vi.fn(() => { this.visible = true })
    hide = vi.fn(() => { this.visible = false })
    focus = vi.fn()
    isMinimized = vi.fn(() => this.minimized)
    isVisible = vi.fn(() => this.visible)
    isDestroyed = vi.fn(() => this.destroyed)
  }

  return {
    FakeTray,
    FakeWindow,
    menuTemplates,
    popup,
    quit,
    trays,
    windows,
    mainWindow: null as FakeWindow | null,
    set trayFailure(value: TrayFailure) {
      trayFailure = value
    },
  }
})

const config = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }))
const trayState = vi.hoisted(() => ({ icon: { isEmpty: () => false } as unknown }))
const icon = trayState.icon

vi.mock('electron', () => ({
  app: { quit: electron.quit },
  Tray: electron.FakeTray,
  BrowserWindow: { getAllWindows: () => electron.windows },
  Menu: {
    buildFromTemplate: (template: FakeMenuItem[]) => {
      electron.menuTemplates.push(template)
      return { items: template, popup: electron.popup }
    },
  },
}))

vi.mock('./app-icon', () => ({
  resolveAppIcon: () => trayState.icon as never,
}))

vi.mock('./config-store', () => ({
  configStore: { get: () => config.language },
}))

vi.mock('./window', () => ({
  getMainWindow: () => electron.mainWindow,
}))

vi.mock('./worker-manager', () => ({
  workerManager: { hasActiveTurns: false },
}))

import { destroyAppTray, ensureAppTray, focusMainWindow, isAppTrayAvailable, refreshAppTrayMenu } from './tray'
import { __resetWindowCloseGuardForTest, installWindowCloseGuard } from './window-close-guard'

describe('app tray lifecycle', () => {
  beforeEach(() => {
    __resetWindowCloseGuardForTest()
    destroyAppTray()
    electron.trays.length = 0
    electron.windows.length = 0
    electron.mainWindow = null
    electron.menuTemplates.length = 0
    electron.popup.mockClear()
    electron.quit.mockClear()
    config.language = 'zh'
    trayState.icon = icon
    electron.trayFailure = null
  })

  it('creates and retains one Windows tray with the Pi tooltip', () => {
    const first = ensureAppTray('win32')
    const second = ensureAppTray('win32')

    expect(first).toBe(second)
    expect(electron.trays).toHaveLength(1)
    expect(electron.trays[0].image).toBe(icon)
    expect(electron.trays[0].tooltip).toBe('Pi')
  })

  it('restores and focuses the current window when the tray icon is clicked', () => {
    const win = new electron.FakeWindow()
    electron.mainWindow = win
    electron.windows.push(win)
    ensureAppTray('win32')

    electron.trays[0].listeners.get('click')?.()

    expect(win.restore).toHaveBeenCalledOnce()
    expect(win.show).toHaveBeenCalledOnce()
    expect(win.focus).toHaveBeenCalledOnce()
  })

  it('builds the Windows menu on right-click in the current language and invokes show/quit', () => {
    const win = new electron.FakeWindow()
    win.visible = true
    electron.mainWindow = win
    electron.windows.push(win)
    ensureAppTray('win32')
    config.language = 'en'
    refreshAppTrayMenu('en')
    expect(electron.menuTemplates).toHaveLength(0)
    expect(electron.trays[0].contextMenu).toBeNull()
    electron.trays[0].listeners.get('right-click')?.()

    const menu = electron.menuTemplates[0]
    expect(menu.map((item) => item.label ?? item.type)).toEqual(['Show Pi', 'separator', 'Quit Pi'])
    expect(electron.popup).toHaveBeenCalledOnce()
    menu[0].click?.()
    menu[2].click?.()
    expect(win.show).not.toHaveBeenCalled()
    expect(win.restore).toHaveBeenCalledOnce()
    expect(win.focus).toHaveBeenCalledOnce()
    expect(electron.quit).toHaveBeenCalledOnce()
  })

  it('builds a Chinese Show menu when opened while hidden and restores the existing window', () => {
    const win = new electron.FakeWindow()
    electron.mainWindow = win
    electron.windows.push(win)
    ensureAppTray('win32')

    electron.trays[0].listeners.get('right-click')?.()

    const menu = electron.menuTemplates[0]
    expect(menu.map((item) => item.label ?? item.type)).toEqual(['显示 Pi', 'separator', '退出 Pi'])
    menu[0].click?.()
    expect(win.restore).toHaveBeenCalledOnce()
    expect(win.show).toHaveBeenCalledOnce()
    expect(win.focus).toHaveBeenCalledOnce()
    expect(electron.windows).toHaveLength(1)
  })

  it('shows and hides the main window even when a notification window is first', () => {
    const notification = new electron.FakeWindow()
    notification.visible = true
    const win = new electron.FakeWindow()
    electron.mainWindow = win
    electron.windows.push(notification, win)
    ensureAppTray('win32')

    electron.trays[0].listeners.get('right-click')?.()
    expect(electron.menuTemplates[0][0].label).toBe('显示 Pi')
    electron.menuTemplates[0][0].click?.()
    electron.trays[0].listeners.get('click')?.()
    expect(win.show).toHaveBeenCalledOnce()
    expect(win.focus).toHaveBeenCalledOnce()

    electron.trays[0].listeners.get('right-click')?.()
    expect(electron.menuTemplates[1][0].label).toBe('显示 Pi')
    electron.menuTemplates[1][0].click?.()
    expect(win.focus).toHaveBeenCalledTimes(2)
    expect(notification.show).not.toHaveBeenCalled()
    expect(notification.hide).not.toHaveBeenCalled()
    expect(notification.focus).not.toHaveBeenCalled()
  })

  it('does not show a notification window when the main window is gone', () => {
    const notification = new electron.FakeWindow()
    electron.windows.push(notification)
    ensureAppTray('win32')

    electron.trays[0].listeners.get('click')?.()
    electron.trays[0].listeners.get('right-click')?.()
    electron.menuTemplates[0][0].click?.()

    expect(notification.show).not.toHaveBeenCalled()
    expect(notification.focus).not.toHaveBeenCalled()
  })

  it('creates a Linux tray using the same real app icon', () => {
    const tray = ensureAppTray('linux')
    expect(tray).not.toBeNull()
    expect(electron.trays[0].image).toBe(icon)
  })

  it('registers a native Linux menu that restores the hidden window and requests guarded quit', () => {
    ensureAppTray('linux')
    const tray = electron.trays[0]
    expect(tray.listeners.has('right-click')).toBe(false)
    const menu = tray.contextMenu!.items
    expect(menu.map((item) => item.label ?? item.type)).toEqual(['显示 Pi', 'separator', '退出 Pi'])
    expect(electron.popup).not.toHaveBeenCalled()

    const win = new electron.FakeWindow()
    electron.mainWindow = win
    menu[0].click?.()
    expect(win.restore).toHaveBeenCalledOnce()
    expect(win.show).toHaveBeenCalledOnce()
    expect(win.focus).toHaveBeenCalledOnce()
    menu[2].click?.()
    expect(electron.quit).toHaveBeenCalledOnce()
    expect(isAppTrayAvailable()).toBe(true)
  })

  it('refreshes the Linux menu in place, keeping the last menu if the native update fails', () => {
    ensureAppTray('linux')
    const tray = electron.trays[0]
    refreshAppTrayMenu('en')
    const updated = tray.contextMenu
    expect(updated!.items.map((item) => item.label ?? item.type)).toEqual(['Show Pi', 'separator', 'Quit Pi'])
    expect(electron.trays).toHaveLength(1)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      electron.trayFailure = 'setContextMenu'
      expect(() => refreshAppTrayMenu('zh')).not.toThrow()
      expect(warn).toHaveBeenCalledOnce()
      expect(tray.contextMenu).toBe(updated)
      expect(isAppTrayAvailable()).toBe(true)
      tray.destroy()
      refreshAppTrayMenu('zh')
      expect(warn).toHaveBeenCalledOnce()
    } finally {
      warn.mockRestore()
    }
  })

  it('restores a hidden Linux window on second launch and never hides to a destroyed tray', () => {
    const win = new electron.FakeWindow()
    win.visible = true
    electron.mainWindow = win
    const tray = ensureAppTray('linux')!
    installWindowCloseGuard(win as never, isAppTrayAvailable)
    const close = win.on.mock.calls[0][1]
    close({ preventDefault: vi.fn() })
    expect(win.visible).toBe(false)

    focusMainWindow()
    expect(win.visible).toBe(true)
    expect(win.restore).toHaveBeenCalledOnce()
    expect(win.focus).toHaveBeenCalledOnce()

    tray.destroy()
    close({ preventDefault: vi.fn() })
    expect(win.hide).toHaveBeenCalledOnce()
    expect(win.close).toHaveBeenCalledOnce()
  })

  it('fails safe when the icon is unavailable', () => {
    trayState.icon = null

    expect(ensureAppTray('linux')).toBeNull()
    expect(electron.trays).toHaveLength(0)
  })

  it('closes normally when tray construction or initialization throws', () => {
    for (const failurePoint of ['constructor', 'setToolTip', 'setContextMenu'] as const) {
      electron.trayFailure = failurePoint
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      try {
        const platform = failurePoint === 'setContextMenu' ? 'linux' : 'win32'
        expect(ensureAppTray(platform)).toBeNull()
        expect(isAppTrayAvailable()).toBe(false)
        if (failurePoint !== 'constructor') expect(electron.trays[0].destroyed).toBe(true)

        const win = new electron.FakeWindow()
        electron.mainWindow = win
        let closeHandler: ((event: { preventDefault: () => void }) => void) | undefined
        win.on.mockImplementation((_event, listener) => {
          closeHandler = listener
        })
        installWindowCloseGuard(win as never, () => isAppTrayAvailable())
        const event = { preventDefault: vi.fn() }

        expect(() => closeHandler?.(event)).not.toThrow()
        expect(event.preventDefault).toHaveBeenCalledOnce()
        expect(win.close).toHaveBeenCalledOnce()
        expect(win.hide).not.toHaveBeenCalled()
        expect(warn).toHaveBeenCalledOnce()

        electron.trayFailure = null
        expect(ensureAppTray(platform)).not.toBeNull()
        expect(electron.trays.filter((tray) => !tray.destroyed)).toHaveLength(1)
      } finally {
        destroyAppTray()
        warn.mockRestore()
        __resetWindowCloseGuardForTest()
        electron.mainWindow = null
        electron.trays.length = 0
      }
    }
  })

  it('does not create a tray on unsupported platforms and destroys its owned instance on quit', () => {
    expect(ensureAppTray('darwin')).toBeNull()
    refreshAppTrayMenu('en')
    expect(electron.menuTemplates).toHaveLength(0)
    expect(electron.trays).toHaveLength(0)

    ensureAppTray('win32')
    destroyAppTray()

    expect(electron.trays[0].destroyed).toBe(true)
  })
})

import type { ElectronApplication, Page } from '@playwright/test'

export async function openDockLaunchpad(win: Page) {
  const dock = win.locator('[data-pi-slot="right-dock"]')
  const launchpad = dock.locator('[data-pi-slot="right-dock-launchpad"]')
  const newTab = dock.getByTestId('right-dock-open-tab-btn')
  await launchpad.or(newTab).first().waitFor({ state: 'visible' })
  if (!await launchpad.isVisible()) await newTab.click()
  await launchpad.waitFor({ state: 'visible' })
  return launchpad
}

/** Record the renderer's handoff without starting the OS viewer (including xdg-open on Linux). */
export async function recordSystemOpens(app: ElectronApplication) {
  const opened = await app.evaluateHandle(({ ipcMain }) => {
    const paths: string[] = []
    ipcMain.removeHandler('ipc:shell.openPath')
    ipcMain.handle('ipc:shell.openPath', (_event, request: { path: string }) => {
      paths.push(request.path)
      return { ok: true }
    })
    return paths
  })
  return () => opened.jsonValue()
}

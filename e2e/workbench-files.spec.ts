import { expect, test } from '@playwright/test'
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchCleanApp } from './helpers/clean-launch'
import { openDockLaunchpad, recordSystemOpens } from './helpers/workbench'

test('launchpad opens a file in the system viewer and keeps the Files tree visible at both widths', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pi-e2e-picker-'))
  const project = join(home, 'project')
  try {
    await mkdir(project)
    await copyFile('doc/CONTRIBUTING.md', join(project, 'CONTRIBUTING.md'))
    const app = await launchCleanApp({
      language: 'zh',
      env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, PI_CODING_AGENT_DIR: join(home, '.pi', 'agent') },
      config: { recentProjects: [project], uiCustomization: { shellLaunchpadShowSearch: true } },
    })
    try {
      const win = await app.firstWindow()
      // Windows can clamp the initial bounds to a high-DPI display's work area.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 900))
      const projectButton = win.getByRole('button', { name: 'project', exact: true })
      const projectRow = win.locator('.sidebar-project-row').filter({ has: projectButton })
      await projectRow.getByRole('button', { name: '新对话', exact: true }).click()
      await expect(projectRow.locator('.sidebar-project-hit')).toHaveAttribute('aria-current', 'location')
      const opened = await recordSystemOpens(app)
      const path = join(project, 'CONTRIBUTING.md').replace(/\\/g, '/')
      const dock = win.locator('[data-pi-slot="right-dock"]')
      const launchpad = await openDockLaunchpad(win)
      const search = launchpad.getByRole('textbox')
      await search.fill('CONTRIBUTING.md')
      await search.press('Enter')
      await expect.poll(opened).toEqual([path])
      await expect(launchpad).toBeHidden()
      await expect(dock.getByRole('tab', { name: '文件', exact: true })).toHaveAttribute('aria-selected', 'true')

      const files = dock.locator('.workspace-files-panel')
      const file = files.locator('.files-explorer-rail').getByRole('button', { name: 'CONTRIBUTING.md', exact: true })
      await expect(file).toBeVisible()
      await expect.poll(() => files.evaluate(el => el.clientWidth)).toBeLessThanOrEqual(480)
      await file.click()
      await expect.poll(opened).toEqual([path, path])
      await expect(file).toHaveAttribute('aria-current', 'true')
      await expect(files.getByRole('tab')).toHaveCount(0)
      await expect(files.locator('.files-preview-scroll')).toHaveCount(0)

      await dock.getByRole('button', { name: '全宽展开', exact: true }).click()
      await expect.poll(() => files.evaluate(el => el.clientWidth)).toBeGreaterThan(480)
      await expect(file).toBeVisible()
      await dock.getByRole('button', { name: '退出全宽', exact: true }).click()
      await expect.poll(() => files.evaluate(el => el.clientWidth)).toBeLessThanOrEqual(480)
      await expect(file).toBeVisible()
      await expect(file).toHaveAttribute('aria-current', 'true')
      await expect(files.locator('.files-preview-scroll')).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

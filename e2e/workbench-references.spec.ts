import { expect, test } from '@playwright/test'
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'
import { openDockLaunchpad, recordSystemOpens } from './helpers/workbench'

test('quoted workspace files stay frozen across a cold history load', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pi-e2e-reference-'))
  const seen: Seen[] = []
  const model = startScriptedModel(() => ({ text: 'Reference received' }), seen)
  const port = await listen(model)
  const options = { home, keepHome: true }
  const historyChip = '[data-pi-slot="timeline-user-row"] [data-pi-slot="reference-chip"]'
  try {
    const agent = await launchAgentApp(port, options)
    const original = join(agent.project, 'README.md')
    let snapshot: string
    try {
      const { win } = agent
      await writeFile(original, 'Version at capture')
      await agent.newSession()
      const launchpad = await openDockLaunchpad(win)
      await launchpad.getByRole('button', { name: 'Files', exact: true }).click()
      const input = win.locator('[data-pi-slot="composer-input"]')
      await input.pressSequentially('Check captured notes ')
      await win.locator('.files-explorer-rail').getByRole('button', { name: 'README.md', exact: true }).click({ button: 'right' })
      await win.getByRole('menu').getByRole('button', { name: 'Quote in chat', exact: true }).click()
      const draft = input.locator('[data-pi-slot="reference-chip"]')
      await expect(draft).toHaveCount(1)
      await win.keyboard.press('ControlOrMeta+z')
      await expect(draft).toHaveCount(0)
      await win.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y')
      await expect(draft).toHaveCount(1)
      snapshot = (await input.locator('[data-attachment-reference]').getAttribute('data-attachment-path'))!
      expect(snapshot.startsWith(join(agent.configDir, 'clipboard-images', 'pi-clipboard-'))).toBe(true)
      expect(await readFile(snapshot, 'utf8')).toBe('Version at capture')
      await input.press('Enter')
      await expect(win.getByText('Reference received', { exact: true })).toBeVisible()
      const request = seen.find(s => s.firstUser.includes('Check captured notes'))
      expect(request?.firstUser).toContain(`README.md\n${snapshot}`)
      expect(request?.firstUser).not.toContain(original)
      await expect(win.locator(historyChip)).toHaveCount(1)
    } finally {
      await agent.close()
    }

    // Sent snapshots must survive the normal seven-day clipboard sweep.
    const old = new Date(Date.now() - 10 * 86400_000)
    await utimes(snapshot, old, old)
    await writeFile(original, 'New live version')
    const cold = await launchAgentApp(port, options)
    try {
      const { win } = cold
      const row = win.locator('[data-session-file]').filter({ hasText: 'Check captured notes' }).locator('button').first()
      if (!await row.isVisible()) await win.getByRole('button', { name: 'demo', exact: true }).first().click()
      await row.click()
      await expect(win.getByText('Reference received', { exact: true })).toBeVisible()
      await expect(win.locator(historyChip)).toHaveCount(1, { timeout: 5000 })
      await win.locator(historyChip).getByRole('button').click()
      const dialog = win.locator('dialog[open]')
      await expect(dialog.locator('pre')).toContainText('Version at capture')
      await expect(dialog).not.toContainText('New live version')
      const opened = await recordSystemOpens(cold.app)
      await dialog.getByRole('button', { name: 'Go to source' }).click()
      await expect.poll(opened).toEqual([original.replace(/\\/g, '/')])
    } finally {
      await cold.close()
    }
  } finally {
    model.close()
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

import { expect, test as base } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launchAgentApp, listen, startScriptedModel, type AgentApp, type Seen } from './helpers/scripted-agent'
import { openDockLaunchpad } from './helpers/workbench'

const prompt = 'Make a note in notes.txt'
const test = base.extend<{ session: AgentApp & { seen: Seen[] } }>({
  session: async ({}, runSession) => {
    const seen: Seen[] = []
    const model = startScriptedModel((firstUser, results) => {
      if (!firstUser.includes(prompt)) return { text: 'OK' }
      return results.length === 0
        ? { tool: { name: 'write', args: { path: 'notes.txt', content: 'hi' } } }
        : { text: 'Note saved' }
    }, seen)
    let agent: AgentApp | undefined
    try {
      agent = await launchAgentApp(await listen(model))
      await agent.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 900))
      const row = agent.win.locator('.sidebar-project-row').filter({ hasText: 'demo' })
      await row.getByRole('button', { name: 'New session', exact: true }).click()
      await expect(row.getByRole('button', { name: 'demo', exact: true })).toHaveAttribute('aria-current', 'location')
      await runSession({ ...agent, seen })
    } finally {
      model.close()
      await agent?.close()
    }
  },
})

test('Tab replaces @README with one file attachment and keeps the surrounding draft', async ({ session }) => {
  const { win } = session
  const editor = win.locator('[data-pi-slot="composer-input"]')
  await editor.pressSequentially('Inspect @README')
  const candidate = win.locator('[data-file-popover] [data-file-search-idx="0"]')
  await expect(candidate).toBeVisible({ timeout: 8_000 })
  await expect(candidate).toContainText('README.md')
  await win.keyboard.press('Tab')
  await win.keyboard.type(' and check why zoom breaks')

  const chip = editor.locator('.rich-attachment-chip')
  await expect(chip).toHaveCount(1)
  await expect(chip).toHaveAttribute('data-attachment-path', 'README.md')
  await expect(editor).toHaveText('Inspect README.md and check why zoom breaks')
})

test('write saves the file in the active project and the agent replies after the tool result', async ({ session }) => {
  await session.send(prompt)
  await expect(session.win.getByText('Note saved', { exact: true })).toBeVisible({ timeout: 60_000 })
  const turns = session.seen.filter(request => request.firstUser.includes(prompt))
  expect(turns.map(request => request.toolResults)).toEqual([0, 1])
  expect(await readFile(join(session.project, 'notes.txt'), 'utf8')).toBe('hi')
})

test('vertical wheel scrolls overflowing right dock tabs horizontally', async ({ session }) => {
  const { win } = session
  const dock = win.locator('[data-pi-slot="right-dock"]')
  await win.locator('.panel-resize-edge--right').dragTo(dock, { targetPosition: { x: 220, y: 100 } })
  const strip = dock.locator('[data-dock-tabstrip="top"]').getByRole('tablist')
  for (const name of ['Run', 'Files', 'Context', 'Tree']) {
    const launchpad = await openDockLaunchpad(win)
    await launchpad.getByRole('button', { name, exact: true }).click()
    await expect(strip.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true')
  }
  const firstTab = strip.getByRole('tab').first()
  await firstTab.click()
  await expect(firstTab).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => strip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(1)
  const scrollLeft = () => strip.evaluate(el => el.scrollLeft)
  await strip.hover()
  const scrollWidth = await strip.evaluate(el => el.scrollWidth)
  await win.mouse.wheel(0, -scrollWidth)
  await expect.poll(scrollLeft).toBeLessThanOrEqual(1)
  const start = await scrollLeft()
  await win.mouse.wheel(0, 200)
  await expect.poll(scrollLeft).toBeGreaterThan(Math.max(start, 1))
  await win.mouse.wheel(0, -scrollWidth)
  await expect.poll(scrollLeft).toBeLessThanOrEqual(1)
})

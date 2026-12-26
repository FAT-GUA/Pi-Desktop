import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

const ICON_THEMES = ['Phosphor', 'Lucide', 'Fluent', 'Hugeicons', 'Iconoir']

async function openAppearance(agent: Awaited<ReturnType<typeof launchAgentApp>>) {
  await agent.openSettings()
  await agent.win.getByText('Appearance', { exact: true }).first().click()
  await expect(agent.win.locator('.settings-seg-icon-theme')).toBeVisible()
}

async function measureIconTheme(agent: Awaited<ReturnType<typeof launchAgentApp>>) {
  const group = agent.win.locator('.settings-seg-icon-theme')
  return group.evaluate((element) => {
    const groupRect = element.getBoundingClientRect()
    const buttons = [...element.querySelectorAll('button')].map((button) => {
      const rect = button.getBoundingClientRect()
      return {
        label: button.textContent?.trim() ?? '',
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        clientWidth: button.clientWidth,
        scrollWidth: button.scrollWidth,
      }
    })
    return {
      group: {
        left: groupRect.left,
        right: groupRect.right,
        width: groupRect.width,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      },
      buttons,
    }
  })
}

test.describe('icon theme settings', () => {
  test.setTimeout(120_000)

  test('keeps icon themes horizontal, wraps only when needed, and persists draft actions', async () => {
    const model = startScriptedModel(() => ({ text: 'Icon theme layout check.' }), [])
    const agent = await launchAgentApp(await listen(model), { config: { theme: 'light' } })
    const { win } = agent
    try {
      await openAppearance(agent)
      const group = win.locator('.settings-seg-icon-theme')
      const buttons = group.getByRole('button')
      await expect(buttons).toHaveCount(5)
      for (const label of ICON_THEMES) await expect(group.getByRole('button', { name: label, exact: true })).toBeVisible()

      const wide = await measureIconTheme(agent)
      console.log(`[icon-theme] wide viewport=${(await win.evaluate(() => innerWidth))} group=${wide.group.width}px buttons=${JSON.stringify(wide.buttons.map(({ label, left, top, width, height }) => ({ label, left, top, width, height })))}`)
      expect(wide.group.scrollWidth).toBeLessThanOrEqual(wide.group.clientWidth)
      expect(wide.buttons.map((button) => button.top)).toEqual([wide.buttons[0].top, wide.buttons[0].top, wide.buttons[0].top, wide.buttons[0].top, wide.buttons[0].top])
      expect(wide.buttons.map((button) => button.left)).toEqual([...wide.buttons].sort((a, b) => a.left - b.left).map((button) => button.left))
      for (const button of wide.buttons) {
        expect(button.scrollWidth, `${button.label} text overflows`).toBeLessThanOrEqual(button.clientWidth)
        expect(button.right).toBeLessThanOrEqual(wide.group.right)
      }

      const initial = (await group.locator('button[aria-pressed="true"]').textContent())?.trim()
      expect(initial).toBeTruthy()
      const alternate = initial === 'Lucide' ? 'Phosphor' : 'Lucide'
      await group.getByRole('button', { name: alternate, exact: true }).click()
      await expect(win.getByRole('button', { name: 'Discard', exact: true })).toBeEnabled()
      await expect(win.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
      await win.getByRole('button', { name: 'Discard', exact: true }).click()
      await expect(group.locator('button[aria-pressed="true"]')).toHaveText(initial!)
      await expect(win.getByRole('button', { name: 'Discard', exact: true })).toBeDisabled()
      await expect(win.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()

      await group.getByRole('button', { name: 'Iconoir', exact: true }).click()
      await expect(win.getByRole('button', { name: 'Discard', exact: true })).toBeEnabled()
      await expect(win.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
      await win.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(win.getByRole('button', { name: 'Discard', exact: true })).toBeDisabled()
      await expect(win.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
      await expect.poll(() => JSON.parse(fs.readFileSync(path.join(agent.configDir, 'pi-desktop.json'), 'utf8')).iconTheme).toBe('iconoir')

      await win.getByRole('button', { name: 'Back', exact: true }).click()
      await openAppearance(agent)
      await expect(win.locator('.settings-seg-icon-theme button[aria-pressed="true"]')).toHaveText('Iconoir')

      await win.setViewportSize({ width: 400, height: 900 })
      const narrow = await measureIconTheme(agent)
      console.log(`[icon-theme] narrow viewport=${(await win.evaluate(() => innerWidth))} group=${narrow.group.width}px buttons=${JSON.stringify(narrow.buttons.map(({ label, left, top, width, height }) => ({ label, left, top, width, height })))}`)
      expect(narrow.group.scrollWidth).toBeLessThanOrEqual(narrow.group.clientWidth)
      const rows = new Map<number, number>()
      for (const button of narrow.buttons) rows.set(button.top, (rows.get(button.top) ?? 0) + 1)
      expect(rows.size).toBeGreaterThanOrEqual(1)
      expect(Math.max(...rows.values())).toBeGreaterThan(1)
      for (const button of narrow.buttons) {
        expect(button.scrollWidth, `${button.label} text overflows`).toBeLessThanOrEqual(button.clientWidth)
        expect(button.right).toBeLessThanOrEqual(narrow.group.right + 0.5)
      }
    } finally {
      await agent.close()
      model.close()
    }
  })
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  launchAgentApp,
  listen,
  prepareScriptedHome,
  startScriptedModel,
} from './helpers/scripted-agent'

const pinnedId = 'a1b2c3d4-1111-4111-8111-111111111111'
const activeId = 'b2c3d4e5-2222-4222-8222-222222222222'
const pinnedTitle = '置顶对话的真实标题非常长需要截断显示'
const activeTitle = '活跃对话的超长真实标题用于验证截断不会压到右侧操作按钮和来源文字'

function seedSession(dir: string, cwd: string, id: string, text: string, timestamp: number) {
  const file = path.join(dir, `${id}.jsonl`)
  const iso = new Date(timestamp).toISOString()
  fs.writeFileSync(file, [
    { type: 'session', version: 3, id, timestamp: iso, cwd },
    {
      type: 'message',
      id: `user-${id}`,
      parentId: null,
      timestamp: iso,
      message: { role: 'user', content: [{ type: 'text', text }], timestamp },
    },
  ].map((entry) => JSON.stringify(entry)).join('\n') + '\n')
  return file
}

async function measureRow(row: Locator) {
  return row.evaluate((el) => {
    const box = (node: Element) => {
      const rect = node.getBoundingClientRect()
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        centerY: rect.top + rect.height / 2,
      }
    }
    const spans = el.querySelectorAll(':scope > span')
    const title = spans[1] as HTMLElement
    const meta = spans[2] as HTMLElement | undefined
    const style = getComputedStyle(el)
    const titleStyle = getComputedStyle(title)
    return {
      row: box(el),
      title: box(title),
      titleScrollWidth: title.scrollWidth,
      titleClientWidth: title.clientWidth,
      meta: meta ? box(meta) : null,
      fontSize: titleStyle.fontSize,
      fontWeight: titleStyle.fontWeight,
      lineHeight: titleStyle.lineHeight,
      borderRadius: style.borderRadius,
      paddingLeft: style.paddingLeft,
      paddingRight: style.paddingRight,
    }
  })
}

async function expectAligned(win: Page, pinned: Locator, active: Locator, width: number) {
  const sidebar = win.locator('[data-pi-slot="shell-sidebar"]')
  await expect(sidebar).toHaveCSS('width', `${width}px`)
  await expect(pinned.getByText(/置顶对话的真实标题/)).toBeVisible()
  await expect(active.getByText(/活跃对话的超长真实标题/)).toBeVisible()

  const pinnedRow = pinned.locator('.nav-row').first()
  const activeRow = active.locator('.nav-row').first()
  const pinnedMeasure = await measureRow(pinnedRow)
  const activeMeasure = await measureRow(activeRow)

  for (const key of ['left', 'right', 'width', 'height'] as const) {
    expect(pinnedMeasure.row[key], `${key} @ ${width}`).toBeCloseTo(activeMeasure.row[key], 1)
  }
  expect(pinnedMeasure.title.left).toBeCloseTo(activeMeasure.title.left, 1)
  expect(pinnedMeasure.title.top - pinnedMeasure.row.top).toBeCloseTo(
    activeMeasure.title.top - activeMeasure.row.top,
    1,
  )
  expect(pinnedMeasure.title.height).toBeCloseTo(activeMeasure.title.height, 1)
  expect(pinnedMeasure.fontSize).toBe(activeMeasure.fontSize)
  expect(pinnedMeasure.fontWeight).toBe(activeMeasure.fontWeight)
  expect(pinnedMeasure.lineHeight).toBe(activeMeasure.lineHeight)
  expect(pinnedMeasure.borderRadius).toBe(activeMeasure.borderRadius)
  expect(pinnedMeasure.paddingLeft).toBe(activeMeasure.paddingLeft)
  expect(pinnedMeasure.paddingRight).toBe(activeMeasure.paddingRight)

  for (const section of [pinned, active]) {
    const header = section.locator('.sidebar-section-head')
    const headerTitle = await header.locator('.sidebar-section-title').evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return { left: rect.left, right: rect.right, bottom: rect.bottom }
    })
    const headerBox = await header.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return { top: rect.top, bottom: rect.bottom }
    })
    const row = section === pinned ? pinnedMeasure : activeMeasure
    expect(row.title.left).toBeGreaterThan(headerTitle.left + 8)
    const gap = row.row.top - headerBox.bottom
    expect(gap).toBeGreaterThanOrEqual(1)
    expect(gap).toBeLessThanOrEqual(10)
  }

  for (const [measure, title] of [
    [pinnedMeasure, pinnedTitle],
    [activeMeasure, activeTitle],
  ] as const) {
    expect(measure.titleScrollWidth).toBeGreaterThan(measure.titleClientWidth)
    if (measure.meta) {
      expect(measure.title.right).toBeLessThanOrEqual(measure.meta.left + 0.5)
      expect(measure.meta.right).toBeLessThanOrEqual(measure.row.right - 20)
    }
    expect(measure.row.left + measure.row.width).toBeGreaterThanOrEqual(measure.title.right)
    if (measure === pinnedMeasure) {
      expect(await pinnedRow.getAttribute('title')).toContain(title)
      expect(await pinnedRow.getAttribute('title')).toContain('demo')
    } else {
      expect(await activeRow.getAttribute('title')).toContain(title)
      expect(await activeRow.getAttribute('title')).toContain('demo')
    }
  }
  await expect(pinned).not.toContainText(pinnedId.slice(0, 8))
  await expect(active).not.toContainText(activeId.slice(0, 8))
}

test('pinned and active drawer rows show real titles and share identical geometry at narrow and wide widths', async () => {
  test.setTimeout(120_000)
  const model = startScriptedModel(() => ({ text: 'OK' }), [])
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-e2e-align-'))
  const seeded = prepareScriptedHome(home)
  const sessionDir = path.join(
    seeded.agentDir,
    'sessions',
    `--${seeded.project.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`,
  )
  fs.mkdirSync(sessionDir, { recursive: true })
  const now = Date.now()
  const pinnedFile = seedSession(sessionDir, seeded.project, pinnedId, pinnedTitle, now - 60_000)
  const activeFile = seedSession(sessionDir, seeded.project, activeId, activeTitle, now - 30_000)

  const agent = await launchAgentApp(await listen(model), {
    language: 'zh',
    home,
    config: { windowBounds: { width: 900, height: 700 }, autoCheckRegistryUpdates: false },
  })
  const { win, project } = agent
  try {
    await win.setViewportSize({ width: 900, height: 700 })
    const sidebar = win.locator('[data-pi-slot="shell-sidebar"]')
    const pinned = sidebar.getByTestId('sidebar-pinned-sessions-drawer')
    const active = sidebar.getByTestId('sidebar-active-sessions-drawer')

    await win.evaluate(({ pinnedFile, pinnedId, activeFile, project }) => {
      const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => {
        setSidebarWidth: (width: number) => void
        togglePinSession: (file: string, meta: Record<string, unknown>) => void
        markSessionSettled: (file: string) => void
        markSessionViewed: (file: string) => void
      } } } }).__piE2E
      const store = useUIStore.getState()
      store.setSidebarWidth(200)
      // Legacy broken snapshot: the persisted title was the sessionId prefix.
      store.togglePinSession(pinnedFile, {
        sessionId: pinnedId,
        workspacePath: project,
        title: pinnedId.slice(0, 8),
        kind: 'project',
      })
      store.markSessionSettled(activeFile)
      store.markSessionViewed(activeFile)
    }, { pinnedFile, pinnedId, activeFile, project })

    for (const width of [200, 320]) {
      if (width !== 200) {
        await win.evaluate((nextWidth) => {
          const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => {
            setSidebarWidth: (width: number) => void
          } } } }).__piE2E
          useUIStore.getState().setSidebarWidth(nextWidth)
        }, width)
      }
      await expectAligned(win, pinned, active, width)
    }
    await expect(sidebar).toHaveCSS('width', '320px')
    await win.evaluate(() => {
      const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => {
        setSidebarWidth: (width: number) => void
      } } } }).__piE2E
      useUIStore.getState().setSidebarWidth(200)
    })
    await expect(sidebar).toHaveCSS('width', '200px')

    const pinnedRow = pinned.locator('.nav-row').first()
    const activeRow = active.locator('.nav-row').first()
    for (const [row, label] of [
      [pinnedRow, '取消置顶'],
      [activeRow, '从列表移除'],
    ] as const) {
      await row.hover()
      const button = row.getByRole('button', { name: label, exact: true })
      await expect.poll(() => button.evaluate((el) => parseFloat(getComputedStyle(el).opacity))).toBeGreaterThan(0.5)
      const geometry = await row.evaluate((el) => {
        const rowRect = el.getBoundingClientRect()
        const buttonEl = el.querySelector('button')!
        const buttonRect = buttonEl.getBoundingClientRect()
        const titleRect = (el.querySelectorAll(':scope > span')[1] as HTMLElement).getBoundingClientRect()
        return {
          buttonLeft: buttonRect.left,
          buttonRight: buttonRect.right,
          buttonCenterY: buttonRect.top + buttonRect.height / 2,
          rowLeft: rowRect.left,
          rowRight: rowRect.right,
          rowCenterY: rowRect.top + rowRect.height / 2,
          titleRight: titleRect.right,
        }
      })
      expect(geometry.buttonRight).toBeLessThanOrEqual(geometry.rowRight)
      expect(geometry.buttonLeft).toBeGreaterThanOrEqual(geometry.rowLeft)
      expect(geometry.buttonLeft).toBeGreaterThanOrEqual(geometry.titleRight - 0.5)
      expect(Math.abs(geometry.buttonCenterY - geometry.rowCenterY)).toBeLessThanOrEqual(1)
      await button.focus()
      await expect(button).toBeFocused()
      await expect.poll(() => button.evaluate((el) => parseFloat(getComputedStyle(el).opacity))).toBeGreaterThan(0.5)
    }

    for (const [section, row] of [
      [pinned, pinnedRow],
      [active, activeRow],
    ] as const) {
      const toggle = section.locator('.sidebar-section-hit')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await expect(section.locator('.nav-row')).toHaveCount(0)
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await expect(section.locator('.nav-row')).toHaveCount(1)
      await expect(row).toBeVisible()
    }

    await pinnedRow.hover()
    await pinned.locator('.nav-row').first().getByRole('button', { name: '取消置顶', exact: true }).click()
    await expect(pinned).toHaveCount(0)
    await activeRow.hover()
    await active.locator('.nav-row').first().getByRole('button', { name: '从列表移除', exact: true }).click()
    await expect(active).toHaveCount(0)
  } finally {
    await agent.close()
    model.close()
  }
})

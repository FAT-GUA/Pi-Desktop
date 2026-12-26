import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

test('activity keeps the title and opens a running session from another project', async () => {
  const model = startScriptedModel(() => ({ text: 'Background work complete', delayMs: 8000 }), [])
  const agent = await launchAgentApp(await listen(model))
  try {
    await agent.newSession()
    await agent.send('Background task')
    await expect.poll(() => agent.win.evaluate(async () => {
      const api = (window as unknown as { piDesktop: { invoke: (channel: string) => Promise<{ workers: { running: boolean }[] }> } }).piDesktop
      return (await api.invoke('ipc:desktop.status')).workers.some((worker) => worker.running)
    })).toBe(true)

    const other = path.join(agent.home, 'code', 'other')
    fs.mkdirSync(other, { recursive: true })
    await agent.win.evaluate((workspace) => {
      const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => {
        setWorkspace: (path: string) => void
        clearTimeline: () => void
        setHistoryMeta: (total: number, loaded: number, file: null) => void
        setHistoryLoading: (loading: boolean) => void
        setRunState: (state: { status: 'idle' }) => void
      } } } }).__piE2E
      const store = useUIStore.getState()
      store.setWorkspace(workspace)
      store.clearTimeline()
      store.setHistoryMeta(0, 0, null)
      store.setHistoryLoading(false)
      store.setRunState({ status: 'idle' })
    }, other)

    const drawer = agent.win.getByTestId('sidebar-active-sessions-drawer')
    const toggle = drawer.locator('button[aria-expanded]').first()
    if ((await toggle.getAttribute('aria-expanded')) === 'false') {
      await toggle.click()
    }
    await drawer.getByRole('button', { name: /Background task/ }).click()
    await expect(agent.win.getByText('Background work complete').first()).toBeVisible()
    await expect.poll(() => agent.win.evaluate(() => {
      const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => { currentWorkspace: string } } } }).__piE2E
      return useUIStore.getState().currentWorkspace
    })).toBe(agent.project)
  } finally {
    await agent.close()
    model.close()
  }
})

test('Chinese sidebar drawers appear only with sessions and share the narrow section controls', async () => {
  const model = startScriptedModel(() => ({ text: 'OK' }), [])
  const windowBounds = { width: 900, height: 600 }
  const agent = await launchAgentApp(await listen(model), { language: 'zh', config: { windowBounds, autoCheckRegistryUpdates: false } })
  const { win, project } = agent
  try {
    await win.setViewportSize(windowBounds)
    const sidebar = win.locator('[data-pi-slot="shell-sidebar"]')
    const pinned = sidebar.getByTestId('sidebar-pinned-sessions-drawer')
    const active = sidebar.getByTestId('sidebar-active-sessions-drawer')
    const titles = sidebar.locator('.sidebar-section-title')
    const expectEmpty = async () => {
      await expect(titles).toHaveText(['对话', '项目'])
      await expect(pinned.or(active)).toHaveCount(0)
      await expect(sidebar.getByText('暂无运行中或近 1 小时活跃对话')).toHaveCount(0)
    }
    await expectEmpty()

    const sandboxWorkspace = path.join(project, 'sandbox-workspaces', 'box')
    await win.evaluate(({ sandboxWorkspace, pinFile, activeFile }) => {
      const recent = { sessionId: 'recent', sessionFile: activeFile, workspaceId: sandboxWorkspace, title: '资料整理', updatedAt: Date.now(), modelId: 'scripted' }
      const pin = { sessionId: 'pin', workspacePath: sandboxWorkspace, title: '研究提纲' }
      const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => {
        setSidebarWidth: (width: number) => void
        setSessions: (items: typeof recent[]) => void
        togglePinSession: (file: string, meta: typeof pin) => void
        markSessionSettled: (file: string) => void
      } } } }).__piE2E
      const store = useUIStore.getState()
      store.setSidebarWidth(200)
      store.setSessions([recent])
      store.togglePinSession(pinFile, pin)
      store.markSessionSettled(activeFile)
    }, { sandboxWorkspace, pinFile: path.join(project, 'pin.jsonl'), activeFile: path.join(project, 'recent.jsonl') })

    await expect(sidebar).toHaveCSS('width', '200px')
    await expect(titles).toHaveText(['置顶对话', '对话', '项目', '活跃对话'])
    await expect(pinned.getByText('研究提纲')).toBeVisible()
    await expect(active.getByText('资料整理')).toBeVisible()
    await expect(pinned.locator('.nav-row')).toHaveAttribute('title', '研究提纲 · 对话')
    await expect(active.locator('.nav-row')).toHaveAttribute('title', '资料整理 · 对话')
    await expect(sidebar.getByText('临时对话', { exact: true })).toHaveCount(0)
    const conversations = sidebar.locator('.sidebar-conversation-section')
    const projects = sidebar.locator('.sidebar-project-section')
    const sections = [pinned, conversations, projects, active]
    for (const section of sections) {
      const toggle = section.locator('.sidebar-section-hit')
      const arrow = toggle.locator('.sidebar-section-title + .chevron-expand')
      await expect(arrow).toBeInViewport()
      await expect(arrow).toHaveAttribute('aria-hidden', 'true')
      for (const open of [false, true]) {
        if (await toggle.getAttribute('aria-expanded') !== String(open)) await toggle.click()
        await expect(toggle).toHaveAttribute('aria-expanded', String(open))
        await expect(arrow).toHaveAttribute('data-open', String(open))
        await expect.poll(() => arrow.evaluate((el) => {
          const transform = getComputedStyle(el).transform
          const matrix = new DOMMatrix(transform === 'none' ? undefined : transform)
          return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI
        })).toBeCloseTo(open ? 90 : 0)
        if (section === pinned || section === active) await expect(section.locator('.nav-row')).toHaveCount(open ? 1 : 0)
      }
      if (section === pinned || section === active) {
        const rail = section.locator('.overlay-scroll-host > .overlay-scrollbar-rail')
        await expect(rail.locator(':scope > .overlay-scrollbar-rail__thumb')).toHaveCSS('opacity', '0')
      }
    }

    for (const name of ['搜索对话', '搜索项目']) await sidebar.getByRole('button', { name, exact: true }).click()
    const left = await conversations.locator('.sidebar-section-title').evaluate((el) => el.getBoundingClientRect().left)
    let bottom = 0
    for (const section of sections) {
      const header = section.locator('.sidebar-section-head')
      const controls = header.locator('.sidebar-section-title, .chevron-expand, input, .sidebar-section-action')
      const boxes = await controls.evaluateAll((els) => els.map((el) => {
        const { left, right, top, bottom } = el.getBoundingClientRect()
        return { left, right, top, bottom, center: (top + bottom) / 2 }
      }))
      const [title, arrow] = boxes
      expect(title.left).toBeCloseTo(left)
      expect(title.top).toBeGreaterThanOrEqual(bottom)
      bottom = title.bottom
      expect(arrow.left - title.right).toBeLessThanOrEqual(6)
      for (const [i, box] of boxes.slice(1).entries()) {
        expect(box.left).toBeGreaterThanOrEqual(boxes[i].right)
        expect(Math.abs(box.center - title.center)).toBeLessThanOrEqual(1)
      }
      await expect(controls.first()).toBeInViewport({ ratio: 1 })
      expect(await controls.first().evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      if (section === pinned || section === active) continue
      const conversation = section === conversations
      const search = header.getByRole('searchbox')
      await expect(search).toHaveAttribute('placeholder', conversation ? '搜索对话' : '搜索项目')
      await expect(search).toHaveValue('')
      expect(await search.evaluate((el: HTMLInputElement) => {
        const style = getComputedStyle(el)
        const ctx = new OffscreenCanvas(1, 1).getContext('2d')!
        ctx.font = `${style.fontSize} ${style.fontFamily}`
        return ctx.measureText(el.placeholder).width <= el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      })).toBe(true)
      for (const name of ['清除搜索', conversation ? '新建对话' : '打开文件夹']) {
        await header.getByRole('button', { name, exact: true }).click({ trial: true })
      }
    }
    await win.mouse.move(450, 300)
    await sidebar.screenshot({ path: test.info().outputPath('sidebar-zh.png'), animations: 'disabled' })

    await pinned.getByText('研究提纲').hover()
    await pinned.getByRole('button', { name: '取消置顶', exact: true }).click()
    await expect(pinned).toHaveCount(0)
    await expect(titles).toHaveText(['对话', '项目', '活跃对话'])
    await active.getByText('资料整理').hover()
    await active.getByRole('button', { name: '从列表移除', exact: true }).click()
    await expectEmpty()
  } finally {
    await agent.close()
    model.close()
  }
})

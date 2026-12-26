import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { launchCleanApp } from './helpers/clean-launch'

const sandboxCount = 24

function seedSession(dir: string, cwd: string, id: string, text: string, timestamp: number) {
  const file = path.join(dir, `${id}.jsonl`)
  const iso = new Date(timestamp).toISOString()
  fs.writeFileSync(file, [
    { type: 'session', version: 3, id, timestamp: iso, cwd },
    { type: 'message', id: `user-${id}`, parentId: null, timestamp: iso, message: { role: 'user', content: [{ type: 'text', text }], timestamp } },
  ].map((entry) => JSON.stringify(entry)).join('\n') + '\n')
  return file
}

function section(win: Page, kind: 'conversation' | 'project', label: string, clearLabel: string) {
  const root = win.locator(`.sidebar-${kind}-section`)
  const header = root.locator(':scope > .sidebar-section-head')
  const panel = root.locator(`.overlay-scroll-host > .sidebar-${kind}-panel.overlay-scroll-pane`)
  const rail = panel.locator('..').locator(':scope > .overlay-scrollbar-rail')
  const thumb = rail.locator(':scope > .overlay-scrollbar-rail__thumb')
  const toggle = header.locator('.sidebar-section-hit')
  const title = toggle.locator('.sidebar-section-title')
  const arrow = toggle.locator('.chevron-expand')
  const trigger = header.locator(`[data-pi-slot="sidebar-${kind}-search-trigger"]`)
  const search = root.getByRole('searchbox')
  const clear = header.getByRole('button', { name: clearLabel, exact: true })

  async function expectExpanded(open: boolean) {
    await expect(toggle).toHaveAttribute('aria-expanded', String(open))
    await expect(arrow).toBeVisible()
    await expect(arrow).toHaveAttribute('data-open', String(open))
    await expect.poll(() => arrow.evaluate((el) => {
      const transform = getComputedStyle(el).transform
      const matrix = new DOMMatrix(transform === 'none' ? undefined : transform)
      return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI
    })).toBeCloseTo(open ? 90 : 0)
    if (open) await expect(panel).toBeVisible()
    else await expect(panel).toBeHidden()
  }

  async function expectSearchClosed() {
    await expect(search).toHaveCount(0)
    await expect(clear).toHaveCount(0)
    await expect(trigger).toBeInViewport()
    await expect(trigger).toHaveAccessibleName(label)
    await expect(trigger).toHaveAttribute('aria-pressed', 'false')
  }

  async function expectSearchOpen() {
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await expect(search).toHaveAttribute('placeholder', label)
    await expect(header.getByRole('searchbox')).toBeInViewport()
    await expect(header.getByRole('button', { name: label, exact: true })).toHaveCount(0)
    await expect(clear).toHaveCount(1)
    await expect(trigger).toHaveAccessibleName(clearLabel)
    await expect(trigger).toHaveAttribute('aria-pressed', 'true')
    await expect(title).toBeInViewport()
    await expect(arrow).toBeInViewport()
    expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const [text, chevron, input, close] = await Promise.all([title, arrow, search, clear].map(bounds))
    expect(text.right).toBeLessThanOrEqual(chevron.left)
    expect(chevron.right).toBeLessThanOrEqual(input.left)
    expect(input.right).toBeLessThanOrEqual(close.left)
    for (const box of [chevron, input, close]) {
      expect(Math.abs(box.centerY - text.centerY)).toBeLessThanOrEqual(1)
    }
  }

  return { root, header, panel, rail, thumb, toggle, title, trigger, search, clear, expectExpanded, expectSearchClosed, expectSearchOpen }
}

const bounds = (locator: Locator) => locator.evaluate((el) => {
  const { left, right, top, height } = el.getBoundingClientRect()
  return { left, right, top, centerY: top + height / 2 }
})
const scrollTop = (locator: Locator) => locator.evaluate((el) => el.scrollTop)

type Section = ReturnType<typeof section>

async function sampleProjectCollapse(toggle: Locator) {
  return toggle.evaluate(async (button: HTMLButtonElement) => {
    const host = button.closest('.sidebar-scroll-host')!
    const header = host.querySelector('.sidebar-project-section > .sidebar-section-head')!
    const chats = host.querySelector('.sidebar-conversation-panel')!
    const projects = host.querySelector('.sidebar-project-panel')!
    const sessions = projects.querySelector('.sidebar-session-list')!
    const firstFullChat = Array.from(chats.children).find((row) =>
      row.getBoundingClientRect().top >= chats.getBoundingClientRect().top)!

    // Scrolled rows can start above their pane. Only the intersection of the clips can paint.
    function visibleBounds(element: Element) {
      let { top, bottom } = element.getBoundingClientRect()
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowY !== 'visible') {
          const rect = parent.getBoundingClientRect()
          top = Math.max(top, rect.top)
          bottom = Math.min(bottom, rect.bottom)
        }
        if (parent === host) break
      }
      return { top, bottom }
    }
    function sample() {
      const title = header.getBoundingClientRect()
      const panel = visibleBounds(chats)
      const list = visibleBounds(sessions)
      const row = firstFullChat.getBoundingClientRect()
      return {
        titleTop: title.top, titleBottom: title.bottom, chatBottom: panel.bottom, chatHeight: panel.bottom - panel.top,
        chatScroll: chats.scrollTop, projectScroll: projects.scrollTop,
        chatsVisible: firstFullChat.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          && firstFullChat.contains(document.elementFromPoint(row.x + row.width / 2, row.y + row.height / 2)),
        sessionGap: list.bottom > list.top ? list.top - title.bottom : null,
      }
    }
    async function settle(frames: ReturnType<typeof sample>[] = []) {
      do {
        await new Promise(requestAnimationFrame)
        frames.push(sample())
      } while (host.getAnimations({ subtree: true }).some((a) => a instanceof CSSTransition)
        || JSON.stringify(frames.at(-1)) !== JSON.stringify(frames.at(-2)))
      return frames.at(-1)!
    }
    const initial = await settle()
    const overflowing = projects.scrollHeight > projects.clientHeight
    // React's commit can squeeze the chats and recover before the first animation frame.
    const frames: ReturnType<typeof sample>[] = []
    const observer = new MutationObserver(() => frames.push(sample()))
    observer.observe(button, { attributes: true, attributeFilter: ['aria-expanded'] })
    button.click()
    const last = await settle(frames)
    observer.disconnect()
    return { initial, frames, last, overflowing, hostBottom: host.getBoundingClientRect().bottom }
  })
}

for (const language of ['en', 'zh'] as const) {
  const zh = language === 'zh'
  const clearLabel = zh ? '清除搜索' : 'Clear search'

  async function withSidebar(
    sandboxCount: number,
    projectSessions: number,
    run: (win: Page, chats: Section, projects: Section) => Promise<void>,
    projectCount = 2,
  ) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-e2e-sidebar-'))
    const agentDir = path.join(temp, 'agent')
    const project = path.join(temp, 'large-project')
    const recentProjects = [project, path.join(temp, 'next-project')]
    for (let i = 2; i < projectCount; i++) recentProjects.push(path.join(temp, `project-${i}`))
    const configHome = process.platform === 'darwin' ? path.join(temp, 'Library', 'Application Support') : path.join(temp, '.config')
    // bootstrap-path derives userData from appData, not the helper's --user-data-dir.
    const userData = path.join(configHome, 'pi-desktop-humanities')
    const config = {
      language, windowBounds: { width: zh ? 1000 : 1400, height: 800 }, theme: zh ? 'dark' : 'light',
      currentProject: project, recentProjects, recentProjectsFixedOrder: true,
      autoOpenLastProject: false, autoCheckRegistryUpdates: false,
    }
    const now = Date.now()
    const sessionDir = (cwd: string) => path.join(agentDir, 'sessions', `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`)
    for (const cwd of recentProjects) {
      fs.mkdirSync(cwd)
      fs.mkdirSync(sessionDir(cwd), { recursive: true })
    }
    for (let i = 0; i < projectSessions; i++) {
      seedSession(sessionDir(project), project, `session-${i}`, `Conversation ${i}`, now - i * 60_000)
    }
    fs.mkdirSync(userData, { recursive: true })
    fs.writeFileSync(path.join(userData, 'pi-desktop.json'), JSON.stringify(config))
    for (let i = 0; i < sandboxCount; i++) {
      const id = `standalone-${i}`
      const label = i === 0 ? 'Standalone needle' : `Standalone ${i}`
      const dir = path.join(userData, 'sandbox-workspaces', id)
      fs.mkdirSync(dir, { recursive: true })
      const createdAt = now - i * 60_000
      const sessionFile = seedSession(dir, dir, id, label, createdAt)
      fs.writeFileSync(path.join(dir, '.pi-desktop-sandbox.json'), JSON.stringify({
        id, label, createdAt, kind: 'sandbox', sessionId: id, sessionFile,
      }))
    }
    const app = await launchCleanApp({
      language, config,
      env: {
        HOME: temp, USERPROFILE: temp, XDG_CONFIG_HOME: configHome,
        ...(process.platform === 'win32' ? { APPDATA: configHome } : {}),
        PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1',
      },
    })
    try {
      const actual = await app.evaluate(({ app }) => app.getPath('userData'))
      expect(fs.realpathSync(actual)).toBe(fs.realpathSync(userData))
      const win = await app.firstWindow()
      await win.setViewportSize(config.windowBounds)
      const projects = section(win, 'project', zh ? '搜索项目' : 'Search projects', clearLabel)
      const chats = section(win, 'conversation', zh ? '搜索对话' : 'Search conversations', clearLabel)
      await run(win, chats, projects)
    } finally {
      await app.close()
      fs.rmSync(temp, { recursive: true, force: true })
    }
  }

  for (const count of [2, sandboxCount]) {
    test(`collapsing projects never displaces ${count} conversations (${language})`, async () => {
      const scrolled = count === sandboxCount
      const projectCount = 14 // Overflow even with two conversations and just five project sessions.
      await withSidebar(count, scrolled ? 125 : 5, async (win, chats, projects) => {
        await win.emulateMedia({ reducedMotion: 'no-preference' })
        await expect(chats.panel.locator('.sidebar-session-row')).toHaveCount(count)
        await expect(projects.panel.locator('.sidebar-project-row')).toHaveCount(projectCount)
        const large = projects.panel.getByRole('button', { name: 'large-project', exact: true })
        const sessions = projects.panel.locator('.sidebar-session-list > [data-session-file]')
        await large.press('Enter')
        await expect(sessions).toHaveCount(5)
        if (scrolled) await chats.panel.evaluate((el) => { el.scrollTop = 90 })

        for (const toggle of [large, projects.toggle]) {
          const wholeSection = toggle === projects.toggle
          if (wholeSection && scrolled) {
            await projects.panel.getByRole('button', { name: zh ? '显示更多（120）' : 'Show more (120)' }).click()
            await expect(sessions).toHaveCount(125)
            await projects.panel.evaluate((el) => { el.scrollTop = 70 })
          }
          const { initial, frames, last, overflowing, hostBottom } = await sampleProjectCollapse(toggle)
          const minTop = Math.min(...frames.map((f) => f.titleTop))
          const detail = JSON.stringify({ initial, minTop, worst: frames.find((f) => f.titleTop === minTop), last })
          expect(overflowing).toBe(true)
          expect(initial.chatsVisible).toBe(true)
          expect(initial.chatHeight).toBeGreaterThan(0)
          expect(initial.sessionGap).not.toBeNull()
          if (scrolled) expect(initial.chatScroll).toBeGreaterThan(0)
          if (wholeSection && scrolled) expect(initial.projectScroll).toBeGreaterThan(0)
          if (wholeSection && scrolled) {
            expect(last.chatHeight).toBeGreaterThan(initial.chatHeight)
            expect(last.titleBottom).toBeCloseTo(hostBottom)
          } else expect(last.chatHeight).toBeCloseTo(initial.chatHeight)
          await expect(toggle).toHaveAttribute('aria-expanded', 'false')
          await expect(sessions).toHaveCount(0)
          await toggle.click()
          await expect(large).toHaveAttribute('aria-expanded', 'true')
          await expect(sessions).toHaveCount(5)
          await projects.expectExpanded(true)
          await expect.poll(async () => (await bounds(projects.header)).top).toBeCloseTo(initial.titleTop)

          expect(minTop, detail).toBeGreaterThanOrEqual(initial.titleTop - 1)
          expect(frames.find((f) => !f.chatsVisible || f.chatHeight < initial.chatHeight - 1
            || f.chatBottom < initial.chatBottom - 1 || f.chatScroll !== initial.chatScroll
            || f.chatBottom > f.titleTop || (f.sessionGap !== null && f.sessionGap < -1)), detail).toBeUndefined()
        }
      }, projectCount)
    })
  }

  test(`short sidebar lists never flash a thumb during expansion (${language})`, async () => {
    await withSidebar(2, 0, async (win, chats, projects) => {
      await win.emulateMedia({ reducedMotion: 'no-preference' })
      await expect(chats.panel.locator('.sidebar-session-row')).toHaveCount(2)
      await expect(projects.panel.locator('.sidebar-project-row')).toHaveCount(2)
      // Leave just enough room for both projects, so their grid also clips rows mid-transition.
      await projects.panel.evaluate(async (pane) => {
        const host = pane.closest<HTMLElement>('.sidebar-scroll-host')!
        // Conversation rows mount before their opening grid finishes taking space from projects.
        await document.fonts.ready
        const measure = () => host.clientHeight - pane.clientHeight + pane.firstElementChild!.clientHeight + 8
        let height = measure()
        let previous: number
        do {
          previous = height
          await new Promise(requestAnimationFrame)
          height = measure()
        } while (height !== previous || host.getAnimations({ subtree: true }).some((a) => a instanceof CSSTransition))
        host.style.maxHeight = `${height}px`
      })
      for (const area of [chats, projects]) {
        for (const pointer of ['header', 'rail', 'reverse']) {
          const { left, right, top } = await bounds(area.rail)
          await area.title.click()
          await expect(area.panel).toHaveCount(0)
          if (pointer !== 'header') await win.mouse.move((left + right) / 2, top + 3)
          const sample = await area.root.evaluate(async (root, pointer) => {
            const toggle = root.querySelector<HTMLButtonElement>('.sidebar-section-hit')!
            const grid = root.querySelector<HTMLElement>(':scope > .sidebar-collapse')!
            let peak = 0
            let clipped = false
            let hovered = false
            let reversals = 0
            toggle.click()
            do {
              await new Promise(requestAnimationFrame)
              const pane = grid.querySelector('.overlay-scroll-pane')!
              const rail = grid.querySelector('.overlay-scrollbar-rail')!
              const thumb = rail.querySelector('[data-thumb]')!
              peak = Math.max(peak, Number(getComputedStyle(thumb).opacity))
              hovered ||= rail.matches(':hover')
              clipped ||= pane.clientHeight > 0 && pane.clientHeight < pane.scrollHeight
              if (pointer === 'reverse' && clipped && hovered && reversals < 2) {
                toggle.click()
                reversals++
              }
            } while (grid.getAnimations({ subtree: true }).some((a) => a instanceof CSSTransition))
            const pane = grid.querySelector('.overlay-scroll-pane')!
            return { peak, clipped, hovered, reversals, overflow: pane.scrollHeight - pane.clientHeight }
          }, pointer)
          expect(sample).toEqual({
            peak: 0, clipped: true, hovered: pointer !== 'header', reversals: pointer === 'reverse' ? 2 : 0, overflow: 0,
          })
        }
      }

      // The same two rows really can overflow when the other sections take more space.
      await win.locator('.sidebar-scroll-host').evaluate((host) => { host.style.maxHeight = `${host.clientHeight * 0.65}px` })
      for (const area of [chats, projects]) {
        const { left, right, centerY } = await bounds(area.rail)
        await area.title.click()
        await expect(area.panel).toHaveCount(0)
        await win.mouse.move((left + right) / 2, centerY)
        await area.toggle.press('Enter')
        await expect(area.thumb).toHaveCSS('opacity', '1')
        expect(await area.panel.evaluate((pane) => pane.scrollHeight > pane.clientHeight)).toBe(true)
      }
    })
  })

  test(`large project session lists expand and collapse without pushing away the next project (${language})`, async () => {
    await withSidebar(sandboxCount, 125, async (win, chats, projects) => {
      const noResults = zh ? '没有匹配的对话' : 'No matching conversations'
      const sandboxes = chats.panel.locator('.sidebar-session-row')
      const needle = chats.panel.getByText('Standalone needle', { exact: true })
      const large = projects.panel.getByRole('button', { name: 'large-project', exact: true })
      const next = projects.panel.getByRole('button', { name: 'next-project', exact: true })
      const projectRow = projects.panel.locator('.sidebar-project-row').filter({ hasText: 'large-project' })
      const list = projectRow.locator('.sidebar-session-list')
      const sessions = list.locator(':scope > [data-session-file]')
      const more = projectRow.getByRole('button', { name: zh ? '显示更多（120）' : 'Show more (120)', exact: true })
      const less = projectRow.getByRole('button', { name: zh ? '收起' : 'Show less', exact: true })
      await expect(sandboxes).toHaveCount(sandboxCount)
      await expect(chats.title).toHaveText(zh ? '对话' : 'Conversations')
      await expect(projects.title).toHaveText(zh ? '项目' : 'Projects')
      await chats.expectExpanded(true)
      await projects.expectExpanded(true)
      await expect(large).toHaveAttribute('aria-expanded', 'false')
      await large.press('Enter')
      await expect(large).toHaveAttribute('aria-expanded', 'true')
      await expect(more).toBeVisible()
      await expect(more).toHaveAttribute('aria-expanded', 'false')
      await expect(sessions).toHaveCount(5)
      await expect(projects.root.locator('[aria-current]')).toHaveCount(0)
      await win.screenshot({ path: test.info().outputPath('collapsed.png'), animations: 'disabled' })

      await more.press('Enter')
      await expect(less).toBeFocused()
      await expect(less).toHaveAttribute('aria-expanded', 'true')
      await expect(sessions).toHaveCount(125)
      expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight && el.clientHeight <= 320)).toBe(true)
      await expect(next).toHaveCount(1)
      const host = win.locator('.sidebar-scroll-host')
      const headerPositions = () => Promise.all([chats.header, projects.header].map(bounds))
      const positions = await headerPositions()
      expect(positions[0].top).toBeLessThan(positions[1].top)
      const expectFixedHeaders = async () => {
        expect(await scrollTop(host)).toBe(0)
        expect(await headerPositions()).toEqual(positions)
        for (const { header, trigger } of [chats, projects]) {
          await expect(header).toBeInViewport()
          await expect(trigger).toBeInViewport()
        }
      }
      await expectFixedHeaders()
      const sidebar = win.locator('[data-pi-slot="shell-sidebar"]')
      const sidebarWidth = await sidebar.evaluate((el) => el.getBoundingClientRect().width)
      const resizeEdge = await bounds(win.locator('.panel-resize-edge--left'))
      const nestedRail = list.locator('..').locator(':scope > .overlay-scrollbar-rail')
      expect((await bounds(nestedRail)).right).toBeLessThanOrEqual((await bounds(projects.rail)).left)
      for (const { panel, rail, thumb } of [chats, projects]) {
        expect(await panel.evaluate((el) => getComputedStyle(el).scrollbarWidth)).toBe('none')
        await expect(rail).toHaveCSS('position', 'absolute')
        await expect(rail).toHaveCSS('width', '12px')
        expect((await bounds(rail)).right).toBeLessThanOrEqual(resizeEdge.left)
        await expect(thumb).toHaveCSS('width', '5px')
        const radius = await thumb.evaluate((el) => getComputedStyle(el).borderRadius)
        expect(parseFloat(radius)).toBeGreaterThanOrEqual(2.5)
      }
      await chats.panel.hover()
      await win.mouse.wheel(0, 900)
      await expect.poll(() => scrollTop(chats.panel)).toBeGreaterThan(0)
      await expect(chats.thumb).not.toHaveCSS('opacity', '0')
      await expectFixedHeaders()
      await win.mouse.wheel(0, -900)
      await expect.poll(() => scrollTop(chats.panel)).toBe(0)

      await chats.rail.hover()
      await expect(chats.thumb).toHaveCSS('opacity', '1')
      await chats.thumb.hover()
      const { left, right, centerY } = await bounds(chats.thumb)
      const x = (left + right) / 2
      await win.mouse.move(x, centerY)
      await win.mouse.down()
      try {
        await win.mouse.move(x, centerY + 40, { steps: 5 })
        await expect.poll(() => scrollTop(chats.panel)).toBeGreaterThan(0)
        await expectFixedHeaders()
        await win.mouse.move(x, centerY - 2, { steps: 5 })
      } finally {
        await win.mouse.up()
      }
      await expect.poll(() => scrollTop(chats.panel)).toBe(0)
      expect(await sidebar.evaluate((el) => el.getBoundingClientRect().width)).toBe(sidebarWidth)

      // Capturing the sidebar can clear hover, so finish the drag before taking the screenshot.
      if (zh) {
        await chats.rail.hover()
        await expect(chats.thumb).toHaveCSS('opacity', '1')
        await sidebar.screenshot({ path: test.info().outputPath('sidebar-scroll-zh.png') })
      }

      await list.hover()
      const panelTop = await scrollTop(projects.panel)
      await win.mouse.wheel(0, 900)
      await expect.poll(() => scrollTop(list)).toBeGreaterThan(0)
      expect(await scrollTop(projects.panel)).toBe(panelTop)
      await expect(next).toHaveCount(1)
      await expectFixedHeaders()
      // Wheel over a project row, not the nested overscroll-contained session list.
      await large.hover()
      await expect.poll(() => scrollTop(projects.panel)).toBe(0)
      expect(await projects.panel.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
      await win.mouse.wheel(0, 900)
      await expect.poll(() => scrollTop(projects.panel)).toBeGreaterThan(0)
      await expect(projects.thumb).not.toHaveCSS('opacity', '0')
      await expect(next).toBeInViewport()
      await expectFixedHeaders()
      await win.screenshot({ path: test.info().outputPath('expanded.png'), animations: 'disabled' })
      await next.hover()
      await win.mouse.wheel(0, -900)
      await expect.poll(() => scrollTop(projects.panel)).toBe(0)
      await less.press('Space')
      await expect(more).toBeFocused()
      await expect(sessions).toHaveCount(5)

      await win.emulateMedia({ reducedMotion: 'reduce' })
      await chats.title.click()
      await chats.expectExpanded(false)
      await projects.expectExpanded(true)
      await expect(sessions).toHaveCount(5)
      await chats.toggle.press('Enter')
      await chats.expectExpanded(true)
      await projects.title.click()
      await projects.expectExpanded(false)
      await chats.expectExpanded(true)
      await expect(needle).toBeInViewport()
      await projects.toggle.press('Space')
      await projects.expectExpanded(true)
      await expect(large).toHaveAttribute('aria-expanded', 'true')
      await expect(next).toHaveAttribute('aria-expanded', 'false')
      await expect(sessions).toHaveCount(5)

      for (const area of [projects, chats]) {
        await area.expectSearchClosed()
        await area.trigger.click()
        await area.expectSearchOpen()
        await win.keyboard.press('Tab')
        await expect(area.clear).toBeFocused()
        await win.keyboard.press('Escape')
        await area.expectSearchClosed()
        await expect(area.trigger).toBeFocused()
      }
      await projects.trigger.press('Enter')
      await projects.expectSearchOpen()
      await projects.search.fill('Conversation')
      await expect(sessions).toHaveCount(125)
      await expect(more).toHaveCount(0)
      await projects.search.clear()
      await expect(sessions).toHaveCount(5)
      await projects.search.press('Escape')
      await projects.expectSearchClosed()
      await expect(projects.trigger).toBeFocused()
      await next.press('Enter')
      await expect(next).toHaveAttribute('aria-expanded', 'true')
      await expect(list).toBeVisible()
      await large.click()
      await expect(large).toHaveAttribute('aria-expanded', 'false')
      await expect(list).toHaveCount(0)
      await expect(projects.root.locator('[aria-current]')).toHaveCount(0)

      await chats.trigger.click()
      await chats.expectSearchOpen()
      await chats.search.fill('needle')
      await expect(needle).toBeVisible()
      await expect(sandboxes).toHaveCount(1)
      await expect(large).toHaveAttribute('aria-expanded', 'false')
      await expect(list).toHaveCount(0)
      await large.click()
      await expect(large).toHaveAttribute('aria-expanded', 'true')
      await expect(sessions).toHaveCount(5)
      await expect(projects.root.locator('[aria-current]')).toHaveCount(0)
      await projects.trigger.click()
      await projects.expectSearchOpen()
      await projects.search.fill('Conversation')
      await expect(sessions).toHaveCount(125)
      await expect(needle).toBeVisible()
      await expect(chats.search).toHaveValue('needle')
      await chats.search.fill('Conversation')
      await expect(sandboxes).toHaveCount(0)
      await expect(chats.panel.getByRole('status')).toHaveText(noResults)
      await expect(chats.thumb).toHaveCSS('opacity', '0')
      await expect(projects.search).toHaveValue('Conversation')
      await expect(sessions).toHaveCount(125)
      await chats.search.fill('needle')
      await projects.search.fill('needle')
      await expect(sessions).toHaveCount(0)
      await expect(projects.panel.getByRole('status')).toHaveText(noResults)
      await expect(needle).toBeVisible()
      await expect(chats.search).toHaveValue('needle')
      await projects.clear.click()
      await projects.expectSearchClosed()
      await expect(sessions).toHaveCount(5)
      await expect(chats.search).toHaveValue('needle')
      await expect(sandboxes).toHaveCount(1)
      await projects.trigger.click()
      await projects.expectSearchOpen()
      await projects.search.fill('Conversation')
      await chats.clear.click()
      await chats.expectSearchClosed()
      await expect(sandboxes).toHaveCount(sandboxCount)
      await expect(projects.search).toHaveValue('Conversation')
      await expect(sessions).toHaveCount(125)
    })
  })
}

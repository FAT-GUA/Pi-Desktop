import { expect, test, type Locator, type Page } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel, type AgentApp } from './helpers/scripted-agent'

function composerTokens(win: Page, focused: boolean) {
  return win.evaluate(async (isFocused) => {
    const shell = document.querySelector<HTMLElement>('[data-pi-slot="composer-shell"]')!
    const input = document.querySelector<HTMLElement>('[data-pi-slot="composer-input"]')!
    await Promise.allSettled([...shell.getAnimations({ subtree: true }), ...input.getAnimations({ subtree: true })]
      .map((animation) => animation.finished))
    const shellStyle = getComputedStyle(shell)
    const inputStyle = getComputedStyle(input)
    const placeholderStyle = getComputedStyle(input, '::before')
    return {
      focused: shell.classList.contains('composer-shell-focused') === isFocused,
      shell: {
        background: shellStyle.backgroundColor,
        borderWidth: parseFloat(shellStyle.borderTopWidth),
        borderColor: shellStyle.borderTopColor,
        borderRadius: parseFloat(shellStyle.borderTopLeftRadius),
        boxShadow: shellStyle.boxShadow,
      },
      color: inputStyle.color,
      placeholderColor: placeholderStyle.color,
      placeholderOpacity: parseFloat(placeholderStyle.opacity),
    }
  }, focused)
}

function searchStyle(field: Locator) {
  return field.evaluate(async (el) => {
    await Promise.allSettled(el.getAnimations({ subtree: true }).map((animation) => animation.finished))
    const style = getComputedStyle(el)
    const placeholder = getComputedStyle(el, '::placeholder')
    return {
      background: style.backgroundColor,
      color: style.color,
      placeholderColor: placeholder.color,
      placeholderOpacity: parseFloat(placeholder.opacity),
      borderWidth: parseFloat(style.borderTopWidth),
      borderColor: style.borderTopColor,
      borderRadius: parseFloat(style.borderTopLeftRadius),
      boxShadow: style.boxShadow,
      outline: style.outlineStyle,
    }
  })
}

type Composer = Awaited<ReturnType<typeof composerTokens>>
type Search = Awaited<ReturnType<typeof searchStyle>>

function expectSearchMatchesComposer(rest: Search, focus: Search, composerRest: Composer, composerFocus: Composer, label: string) {
  expect(rest.background, `${label} background`).toBe(composerRest.shell.background)
  expect(rest.color, `${label} text color`).toBe(composerRest.color)
  expect(rest.placeholderColor, `${label} placeholder color`).toBe(composerRest.placeholderColor)
  expect(rest.placeholderOpacity, `${label} resting placeholder opacity`).toBeCloseTo(composerRest.placeholderOpacity, 2)
  expect(focus.placeholderOpacity, `${label} focused placeholder opacity`).toBeCloseTo(composerFocus.placeholderOpacity, 2)
  expect(rest.borderWidth, `${label} border width`).toBe(composerRest.shell.borderWidth)
  expect(rest.borderColor, `${label} resting border`).toBe(composerRest.shell.borderColor)
  expect(focus.borderColor, `${label} focused border`).toBe(composerFocus.shell.borderColor)
  expect(focus.borderColor, `${label} focused border emphasizes rest`).not.toBe(rest.borderColor)
  expect(focus.boxShadow, `${label} focused shadow emphasizes rest`).not.toBe(rest.boxShadow)
  expect(focus.boxShadow, `${label} focused shadow visible`).not.toBe('none')
  expect(rest.borderRadius, `${label} compact radius derives from composer radius`).toBeCloseTo(composerRest.shell.borderRadius - 4, 1)
  expect(rest.outline, `${label} no outline`).toBe('none')
  expect(focus.outline, `${label} no focus outline`).toBe('none')
}

async function focusWithMouse(win: Page, field: Locator) {
  await field.evaluate((el) => (el as HTMLElement).blur())
  await expect(field).not.toBeFocused()
  await field.click()
  await expect(field).toBeFocused()
  await win.mouse.move(4, 4)
}

async function focusWithKeyboard(win: Page, field: Locator, before: Locator) {
  await field.evaluate((el) => (el as HTMLElement).blur())
  await expect(field).not.toBeFocused()
  await before.focus()
  await win.keyboard.press('Tab')
  await expect(field).toBeFocused()
  expect(await field.evaluate((el) => el.matches(':focus-visible'))).toBe(true)
}

function box(part: Locator) {
  return part.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return {
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
      left: rect.left,
      right: rect.right,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }
  })
}

function expectBoxSame(before: Awaited<ReturnType<typeof box>>, after: Awaited<ReturnType<typeof box>>, label: string) {
  for (const key of ['top', 'bottom', 'height'] as const) {
    expect(Math.abs(after[key] - before[key]), `${label} ${key}`).toBeLessThanOrEqual(0.5)
  }
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme} search fields match the composer input and sidebar search keeps header geometry`, async () => {
    test.setTimeout(180_000)
    const model = startScriptedModel(() => ({ text: 'OK' }), [])
    let agent: AgentApp | undefined
    try {
      agent = await launchAgentApp(await listen(model), {
        language: 'zh',
        config: { theme, windowBounds: { width: 1100, height: 760 }, autoCheckRegistryUpdates: false },
      })
      const { win } = agent
      await win.setViewportSize({ width: 1100, height: 760 })
      if (!await win.locator('[data-pi-slot="composer-input"]').isVisible()) await agent.newSession()
      const composerShell = win.locator('[data-pi-slot="composer-shell"]')
      const composerInput = win.locator('[data-pi-slot="composer-input"]')
      await expect(composerInput).toBeVisible()

      // Composer: resting and focused tokens (the visual reference for every search field).
      await composerInput.evaluate((el) => (el as HTMLElement).blur())
      await expect(composerShell).not.toHaveClass(/composer-shell-focused/)
      await win.mouse.move(4, 4)
      const composerRest = await composerTokens(win, false)
      expect(composerRest.focused).toBe(true)
      await composerInput.click()
      await expect(composerShell).toHaveClass(/composer-shell-focused/)
      const composerFocus = await composerTokens(win, true)
      expect(composerFocus.focused).toBe(true)
      await composerInput.evaluate((el) => (el as HTMLElement).blur())
      await expect(composerShell).not.toHaveClass(/composer-shell-focused/)
      await win.mouse.move(4, 4)

      // Sidebar project/conversation search at the minimum and default widths.
      const sidebar = win.locator('[data-pi-slot="shell-sidebar"]')
      const defaultWidth = await win.evaluate(() => {
        const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => { sidebarWidth: number } } } }).__piE2E
        return useUIStore.getState().sidebarWidth
      })
      const widths = [...new Set([200, defaultWidth])]
      for (const width of widths) {
        await win.evaluate((nextWidth) => {
          const { useUIStore } = (window as unknown as { __piE2E: { useUIStore: { getState: () => { setSidebarWidth: (value: number) => void } } } }).__piE2E
          useUIStore.getState().setSidebarWidth(nextWidth)
        }, width)
        await expect(sidebar).toHaveCSS('width', `${width}px`)

        const project = win.locator('.sidebar-project-section')
        const projectHeader = project.locator(':scope > .sidebar-section-head')
        const projectToggle = projectHeader.locator('.sidebar-section-hit')
        const projectTrigger = projectHeader.locator('[data-pi-slot="sidebar-project-search-trigger"]')
        const conversation = win.locator('.sidebar-conversation-section')
        const conversationHeader = conversation.locator(':scope > .sidebar-section-head')
        const conversationToggle = conversationHeader.locator('.sidebar-section-hit')
        const conversationTrigger = conversationHeader.locator('[data-pi-slot="sidebar-conversation-search-trigger"]')

        const projectClosed = { header: await box(projectHeader), toggle: await box(projectToggle) }
        const conversationClosed = { header: await box(conversationHeader), toggle: await box(conversationToggle) }

        await projectTrigger.click()
        const projectInput = project.getByRole('searchbox')
        await expect(projectInput).toBeFocused()
        expect(await projectInput.getAttribute('placeholder')).toBe('搜索项目')

        // Opening project search must not change this header row's top/bottom/height.
        const projectOpened = { header: await box(projectHeader), toggle: await box(projectToggle) }
        expectBoxSame(projectClosed.header, projectOpened.header, `${theme} project header @${width}`)
        expectBoxSame(projectClosed.toggle, projectOpened.toggle, `${theme} project title row @${width}`)
        expect(projectOpened.header.scrollWidth, `${theme} project header horizontal overflow @${width}`)
          .toBeLessThanOrEqual(projectOpened.header.clientWidth)
        const projectSearchBox = await box(projectInput)
        expect(projectSearchBox.height, 'sidebar search height').toBeCloseTo(22, 1)
        expect(projectSearchBox.top, 'sidebar search inside header').toBeGreaterThanOrEqual(projectOpened.header.top - 0.5)
        expect(projectSearchBox.bottom, 'sidebar search inside header').toBeLessThanOrEqual(projectOpened.header.bottom + 0.5)

        await win.keyboard.type('p')
        await win.mouse.move(4, 4)
        const projectRest = await (async () => {
          await projectInput.evaluate((el) => (el as HTMLElement).blur())
          return searchStyle(projectInput)
        })()
        await focusWithMouse(win, projectInput)
        const projectFocus = await searchStyle(projectInput)
        expectSearchMatchesComposer(projectRest, projectFocus, composerRest, composerFocus, `${theme} sidebar project search @${width}`)
        await focusWithKeyboard(win, projectInput, projectToggle)
        expect((await searchStyle(projectInput)).borderColor).toBe(projectFocus.borderColor)

        await conversationTrigger.click()
        const conversationInput = conversation.getByRole('searchbox')
        await expect(conversationInput).toBeFocused()
        expect(await conversationInput.getAttribute('placeholder')).toBe('搜索对话')

        // Opening conversation search must not change its own header row either.
        const conversationOpened = { header: await box(conversationHeader), toggle: await box(conversationToggle) }
        expectBoxSame(conversationClosed.header, conversationOpened.header, `${theme} conversation header @${width}`)
        expectBoxSame(conversationClosed.toggle, conversationOpened.toggle, `${theme} conversation title row @${width}`)
        expect(conversationOpened.header.scrollWidth, `${theme} conversation header horizontal overflow @${width}`)
          .toBeLessThanOrEqual(conversationOpened.header.clientWidth)
        expect((await box(conversationInput)).height, 'sidebar conversation search height').toBeCloseTo(22, 1)

        await win.keyboard.type('c')
        await win.mouse.move(4, 4)
        await expect(projectInput).toHaveValue('p')
        await expect(conversationInput).toHaveValue('c')
        const conversationFocus = await searchStyle(conversationInput)
        await conversationInput.evaluate((el) => (el as HTMLElement).blur())
        const conversationRest = await searchStyle(conversationInput)
        expectSearchMatchesComposer(
          conversationRest, conversationFocus, composerRest, composerFocus,
          `${theme} sidebar conversation search @${width}`,
        )
        await focusWithMouse(win, conversationInput)

        // Two searches stay independent; Escape closes only the focused one.
        await conversationInput.focus()
        await win.keyboard.press('Escape')
        await expect(conversation.getByRole('searchbox')).toHaveCount(0)
        await expect(conversationTrigger).toBeFocused()
        await expect(projectInput).toHaveValue('p')
        await expect(projectTrigger).toHaveAttribute('aria-pressed', 'true')
        expectBoxSame(conversationClosed.header, await box(conversationHeader), `${theme} conversation header after Escape @${width}`)
        expectBoxSame(conversationClosed.toggle, await box(conversationToggle), `${theme} conversation title after Escape @${width}`)

        // X closes the remaining search and restores the original project header geometry.
        await projectTrigger.click()
        await expect(project.getByRole('searchbox')).toHaveCount(0)
        await expect(projectTrigger).toBeFocused()
        await expect(projectTrigger).toHaveAttribute('aria-pressed', 'false')
        expectBoxSame(projectClosed.header, await box(projectHeader), `${theme} project header after X @${width}`)
        expectBoxSame(projectClosed.toggle, await box(projectToggle), `${theme} project title after X @${width}`)

        // Both triggers also close with the opposite action.
        await conversationTrigger.click()
        await expect(conversation.getByRole('searchbox')).toBeFocused()
        await conversationTrigger.click()
        await expect(conversation.getByRole('searchbox')).toHaveCount(0)
        await projectTrigger.click()
        await expect(project.getByRole('searchbox')).toBeFocused()
        await win.keyboard.press('Escape')
        await expect(project.getByRole('searchbox')).toHaveCount(0)
        await expect(projectTrigger).toBeFocused()
      }

      // Settings search and archive search share the same composer-derived tokens.
      await agent.openSettings()
      const settingsSearch = win.getByRole('searchbox', { name: '搜索设置', exact: true })
      await expect(settingsSearch).toBeVisible()
      const settingsRest = await (async () => {
        await settingsSearch.evaluate((el) => (el as HTMLElement).blur())
        return searchStyle(settingsSearch)
      })()
      await focusWithMouse(win, settingsSearch)
      const settingsFocus = await searchStyle(settingsSearch)
      expectSearchMatchesComposer(settingsRest, settingsFocus, composerRest, composerFocus, `${theme} settings search`)

      await win.getByRole('button', { name: '归档', exact: true }).click()
      const archiveSearch = win.getByRole('searchbox', { name: '搜索标题、路径或项目…', exact: true })
      await expect(archiveSearch).toBeVisible()
      const archiveRest = await (async () => {
        await archiveSearch.evaluate((el) => (el as HTMLElement).blur())
        return searchStyle(archiveSearch)
      })()
      await focusWithMouse(win, archiveSearch)
      const archiveFocus = await searchStyle(archiveSearch)
      expectSearchMatchesComposer(archiveRest, archiveFocus, composerRest, composerFocus, `${theme} archive search`)
    } finally {
      model.close()
      await agent?.close()
    }
  })
}

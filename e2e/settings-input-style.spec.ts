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

function fieldStyle(field: Locator) {
  return field.evaluate(async (el) => {
    await Promise.allSettled(el.getAnimations({ subtree: true }).map((animation) => animation.finished))
    const style = getComputedStyle(el)
    const placeholder = getComputedStyle(el, '::placeholder')
    return {
      hasPlaceholder: el.hasAttribute('placeholder'),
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
type Field = Awaited<ReturnType<typeof fieldStyle>>

function expectFieldMatchesComposer(rest: Field, focus: Field, composerRest: Composer, composerFocus: Composer, label: string) {
  expect(rest.background, `${label} background`).toBe(composerRest.shell.background)
  expect(rest.color, `${label} text color`).toBe(composerRest.color)
  if (rest.hasPlaceholder) {
    expect(rest.placeholderColor, `${label} placeholder color`).toBe(composerRest.placeholderColor)
    expect(rest.placeholderOpacity, `${label} resting placeholder opacity`).toBeCloseTo(composerRest.placeholderOpacity, 2)
    expect(focus.placeholderOpacity, `${label} focused placeholder opacity`).toBeCloseTo(composerFocus.placeholderOpacity, 2)
  }
  expect(rest.borderWidth, `${label} border width`).toBe(composerRest.shell.borderWidth)
  expect(rest.borderColor, `${label} resting border`).toBe(composerRest.shell.borderColor)
  expect(focus.borderColor, `${label} focused border`).toBe(composerFocus.shell.borderColor)
  expect(focus.borderColor, `${label} focused border emphasizes rest`).not.toBe(rest.borderColor)
  expect(focus.boxShadow, `${label} focused shadow emphasizes rest`).not.toBe(rest.boxShadow)
  expect(focus.boxShadow, `${label} focused shadow visible`).not.toBe('none')
  expect(rest.borderRadius, `${label} radius derives from composer radius`).toBeCloseTo(composerRest.shell.borderRadius - 4, 1)
  expect(rest.outline, `${label} no outline`).toBe('none')
  expect(focus.outline, `${label} no focus outline`).toBe('none')
}

async function expectSettingsField(win: Page, field: Locator, composerRest: Composer, composerFocus: Composer, label: string) {
  await expect(field).toBeVisible()
  await field.evaluate((el) => (el as HTMLElement).blur())
  await win.mouse.move(4, 4)
  const rest = await fieldStyle(field)
  await field.click()
  await expect(field).toBeFocused()
  // Pointer is still over the field: focus emphasis must already be visible (the old hover rule hid it).
  const focusImmediate = await fieldStyle(field)
  expect(focusImmediate.borderColor, `${label} click focus border while hovered`).toBe(composerFocus.shell.borderColor)
  await win.mouse.move(4, 4)
  await expect(field).toBeFocused()
  const focusAfterLeave = await fieldStyle(field)
  expect(focusAfterLeave.borderColor, `${label} focus border after mouse leaves`).toBe(focusImmediate.borderColor)
  expect(focusAfterLeave.boxShadow, `${label} focus shadow after mouse leaves`).toBe(focusImmediate.boxShadow)
  await field.evaluate((el) => (el as HTMLElement).blur())
  const restAfterBlur = await fieldStyle(field)
  expect(restAfterBlur.borderColor, `${label} resting border after blur`).toBe(rest.borderColor)
  expect(restAfterBlur.boxShadow, `${label} resting shadow after blur`).toBe(rest.boxShadow)
  expectFieldMatchesComposer(rest, focusImmediate, composerRest, composerFocus, label)

  // Keyboard focus reaches the same emphasis.
  const hasPrevious = await field.evaluate((el) => {
    const focusables = [...document.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((node) => node.getClientRects().length > 0)
    const previous = focusables[focusables.indexOf(el as HTMLElement) - 1]
    if (!previous) return false
    previous.focus()
    return true
  })
  expect(hasPrevious, `${label} has preceding focusable`).toBe(true)
  await win.keyboard.press('Tab')
  await expect(field).toBeFocused()
  expect(await field.evaluate((el) => el.matches(':focus-visible'))).toBe(true)
  expect((await fieldStyle(field)).borderColor, `${label} keyboard focus border`).toBe(focusImmediate.borderColor)
  await field.evaluate((el) => (el as HTMLElement).blur())
}

async function readComposer(win: Page, composerInput: Locator, composerShell: Locator) {
  await composerInput.evaluate((el) => (el as HTMLElement).blur())
  await expect(composerShell).not.toHaveClass(/composer-shell-focused/)
  await win.mouse.move(4, 4)
  const rest = await composerTokens(win, false)
  expect(rest.focused).toBe(true)
  await composerInput.evaluate((el) => (el as HTMLElement).focus())
  await expect(composerShell).toHaveClass(/composer-shell-focused/)
  const focus = await composerTokens(win, true)
  expect(focus.focused).toBe(true)
  await composerInput.evaluate((el) => (el as HTMLElement).blur())
  await expect(composerShell).not.toHaveClass(/composer-shell-focused/)
  return { rest, focus }
}

async function expectPlainInput(win: Page, field: Locator, label: string) {
  expect(await field.evaluate((el) => el.getAttribute('type') === 'search'), `${label} not a search input`).toBe(false)
  expect(await field.evaluate((el) => Boolean(el.closest('.app-search-box'))), `${label} not wrapped in search box`).toBe(false)
  expect(await field.evaluate((el) => Boolean(el.parentElement?.querySelector('.app-search-icon'))), `${label} no magnifier icon`).toBe(false)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme} appearance theme library and live studio inputs match the composer and emphasize on click`, async () => {
    test.setTimeout(180_000)
    const model = startScriptedModel(() => ({ text: 'OK' }), [])
    let agent: AgentApp | undefined
    try {
      agent = await launchAgentApp(await listen(model), {
        language: 'zh',
        config: {
          theme,
          windowBounds: { width: 1200, height: 800 },
          autoCheckRegistryUpdates: false,
          // Keep a configured variant so the theme editor (hex/font inputs) is visible without
          // mutating brand tokens mid-run; discard restores this same saved theme.
          customTheme: {
            [theme]: {
              preset: 'default',
              accent: '#7583b2',
              surface: theme === 'dark' ? '#1f1f1f' : '#ffffff',
              ink: theme === 'dark' ? '#e6e6e6' : '#12141a',
            },
          },
        },
      })
      const { win } = agent
      await win.setViewportSize({ width: 1200, height: 800 })
      if (!await win.locator('[data-pi-slot="composer-input"]').isVisible()) await agent.newSession()
      const composerShell = win.locator('[data-pi-slot="composer-shell"]')
      const composerInput = win.locator('[data-pi-slot="composer-input"]')
      await expect(composerInput).toBeVisible()

      const themedComposer = await readComposer(win, composerInput, composerShell)

      await agent.openSettings()
      await win.getByRole('button', { name: '外观', exact: true }).click()

      // Theme tab: hex text input next to the colour swatch.
      await win.getByRole('tab', { name: '主题', exact: true }).click()
      const hexInput = win.locator('input[id$="-theme-accent"]').first()
      await expectSettingsField(win, hexInput, themedComposer.rest, themedComposer.focus, `${theme} theme hex input`)
      await expectPlainInput(win, hexInput, `${theme} theme hex input`)
      await expect(hexInput).toHaveValue('#7583b2')

      // Advanced tab: theme library pack/snippet inputs and custom CSS textarea.
      await win.getByRole('tab', { name: '高级', exact: true }).click()
      const packInput = win.getByPlaceholder('输入主题包名称，如：深夜液态岛')
      await expectSettingsField(win, packInput, themedComposer.rest, themedComposer.focus, `${theme} theme pack name`)
      await expectPlainInput(win, packInput, `${theme} theme pack name`)
      await packInput.fill('深夜液态岛')
      await expect(packInput).toHaveValue('深夜液态岛')

      await win.getByRole('button', { name: '新建片段', exact: true }).click()
      const snippetInput = win.getByPlaceholder('片段名称')
      await expectSettingsField(win, snippetInput, themedComposer.rest, themedComposer.focus, `${theme} snippet name`)
      await expectPlainInput(win, snippetInput, `${theme} snippet name`)
      await snippetInput.fill('玻璃气泡')
      await expect(snippetInput).toHaveValue('玻璃气泡')

      const customCss = win.locator('#appearance-custom-css-value')
      await expectSettingsField(win, customCss, themedComposer.rest, themedComposer.focus, `${theme} theme custom css`)
      await expectPlainInput(win, customCss, `${theme} theme custom css`)

      // Save / Discard still work with the unified fields.
      const save = win.getByRole('button', { name: '保存', exact: true })
      const discard = win.getByRole('button', { name: '放弃更改', exact: true })
      await customCss.fill('/* draft */')
      await expect(save).toBeEnabled()
      await discard.click()
      await expect(customCss).toHaveValue('')
      await expect(save).toBeDisabled()
      await customCss.fill('/* saved */')
      await expect(save).toBeEnabled()
      await save.click()
      await expect(save).toBeDisabled()

      // Real-time studio: CSS textarea uses the same input tokens.
      await win.getByRole('button', { name: '实时调校', exact: true }).click()
      const studio = win.locator('aside[aria-label="实时外观调校"]')
      await expect(studio).toBeVisible()
      await studio.getByRole('tab', { name: 'CSS 定制', exact: true }).click()
      const studioCss = studio.locator('textarea')
      await expect(studioCss).toHaveValue('/* saved */')
      await expectSettingsField(win, studioCss, themedComposer.rest, themedComposer.focus, `${theme} live studio css`)
      await expectPlainInput(win, studioCss, `${theme} live studio css`)
      const initialStudioCss = await studioCss.inputValue()
      await studioCss.fill('/* studio draft */')
      await expect(studioCss).toHaveValue('/* studio draft */')
      await studio.getByRole('button', { name: '还原', exact: true }).click()
      await expect(studioCss).toHaveValue(initialStudioCss)
      await studioCss.fill('/* studio saved */')
      await studio.getByRole('button', { name: '保存更改', exact: true }).click()
      await expect(studio).toHaveCount(0)
    } finally {
      model.close()
      await agent?.close()
    }
  })
}

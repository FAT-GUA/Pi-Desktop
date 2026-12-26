import { expect, test, type Locator } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel, type AgentApp } from './helpers/scripted-agent'

async function paint(target: Locator) {
  const { background, color, ...frame } = await target.evaluate(async (el) => {
    await Promise.allSettled(el.getAnimations().map((animation) => animation.finished))
    const s = getComputedStyle(el)
    // Chromium can report a nonzero outline width even when no outline is drawn.
    return { background: s.backgroundColor, color: s.color, border: s.borderWidth, shadow: s.boxShadow, outline: s.outlineStyle }
  })
  expect(frame, target.toString()).toEqual({ border: '0px', shadow: 'none', outline: 'none' })
  return { background, color }
}

for (const theme of ['light', 'dark']) {
  test(`${theme} settings choices match cache warming, including hover and keyboard feedback`, async ({}, testInfo) => {
    test.setTimeout(120_000)
    const model = startScriptedModel(() => ({ text: 'OK' }), [])
    const config = { theme, currentProject: null, recentProjects: [], autoCheckRegistryUpdates: false }
    let agent: AgentApp | undefined
    try {
      agent = await launchAgentApp(await listen(model), { language: 'zh', config })
      const { win } = agent
      const button = (name: string) => win.getByRole('button', { name, exact: true })
      const group = (name: string) => win.getByRole('group', { name, exact: true })
      const segment = (name: string) => group(name).locator('.settings-seg')
      const moveAway = () => win.mouse.move(8, 8)
      await agent.openSettings()
      await button('通用').click()
      await expect.poll(() => win.locator('html').evaluate((el) => el.classList.contains('dark'))).toBe(theme === 'dark')
      await moveAway()
      const cache = segment('缓存保活')
      const track = (await paint(cache)).background
      const selected = await paint(cache.locator('button[aria-pressed="true"]'))
      const idle = cache.locator('button[aria-pressed="false"]').first()
      const normal = await paint(idle)
      expect(selected.background).not.toBe(normal.background)
      expect(selected.color).not.toBe(normal.color)
      await idle.hover()
      const hover = await paint(idle)
      expect(hover).not.toEqual(normal)
      await moveAway()

      const checkChoices = async (control: Locator, state = 'aria-pressed', disabledCount = 0) => {
        expect((await paint(control)).background).toBe(track)
        const choices = control.locator(':scope > button')
        await expect(control.locator(`:scope > button[${state}="true"]`)).toHaveCount(1)
        await expect(control.locator(':scope > button:disabled')).toHaveCount(disabledCount)
        expect(await choices.count()).toBeGreaterThan(1)
        for (const choice of await choices.all()) {
          const pressed = await choice.getAttribute(state)
          expect(['true', 'false']).toContain(pressed)
          const resting = pressed === 'true' ? selected : normal
          expect(await paint(choice), choice.toString()).toEqual(resting)
          await choice.hover()
          const hovered = pressed === 'false' && await choice.isEnabled() ? hover : resting
          expect(await paint(choice), choice.toString()).toEqual(hovered)
          await moveAway()
          expect(await paint(choice), choice.toString()).toEqual(resting)
        }
      }
      const tray = process.platform === 'linux' || process.platform === 'win32'
      await checkChoices(segment('关闭行为'), 'aria-pressed', tray ? 0 : 2)
      for (const name of ['正文预览', '投递方式', '勿扰', '并发任务上限', '缓存保活', '语言']) await checkChoices(segment(name))
      await win.screenshot({ path: testInfo.outputPath(`settings-choices-${theme}.png`) })

      const options = group('缓存保活').locator('.settings-seg > button')
      await options.first().click()
      await moveAway()
      await win.keyboard.press('Tab')
      const next = options.nth(1)
      await expect(next).toBeFocused()
      expect(await next.evaluate((el) => {
        const s = getComputedStyle(el)
        return el.matches(':focus-visible') && s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0
      })).toBe(true)
      await win.keyboard.press('Space')
      await expect(next).toHaveAttribute('aria-pressed', 'true')
      await expect(button('保存')).toBeEnabled()
      await button('放弃更改').click()
      await expect(options.first()).toHaveAttribute('aria-pressed', 'true')
      await expect(next).toHaveAttribute('aria-pressed', 'false')

      await button('外观').click()
      await checkChoices(segment('界面主题'))
      await checkChoices(segment('图标主题'))
      await button('用量').click()
      await checkChoices(win.getByRole('radiogroup', { name: '时间范围', exact: true }), 'aria-checked')

      await button('扩展').click()
      await win.getByTestId('adapted-extensions-toggle').click()
      const scope = win.getByTestId('adapted-extensions-installer').locator('.settings-seg').filter({ has: button('项目') })
      const disabled = scope.getByRole('button', { name: '项目', exact: true })
      await expect(disabled).toBeDisabled()
      await expect(disabled).toHaveCSS('cursor', 'not-allowed')
      const opacity = await disabled.evaluate((el) => Number(getComputedStyle(el).opacity))
      expect(opacity > 0 && opacity < 1).toBe(true)
      await checkChoices(scope, 'aria-pressed', 1)
      await button('归档').click()
      const days = group('自动归档未活跃会话').getByRole('combobox', { name: '自动归档未活跃会话', exact: true })
      const pinned = group('包含置顶会话').getByRole('switch', { name: '包含置顶会话', exact: true })
      await expect(win.getByText('还没有归档会话', { exact: true })).toBeVisible()
      await days.selectOption('30')
      await pinned.click()
      await expect(pinned).toBeChecked()
      await button('放弃更改').click()
      await expect(days).toHaveValue('0')
      await expect(pinned).toBeHidden()
    } finally {
      model.close()
      await agent?.close()
    }
  })
}

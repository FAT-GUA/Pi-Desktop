import { expect, test } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel } from './helpers/scripted-agent'

test('sidebar drawer edits enable Save and Discard, survive navigation and persist only on Save', async () => {
  test.setTimeout(120_000)
  const model = startScriptedModel(() => ({ text: 'OK' }), [])
  const agent = await launchAgentApp(await listen(model), { language: 'zh' })
  const { win } = agent
  try {
    const button = (name: string) => win.getByRole('button', { name, exact: true })
    const group = (name: string) => win.getByRole('group', { name, exact: true })
    const drawer = group('侧边栏活跃对话抽屉').getByRole('switch')
    const days = win.getByRole('combobox', { name: '自动归档未活跃会话' })
    const save = button('保存')
    const discard = button('放弃更改')
    const expectDirty = async (dirty: boolean) => {
      await expect(save).toBeEnabled({ enabled: dirty })
      await expect(discard).toBeEnabled({ enabled: dirty })
    }

    await agent.openSettings()
    await button('通用').click()
    await expect(group('启动时打开上次项目').getByRole('switch')).toBeChecked({ checked: false })
    const tray = process.platform === 'linux' || process.platform === 'win32'
    await expect(button('最小化到系统托盘')).toHaveAttribute('aria-pressed', String(tray))
    await expect(button('关闭应用')).toHaveAttribute('aria-pressed', String(!tray))
    await expect(drawer).toBeChecked()
    await expectDirty(false)

    await drawer.click()
    await expect(drawer).toBeChecked({ checked: false })
    await expectDirty(true)
    await drawer.click()
    await expect(drawer).toBeChecked()
    await expectDirty(false)

    await drawer.click()
    await button('归档').click()
    await expect(days).toBeVisible()
    await expectDirty(true)
    await button('通用').click()
    await expect(drawer).toBeChecked({ checked: false })
    await expectDirty(true)
    await discard.click()
    await expect(drawer).toBeChecked()
    await expectDirty(false)

    await drawer.click()
    await expectDirty(true)
    await save.click()
    await expectDirty(false)
    await expect.poll(() => win.evaluate(() =>
      JSON.parse(localStorage.getItem('pi-desktop-ui')!).state.sidebarActiveSessionsDrawer,
    )).toBe(false)
    await button('返回').click()
    await agent.openSettings()
    await button('通用').click()
    await expect(drawer).toBeChecked({ checked: false })
    await expectDirty(false)

    await button('归档').click()
    await expect(days).toHaveValue('0')
    await days.selectOption('30')
    await expectDirty(true)
    const pinned = win.locator('.settings-row').filter({ hasText: '包含置顶会话' }).getByRole('switch')
    await pinned.click()
    await expect(pinned).toBeChecked()
    await expectDirty(true)
    await discard.click()
    await expect(days).toHaveValue('0')
    await expect(pinned).toBeHidden()
    await expectDirty(false)
  } finally {
    await agent.close()
    model.close()
  }
})

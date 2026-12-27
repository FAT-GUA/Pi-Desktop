import { test, expect } from '@playwright/test'
import { launchAgentApp, listen, startScriptedModel, type Seen } from './helpers/scripted-agent'

const QUESTION = 'STANDALONE-FIRST-QUESTION'
const SECOND_QUESTION = 'STANDALONE-SECOND-QUESTION'
const FINAL_MARKER = 'STANDALONE-STREAM-END'

function buildStreamChunks(): { text: string; delayMs?: number }[] {
  const paragraphs = Array.from(
    { length: 24 },
    (_, i) => `Paragraph ${i + 1}: streamed answer paragraph with enough words to fill the timeline viewport.`,
  ).join('\n\n')
  const fullText = `${paragraphs}\n\n${FINAL_MARKER}`
  const chunks: { text: string; delayMs?: number }[] = []
  for (let i = 0; i < fullText.length; i += 220) {
    chunks.push({ text: fullText.slice(i, i + 220), delayMs: i === 0 ? 0 : 300 })
  }
  chunks.push({ text: '', delayMs: 2000 })
  return chunks
}

test('standalone chat draft uses the shared Timeline scroll, stream-follow, completion and scrubber behavior', async () => {
  test.setTimeout(120_000)
  const seen: Seen[] = []
  const model = startScriptedModel((_first, _tools, last) => {
    if (last.includes(SECOND_QUESTION)) return { text: 'Second answer.' }
    return { stream: buildStreamChunks(), holdMs: 1200 }
  }, seen)
  const agent = await launchAgentApp(await listen(model))
  const { win } = agent
  const pageErrors: string[] = []
  win.on('pageerror', (error) => pageErrors.push(String(error)))
  const pane = win.locator('.timeline-scroll-with-dock-pane')
  const distanceFromBottom = () => pane.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  try {
    // Start a fresh standalone/temp-chat draft.
    await win.getByRole('button', { name: 'New temp chat' }).click()
    await expect(win.getByText('Type your first message below')).toBeVisible()
    await expect(win.locator('.project-home-view')).toHaveCount(0)
    await expect(win.getByTestId('home-usage-overview')).toHaveCount(0)
    await expect(win.locator('.composer-dock-hero')).toHaveCount(0)
    await expect(win.locator('[data-pi-slot="composer-input"]')).toBeVisible()

    await agent.send(QUESTION)

    // The draft's optimistic first turn mounts the real Timeline immediately.
    await expect(win.locator('[data-pi-slot="timeline-viewport"]')).toBeVisible({ timeout: 20_000 })
    await expect(win.locator('.timeline-user-bubble').filter({ hasText: QUESTION })).toBeVisible()
    const liveBody = win.locator('.timeline-text-body.assistant-stream-live')
    await expect(liveBody).toBeVisible({ timeout: 20_000 })
    const sampleLengths: number[] = []
    for (let i = 0; i < 5; i++) {
      sampleLengths.push(await liveBody.evaluate((el) => el.textContent?.length ?? 0))
      await win.waitForTimeout(90)
    }
    expect(sampleLengths.some((n) => n > 0)).toBe(true)
    expect(new Set(sampleLengths).size).toBeGreaterThan(1)
    expect(Math.max(...sampleLengths)).toBeLessThan(2400)

    // Smooth streaming growth keeps the viewport pinned to the bottom.
    await expect.poll(() => pane.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(300)
    await expect.poll(distanceFromBottom).toBeLessThan(150)

    // Scrolling up while the reply streams detaches follow without pulling back.
    const box = await pane.boundingBox()
    expect(box).toBeTruthy()
    await win.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await win.mouse.wheel(0, -700)
    await expect.poll(distanceFromBottom).toBeGreaterThan(280)
    const topAfterWheel = await pane.evaluate((el) => el.scrollTop)
    await win.waitForTimeout(700)
    const topLater = await pane.evaluate((el) => el.scrollTop)
    expect(topLater).toBeLessThanOrEqual(topAfterWheel + 5)
    expect(await distanceFromBottom()).toBeGreaterThan(200)
    const jumpButton = win.locator('button[aria-label="Jump to bottom"]')
    await expect(jumpButton).toBeVisible()

    // Re-engaging follow jumps back to the bottom, then completion moves to the prompt top.
    await jumpButton.click()
    await expect(jumpButton).toHaveCount(0)
    await expect.poll(distanceFromBottom).toBeLessThan(30)
    await expect(win.locator('button[aria-label^="Stop"]')).toHaveCount(0, { timeout: 30_000 })
    await expect(win.locator('[data-pi-slot="timeline-column"]')).toContainText(FINAL_MARKER, { timeout: 15_000 })
    await expect.poll(async () => win.evaluate((question) => {
      const scroller = document.querySelector('.timeline-scroll-with-dock-pane')
      const row = [...document.querySelectorAll('[data-item-id]')]
        .find((el) => el.textContent?.includes(question))
      if (!scroller || !row) return 9999
      return row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    }, QUESTION)).toBeLessThanOrEqual(80)
    const promptOffset = await win.evaluate((question) => {
      const scroller = document.querySelector('.timeline-scroll-with-dock-pane')!
      const row = [...document.querySelectorAll('[data-item-id]')]
        .find((el) => el.textContent?.includes(question))!
      return row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    }, QUESTION)
    expect(promptOffset).toBeGreaterThanOrEqual(-10)
    await expect(jumpButton).toBeVisible()
    await expect(win.locator('[data-timeline-scrubber]')).toHaveCount(0)

    // A saved standalone chat reopens with the same Timeline history anchor and scrubber.
    await win.getByRole('button', { name: 'New temp chat' }).click()
    await expect(win.getByText('Type your first message below')).toBeVisible()
    const saved = win.locator('.sidebar-conversation-panel .sidebar-session-row').filter({ hasText: QUESTION }).first()
    await expect(saved).toBeVisible({ timeout: 15_000 })
    await saved.click()
    await expect(pane).toBeVisible({ timeout: 20_000 })
    await expect(win.locator('[data-pi-slot="timeline-column"]')).toContainText(FINAL_MARKER, { timeout: 20_000 })
    await expect.poll(distanceFromBottom).toBeLessThan(150)

    await agent.send(SECOND_QUESTION)
    await expect(win.getByText('Second answer.').first()).toBeVisible({ timeout: 30_000 })
    await expect(win.locator('button[aria-label^="Stop"]')).toHaveCount(0, { timeout: 30_000 })
    const rail = win.locator('[data-timeline-scrubber]')
    await expect(rail).toBeVisible({ timeout: 15_000 })
    await expect(rail.locator('.timeline-scrubber-mark')).toHaveCount(2)
    await rail.focus()
    await win.keyboard.press('Home')
    await expect(rail).toHaveAttribute('aria-valuenow', '1')
    await expect(win.locator('[data-item-id]').filter({ hasText: QUESTION }).first()).toBeInViewport()
    expect(pageErrors).toEqual([])
  } finally {
    await agent.close()
    model.close()
  }
})

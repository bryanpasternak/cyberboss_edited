import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('我下班啦')).toBeInViewport()
})

test('compose on a phone, queue, stream, shrink viewport and reset demo', async ({ page }) => {
  const input = page.getByRole('textbox', { name: '消息' })
  const send = page.getByRole('button', { name: '发送' })
  await expect(send).toBeDisabled()
  await input.fill('你好')
  await input.press('Enter')
  await input.pressSequentially('晚安')
  await expect(input).toHaveValue('你好\n晚安')
  await send.tap()
  await expect(input).toBeEmpty()
  await input.fill('这是第二句')
  await send.tap()
  await expect(page.getByText('排队中')).toBeVisible()
  await expect(page.locator('.streaming')).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 410 })
  await expect(input).toBeInViewport()
  await expect(page.getByText('嗯，我在听。后来呢？')).toBeInViewport()
  await expect(page.locator('.streaming')).toHaveCount(0)
  await expect(page.getByText('这是第二句')).toHaveCount(1)
  await page.reload()
  await expect(page.getByText('这是第二句')).toHaveCount(0)
})

test('history stays put with incoming reply, then jump back to newest', async ({ page }) => {
  await page.getByRole('textbox').fill('讲个故事')
  await page.getByRole('button', { name: '发送' }).tap()
  const feed = page.getByRole('region', { name: '聊天记录' })
  await feed.evaluate(el => { el.scrollTop = 8 })
  await expect(page.getByText('周末要不要去旧书店')).toBeAttached()
  const line = page.getByText('下雨了，窗户上都是水珠')
  await expect(line).toBeInViewport()
  const y = (await line.boundingBox())!.y
  await expect(page.getByText('1 条新消息')).toBeVisible()
  await expect(page.getByText(/提前十分钟出门/)).toBeAttached({ timeout: 9000 })
  expect(Math.abs((await line.boundingBox())!.y - y)).toBeLessThan(2)
  await page.getByRole('button', { name: '回到最新消息' }).tap()
  await expect(page.getByText(/提前十分钟出门/)).toBeInViewport()
  for (const earlier of ['皮很薄、汤上面浮着小葱的那种？', '我新买的台灯到了']) {
    await feed.evaluate(el => { el.scrollTop = 0 })
    await expect(page.getByText(earlier)).toBeAttached()
    await expect.poll(() => feed.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  }
  await feed.evaluate(el => { el.scrollTop = 0 })
  await expect(page.getByText('已经到最早的消息了')).toBeInViewport()
})

test('drawer, theme persistence, reserved pages and the preview controls', async ({ page }) => {
  const menu = page.getByRole('button', { name: '打开菜单' })
  await menu.tap()
  await page.getByRole('dialog').getByText('应用', { exact: true }).tap()
  for (const name of ['相册', '日记', '碎碎念']) {
    await page.getByRole('main').getByRole('button', { name, exact: true }).tap()
    await expect(page.getByRole('dialog', { name })).toBeVisible()
    await page.getByRole('button', { name: '回到应用' }).tap()
  }
  await menu.tap()
  await page.getByRole('dialog').getByText('聊天', { exact: true }).tap()
  await menu.tap()
  await page.getByRole('button', { name: '外观' }).tap()
  await page.getByRole('button', { name: '夜幕', exact: true }).tap()
  await page.reload()
  await page.getByRole('button', { name: '切换至暮色' }).tap()
  await menu.tap()
  await page.getByRole('button', { name: '预览设置' }).tap()
  await page.getByLabel('流式回复').uncheck()
  await page.getByLabel('让下一条发送失败').check()
  await page.getByRole('button', { name: '关闭菜单' }).tap()
  await page.getByRole('textbox').fill('晚安')
  await page.getByRole('button', { name: '发送' }).tap()
  await page.getByRole('button', { name: /点击重试/ }).tap()
  await expect(page.getByText(/窗台上的小猫/)).toBeVisible()
  await expect(page.getByText('晚安', { exact: true })).toHaveCount(1)
  await expect(page.locator('.streaming')).toHaveCount(0)
})

test('switching locks send but keeps draft', async ({ page }) => {
  const input = page.getByRole('textbox')
  await input.fill('留给下一个后台')
  await page.getByRole('button', { name: '打开菜单' }).tap()
  await page.getByRole('button', { name: '预览设置' }).tap()
  await page.getByRole('button', { name: /模拟后台切换/ }).tap()
  const send = page.getByRole('button', { name: '发送' })
  await expect(send).toBeDisabled()
  await expect(send).toBeEnabled({ timeout: 7000 })
  await expect(input).toHaveValue('留给下一个后台')
})

test.describe('desktop', () => {
  test.use({ viewport: { width: 1366, height: 768 }, isMobile: false, hasTouch: false })

  test('IME confirmation, keyboard send, message menu and clipboard', async ({ page }) => {
    // Do not overwrite the system clipboard when running the suite.
    await page.evaluate(() => {
      let copied = ''
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async (text: string) => { copied = text },
        readText: async () => copied,
      } })
    })
    const input = page.getByRole('textbox')
    await input.fill('你好')
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await expect(input).toHaveValue('你好')
    await input.press('Shift+Enter')
    await input.pressSequentially('在吗')
    await input.press('Enter')
    await expect(input).toBeEmpty()
    const message = page.getByText('你好 在吗', { exact: true })
    await message.click({ button: 'right' })
    await page.getByRole('button', { name: '复制消息' }).click()
    await expect(page.getByText('已复制')).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^你好\r?\n在吗$/)
    await page.getByRole('button', { name: '打开菜单' }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})

test('visual checks at compact and wide sizes', async ({ page }, info) => {
  await page.getByRole('button', { name: '打开菜单' }).tap()
  await page.getByRole('button', { name: '外观' }).waitFor()
  await page.screenshot({ path: info.outputPath('chat-drawer.png'), animations: 'disabled' })
  await page.getByRole('button', { name: '关闭菜单' }).tap()
  await page.getByRole('button', { name: '切换至夜幕' }).tap()
  await page.screenshot({ path: info.outputPath('chat-night.png'), animations: 'disabled' })
  await page.getByRole('button', { name: '切换至暮色' }).tap()
  for (const [width, height] of [[390, 844], [320, 568], [1366, 768]] as const) {
    await page.setViewportSize({ width, height })
    await expect(page.getByRole('textbox')).toBeInViewport()
    await expect(page.getByText(/是趴在月亮/)).toBeInViewport()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await page.screenshot({ path: info.outputPath('chat-' + width + '.png'), animations: 'disabled' })
  }
})

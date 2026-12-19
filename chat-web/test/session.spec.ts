import { test, expect, type Page } from '@playwright/test'
import { build } from 'vite'
import { readFileSync } from 'node:fs'

const assets = new Map<string, string | Buffer>()
test.beforeAll(async () => {
  // Exercise the real paired bundle without replacing the deployed files or starting a gate.
  const result = await build({ mode: 'paired', envFile: false, logLevel: 'error', build: { write: false } })
  if (!('output' in result)) throw new Error('Unexpected paired bundle')
  for (const file of result.output) {
    const source = file.type === 'chunk' ? file.code : file.source
    assets.set('/' + file.fileName, typeof source === 'string' ? source : Buffer.from(source))
  }
})

const profile = { pairs: 6, effort: 'medium', legacy: false, shared: false, archive: false, carry: false, note: '' }
const state = {
  profile, pending: 2, archived: 7, latest: 1700000000000, available: true,
  syncing: true, warning: false, selected: 3, total: 8,
}
async function openPanel(page: Page) {
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/session') return route.fallback()
    if (path === '/api/history') return route.fulfill({ json: { items: [], before: null } })
    const body = assets.get(path === '/' ? '/index.html' : path)
    if (path === '/art/illustrations.webp' || path === '/art/panorama.webp') {
      return route.fulfill({ body: readFileSync('public' + path), contentType: 'image/webp' })
    }
    if (!body) return route.fulfill({ status: 404 })
    const contentType = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html'
    return route.fulfill({ body, contentType: contentType + '; charset=utf-8' })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '打开菜单' }).tap()
  await page.getByRole('button', { name: '会话设置' }).tap()
}

test('paired panel saves a flat profile and preserves settings on errors', async ({ page }) => {
  let status = 400
  const posts: unknown[] = []
  await page.route('**/api/session', async route => {
    const req = route.request()
    expect(req.headers()['x-cyberboss-web']).toBe('1')
    if (req.method() === 'GET') return route.fulfill({ json: state })
    expect(req.method()).toBe('POST')
    expect(req.headers()['content-type']).toContain('application/json')
    posts.push(req.postDataJSON())
    await route.fulfill({ status, json: { ...state, profile: req.postDataJSON() } })
  })
  await openPanel(page)
  await expect(page.getByText('本次选中 3 / 8 条摘要')).toBeVisible()
  await expect(page.getByText('同步中…')).toBeVisible()
  const save = page.getByRole('button', { name: '保存设置' })
  await expect(save).toBeDisabled()
  await page.getByRole('button', { name: '25 轮' }).tap()
  await page.getByRole('button', { name: '极高' }).tap()
  for (const box of await page.getByRole('checkbox').all()) await box.check()
  const note = page.getByRole('textbox', { name: '交接便签' })
  await note.fill('🌙'.repeat(301))
  await expect(note).toHaveValue('🌙'.repeat(300))
  await note.fill('下次读第七页')
  await save.tap()
  await expect(page.getByRole('alert')).toContainText('格式')
  status = 409
  await save.tap()
  await expect(page.getByRole('alert')).toContainText('共享记忆')
  await expect(note).toHaveValue('下次读第七页')
  status = 200
  await save.tap()
  await expect(page.getByText('已保存，从下一轮生效。')).toBeVisible()
  await expect(save).toBeDisabled()
  expect(posts).toHaveLength(3)
  expect(posts[2]).toEqual({ pairs: 25, effort: 'xhigh', legacy: true, shared: true, archive: true, carry: true, note: '下次读第七页' })
})

test('custom history rounds survive refresh and coexist with shortcuts', async ({ page }) => {
  let current = 37
  const saved: number[] = []
  await page.route('**/api/session', route => {
    const req = route.request()
    if (req.method() === 'POST') {
      current = req.postDataJSON().pairs
      saved.push(current)
    }
    return route.fulfill({ json: { ...state, profile: { ...profile, pairs: current } } })
  })
  await openPanel(page)
  const rounds = page.getByRole('textbox', { name: '历史轮数' })
  const save = page.getByRole('button', { name: '保存设置' })
  await expect(rounds).toHaveValue('37')
  for (const invalid of ['', '-1', '1.5', '1e3', '9007199254740992']) {
    await rounds.fill(invalid)
    await expect(rounds).toHaveAttribute('aria-invalid', 'true')
    await expect(save).toBeDisabled()
  }
  for (const n of [7, 18, 37]) {
    await rounds.fill(String(n))
    await save.tap()
    await expect(save).toBeDisabled()
    await page.getByRole('button', { name: '刷新设置与状态' }).tap()
    await expect(rounds).toHaveValue(String(n))
    await expect(page.getByRole('button', { name: '刷新设置与状态' })).toBeEnabled()
  }
  await page.getByRole('button', { name: '不带', exact: true }).tap()
  await expect(rounds).toHaveValue('0')
  await save.tap()
  await expect(page.getByText('已保存，从下一轮生效。')).toBeVisible()
  expect(saved).toEqual([7, 18, 37, 0])
})

test('independent read and archive; network failure keeps the draft', async ({ page }) => {
  let offline = true
  await page.route('**/api/session', route => {
    const req = route.request()
    if (req.method() === 'GET') return route.fulfill({ json: {
      ...state, profile: { ...profile, archive: true, carry: true, note: '留着下次用' },
    } })
    if (offline) return route.abort()
    expect(req.postDataJSON()).toEqual({ ...profile, shared: true, note: '留着下次用' })
    return route.fulfill({ json: { ...state, profile: req.postDataJSON() } })
  })
  await openPanel(page)
  await page.getByLabel('读取 SM 长期记忆').check()
  await page.getByLabel('归档新对话到 SM').uncheck()
  await page.getByLabel('附带临时交接便签').uncheck()
  const save = page.getByRole('button', { name: '保存设置' })
  await save.tap()
  await expect(page.getByRole('alert')).toContainText('未能确认')
  await expect(page.getByLabel('读取 SM 长期记忆')).toBeChecked()
  await expect(page.getByLabel('归档新对话到 SM')).not.toBeChecked()
  offline = false
  await save.tap()
  await expect(page.getByText('已保存，从下一轮生效。')).toBeVisible()
})

test('unavailable memory, compact layout and older server', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  let old = false
  await page.route('**/api/session', route => route.fulfill(old ? { status: 404 }
    : { json: { ...state, available: false, latest: null, warning: true } }))
  await openPanel(page)
  await expect(page.getByLabel('读取 SM 长期记忆')).toBeDisabled()
  await expect(page.getByLabel('归档新对话到 SM')).toBeDisabled()
  await expect(page.getByLabel('附带旧版背景', { exact: false })).toBeEnabled()
  await expect(page.getByText(/记忆同步异常/)).toBeVisible()
  expect(await page.getByRole('dialog', { name: '会话设置' }).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  old = true
  await page.getByRole('button', { name: '刷新设置与状态' }).tap()
  await expect(page.getByText(/暂不支持会话设置/)).toBeVisible()
  await page.getByRole('button', { name: '返回主菜单' }).tap()
  await page.getByRole('dialog').getByRole('button', { name: '聊天' }).tap()
  await expect(page.getByRole('textbox', { name: '消息' })).toBeVisible()
})

test('expired login returns to the pairing page', async ({ page }) => {
  await page.route('**/api/session', route => {
    assets.set('/index.html', '<p>Pair again</p>')
    return route.fulfill({ status: 401 })
  })
  const original = assets.get('/index.html')!
  try {
    await openPanel(page)
    await expect(page.getByText('Pair again')).toBeVisible()
  } finally { assets.set('/index.html', original) }
})

test('offline preview has no session menu', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: '打开菜单' }).tap()
  await expect(page.getByRole('button', { name: '预览设置' })).toBeVisible()
  await expect(page.getByRole('button', { name: '会话设置' })).toHaveCount(0)
})

test('paired home and apps use the drawer and preserve custom history', async ({ page }, info) => {
  await page.route('**/api/session', route => route.fulfill({ json: { ...state, profile: { ...profile, pairs: 37 } } }))
  await openPanel(page)
  await page.getByRole('button', { name: '关闭菜单' }).tap()
  await page.getByRole('button', { name: '打开菜单' }).tap()
  const menu = page.getByRole('dialog', { name: '侧边栏' })
  await page.screenshot({ path: info.outputPath('paired-sidebar.png'), animations: 'disabled' })
  await menu.getByRole('button', { name: '编辑' }).tap()
  await menu.getByRole('button', { name: '会话设置' }).tap()
  await menu.getByRole('button', { name: '完成' }).tap()
  await menu.getByRole('button', { name: '设置', exact: true }).tap()
  await page.getByRole('dialog', { name: '设置', exact: true }).getByText('会话设置').tap()
  await expect(page.getByRole('textbox', { name: '历史轮数' })).toHaveValue('37')
  await page.getByRole('button', { name: '返回设置' }).tap()
  await page.getByRole('button', { name: '返回主菜单' }).tap()
  await menu.getByRole('button', { name: '生活' }).tap()
  await expect(page.getByRole('main').getByText('会话设置')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('paired-life.png'), animations: 'disabled' })
  await page.getByRole('button', { name: '全部应用' }).tap()
  await expect(page.getByRole('main').getByText('用量与设备')).toBeVisible()
  await page.screenshot({ path: info.outputPath('paired-apps.png'), animations: 'disabled' })
  await page.getByRole('main').getByText('会话设置').tap()
  await expect(page.getByRole('textbox', { name: '历史轮数' })).toHaveValue('37')
})

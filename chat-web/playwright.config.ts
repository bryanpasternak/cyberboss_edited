import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:5187'

export default defineConfig({
  testDir: './test',
  testMatch: '**/*.spec.ts',
  use: {
    baseURL,
    channel: process.env.CHAT_TEST_BROWSER || 'chrome',
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --port 5187 --strictPort',
    url: baseURL,
    reuseExistingServer: false,
  },
})

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // Keep Vite inside this standalone project, including in the parent checkout.
  envPrefix: 'CHAT_WEB_PUBLIC_',
  server: {
    host: '127.0.0.1',
    fs: { allow: ['.'] },
  },
  preview: { host: '127.0.0.1' },
})

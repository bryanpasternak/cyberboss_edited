import { createApp } from 'vue'
import App from './App.vue'
import './themes.css'

createApp(App).mount('#app')

if (import.meta.env.MODE === 'paired') {
  async function checkSession() {
    if (document.hidden) return
    try {
      const response = await fetch('/auth/status', { cache: 'no-store' })
      if (response.status === 401) location.replace('/')
    } catch { /* A temporary network interruption is not a logout. */ }
  }
  window.addEventListener('pageshow', checkSession)
  document.addEventListener('visibilitychange', checkSession)
  window.setInterval(checkSession, 60000)
}

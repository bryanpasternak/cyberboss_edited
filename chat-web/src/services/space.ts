import { ref } from 'vue'
import { live } from './live.ts'

export const sections = { chat: '聊天', life: '生活', apps: '应用' } as const
export type Section = keyof typeof sections
export type Tool = 'chat' | 'find' | 'palette' | 'session' | 'sliders'
export type Setting = Exclude<Tool, 'chat' | 'find'>

export const tools: { id: Tool; title: string }[] = [
  { id: 'chat', title: '聊天' },
  { id: 'find', title: '找对话' },
  { id: 'palette', title: '外观' },
  { id: 'sliders', title: live ? '用量与设备' : '预览设置' },
]
if (live) tools.splice(2, 0, { id: 'session', title: '会话设置' })

export const upcoming = [
  { id: 'diary', title: '日记', hint: '翻开写过的日记，按日期回到那一天。' },
  { id: 'thoughts', title: '碎碎念', hint: '随时翻一翻聊天之外的小纸条。' },
  { id: 'album', title: '相册', hint: '收藏照片，也能挑一张摆到生活页。' },
  { id: 'memory', title: '记忆', hint: '在这里浏览 SM 里的长期记忆。' },
  { id: 'gift', title: '礼物架', hint: '把收到的礼物和拆开的日子一起留在架上。' },
  { id: 'film', title: '观影室', hint: '选一部电影，一起看，也一起暂停。' },
  { id: 'phone', title: '通话', hint: '从文字聊天切到声音。' },
] as const

// Persist only local navigation preferences, never message text or account data.
function createPins() {
  const key = live ? 'cyberboss.pins' : 'cyberboss.demo.pins'
  const pins = ref<Tool[]>(live ? ['find', 'session', 'sliders'] : ['find', 'palette', 'sliders'])
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(ids)) pins.value = tools.filter(t => ids.includes(t.id)).map(t => t.id)
  } catch { /* Browser storage can be disabled. */ }
  const temporary = ref(false)
  function toggle(id: Tool) {
    pins.value = pins.value.includes(id) ? pins.value.filter(pin => pin !== id) : [...pins.value, id]
    try { localStorage.setItem(key, JSON.stringify(pins.value)); temporary.value = false }
    catch { temporary.value = true }
  }
  return { pins, toggle, temporary }
}

// The drawer and the life page always read the same selection, including in private mode.
export const { pins, temporary, toggle } = createPins()

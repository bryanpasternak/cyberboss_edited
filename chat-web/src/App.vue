<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import Timeline from './components/Timeline.vue'
import Composer from './components/Composer.vue'
import Drawer from './components/Drawer.vue'
import Icon from './components/Icon.vue'
import { useChat } from './services/chat.ts'
import { mockChat } from './mocks/chat.ts'
import { live, webChat } from './services/live.ts'

const demo = ref({ stream: true, failNext: false })
const chat = useChat(live ? webChat : mockChat(demo.value))
const { items, typing, busy, before, loading, loadFailed } = chat
const timeline = ref<InstanceType<typeof Timeline>>()
const drawer = ref<InstanceType<typeof Drawer>>()
const locked = ref(false)
const night = ref(false)

try {
  night.value = localStorage.getItem('cyberboss.theme') === 'night'
} catch { /* Private previews can run without browser storage. */ }
watch(night, dark => {
  const color = dark ? '#222949' : '#c3d0f1'
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', color)
  try {
    localStorage.setItem('cyberboss.theme', dark ? 'night' : 'dusk')
  } catch { /* The theme is still active for this page. */ }
}, { immediate: true })

let switchTimer: ReturnType<typeof setTimeout>
function simulateSwitch() {
  locked.value = true
  switchTimer = setTimeout(() => { locked.value = false }, 5000)
}

function send(text: string) {
  if (locked.value) return
  timeline.value?.bottom()
  void chat.send(text)
}

// In mobile WebViews the keyboard can shrink just the visual viewport.
function fitViewport() {
  const viewport = window.visualViewport
  if (!viewport || viewport.scale !== 1) return
  const root = document.documentElement.style
  root.setProperty('--visible-height', viewport.height + 'px')
  root.setProperty('--offset-top', viewport.offsetTop + 'px')
}
onMounted(() => {
  fitViewport()
  window.visualViewport?.addEventListener('resize', fitViewport)
  window.visualViewport?.addEventListener('scroll', fitViewport)
  void chat.loadOlder()
})
onUnmounted(() => {
  window.visualViewport?.removeEventListener('resize', fitViewport)
  window.visualViewport?.removeEventListener('scroll', fitViewport)
  clearTimeout(switchTimer)
})
</script>

<template>
  <div class="app" :data-night="night">
    <div class="sky" aria-hidden="true"></div>
    <header>
      <button aria-label="打开菜单" aria-haspopup="dialog" @click="drawer?.open()"><Icon name="menu" /></button>
      <h1 class="brand">CyberBoss</h1>
      <button :aria-label="night ? '切换至暮色' : '切换至夜幕'" @click="night = !night">
        <Icon :name="night ? 'sun' : 'moon'" />
      </button>
    </header>
    <Timeline ref="timeline" :items="items" :typing="typing" :loading="loading" :locked="locked"
      :load-failed="loadFailed" :has-older="before !== null" @older="chat.loadOlder"
      @retry="item => !locked && chat.retry(item)" />
    <Composer :locked="locked" @send="send" />
    <Drawer ref="drawer" v-model:night="night" v-model:demo="demo" :busy="busy" :locked="locked"
      @simulate-switch="simulateSwitch" />
  </div>
</template>

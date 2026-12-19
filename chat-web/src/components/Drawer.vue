<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import Icon from './Icon.vue'
import { sections, tools, pins, toggle, temporary, type Section, type Setting, type Tool } from '../services/space.ts'
import SessionSettings from './SessionSettings.vue'
import type { DemoOptions } from '../mocks/chat.ts'
import { live, usageToday } from '../services/live.ts'

const titles = {
  menu: '侧边栏', settings: '设置', palette: '外观', session: '会话设置',
  sliders: live ? '用量与设备' : '预览设置',
}
type Panel = keyof typeof titles
const pinOptions = tools.filter(tool => tool.id !== 'chat')
const settings = tools.filter(tool => tool.id !== 'chat' && tool.id !== 'find')
const editing = ref(false)
const shortcuts = computed(() => pinOptions.filter(tool => editing.value || pins.value.includes(tool.id)))
defineProps<{ busy: boolean; locked: boolean; section: Section }>()
const emit = defineEmits<{ simulateSwitch: []; navigate: [section: Section]; find: [] }>()
const night = defineModel<boolean>('night', { required: true })
const demo = defineModel<DemoOptions>('demo', { required: true })
const dialog = ref<HTMLDialogElement>()
const page = ref<Panel>('menu')
const parent = ref<'settings' | 'menu'>('menu')
const back = ref<HTMLButtonElement>()
const usage = ref('')
async function loadUsage() {
  usage.value = '正在读取…'
  try { usage.value = (await usageToday()).usage }
  catch { usage.value = '暂时无法读取，请稍后再试。' }
}

function open(target?: Setting) {
  editing.value = false
  page.value = 'menu'
  dialog.value!.showModal()
  dialog.value!.scrollTop = 0
  if (target) showPanel(target)
}
function navigate(target: Section) {
  dialog.value!.close()
  emit('navigate', target)
}
function shortcut(id: Tool) {
  if (editing.value) return toggle(id)
  if (id === 'find') {
    dialog.value!.close()
    emit('find')
  } else if (id !== 'chat') showPanel(id)
}
function showPanel(key: Setting | 'settings') {
  parent.value = page.value === 'settings' ? 'settings' : 'menu'
  editing.value = false
  dialog.value!.scrollTop = 0
  page.value = key
  if (live && key === 'sliders') void loadUsage()
  nextTick(() => back.value?.focus())
}
function goBack() {
  if (editing.value) { editing.value = false; return }
  if (page.value === 'menu') return dialog.value!.close()
  const from = page.value
  page.value = parent.value
  parent.value = 'menu'
  nextTick(() => {
    const el = dialog.value?.querySelector<HTMLButtonElement>('[data-panel="' + from + '"]')
    const active = dialog.value?.querySelector<HTMLButtonElement>('[aria-current]')
    const target = el ?? active
    target?.focus()
  })
}
function simulateSwitch() {
  dialog.value!.close()
  emit('simulateSwitch')
}

defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" :aria-label="titles[page]"
    @click.self="dialog?.close()" @cancel.prevent="goBack">
    <div class="drawer" :class="{ settings: page === 'session', root: page === 'menu' }">
      <div class="cover">
        <button class="close" aria-label="关闭菜单" @click="dialog?.close()"><Icon name="close" /></button>
      </div>
      <div v-if="page === 'menu'" class="menu">
        <h2 class="brand">CyberBoss</h2>
        <nav aria-label="主菜单">
          <button v-for="(label, key) in sections" :key="key" :aria-current="key === section ? 'page' : undefined"
            @click="navigate(key)">
            <Icon :name="key" />{{ label }}
          </button>
        </nav>
        <div class="pin-title">
          <h3>常用</h3>
          <button @click="editing = !editing">{{ editing ? '完成' : '编辑' }}</button>
        </div>
        <nav class="pins" aria-label="常用应用">
          <button v-for="tool in shortcuts" :key="tool.id" :data-panel="tool.id"
            :aria-pressed="editing ? pins.includes(tool.id) : undefined" @click="shortcut(tool.id)">
            <Icon :name="tool.id" />{{ tool.title }}
            <span v-if="editing" class="mark"><Icon v-if="pins.includes(tool.id)" name="check" /></span>
          </button>
          <button v-if="!shortcuts.length" @click="editing = true">＋ 固定常用应用</button>
        </nav>
        <p v-if="temporary" class="notice">浏览器无法保存，固定项仅本次有效。</p>
      </div>
      <div v-if="page === 'menu'" class="base">
        <button data-panel="settings" @click="showPanel('settings')"><Icon name="settings" />设置</button>
      </div>
      <div v-else class="panel">
        <div class="panel-title">
          <button ref="back" :aria-label="parent === 'settings' ? '返回设置' : '返回主菜单'" @click="goBack"><Icon name="back" /></button>
          <h2>{{ titles[page] }}</h2>
        </div>
        <nav v-if="page === 'settings'" aria-label="设置选项">
          <button v-for="item in settings" :key="item.id" :data-panel="item.id" @click="shortcut(item.id)">
            <Icon :name="item.id" />{{ item.title }}<Icon class="arrow" name="arrow" />
          </button>
        </nav>
        <template v-else-if="page === 'session'">
          <SessionSettings v-if="live" />
        </template>
        <template v-else-if="page === 'palette'">
          <div class="themes" role="group" aria-label="主题">
            <button v-for="(name, i) in ['暮色', '夜幕']" :key="name" :aria-pressed="night === !!i"
              @click="night = !!i">
              <span class="sample" :class="{ dark: i }"></span>
              {{ name }}<Icon v-if="night === !!i" name="check" />
            </button>
          </div>
          <p>也可以轻点聊天页右上角，随时切换。</p>
        </template>
        <template v-else-if="page === 'sliders'">
          <template v-if="live">
            <h3>GPT-5.6 Sol</h3>
            <p class="usage" aria-live="polite">{{ usage }}</p>
            <p>仅统计这个网页，按北京时间每日重置。金额为估算，实际以 OpenAI 账单为准。</p>
            <button class="action" @click="loadUsage">刷新用量</button>
            <p>发送时会将近期对话与已配置的背景一起交给 OpenAI。网页记录独立保存在家里的电脑上。</p>
          </template>
          <template v-else>
            <p>这是本地模拟聊天。消息不会发给 AI，刷新后恢复示例对话。</p>
            <label><input type="checkbox" v-model="demo.stream" />流式回复</label>
            <label><input type="checkbox" v-model="demo.failNext" />让下一条发送失败</label>
            <button class="action" :disabled="busy || locked" @click="simulateSwitch">模拟后台切换（5 秒）</button>
            <p v-if="busy">等当前回复结束后再试。</p>
          </template>
          <form v-if="live" class="logout" method="post" action="/auth/logout">
            <button type="submit">退出这台设备</button>
            <p>退出后，下次需要在电脑上重新配对。</p>
          </form>
        </template>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
dialog {
  position: fixed;
  inset: 0;
  margin: 0;
  padding: 0;
  height: 100%;
  max-height: none;
  width: min(80vw, 360px);
  max-width: none;
  background: transparent;
  color: inherit;
  border: 0;
  overscroll-behavior: contain;
}
dialog[open] { animation: enter .23s ease-out; }
dialog::backdrop { background: #10163966; }
.drawer {
  background: var(--paper);
  min-height: 100%;
  display: flex;
  flex-direction: column;
  padding-bottom: max(24px, env(safe-area-inset-bottom));
}
.drawer.root { padding-bottom: 0; }
.cover {
  background: url('/art/illustrations.webp') 80.35% 5.26% / 278.67% auto;
  aspect-ratio: 450 / 254;
  position: relative;
  mask-image: linear-gradient(black 88%, transparent);
}
[data-night="true"] .cover { background-color: #3c4578; background-blend-mode: multiply; }
.settings .cover { aspect-ratio: auto; height: env(safe-area-inset-top); background: none; mask-image: none; }
.settings .panel-title { padding-right: 35px; }
.settings .close { left: auto; right: 14px; top: 11px; z-index: 1; }
.close {
  position: absolute;
  left: 12px;
  top: max(12px, env(safe-area-inset-top));
  background: var(--field);
  width: 38px;
  height: 38px;
  border-radius: 50%;
}
.close svg { width: 20px; }
.menu { display: flex; flex-direction: column; flex: 1; padding: 0 14px; }
h2.brand { margin: 6px 0 17px 13px; font-size: 32px; }
nav { display: flex; flex-direction: column; gap: 4px; }
nav button, .base button {
  justify-content: start;
  width: 100%;
  min-height: 50px;
  padding: 10px 16px;
  gap: 16px;
  border-radius: 14px;
  font-size: 18px;
  font-weight: 500;
}
nav button[aria-current], .themes [aria-pressed="true"] {
  color: var(--highlight);
  background: var(--selected);
}
.pin-title { display: flex; align-items: center; justify-content: space-between; margin: 15px 12px 1px;
  border-top: 1px solid var(--selected); padding-top: 6px; }
.pin-title h3, .pin-title button { font-size: 14px; font-weight: 500; color: var(--muted); margin: 0; }
.pin-title button { min-width: 44px; min-height: 44px; color: var(--highlight); }
.pins { gap: 0; }
.pins button { font-size: 16px; min-height: 45px; }
.pins svg, .base svg, .arrow { width: 21px; height: 21px; }
.pins button > svg { color: var(--muted); }
.mark, .arrow { margin-left: auto; }
.mark { display: grid; place-items: center; width: 21px; height: 21px; border: 1px solid var(--placeholder); border-radius: 50%; }
[aria-pressed=true] .mark { background: var(--accent); border-color: var(--accent); color: white; }
.mark svg { width: 15px; height: 15px; stroke-width: 3px; }
.base { position: sticky; bottom: 0; margin-top: 12px; padding: 4px 14px max(12px, env(safe-area-inset-bottom));
  background: var(--paper); box-shadow: 0 -1px 0 var(--selected); }
.base button { font-size: 16px; color: var(--muted); }
.notice { margin: 6px 12px; font-size: 13px; }
@media (max-height: 700px) {
  .drawer:not(.settings) .cover { max-height: 19dvh; background-position-y: 9%; }
  h2.brand { font-size: 26px; margin-bottom: 6px; }
  nav { gap: 0; }
  nav button { min-height: 44px; }
  .pin-title { margin-top: 7px; padding-top: 0; }
}
@media (hover: hover) { nav button:hover, .base button:hover { background: var(--selected); } }
.panel { padding: 8px 22px; }
.usage { background:var(--selected);color:var(--text);border-radius:15px;padding:14px;font-variant-numeric:tabular-nums; }
.panel-title { display: flex; align-items: center; gap: 5px; margin: 0 0 19px -12px; }
.panel-title button { width: 44px; height: 44px; }
h2 { margin: 0; font-size: 21px; }
p { color: var(--muted); font-size: 15px; line-height: 1.75; }
.action {
  background: var(--accent);
  color: white;
  border-radius: 22px;
  padding: 12px 18px;
  margin: 20px auto;
  font-size: 15px;
}
.action:disabled { opacity: .6; }
.logout { margin-top: 34px; border-top: 1px solid var(--selected); padding-top: 12px; }
.logout button { color: var(--error); min-height: 44px; }
.logout p { margin-top: 0; font-size: 13px; }
label { display: flex; gap: 10px; align-items: center; min-height: 52px; cursor: pointer; }
input { width: 19px; height: 19px; accent-color: var(--accent); }
.themes { display: flex; gap: 10px; }
.themes button {
  flex: 1;
  display: block;
  padding: 8px 8px 12px;
  border-radius: 18px;
}
.themes svg { width: 18px; vertical-align: middle; margin-left: 6px; }
.sample {
  display: block;
  height: 20dvh;
  margin-bottom: 8px;
  border-radius: 12px;
  background: url('/art/panorama.webp') right bottom / cover;
}
.dark { background-image: var(--moonlight), url('/art/panorama.webp'); background-size: auto 100%; }
@keyframes enter { from { transform: translateX(-100%); } }
</style>

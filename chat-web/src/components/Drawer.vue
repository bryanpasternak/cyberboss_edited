<script setup lang="ts">
import { nextTick, ref } from 'vue'
import Icon from './Icon.vue'
import type { DemoOptions } from '../mocks/chat.ts'
import { live, usageToday } from '../services/live.ts'

const links = {
  chat: '聊天', diary: '日记', thoughts: '碎碎念', album: '相册',
  palette: '外观', sliders: live ? '用量与设备' : '预览设置',
}
type Page = keyof typeof links
const hints = {
  diary: '以后可以在这里，按日期翻阅写下的日记。',
  thoughts: '以后可以在这里，重读那些突然想告诉你的小事。',
  album: '以后可以在这里，收藏聊天里的照片。',
}
defineProps<{ busy: boolean; locked: boolean }>()
const emit = defineEmits<{ simulateSwitch: [] }>()
const night = defineModel<boolean>('night', { required: true })
const demo = defineModel<DemoOptions>('demo', { required: true })
const dialog = ref<HTMLDialogElement>()
const page = ref<Page>('chat')
const back = ref<HTMLButtonElement>()
const usage = ref('')
async function loadUsage() {
  usage.value = '正在读取…'
  try { usage.value = (await usageToday()).usage }
  catch { usage.value = '暂时无法读取，请稍后再试。' }
}

function open() {
  page.value = 'chat'
  dialog.value!.showModal()
}
function choose(key: Page) {
  if (key === 'chat') return dialog.value!.close()
  page.value = key
  if (live && key === 'sliders') void loadUsage()
  nextTick(() => back.value?.focus())
}
function goBack() {
  if (page.value === 'chat') return dialog.value!.close()
  page.value = 'chat'
  nextTick(() => dialog.value?.querySelector<HTMLButtonElement>('[aria-current]')?.focus())
}
function simulateSwitch() {
  dialog.value!.close()
  emit('simulateSwitch')
}

defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" :aria-label="page === 'chat' ? '侧边栏' : links[page]"
    @click.self="dialog?.close()" @cancel.prevent="goBack">
    <div class="drawer">
      <div class="cover">
        <button class="close" aria-label="关闭菜单" @click="dialog?.close()"><Icon name="close" /></button>
      </div>
      <div v-if="page === 'chat'" class="menu">
        <h2 class="brand">CyberBoss</h2>
        <nav aria-label="主菜单">
          <button v-for="(label, key) in links" :key="key" :aria-current="key === 'chat' ? 'page' : undefined"
            :class="key" @click="choose(key)">
            <Icon :name="key" />{{ label }}
          </button>
        </nav>
      </div>
      <div v-else class="panel">
        <div class="panel-title">
          <button ref="back" aria-label="返回主菜单" @click="goBack"><Icon name="back" /></button>
          <h2>{{ links[page] }}</h2>
        </div>
        <template v-if="page === 'palette'">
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
        <div v-else class="placeholder">
          <Icon :name="page" />
          <p>{{ hints[page] }}</p>
          <button class="action" @click="dialog?.close()">回到聊天</button>
        </div>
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
.cover {
  background: url('/art/illustrations.webp') 80.35% 5.26% / 278.67% auto;
  aspect-ratio: 450 / 254;
  position: relative;
  mask-image: linear-gradient(black 88%, transparent);
}
[data-night="true"] .cover { background-color: #3c4578; background-blend-mode: multiply; }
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
.menu, nav { display: flex; flex-direction: column; flex: 1; }
.menu, .panel { padding: 0 14px; }
h2.brand { margin: 6px 0 24px 13px; font-size: 32px; }
nav { gap: 6px; }
nav button {
  justify-content: start;
  padding: 14px 17px;
  gap: 18px;
  border-radius: 14px;
  font-size: 18px;
  font-weight: 500;
}
nav button[aria-current], .themes [aria-pressed="true"] {
  color: var(--highlight);
  background: var(--selected);
}
nav button.palette { margin-top: auto; }
nav .album { margin-bottom: 20px; }
nav .sliders { color: var(--muted); font-size: 15px; }
nav .sliders svg { height: 20px; }
@media (hover: hover) { nav button:hover { background: var(--selected); } }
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
.placeholder { text-align: center; margin: 40px auto; max-width: 215px; }
.placeholder > svg { width: 40px; height: 40px; color: var(--highlight); }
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

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { tools, upcoming, pins, temporary, toggle, type Section, type Setting, type Tool } from '../services/space.ts'
import type { ChatItem } from '../services/chat.ts'

const props = defineProps<{
  page: Exclude<Section, 'chat'>
  items: ChatItem[]
  loading: boolean
  hasOlder: boolean
  failed: boolean
}>()
const emit = defineEmits<{ navigate: [page: Section]; settings: [id: Setting]; jump: [id: string]; older: [] }>()
const editing = ref(false)
const finding = ref(false)
const query = ref('')
const input = ref<HTMLInputElement>()
const scroll = ref<HTMLElement>()
const preview = ref<typeof upcoming[number]>()
const dialog = ref<HTMLDialogElement>()
const today = ref(new Date())
const offset = ref(0)
const expanded = ref(false)
watch(offset, () => { expanded.value = false })
let clock: ReturnType<typeof setInterval>
onMounted(() => { clock = setInterval(() => { today.value = new Date() }, 60000) })
onUnmounted(() => clearInterval(clock))

const calendar = computed(() => Array.from({ length: 7 }, (_, index) => {
  const date = new Date(today.value)
  date.setDate(date.getDate() + index - 6)
  return date
}))
const selected = computed(() => calendar.value[6 + offset.value]!)
const dateLabel = (d: Date) => d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })
const lines = computed(() => props.items.filter(item => !item.status && item.text.trim()).reverse())
const days = computed(() => new Set(lines.value.map(item => new Date(item.time).toDateString())))
const matches = computed(() => {
  const term = query.value.trim().toLowerCase()
  return lines.value.filter(item => finding.value ? item.text.toLowerCase().includes(term)
    : new Date(item.time).toDateString() === selected.value.toDateString())
})
const visibleTools = computed(() => tools.filter(tool =>
  tool.id === 'chat' ? (!editing.value && props.page === 'apps') || pins.value.includes('chat')
    : props.page === 'apps' || editing.value || pins.value.includes(tool.id)))

function reset() {
  finding.value = false
  editing.value = false
  query.value = ''
  if (scroll.value) scroll.value.scrollTop = 0
}
watch(() => props.page, reset)
function open(id: Tool) {
  if (editing.value) return toggle(id)
  if (id === 'chat') return emit('navigate', 'chat')
  if (id === 'find') {
    finding.value = true
    nextTick(() => input.value?.focus())
  } else emit('settings', id)
}
function find() {
  reset()
  open('find')
}
defineExpose({ reset, find })
function peek(item: typeof upcoming[number]) {
  preview.value = item
  dialog.value?.showModal()
}
</script>

<template>
  <main ref="scroll" class="space" :aria-label="finding ? '找对话' : page === 'life' ? '生活' : '应用'">
    <div class="sheet">
      <template v-if="finding">
        <div class="heading">
          <button class="back" aria-label="返回上一页" @click="reset"><Icon name="back" /></button>
          <h2>找对话</h2>
        </div>
        <label class="search"><Icon name="find" />
          <input ref="input" v-model="query" aria-label="搜索聊天记录" type="search"
            placeholder="还记得哪句话？" @keydown.esc="reset" />
        </label>
        <p class="hint">在已加载的对话中找到 {{ matches.length }} 条</p>
      </template>
      <template v-else>
        <template v-if="page === 'life'">
          <div class="postcard">
            <div class="picture" aria-hidden="true"></div>
            <div class="caption">
              <div><small>{{ dateLabel(selected) }}</small>
                <h2>{{ offset === 0 ? '今天的家' : '那天的家' }}</h2>
              </div>
              <button @click="emit('navigate', 'apps')">全部应用 <Icon name="arrow" /></button>
            </div>
            <div class="week" role="group" aria-label="最近七天">
              <button v-for="(d, i) in calendar" :key="d.toDateString()" :aria-label="dateLabel(d)"
                :class="{ dotted: days.has(d.toDateString()) }" :aria-pressed="offset === i - 6" @click="offset = i - 6">
                <small>{{ i === 6 ? '今天' : '日一二三四五六'[d.getDay()] }}</small>
                <b>{{ d.getDate() }}</b>
              </button>
            </div>
          </div>
        </template>
        <div class="heading">
          <h2>{{ page === 'life' ? '常用' : '我的应用' }}</h2>
          <button class="edit" :aria-pressed="editing" @click="editing = !editing">
            {{ editing ? '完成' : page === 'life' ? '布置' : '固定常用' }}
          </button>
        </div>
        <p v-if="editing" class="hint">点选应用，同时固定到侧边栏和生活页。</p>
        <p v-if="temporary" class="hint">浏览器未能保存布置，当前页面仍可使用。</p>
        <div v-if="visibleTools.length" class="grid">
          <button v-for="tool in visibleTools" :key="tool.id" :aria-pressed="editing ? pins.includes(tool.id) : undefined"
            @click="open(tool.id)">
            <span :class="tool.id"><Icon :name="tool.id" />
              <i v-if="editing && pins.includes(tool.id)"><Icon name="check" /></i>
            </span>
            {{ tool.title }}
          </button>
        </div>
        <button v-else class="empty" @click="editing = true">＋ 选几个常用应用</button>
        <template v-if="page === 'apps'">
          <div class="heading"><h2>还在准备</h2></div>
          <div class="grid upcoming">
            <button v-for="app in upcoming" :key="app.id" aria-haspopup="dialog" @click="peek(app)">
              <span :class="app.id"><Icon :name="app.id" /></span>{{ app.title }}
            </button>
          </div>
        </template>
        <div v-else class="heading">
          <h2>{{ offset === 0 ? '今天聊过' : '那天聊过' }}</h2>
          <button class="edit" @click="find">找一句话 <Icon name="find" /></button>
        </div>
      </template>

      <section v-if="finding || page === 'life'" class="messages" aria-label="对话片段">
        <button v-for="item in (finding || expanded ? matches : matches.slice(0, 3))" :key="item.id" @click="emit('jump', item.id)">
          <small>{{ item.role === 'user' ? '我' : '回复' }} · {{ finding ? dateLabel(new Date(item.time)) : '' }}
            {{ new Date(item.time).toTimeString().slice(0, 5) }}</small>
          <span>{{ item.text }}</span>
        </button>
        <p v-if="!matches.length" class="hint">{{ loading ? '正在翻找…' : finding ? '换个词试试看。' : '已加载的记录里还没有这天的对话。' }}</p>
        <button v-if="!finding && matches.length > 3" class="more" @click="expanded = !expanded">
          {{ expanded ? '收起' : '展开当天对话' }}
        </button>
        <button v-if="(hasOlder || failed) && (finding || expanded || matches.length <= 3)" class="more" :disabled="loading" @click="emit('older')">
          {{ failed ? '重新加载' : loading ? '加载中…' : '加载更早的对话' }}
        </button>
      </section>
    </div>
    <dialog ref="dialog" :aria-label="preview?.title" @click.self="dialog?.close()">
      <div v-if="preview" class="detail">
        <Icon :name="preview.id" /><h2>{{ preview.title }}</h2>
        <small>还在准备</small><p>{{ preview.hint }}</p>
        <button @click="dialog?.close()">回到应用</button>
      </div>
    </dialog>
  </main>
</template>

<style scoped>
.space { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: none;
  padding: 10px var(--edge) max(36px, env(safe-area-inset-bottom)); }
.sheet { max-width: var(--column); margin: auto; }
.postcard, .grid, .messages, .search, .empty, dialog {
  background: var(--field); border-radius: 22px; box-shadow: 0 6px 22px #18245112;
}
.postcard { overflow: hidden; }
.picture { aspect-ratio: 3 / 1; max-height: 208px;
  background: url('/art/illustrations.webp') 80.35% 9% / 278.67% auto;
  mask-image: linear-gradient(black 80%, transparent); }
[data-night=true] .picture { background-color: #504f84; background-blend-mode: multiply; }
.caption, .heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.caption { padding: 4px 19px 10px; }
small, .hint { color: var(--muted); font-size: 13px; }
h2 { font-size: 18px; margin: 0; }
.caption h2 { font-family: Georgia, 'Songti SC', SimSun, serif; font-size: 24px; margin-top: 2px; }
.caption button, .edit, .more, .empty { font-size: 14px; color: var(--highlight); gap: 4px; min-height: 44px; }
.caption svg, .edit svg { width: 17px; }
.week { display: grid; grid-template-columns: repeat(7, 1fr); margin: 0 12px 13px; }
.week button { position: relative; flex-direction: column; min-height: 56px; border-radius: 14px; }
.week small { color: inherit; font-size: 11px; }
.week b { font-size: 16px; }
.week .dotted::after { content: ''; width: 4px; height: 4px; background: currentColor; border-radius: 50%; position: absolute; bottom: 4px; }
.week [aria-pressed=true], .detail button { background: var(--accent); color: white; }
.heading { min-height: 48px; margin: 12px 4px 3px; }
.heading:first-child { margin-top: 0; }
.edit { color: inherit; padding: 0 2px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(72px, 1fr)); gap: 14px 0; padding: 17px 8px; }
.grid button { min-width: 0; flex-direction: column; gap: 8px; font-size: 13px; }
@media (max-width: 360px) { .grid button { font-size: 12px; } }
.grid span { width: 50px; height: 50px; border-radius: 17px; background: #dfddfc;
  color: #504397; display: grid; place-items: center; position: relative; }
.grid span > svg { width: 26px; height: 26px; }
.grid .find, .grid .album, .grid .phone { background: #d7ece7; color: #29675b; }
.grid .palette, .grid .gift, .grid .diary { background: #ffe0ce; color: #944a33; }
.grid .sliders, .grid .film { background: #d9e6ff; color: #3d5794; }
.grid i { position: absolute; top: -6px; right: -6px; border: 2px solid var(--field); border-radius: 50%;
  display: grid; place-items: center; width: 22px; height: 22px; color: white; background: var(--accent); }
.grid i svg { width: 14px; height: 14px; stroke-width: 3; }
.grid [aria-pressed=false] span { opacity: .65; }
.grid:has(> button:nth-child(4):last-child) { grid-template-columns: repeat(4, 1fr); }
.grid:has(> button:nth-child(5):last-child) { grid-template-columns: repeat(3, 1fr); }
@media (min-width: 420px) {
  .grid:has(> button:nth-child(5):last-child) { grid-template-columns: repeat(5, 1fr); }
}
.grid.upcoming { grid-template-columns: repeat(4, 1fr); row-gap: 22px; padding: 21px 8px; }
.hint { padding: 4px 7px 12px; margin: 0; }
.messages { padding: 4px 16px; }
.messages button, .empty { width: 100%; }
.messages button:not(.more) { display: block; padding: 13px 0; text-align: left; }
.messages button + button { border-top: 1px solid var(--selected); }
.messages span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
  overflow: hidden; overflow-wrap: anywhere; font-size: 15px; margin-top: 4px; }
.messages .hint { padding: 18px 4px; text-align: center; }
.back { width: 44px; height: 44px; }
.back + h2 { margin-right: auto; }
.search { display: flex; align-items: center; padding: 0 16px; gap: 10px; margin-bottom: 12px; }
.search input { background: transparent; color: inherit; border: 0; font: inherit; min-width: 0; width: 100%; height: 50px; }
dialog { padding: 0; border: 0; width: min(82vw, 330px); color: inherit; }
dialog::backdrop { background: #161e4070; }
.detail { padding: 28px; text-align: center; }
.detail > svg { width: 38px; height: 38px; color: var(--highlight); }
.detail p { line-height: 1.7; }
.detail button { border-radius: 22px; min-height: 44px; padding: 0 22px; margin: 18px auto 0; }
@media (min-width: 720px) {
  .grid.upcoming { grid-template-columns: repeat(7, 1fr); }
  .picture { background-position-y: 12%; }
}
</style>

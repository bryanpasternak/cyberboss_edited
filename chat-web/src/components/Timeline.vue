<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { ChatItem } from '../services/chat.ts'
import Icon from './Icon.vue'
import { live } from '../services/live.ts'

const props = defineProps<{
  items: ChatItem[]
  typing: boolean
  locked: boolean
  loading: boolean
  loadFailed: boolean
  hasOlder: boolean
}>()
const emit = defineEmits<{ older: []; retry: [item: ChatItem] }>()
const brand = (live && import.meta.env.CHAT_WEB_PUBLIC_TITLE) || 'CyberBoss'
const feed = ref<HTMLDivElement>()
const following = ref(true)
const unread = ref(0)

const days = computed(() => {
  const result: { day: string; lines: ChatItem[] }[] = []
  for (const item of props.items) {
    const day = new Date(item.time).toDateString()
    if (result.at(-1)?.day !== day) result.push({ day, lines: [] })
    result.at(-1)!.lines.push(item)
  }
  return result
})

function formatTime(time: number) {
  const date = new Date(time)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  let label = date.toLocaleDateString('zh-CN', {
    month: 'long', day: 'numeric', year: date.getFullYear() !== today.getFullYear() ? 'numeric' : undefined,
  })
  if (date.toDateString() === today.toDateString()) label = '今天'
  if (date.toDateString() === yesterday.toDateString()) label = '昨天'
  return label + ' ' + date.toTimeString().slice(0, 5)
}

// A scroll event from bottom() can arrive after a keyboard resize, before
// ResizeObserver can pin again. Only moving up should detach the reader.
let lastTop = 0
function bottom() {
  following.value = true
  unread.value = 0
  if (feed.value) {
    feed.value.scrollTop = feed.value.scrollHeight
    lastTop = feed.value.scrollTop
  }
}

function onScroll() {
  const el = feed.value!
  const nearEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  if (nearEnd || el.scrollTop < lastTop) following.value = nearEnd
  lastTop = el.scrollTop
  if (following.value) unread.value = 0
  if (el.scrollTop < 64 && !props.loading && props.hasOlder && !props.loadFailed) emit('older')
}

// Pin an existing message instead of the scroll height. The reply at the other
// end of the conversation can grow while an older page is arriving.
watch(() => props.items[0]?.id, async (_, previous) => {
  const el = feed.value
  const anchor = el?.querySelector('article')
  if (!previous || !anchor) return
  const top = anchor.getBoundingClientRect().top
  await nextTick()
  if (anchor.isConnected) el!.scrollTop += anchor.getBoundingClientRect().top - top
})
watch(() => props.items.at(-1)?.id, (id, previous) => {
  if (id && previous && !following.value && props.items.at(-1)?.role === 'assistant') unread.value++
})
let resize: ResizeObserver
onMounted(() => {
  bottom()
  resize = new ResizeObserver(() => { if (following.value) bottom() })
  resize.observe(feed.value!)
  resize.observe(feed.value!.firstElementChild!)
})
onUnmounted(() => {
  resize.disconnect()
  clearTimeout(pressTimer)
  clearTimeout(toastTimer)
})

const copyDialog = ref<HTMLDialogElement>()
const selected = ref<ChatItem>()
const toast = ref('')
let pressTimer: ReturnType<typeof setTimeout>
let toastTimer: ReturnType<typeof setTimeout>

function openMenu(item: ChatItem) {
  clearTimeout(pressTimer)
  selected.value = item
  copyDialog.value!.showModal()
}
function startPress(event: PointerEvent, item: ChatItem) {
  if (event.pointerType === 'mouse') return
  pressTimer = setTimeout(() => openMenu(item), 500)
}
function cancelPress() {
  clearTimeout(pressTimer)
}
async function copy() {
  try {
    await navigator.clipboard.writeText(selected.value!.text)
    toast.value = '已复制'
  } catch {
    toast.value = '未能复制，请检查剪贴板权限'
  }
  copyDialog.value!.close()
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2000)
}
function reveal(id: string) {
  const index = props.items.findIndex(item => item.id === id)
  const bubble = feed.value?.querySelectorAll<HTMLElement>('article .bubble[tabindex]')[index]
  if (!bubble) return
  following.value = false
  bubble.scrollIntoView({ block: 'center' })
  bubble.focus({ preventScroll: true })
}
defineExpose({ bottom, reveal })
</script>

<template>
  <main class="timeline">
    <div ref="feed" class="feed" role="region" aria-label="聊天记录" tabindex="0" @scroll="onScroll">
      <div class="history">
        <div class="earlier">
          <button v-if="loadFailed" @click="emit('older')">加载失败，点击重试</button>
          <button v-else-if="hasOlder" :disabled="loading" @click="emit('older')">
            {{ loading ? '正在加载…' : '更早的消息' }}
          </button>
          <span v-else-if="items.length">已经到最早的消息了</span>
        </div>
        <div v-if="live && !items.length && !loading && !loadFailed" class="welcome">
          <div class="avatar"></div>
          <strong>{{ brand }}</strong>
          <span>GPT-5.6 Sol · 发消息开始聊天</span>
          <small>按 API 用量计费 · 记录保存在家里的电脑上</small>
        </div>
        <section v-for="day in days" :key="day.day">
          <template v-for="(item, i) in day.lines" :key="item.id">
            <time v-if="i === 0 || item.time - day.lines[i - 1]!.time > 900000"
              :datetime="new Date(item.time).toISOString()">{{ formatTime(item.time) }}</time>
            <article :class="item.role" :aria-label="item.role === 'user' ? '我' : 'CyberBoss'">
              <span v-if="item.role === 'assistant'" class="avatar" aria-hidden="true"></span>
              <div class="content">
                <div class="bubble" tabindex="0" :class="{ streaming: item.status === 'streaming' }"
                  :title="formatTime(item.time)" aria-haspopup="dialog"
                  @contextmenu.prevent="openMenu(item)" @keydown.enter="openMenu(item)"
                  @pointerdown="startPress($event, item)" @pointerup="cancelPress"
                  @pointercancel="cancelPress" @pointerleave="cancelPress"
                >{{ item.text }}</div>
                <button v-if="item.status === 'failed'" class="warning" :disabled="locked" @click="emit('retry', item)">
                  {{ locked ? '切换完成后可重试' : (item.detail || '未发送') + ' · 点击重试' }}
                </button>
                <span v-else-if="item.status === 'unknown'" class="warning">送达状态未知，请先确认</span>
                <span v-else-if="item.status === 'interrupted'" class="warning">{{ item.detail || '回复中断，刷新查看结果' }}</span>
                <span v-else-if="item.status === 'queued' || item.status === 'sending'" class="pending">
                  {{ item.status === 'queued' ? '排队中' : '发送中' }}
                </span>
              </div>
            </article>
          </template>
          <article v-if="typing && day === days.at(-1)" class="assistant" aria-label="正在回复" role="status">
            <span class="avatar" aria-hidden="true"></span>
            <div class="bubble typing"><i></i><i></i><i></i></div>
          </article>
        </section>
      </div>
    </div>
    <button v-if="!following" class="latest" aria-label="回到最新消息" @click="bottom">
      <Icon name="down" />{{ unread ? unread + ' 条新消息' : '' }}
    </button>
    <dialog ref="copyDialog" aria-label="消息操作" @click.self="copyDialog?.close()">
      <div>
        <small v-if="selected">{{ formatTime(selected.time) }}</small>
        <button @click="copy"><Icon name="copy" />复制消息</button>
        <button @click="copyDialog?.close()">取消</button>
      </div>
    </dialog>
    <div class="toast" role="status" v-show="toast">{{ toast }}</div>
  </main>
</template>

<style scoped>
.bubble:focus { outline: 2px solid var(--highlight); outline-offset: 3px; }
.timeline { flex: 1; position: relative; min-height: 0; }
.feed {
  container-type: size;
  height: 100%;
  overflow: auto;
  overscroll-behavior: contain;
  overflow-anchor: none;
  scrollbar-width: none;
  padding-inline: var(--edge);
  mask-image: linear-gradient(transparent, black 12px, black calc(100% - 9px), transparent);
}
.feed::-webkit-scrollbar { display: none; }
.history {
  width: min(var(--column), 100%);
  margin: auto;
  min-height: 100%;
}
section {
  display: flex;
  flex-direction: column;
  gap: clamp(13px, 1.95dvh, 20px);
  padding-block: clamp(12px, 2dvh, 28px) 20px;
}
section:last-child { min-height: 100cqh; }
.earlier, time {
  color: var(--muted);
  justify-content: center;
  align-items: center;
  display: flex;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  text-shadow: 0 1px 5px var(--glow);
}
.earlier { min-height: 56px; }
.welcome { margin: 12dvh auto 0; text-align:center; display:grid; justify-items:center; gap:7px; font-size:15px; color:var(--muted); }
.welcome strong { color:var(--text); font-size:22px; }
.welcome .avatar { width:72px; height:72px; box-shadow:0 0 0 4px var(--glow); margin-bottom:8px; }
.welcome small { font-size:12px; }
.earlier button { min-height: 44px; }
time { gap: 12px; margin: 0 0 7px; }
time::before, time::after { content: ''; height: 1px; width: 34px; background: currentColor; opacity: .38; }
article {
  display: flex;
  gap: 10px;
  align-items: start;
}
.avatar {
  width: var(--avatar);
  height: var(--avatar);
  border-radius: 50%;
  background: #ffc696 url('/art/illustrations.webp') 3.27% 29.37% / 2022.58% auto;
  box-shadow: 0 1px 3px #2826430a;
}
.user { justify-content: end; }
.content {
  max-width: min(78%, 510px);
  display: flex;
  align-items: start;
  flex-direction: column;
}
.user .content { align-items: end; }
.bubble {
  max-width: 100%;
  padding: 10px 15px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 17px;
  line-height: 1.5;
  background: var(--bubble);
  color: var(--text);
  box-shadow: 0 2px 9px #1a245009;
  border-radius: 18px 18px 18px 6px;
  -webkit-touch-callout: none;
}
.user .bubble {
  background: var(--mine);
  border-radius: 18px 18px 6px 18px;
  color: white;
}
@media (pointer: coarse) {
  .bubble { -webkit-user-select: none; user-select: none; }
}
.streaming::after {
  content: '';
  display: inline-block;
  width: 2px;
  height: 1em;
  vertical-align: -.1em;
  background: var(--highlight);
  animation: blink .75s infinite alternate;
}
.warning, .pending {
  color: var(--muted);
  background: var(--paper);
  margin: 4px 0 0;
  padding: 3px 9px;
  border-radius: 12px;
  font-size: 12px;
}
.warning { color: var(--error); padding: 7px 12px; font-size: 14px; }
.typing {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 44px;
}
.typing i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--muted);
  animation: blink .7s infinite alternate;
}
.typing i:nth-child(2) { animation-delay: .2s; }
.typing i:nth-child(3) { animation-delay: .4s; }
@keyframes blink { to { opacity: .25; } }
@media (max-height: 615px) {
  section { gap: 10px; padding-block: 10px 12px; }
  .bubble { font-size: 16px; padding-block: 8px; }
}
.latest, .toast {
  position: absolute;
  bottom: 8px;
  right: max(var(--edge), (100% - var(--column)) / 2);
  padding: 12px;
  min-width: 44px;
  min-height: 44px;
  gap: 6px;
  border-radius: 24px;
  background: var(--field);
  color: var(--highlight);
  box-shadow: 0 3px 18px #111b4838;
  font-size: 14px;
}
.latest svg { width: 20px; height: 20px; }
.toast { right: 50%; transform: translateX(50%); }
dialog {
  margin: auto;
  padding: 0;
  border: 0;
  color: var(--text);
  background: var(--paper);
  border-radius: 20px;
  width: min(76vw, 260px);
}
dialog::backdrop { background: #10163955; }
dialog div { display: grid; padding: 12px; text-align: center; }
dialog small { padding: 7px; color: var(--muted); }
dialog button { padding: 12px; gap: 8px; }
dialog svg { width: 19px; }
dialog button:last-child { color: var(--muted); }
</style>

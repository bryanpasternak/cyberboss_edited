<script setup lang="ts">
import { ref } from 'vue'
import Icon from './Icon.vue'

const props = defineProps<{ locked: boolean }>()
const emit = defineEmits<{ send: [value: string] }>()
const input = ref<HTMLTextAreaElement>()
const draft = ref('')

function resize() {
  const el = input.value!
  el.style.height = 'auto'
  el.style.height = el.scrollHeight + 'px'
}

function send() {
  if (props.locked || !draft.value.trim()) return
  emit('send', draft.value)
  draft.value = ''
  input.value!.style.height = 'auto'
  input.value!.focus({ preventScroll: true })
}

function onKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.shiftKey) return
  if (matchMedia('(pointer: coarse)').matches && !event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  send()
}
</script>

<template>
  <footer>
    <div v-if="locked" class="switching" role="status">正在模拟后台切换，稍后可发送</div>
    <form class="composer" @submit.prevent="send">
      <textarea ref="input" v-model="draft" aria-label="消息" rows="1" placeholder="说点什么…"
        @input="resize" @keydown.enter="onKey" />
      <button type="submit" aria-label="发送" :disabled="locked || !draft.trim()" @pointerdown.prevent>
        <Icon name="send" />
      </button>
    </form>
  </footer>
</template>

<style scoped>
footer {
  position: relative;
  padding: 8px var(--edge) calc(max(18px, env(safe-area-inset-bottom)) + 6px);
}
.composer {
  margin: auto;
  width: min(100%, var(--column));
  display: flex;
  align-items: end;
  gap: 10px;
  padding: 7px 8px 7px 21px;
  background: var(--field);
  border-radius: 29px;
  box-shadow: 0 5px 32px #1c21432b, inset 0 0 0 1px #ffffff40;
  backdrop-filter: blur(20px);
}
textarea {
  color: inherit;
  min-width: 0;
  flex: 1;
  resize: none;
  background: none;
  border: none;
  padding: 9px 0;
  font: inherit;
  font-size: 17px;
  line-height: 24px;
  max-height: min(138px, 30dvh);
  outline: none;
}
textarea::placeholder { color: var(--placeholder); opacity: 1; }
.composer:focus-within { box-shadow: 0 4px 22px #171e4940, 0 0 0 2px #c5ccff99; }
button {
  background: var(--accent);
  color: white;
  width: 42px;
  height: 42px;
  border-radius: 50%;
}
button:disabled { opacity: .84; cursor: default; }
button svg { stroke-width: 2; }
.switching {
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  border-radius: 20px;
  background: var(--field);
  padding: 8px 14px;
  font-size: 14px;
  white-space: nowrap;
}
@media (max-height: 550px) {
  footer { padding-block: 4px max(6px, env(safe-area-inset-bottom)); }
}
</style>

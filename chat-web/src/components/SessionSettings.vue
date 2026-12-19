<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { effortOptions, sessionSettings, type SessionProfile, type SessionState } from '../services/live.ts'

const state = ref<SessionState>()
const shortcuts = [0, 6, 12, 25]
const draft = ref<Omit<SessionProfile, 'pairs'> & { pairs: string }>()
const pairs = computed(() => {
  const value = draft.value?.pairs ?? ''
  return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null
})
const profile = computed(() => draft.value && pairs.value !== null
  ? { ...draft.value, pairs: pairs.value } : undefined)
const busy = ref(false)
const unsupported = ref(false)
const error = ref('')
const saved = ref(false)
const changed = computed(() => JSON.stringify(state.value?.profile) !== JSON.stringify(profile.value))
const memoryBlocked = computed(() => !state.value?.available && (draft.value?.shared || draft.value?.archive))

async function sync(save = false) {
  if (busy.value || (save && (!profile.value || !changed.value || memoryBlocked.value))) return
  busy.value = true
  error.value = ''
  saved.value = false
  try {
    const result = await sessionSettings(save ? profile.value : undefined)
    unsupported.value = result === null
    if (!result) return
    state.value = result
    draft.value = { ...result.profile, pairs: String(result.profile.pairs) }
    saved.value = save
  } catch (e) {
    error.value = e instanceof Error && e.name === 'Error' ? e.message
      : save ? '未能确认保存结果，请重新读取设置。' : '读取失败，请检查连接后重试。'
  } finally {
    busy.value = false
  }
}
onMounted(() => sync())
</script>

<template>
  <section class="session" :aria-busy="busy">
    <p v-if="unsupported">这台电脑的版本暂不支持会话设置。可以返回继续聊天。</p>
    <template v-else>
      <form v-if="state && draft" @submit.prevent="sync(true)" @input="saved = false">
        <fieldset :disabled="busy">
          <legend>最近对话</legend>
          <label class="rounds">
            最多带入
            <input v-model="draft.pairs" type="text" inputmode="numeric" aria-label="历史轮数"
              aria-describedby="pairs-help" :aria-invalid="pairs === null" @focus="($event.target as HTMLInputElement).select()" />
            轮
          </label>
          <div class="choices" role="group" aria-label="快捷轮数">
            <button v-for="n in shortcuts" :key="n" type="button"
              :aria-pressed="pairs === n" @click="draft.pairs = String(n); saved = false">
              {{ n ? n + ' 轮' : '不带' }}
            </button>
          </div>
          <p id="pairs-help" :class="{ error: pairs === null }">
            {{ pairs === null ? '请填 0 或正整数，数字不能过大。' : '可直接填轮数。0 表示不带历史，记录仍保留。对话较长时，实际带入轮数可能更少。' }}
          </p>
          <h3>思考强度</h3>
          <div class="choices" role="group" aria-label="思考强度">
            <button v-for="(label, key) in effortOptions" :key="key" type="button"
              :aria-pressed="draft.effort === key" @click="draft.effort = key; saved = false">
              {{ label }}
            </button>
          </div>

          <h3>背景与记忆</h3>
          <label>附带旧版背景（100 条）<input type="checkbox" v-model="draft.legacy" /></label>
          <label>读取 SM 长期记忆<input type="checkbox" v-model="draft.shared"
            :disabled="!state.available && !draft.shared" /></label>
          <label>归档新对话到 SM<input type="checkbox" v-model="draft.archive"
            :disabled="!state.available && !draft.archive" /></label>
          <p>关闭后仍保留网页历史，已排队的归档会继续。重新开启时不补传关闭期间的对话。</p>
          <div class="summary">
            <strong v-if="!state.available">共享记忆未启用</strong>
            <strong v-else>{{ state.syncing ? '同步中…' : '记忆概况' }}</strong>
            <div>已归档 {{ state.archived }} 轮 · 待归档 {{ state.pending }} 轮</div>
            <div>本次选中 {{ state.selected }} / {{ state.total }} 条摘要</div>
            <div v-if="state.latest !== null">上次归档 {{ new Date(state.latest).toLocaleString('zh-CN') }}</div>
            <div v-if="state.warning" class="error">记忆同步异常，请稍后刷新查看。</div>
          </div>

          <label>附带临时交接便签<input type="checkbox" v-model="draft.carry" /></label>
          <template v-if="draft.carry">
            <textarea v-model="draft.note" aria-label="交接便签" rows="4" maxlength="600"
              placeholder="下次聊天，想接着说什么？" />
            <p class="count">{{ draft.note.length }} / 600</p>
          </template>
          <p>便签只存在网页设置里，不写入 SM。开启后发给模型，关闭仍保留，清空并保存可删除。</p>
        </fieldset>
        <div class="footer">
          <p v-if="memoryBlocked" class="error">请先关闭 SM 读取和归档。</p>
          <p v-else role="status">{{ saved ? '已保存，从下一轮生效。' : '保存后从下一轮生效。' }}</p>
          <button class="save" :disabled="busy || !changed || pairs === null || memoryBlocked" type="submit">
            {{ busy ? '请稍候…' : '保存设置' }}
          </button>
        </div>
      </form>
      <p v-else-if="busy" role="status">正在读取设置…</p>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <button v-if="!busy" class="refresh" @click="sync()">
        {{ changed ? '放弃修改并重新读取' : '刷新设置与状态' }}
      </button>
    </template>
  </section>
</template>

<style scoped>
.session { font-size: 15px; }
fieldset { margin: 0; padding: 0; min-width: 0; border: 0; }
legend, h3 { font-size: 16px; font-weight: 600; padding: 0; margin: 0 0 8px; }
h3 { margin-top: 22px; }
.choices { display: flex; background: var(--selected); border-radius: 14px; padding: 3px; }
.choices button { flex: 1; min-height: 42px; border-radius: 11px; font-size: 14px; }
.choices [aria-pressed=true], .save { background: var(--accent); color: white; font-weight: 600; }
label { display: flex; gap: 6px; align-items: center; justify-content: space-between; min-height: 46px; cursor: pointer; }
.rounds { gap: 10px; margin-bottom: 9px; }
.rounds input { min-width: 0; width: 0; flex: 1; height: 44px; border: 1px solid var(--selected);
  background: var(--field); color: var(--highlight); font: inherit; font-size: 18px;
  font-weight: 600; text-align: center; border-radius: 12px; }
.rounds input[aria-invalid=true] { border-color: var(--error); }
input[type=checkbox] { width: 21px; height: 21px; margin: 0; flex: none; accent-color: var(--accent); }
p, .summary { font-size: 13px; line-height: 1.65; color: var(--muted); margin: 4px 0 12px; }
.summary { background: var(--selected); border-radius: 14px; padding: 12px; font-variant-numeric: tabular-nums; }
.summary strong { color: var(--highlight); display: block; margin-bottom: 4px; }
textarea { display: block; width: 100%; background: var(--field); color: inherit; font: inherit;
  font-size: 16px; padding: 10px; border: 1px solid var(--selected); border-radius: 12px; resize: vertical; }
.count { text-align: right; }
.footer { border-top: 1px solid var(--selected); padding-top: 10px; text-align: center; }
.error { color: var(--error); }
.save, .refresh { width: 100%; min-height: 44px; border-radius: 24px; }
.refresh { color: var(--highlight); font-size: 14px; }
button:disabled { opacity: .55; cursor: default; }
</style>

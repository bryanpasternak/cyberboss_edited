import type { ChatSource, HistoryPage, Message, ReplyEvent } from './chat.ts'

export const live = import.meta.env.MODE === 'paired'
const headers = { 'X-Cyberboss-Web': '1' }
function checkLogin(response: Response) {
  if (response.status === 401) {
    location.replace('/')
    throw new Error('请重新配对')
  }
}
async function read<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers, cache: 'no-store', signal: AbortSignal.timeout(18000) })
  checkLogin(response)
  if (!response.ok) throw new Error('暂时无法连接电脑')
  return await response.json() as T
}
export const usageToday = () => read<{ model: string; usage: string }>('/api/usage')
type Wire = ReplyEvent | { type: 'keepalive' | 'missing' }

async function* resume(message: Message): AsyncGenerator<ReplyEvent> {
  const deadline = Date.now() + 165000
  while (Date.now() < deadline) {
    try {
      const event = await read<Wire>('/api/turn/' + encodeURIComponent(message.id))
      if (event.type === 'complete' || event.type === 'error') { yield event; return }
      if (event.type === 'missing') return
    } catch { if (!navigator.onLine) return }
    await new Promise(resolve => setTimeout(resolve, 1700))
  }
}

async function* send(message: Message): AsyncGenerator<ReplyEvent> {
  if (new TextEncoder().encode(JSON.stringify(message.text)).length > 12288) {
    yield { type: 'error', detail: '消息太长，未发送。请复制后分段发送。' }
    return
  }
  try {
    const response = await fetch('/api/chat', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: message.id, text: message.text }),
      signal: AbortSignal.timeout(170000), cache: 'no-store'
    })
    checkLogin(response)
    if (response.status === 413 || response.status === 400) {
      yield { type: 'error', detail: '消息格式或长度不符，未发送。' }
      return
    }
    if (!response.ok || !response.body) throw new Error('delivery uncertain')
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let rest = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        rest += value
        const lines = rest.split('\n')
        rest = lines.pop()!
        for (const line of lines) {
          if (!line) continue
          const event = JSON.parse(line) as Wire
          if (event.type === 'keepalive' || event.type === 'missing') continue
          yield event as ReplyEvent
          if (event.type === 'complete' || event.type === 'error' || event.type === 'rejected') return
        }
      }
    } finally { await reader.cancel().catch(() => {}) }
  } catch { /* Only reconcile the original ID. Never POST a second time. */ }
  yield* resume(message)
}
export const webChat: ChatSource = {
  history: before => read<HistoryPage>('/api/history' + (before ? '?before=' + encodeURIComponent(before) : '')),
  send, resume
}

export const effortOptions = { low: '低', medium: '中', high: '高', xhigh: '极高' } as const
export interface SessionProfile {
  pairs: number
  effort: keyof typeof effortOptions
  legacy: boolean
  shared: boolean
  archive: boolean
  carry: boolean
  note: string
}
export interface SessionState {
  profile: SessionProfile
  pending: number
  archived: number
  latest: number | null
  available: boolean
  syncing: boolean
  warning: boolean
  selected: number
  total: number
}

export async function sessionSettings(profile?: SessionProfile): Promise<SessionState | null> {
  const response = await fetch('/api/session', {
    method: profile ? 'POST' : 'GET',
    headers: profile ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: profile ? JSON.stringify(profile) : undefined,
    cache: 'no-store', signal: AbortSignal.timeout(18000),
  })
  checkLogin(response)
  if (response.status === 404) return null
  if (response.status === 400) throw new Error('设置格式不正确，请检查输入或确认电脑已支持自定义轮数。')
  if (response.status === 409) throw new Error('电脑尚未启用共享记忆，请关闭读取和归档后再保存。')
  if (!response.ok) throw new Error('暂时无法连接电脑，请稍后再试。')
  const state: SessionState = await response.json()
  const p = state?.profile
  if (!p || !Number.isSafeInteger(p.pairs) || p.pairs < 0 || !Object.hasOwn(effortOptions, p.effort)
    || typeof p.note !== 'string' || p.note.length > 600
    || ![p.legacy, p.shared, p.archive, p.carry, state.available, state.syncing, state.warning]
      .every(value => typeof value === 'boolean')
    || ![state.pending, state.archived, state.selected, state.total].every(Number.isSafeInteger)
    || (state.latest !== null && !Number.isSafeInteger(state.latest))) {
    throw new Error('电脑返回的设置格式不兼容，请检查版本。')
  }
  // Only these editable fields may round-trip to the server.
  const { pairs, effort, legacy, shared, archive, carry, note } = p
  return { ...state, profile: { pairs, effort, legacy, shared, archive, carry, note } }
}

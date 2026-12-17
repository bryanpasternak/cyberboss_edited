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

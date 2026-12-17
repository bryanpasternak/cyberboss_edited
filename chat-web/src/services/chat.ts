import { ref } from 'vue'

export interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  time: number // Unix milliseconds
}

export interface HistoryPage {
  items: ChatItem[] // oldest first
  before: string | null
}

export type ReplyEvent =
  | { type: 'rejected'; detail?: string } // confirmed not received, safe to retry
  | { type: 'error'; detail: string }
  | { type: 'accepted' }
  | { type: 'delta'; text: string }
  | { type: 'complete'; message: Message }

export interface ChatSource {
  history(before?: string): Promise<HistoryPage>
  send(message: Message): AsyncIterable<ReplyEvent>
  resume?(message: Message): AsyncIterable<ReplyEvent>
}

export interface ChatItem extends Message {
  status?: 'queued' | 'sending' | 'failed' | 'unknown' | 'interrupted' | 'streaming' | 'pending'
  detail?: string
}

export function useChat(source: ChatSource) {
  const items = ref<ChatItem[]>([])
  const loading = ref(false)
  const loadFailed = ref(false)
  const before = ref<string | null>()
  const typing = ref(false)
  const busy = ref(false)

  async function loadOlder() {
    if (loading.value || before.value === null) return
    loading.value = true
    loadFailed.value = false
    try {
      const page = await source.history(before.value)
      const ids = new Set(items.value.map(i => i.id))
      items.value.unshift(...page.items.filter(i => !ids.has(i.id)))
      before.value = page.before
      if (items.value.some(i => i.status === 'pending')) void drain()
    } catch {
      loadFailed.value = true
    } finally {
      loading.value = false
    }
  }

  async function deliver(item: ChatItem) {
    const recovering = item.status === 'pending' && source.resume
    item.status = recovering ? undefined : 'sending'
    item.detail = undefined
    if (recovering) typing.value = true
    let partial: ChatItem | undefined
    try {
      const { id, text, role, time } = item
      for await (const event of (recovering ? recovering(item) : source.send({ id, text, role, time }))) {
        if (event.type === 'error') {
          const target = partial ?? item
          target.status = 'interrupted'
          target.detail = event.detail
          return
        }
        if (event.type === 'rejected') {
          item.status = 'failed'
          item.detail = event.detail
          return
        }
        item.status = undefined
        if (event.type === 'accepted') typing.value = true
        if (event.type === 'delta') {
          typing.value = false
          if (!partial) {
            items.value.push({ id: 'reply-' + id, role: 'assistant', text: '', time: Date.now(), status: 'streaming' })
            partial = items.value.at(-1)!
          }
          partial.text += event.text
        }
        if (event.type === 'complete') {
          if (partial) Object.assign(partial, event.message, { status: undefined })
          else items.value.push(event.message)
          return
        }
      }
    } catch {
      // Without a negative acknowledgement the server may have acted already.
    } finally {
      typing.value = false
    }
    if (partial) partial.status = 'interrupted'
    else item.status = item.status === 'sending' ? 'unknown' : 'interrupted'
  }

  async function drain() {
    if (busy.value) return
    busy.value = true
    try {
      let next: ChatItem | undefined
      while ((next = items.value.find(item => item.status === 'pending' || item.status === 'queued'))) {
        await deliver(next)
      }
    } finally {
      busy.value = false
    }
  }

  function send(value: string) {
    const text = value.trim()
    if (!text) return
    items.value.push({ id: crypto.randomUUID(), role: 'user', time: Date.now(), text, status: 'queued' })
    return drain()
  }

  function retry(item: ChatItem) {
    if (item.status !== 'failed') return
    item.status = 'queued'
    return drain()
  }

  return { items, typing, busy, loading, loadFailed, before, loadOlder, send, retry }
}

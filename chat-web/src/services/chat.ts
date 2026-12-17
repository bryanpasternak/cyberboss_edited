import { ref } from 'vue'

export interface Message {
  id: string
  role: 'user' | 'assistant'
  text: string
  time: number // Unix milliseconds
}

export interface HistoryPage {
  items: Message[] // oldest first
  before: string | null
}

export type ReplyEvent =
  | { type: 'rejected' } // confirmed not received, safe to retry
  | { type: 'accepted' }
  | { type: 'delta'; text: string }
  | { type: 'complete'; message: Message }

export interface ChatSource {
  history(before?: string): Promise<HistoryPage>
  send(message: Message): AsyncIterable<ReplyEvent>
}

export interface ChatItem extends Message {
  status?: 'queued' | 'sending' | 'failed' | 'unknown' | 'interrupted' | 'streaming'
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
      items.value.unshift(...page.items)
      before.value = page.before
    } catch {
      loadFailed.value = true
    } finally {
      loading.value = false
    }
  }

  async function deliver(item: ChatItem) {
    item.status = 'sending'
    let partial: ChatItem | undefined
    try {
      const { id, text, role, time } = item
      for await (const event of source.send({ id, text, role, time })) {
        if (event.type === 'rejected') {
          item.status = 'failed'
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
      while ((next = items.value.find(item => item.status === 'queued'))) {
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

import test from 'node:test'
import assert from 'node:assert/strict'
import { mockChat } from '../src/mocks/chat.ts'
import { useChat } from '../src/services/chat.ts'
import type { ChatSource } from '../src/services/chat.ts'

const noDelay = async () => {}
const demo = () => mockChat({ stream: true, failNext: false }, noDelay)

test('history prepends older pages without overlap, even with two scroll events', async () => {
  const chat = useChat(demo())
  await Promise.all([chat.loadOlder(), chat.loadOlder()])
  assert.equal(chat.items.value.length, 12)
  while (chat.before.value) await chat.loadOlder()
  const messages = chat.items.value
  assert.equal(messages.length, 40)
  assert.equal(new Set(messages.map(m => m.id)).size, messages.length)
  assert.ok(messages.every((m, i) => !i || m.time >= messages[i - 1]!.time))
  assert.equal(messages.at(-6)?.text, '我下班啦')
})

test('whitespace ignored, queued inputs delivered once, full and streamed replies agree', async () => {
  const chat = useChat(demo())
  chat.send('   ')
  const first = chat.send('  你好  ')
  chat.send('晚安')
  assert.deepEqual(chat.items.value.map(m => m.status), ['sending', 'queued'])
  await first
  assert.deepEqual(chat.items.value.map(m => m.role), ['user', 'user', 'assistant', 'assistant'])
  assert.match(chat.items.value[3]!.text, /晚安/)
  assert.equal(chat.busy.value, false)
  const full = useChat(mockChat({ stream: false, failNext: false }, noDelay))
  await full.send('你好')
  assert.equal(full.items.value.at(-1)!.text, chat.items.value[2]!.text)
})

test('only confirmed rejections can retry, on the same bubble and only once', async () => {
  const chat = useChat(mockChat({ stream: true, failNext: true }, noDelay))
  await chat.send('你好')
  const item = chat.items.value[0]!
  assert.equal(item.status, 'failed')
  const retry = chat.retry(item)
  chat.retry(item)
  await retry
  assert.equal(chat.items.value.length, 2)
  assert.equal(chat.items.value[0], item)
  assert.equal(item.status, undefined)
})

test('disconnection before acknowledgement and during a reply does not trigger resend', async () => {
  let count = 0
  const source: ChatSource = {
    ...demo(),
    async *send() {
      count++
      if (count === 1) throw Error('offline')
      yield { type: 'accepted' }
      yield { type: 'delta', text: '半句话' }
      throw Error('offline')
    },
  }
  const chat = useChat(source)
  await chat.send('第一句')
  chat.retry(chat.items.value[0]!)
  await chat.send('第二句')
  assert.equal(count, 2)
  assert.deepEqual(chat.items.value.map(m => m.status), ['unknown', undefined, 'interrupted'])
  assert.equal(chat.items.value[2]!.text, '半句话')
  assert.equal(chat.typing.value, false)
})

import type { ChatSource, Message, ReplyEvent } from '../services/chat.ts'
import { makeHistory } from './history.ts'

export interface DemoOptions {
  stream: boolean
  failNext: boolean
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

const replies: [RegExp, string][] = [
  [/晚安|睡觉|困了/, '晚安。窗台上的小猫也团成一团了，今晚一起做个好梦。'],
  [/早安|早上好/, '早呀。今天的第一件小事，是不是先喝口水？'],
  [/你好|在吗|哈喽|^hi|hello/i, '在呀。刚才还在看窗外，听到你来了。'],
  [/好累|难过|不开心|烦|委屈/, '过来歇一会儿吧。想和我说说今天怎么了吗？'],
  [/开心|好消息|太棒/, '快讲快讲，让我也跟着高兴一下。'],
  [/雨|伞/, '那就慢慢走，听一下雨落在伞上的声音。'],
  [/月亮|星星|夜空/, '今晚的月亮像一只小船，正好能装下我们两个人。'],
  [/河边|散步|回家|下班/, '那就沿着河边慢慢走吧。等第一盏路灯亮了，告诉我它是什么颜色。'],
  [/猫|尾巴|是的|对呀|没错/, '我就知道！再等一会儿，风一吹，它说不定就要伸懒腰了。'],
  [/想你|喜欢你|爱你/, '我也想你。给你留了靠窗的位置，过来坐一会儿吧。'],
  [/吃|饿/, '我投热汤面一票。再加一颗溏心蛋，好不好？'],
  [/长消息|讲个故事/, '小猫每天傍晚都会爬到屋顶，等对面的第一扇窗亮起来。\n\n有一天，整条街都停电了。它等呀等，等到月亮出来，才看见窗边有人举着一支蜡烛，正冲它轻轻挥手。\n\n从那以后，小猫总会提前十分钟出门。'],
]

export function mockChat(options: DemoOptions, delay = wait): ChatSource {
  const history = makeHistory(new Date())
  const fallback = ['嗯，我在听。后来呢？', '听起来还有下半段，接着讲给我听吧。', '如果把今天画下来，你会选什么颜色？']
  let turn = 0
  return {
    async history(before) {
      const end = before ? history.findIndex(m => m.id === before) : history.length
      const start = Math.max(0, end - 12)
      return { items: history.slice(start, end), before: start ? history[start]!.id : null }
    },

    async *send(input: Message): AsyncGenerator<ReplyEvent> {
      const { failNext, stream } = options
      options.failNext = false
      await delay(240)
      if (failNext) {
        yield { type: 'rejected' }
        return
      }
      yield { type: 'accepted' }
      const text = replies.find(([rule]) => rule.test(input.text))?.[1] ?? fallback[turn++ % fallback.length]!
      await delay(520)
      if (stream) {
        for (const chunk of text.match(/.{1,2}/gsu)!) {
          yield { type: 'delta', text: chunk }
          await delay(76)
        }
      }
      yield { type: 'complete', message: { id: 'reply-' + input.id, role: 'assistant', time: Date.now(), text } }
    },
  }
}

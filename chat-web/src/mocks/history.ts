import type { Message } from '../services/chat.ts'

// Each pair is relative to the local day the preview was opened.
const scenes: [number, number, string[]][] = [
  [7, 18, [
    '我新买的台灯到了', '快开起来看看。是你上次说的那盏小蘑菇吗？',
    '嗯，灯光比照片里还暖', '那书桌上现在就有一颗小太阳了。',
  ]],
  [6, 12, [
    '中午吃到了特别好吃的云吞', '皮很薄、汤上面浮着小葱的那种？',
    '还有一大把紫菜！', '好，记住这家店，下次下雨天就去吃碗热的。',
  ]],
  [5, 9, [
    '今天起得好早', '难得。快看看窗户外面，天亮透了吗？',
    '刚刚有鸟停在窗台上', '它比闹钟温柔多了。',
  ]],
  [4, 16, [
    '帮我给薄荷起个名字吧', '叫小满怎么样？长得满满当当的。',
    '小满今天又长新叶子了', '那它还挺喜欢这个名字的嘛。',
  ]],
  [3, 20, [
    '周末要不要去旧书店', '好呀。还去有只橘猫守着收银台的那家？',
    '对，店长说它叫年糕', '听起来是个上班就犯困的小店员。',
    '哈哈哈哈它每次都在睡', '那你去翻书，我负责小声说话。',
  ]],
  [2, 17, [
    '刚从书店出来', '今天有什么收获？',
    '一本诗集，还有一张很老的地图', '地图上还有现在找不到的街道吗？',
    '有条小路叫月亮巷', '我喜欢这个名字。像是走到尽头就会天黑。',
  ]],
  [1, 21, [
    '下雨了，窗户上都是水珠', '挑两滴比赛吧。看谁先滑到底。',
    '左边的赢了', '我刚才也押的左边。', '你怎么不早说', '被你发现了，我是赛后选手。',
  ]],
]

export function makeHistory(now: Date): Message[] {
  const items: Message[] = []
  function append(time: number, role: Message['role'], text: string) {
    items.push({ id: 'demo-' + items.length, time, role, text })
  }
  for (const [daysAgo, hour, lines] of scenes) {
    const then = new Date(now)
    then.setDate(then.getDate() - daysAgo)
    then.setHours(hour, 15, 0, 0)
    lines.forEach((text, i) => append(then.getTime() + i * 40_000, i % 2 ? 'assistant' : 'user', text))
  }
  const start = Math.max(new Date(now).setHours(0, 0, 0, 0), now.getTime() - 360_000)
  const step = Math.min(50_000, (now.getTime() - start) / 6)
  const lines = ['我下班啦', '今天走哪条路回家？', '绕远一点，去河边', '刚才的云好像一只猫', '哪一朵？', '是趴在月亮旁边，尾巴还翘起来的那只吗？']
  lines.forEach((text, i) => append(start + i * step, [0, 2, 3].includes(i) ? 'user' : 'assistant', text))
  return items
}

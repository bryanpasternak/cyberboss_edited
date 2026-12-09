# Decision 003：每个 occurrence 只选择一个惊喜

- 状态：accepted-and-implemented
- 日期：2026-11-06

## 背景

新惊喜 runtime 一次只投递最高优先级候选，并在当前 Cyberboss 进程里记住已处理 occurrence。成功投递后若 Cyberboss 立刻重启，每条 surprise 自己的 delivery history 只能排除已经送出的那一项；同一 occurrence 中较低优先级的其他候选仍可能继续出现。

一次天气、地点或事件交汇应当只长出一份惊喜。进程重启不应把同一个生活瞬间变成按优先级依次清空的任务队列。

## 比较过的边界

1. 继续只用 runtime 内存完成集合：实现简单，重启后会失去选择结果。
2. 只依赖每条 surprise 的 delivery history：能阻止同一项重复，无法阻止同 occurrence 的其他项补发。
3. 在现有私有状态里持久记录 occurrence 选择：可以与 surprise delivery history 原子提交，也不需要改变游戏存档或 NagiBridge。

## 决定

采用方案 3。

- `surprise-state.json` v1 增加可选 `occurrences` map；旧状态继续兼容。
- 每个完成记录只保存 occurrence key 对应的 `surpriseId`、`completedAt` 与 `totalDays`。
- surprise delivery history 与 occurrence 完成记录在同一次临时文件替换中提交。
- `collectEligible` 发现 occurrence 已完成时直接返回该选择记录，不再暴露其他候选。
- 完成记录按插入顺序有界保留最近 256 项，与 runtime 内存窗口保持同一数量级。
- 没有候选的 occurrence 继续只在当前进程内抑制，避免把未来新增定义永久挡住。

## 后果

- Cyberboss 重启后，同一 occurrence 不会继续投递较低优先级惊喜。
- 账本仍不复制 `delivery.payload`，私有正文边界不变。
- 旧 occurrence 被窗口淘汰后，极晚到达的旧事件理论上可重新进入选择；现有增量事件游标与 256 项窗口共同约束这条边界。
- 本决定只负责“选哪一项”；HUD 对话外部成功、本地提交失败后的 exactly-once 问题仍由 Open Question 002 追踪。

## 证据

- [`../evidence/2026-11-06-persistent-occurrence-selection.md`](../evidence/2026-11-06-persistent-occurrence-selection.md)
- `src/services/stardew-marriage-surprise-service.js`
- `src/services/stardew-marriage-surprise-runtime.js`
- `test/stardew-marriage-surprise-service.test.js`
- `test/stardew-marriage-surprise-runtime.test.js`

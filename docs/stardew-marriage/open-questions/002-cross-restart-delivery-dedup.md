# Open Question 002：惊喜投递怎样跨重启去重

## 已验证事实

- Cyberboss 惊喜账本会在成功投递后持久记录 surprise ID、次数、游戏总天数与 occurrence key。
- coordinator 在外部 adapter 明确返回成功后才提交账本。
- NagiBridge 当前源码支持可选 `deliveryKey`，能在同一 Mod 进程内拒绝 in-flight 与已投递的重复 key。
- NagiBridge ledger 有界、只保存 key、不保存正文，并在 Mod 进程重启时清空。
- fake HTTP bridge 已验证失败重试、相同 key 幂等和成功后提交；真实游戏尚未安装或验收该源码。
- 协调器现会把“外部成功、本地提交失败”显式返回为 `commit_failed_after_delivery` 与 `externalDeliveryConfirmed=true`，不会误报完整成功。
- fake bridge 已重复验证：同一 Mod 进程内重试会收到 `duplicate:true` 并安全补账；Cyberboss 与 bridge 都重启后，同一 key 会再次形成可见消息。
- 本机 Stardew 1.6.15 元数据确认 `Farmer.hasOrWillReceiveMail(mailId)` 同时检查已收、明日待收和当前邮箱；`Game1.addMail`/`addMailForTomorrow` 写入前调用它。稳定 mail ID 是邮件目标的原生幂等候选，但自定义邮件正文与真实投递尚未实现。
- fake 邮件 adapter 已把 delivery key 映射成稳定、无正文的 mail ID；模拟游戏邮件集合跨 bridge 重启保留时，双方重启重试返回 `duplicate:true`、只显示一封并成功补账。真实 NagiBridge 邮件端点仍不存在。

## 仍存在的窗口

如果游戏已显示惊喜、HTTP 已返回成功，而 Cyberboss 在本地账本提交前崩溃，下一次启动可能再次发送同一 key。进程内 NagiBridge ledger 能拦截普通重试；游戏与 NagiBridge 同时重启后，这层拦截会消失。

## 候选方案

1. 接受极小的跨重启重复窗口，依靠 Cyberboss 持久账本与进程内 key 处理正常路径。
2. 在 Cyberboss 增加 pending/delivered 两阶段持久记录与恢复协议，缩小但不能完全消除“外部成功、本地提交失败”窗口。
3. 让 NagiBridge 把最近 delivery key 写入 SMAPI save data 或本地 sidecar；跨重启更强，但会新增存档/本地状态、迁移和清理责任。
4. 按投递目标选择幂等策略：邮件使用游戏原生唯一 mail ID；HUD 对话保留 at-least-once 与显式歧义结果；未来场景/礼物分别寻找自身可查询或唯一 ID。

## 2026-10-30 实验比较

| 候选 | 当前证据 | 仍缺什么 |
|---|---|---|
| 接受极小重复窗口 | fake 双重启已证明窗口真实存在 | 需要定义可接受的目标与用户体验 |
| Cyberboss pending/delivered | 可记录“准备投递”，但崩溃后无法单凭本地状态判断外部是否已显示 | 目标侧查询或幂等键，否则仍在重复/丢失间选择 |
| NagiBridge 持久 key | 理论上可覆盖 HUD 双重启 | 状态位置、过期、迁移、清理与卸载责任 |
| 原生 mail ID | 本地程序集 14 项探针全部通过；fake adapter 双重启恢复只显示一封 | 自定义内容注册、真实端点、隔离存档与游戏验收 |

完整证据见 `../evidence/2026-10-30-restart-dedup-and-mail-metadata.md`。

## 决策时点

在把第一种真实惊喜 adapter 接入有效 Cyberboss/NagiBridge、创建真实私有惊喜正文或安装 DLL 之前形成决定。

## 所需证据

- 对礼物和场景继续分析是否有原生唯一 ID 或可查询回执；HUD 对话与邮件已有第一轮证据。
- 在 NagiBridge 源码层实现默认关闭/未接线的最小邮件端点与 `Data/Mail` 内容注册夹具，先隔离编译，再用独立测试存档验证明日投递、重启与重复调用。
- 明确状态保存位置、备份、过期清理、卸载与隐私边界。

## 暂时不能写成事实

- 惊喜已经 exactly-once。
- NagiBridge 重启后仍记得 delivery key。
- 必须向真实存档写去重状态。

## 2026-11-06 已收窄的边界

“同一 occurrence 下多条不同惊喜会不会在 Cyberboss 重启后继续补发”已经单独解决：成功提交时，Cyberboss 在同一个私有状态替换中记录该 occurrence 选中的 surprise ID；重启后同一 occurrence 的其他候选都会被跳过。该记录有界保留最近 256 项，正文不进入账本。

本开放问题继续保留更大的外部 exactly-once 边界：HUD 对话在“外部成功、本地提交失败、双方随后重启”时仍可能重复；邮件继续依赖稳定原生 mail ID。两类问题现在分别记录，不再混称。

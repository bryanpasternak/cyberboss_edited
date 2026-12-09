# 2026-10-30 跨重启去重实验与原生邮件 ID 证据

## 范围

本证据只使用临时目录、随机本地 HTTP 端口和本机 Stardew Valley 程序集元数据。没有连接真实 NagiBridge 7842/7843，没有读取或修改真实存档、已安装 DLL、配置或私有惊喜正文。

## 实验一：外部成功、本地提交失败

测试入口：

- `test/stardew-marriage-surprise-service.test.js`
- `test/stardew-marriage-delivery-adapter.test.js`

协调器现会把“adapter 已确认成功，但 Cyberboss 本地账本提交抛错”返回为：

- `delivered: false`
- `externalDeliveryConfirmed: true`
- `reason: commit_failed_after_delivery`
- 稳定 `deliveryKey`
- 本地提交错误文本

它不再把该窗口误报成完整成功，也不把私有 delivery payload 写进错误结果之外的持久账本。

### 可重复结果

| 场景 | 外部可见次数 | NagiBridge 返回 | Cyberboss 最终账本 | 结论 |
|---|---:|---|---|---|
| 外部成功后首次本地提交失败 | 1 | `ok: true` | 无记录 | 已进入歧义窗口 |
| 同一 NagiBridge 进程内用相同 key 重试 | 仍为 1 | `duplicate: true` | 成功补记 1 次 | 进程内 ledger 可恢复 |
| Cyberboss 与 fake NagiBridge 都重启后重试 | 累计 2 | 新进程返回 `duplicate: false` | 第二次后记 1 次 | 当前方案不能跨双方重启去重 |

上述结果来自 fake HTTP bridge；它证明协议与状态机边界，不证明真实游戏 HUD 已安装或验收。

## 实验二：Stardew 原生邮件 ID

可重复探针：`scripts/inspect-stardew-mail-dedup-metadata.ps1`

本机证据：

- Stardew Valley 文件版本：`1.6.15.24356`
- `Stardew Valley.dll` SHA-256：`7F1E5B8E58D2758B78570BA771BBEB03D33522F62188BF6C32EDF0CF626DEAEE`
- 14 项检查全部通过，`failedChecks` 为空。

已验证元数据/IL：

- `Farmer` 有 `mailReceived`、`mailForTomorrow` 和 `mailbox` 三个 mail ID 容器。
- `Farmer.hasOrWillReceiveMail(mailId)` 同时检查上述三个容器。
- `Game1.addMail` 与 `Game1.addMailForTomorrow` 在写入前调用 `hasOrWillReceiveMail`。
- `addMail` 会写入已收/邮箱路径，`addMailForTomorrow` 会写入明日邮件集合。

因此，稳定的自定义 mail ID 是邮件目标的原生幂等候选。当前尚未实现自定义 `Data/Mail` 内容注册、NagiBridge 邮件端点或真实邮件投递，不能把候选写成已工作的惊喜邮件。

## 当前推论

- HUD 对话仍是 at-least-once；双方同时重启会暴露重复窗口。
- 邮件可以按目标类型使用游戏原生唯一 mail ID，避免为所有投递类型强行采用同一种持久去重方案。
- Cyberboss 预写 pending 状态本身无法消除“外部是否已经成功”的不可判定性：重发可能重复，跳过可能丢失；需要目标侧幂等键、可查询回执或明确接受窗口。

这些是实现证据与推论，不是最终 ADR。开放问题 002 继续保留。

## 实验三：fake 邮件 adapter 契约

实现与测试：

- `createNagiBridgeMailAdapter` 位于 `src/services/stardew-marriage-delivery-adapter.js`。
- `test/stardew-marriage-mail-delivery-adapter.test.js` 使用随机本地端口和跨 fake bridge 重启保留的游戏邮件 ID 集合。

契约：

- 默认目标为 `/companion/mail`。
- adapter 从稳定 `deliveryKey` 生成 `cyberboss_marriage_<32 hex>` mail ID；ID 不包含惊喜正文。
- 请求发送 `mailId`、`sender`、`title`、`text`、`deliveryKey` 与 `kind=stardew_marriage_mail`。
- 响应必须确认相同 mail ID 与 delivery key；可返回 `duplicate:true`。

恢复实验中，第一次投递已把 mail ID 放入 fake 游戏邮件集合，但 Cyberboss 本地提交被强制失败；随后 fake bridge 与 Cyberboss 都重启，第二次请求因相同 mail ID 返回 `duplicate:true`，没有生成第二封可见邮件，并成功补记本地账本。

该结果说明“稳定 mail ID + 游戏侧持久集合”能覆盖双方重启窗口。它仍是 fake 契约证据：NagiBridge 尚无真实 `/companion/mail`，也没有注册 `Data/Mail` 正文或触碰存档。

进一步检查 NagiBridge 事件结构后发现，若真实端点只在内存注册 `Data/Mail` 正文，游戏重启会清空正文映射，而 mail ID 可能仍留在待收/邮箱集合。mail ID 幂等不能单独保证重启后正文仍可加载。该问题已转入 open question 003；本轮没有写入一个生命周期不完整的 C# endpoint。

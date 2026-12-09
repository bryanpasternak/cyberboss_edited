# Open Question 003：私有邮件正文怎样跨游戏重启存活

- 状态：resolved-by-decision-004；实现与现场验收待完成

> 2026-11-30：真实测试复现“mail ID 被空白消费”。四个原始 ID 均已进入 `mailReceived`，但苏苏只读到第一封；其余三封点击图标后没有 LetterViewer。重注入对账此时为 `catalogCount=4`、`pendingOwnedCount=0`，证明候选 1 的待收过滤无法挽回已消费 ID。苏苏要求主机存档独立触发并持久加载婚后信，方向由 [Decision 004](../decisions/004-game-owned-offline-marriage-mail-lifecycle.md) 确定。

> 2026-10-31：长期正文位置已由 [Decision 002](../decisions/002-cyberboss-owned-mail-content-rehydration.md) 决定为“Cyberboss 私有定义权威 + NagiBridge 当前存档会话内存重注入”。本页保留演变过程，并继续跟踪加载时序与多人实例责任。

## 已验证事实

- Stardew 原生 mail ID 会出现在 `mailReceived`、`mailForTomorrow` 或 `mailbox`，并由 `hasOrWillReceiveMail` 防止重复。
- Cyberboss 私有惊喜定义保存正文；公开投递账本只保存 ID、次数、时间与 occurrence，不复制正文。
- fake `createNagiBridgeMailAdapter` 每次请求都会发送 mail ID、正文、sender/title 和 delivery key。
- NagiBridge 当前没有 `/companion/mail` 端点，也没有 `Data/Mail` 内容注册或私有邮件 sidecar。

## 新发现的生命周期窗口

一个只把 `mailId -> 正文` 放在 NagiBridge 内存字典里的实现，可以在当前进程注册 `Data/Mail` 并排入邮箱；但游戏/Mod 重启会清空字典，而原生 mail ID 仍可能留在 `mailForTomorrow` 或 `mailbox`。

如果 Cyberboss 已经收到成功并提交账本，它不会因为 Mod 重启自动再次投递。因此，玩家可能保留待读 mail ID，却失去对应自定义正文。这个窗口与重复投递不同：mail ID 去重解决“多一封”，不解决“内容还能否被加载”。

## 候选方案

1. Cyberboss 在 bridge 启动/存档加载后查询待注册的自定义 mail ID，并从私有定义重新发送正文；NagiBridge 只保留内存内容。需要启动握手、查询端点和安全的重复注册。
2. NagiBridge 将 `mailId -> 正文` 写入 Mod 本地私有 sidecar，直到邮件已读后清理。跨重启直接，但新增私密状态、备份、迁移、过期和卸载责任。
3. NagiBridge 从一个专用私有内容文件加载邮件正文；Cyberboss 负责原子生成/同步。边界清楚，但复制了私有定义的一部分并需要一致性协议。
4. 第一版不使用原生邮件，继续只做 HUD 对话/其他瞬时目标；接受其 at-least-once 边界，等共同生活架构稳定后再做邮件。

## 2026-10-30 候选 1 的离线协议原型

Cyberboss 侧已实现并用 fake bridge 验证候选 1 的最小重注入协议：

- 从私有定义与公开投递状态恢复已投递 mail ID；正文仍只来自私有定义，公开状态不复制正文。
- 先查询 `/companion/mail/status` 的 `pendingMailIds` 与 `registeredMailIds`。
- 只对“属于当前私有目录、仍在游戏待收集合、当前内存未注册”的 ID 调用 `/companion/mail/register`。
- 注册请求明确携带 `queue:false`；它只恢复 `Data/Mail` 内容，不重新排队，也不接管其他 Mod 的 mail ID。
- 相同状态重复握手不重复注册；畸形 status 与响应 ID 不匹配会 fail-closed。

这使候选 1 从文字方案变成了可运行的 Cyberboss/fake 协议证据。2026-10-31，Decision 002 已接受该方向；NagiBridge status/register 与 `Data/Mail` 内存目录已完成源码和隔离编译，但真实加载时点仍未验证。

## 2026-11-02 离线资产生命周期夹具

`CompanionMailRegistry.ProjectInto` 现在同时供真实 `AssetRequested` 接线和纯内存夹具使用。夹具已验证：同一 registry 重复投影不会复制条目；无关邮件保持原值；返回标题式清空以后，向新资产字典投影不会带回旧私有正文；此前已经加载的旧字典仍保留旧值，必须依靠 `InvalidateCache("Data/Mail")` 后的资产重载更新。

这补足了纯内存语义与生产接线证据，没有替代 SMAPI 真实时序验收。玩家打开邮箱前的重注入窗口、多存档切换、读信后的集合变化和 host/farmhand 实例责任仍是开放问题。

## 2026-11-02 正常新邮件端点

NagiBridge 源码现已实现 `POST /companion/mail`：注册当前会话正文、失效 `Data/Mail` 缓存，并在当前本地玩家 `hasOrWillReceiveMail` 为 false 时调用 `addMailForTomorrow(..., false, false)`。Cyberboss adapter 契约、原生 IL 去重证据、静态接线与整个 Mod 隔离编译均通过。

这使“首次投递”与“重启后只恢复正文”在源码协议上分开：正常端点负责排新 mail ID，`/companion/mail/register` 始终保持 `queue:false`。runtime 尚未连接，也尚未证明哪个 NagiBridge 实例对应实际收信玩家。

## 2026-11-03 默认关闭 runtime

Cyberboss 源码现已把正文重注入接入既有 companion poller。runtime 默认关闭；开启时必须显式选择 `target` 或唯一 `companion`，并只对 loopback、`worldReady:true` 的 snapshot 实例运行。没有已投递邮件目录时不会请求 bridge；失败也不会阻断普通陪伴心跳。

这证明了安全接线与 fail-closed 行为，没有回答真实游戏应由 host 还是 farmhand 收信，也没有连接新惊喜自动投递。有效配置、运行进程和真实私有目录本轮均未触碰。

## 剩余验证时点

下一离线实现切片可以进入同样默认关闭的新惊喜 runtime coordinator，只在目标实例与 `worldReady` 状态明确时从 snapshot/event 构建 context 并调用正常投递 adapter。在真实存档使用前，仍需以独立测试存档验证 SMAPI asset invalidation、重启、读信和多人实例责任。

## 所需证据

- 独立测试存档中验证 `mailForTomorrow`、`mailbox`、`mailReceived` 在存档/重启/阅读后的生命周期。
- 验证 `Data/Mail` 自定义内容在 asset invalidation、返回标题、读信和重启后的真实加载时点。
- 对候选 1 至 3 分别列出私密正文落盘位置、清理条件、备份、迁移和卸载行为。
- 确认 farmhand/主机两侧应该由哪一实例注册正文与接收 mail ID。

## 暂时不能写成事实

- 稳定 mail ID 已经足以完成可靠私有邮件。
- 内存 `Data/Mail` 字典可以安全跨游戏重启。
- 必须把私有正文写入存档或 NagiBridge sidecar。
- 正常 `/companion/mail` 新邮件投递端点已实现。
- 当前 mail registry 源码已安装或现场验收。
- Cyberboss 重注入协议已经接入运行时或能在玩家打开邮件前可靠完成。

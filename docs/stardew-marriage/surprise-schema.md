# 私有惊喜定义与投递账本（v1）

通用定义与账本实现位于 `src/services/stardew-marriage-surprise-service.js`；默认关闭的运行时接线位于 `src/services/stardew-marriage-surprise-runtime.js`。真实惊喜正文仍未创建，运行时也尚未启用或现场验收。

## 两个私有文件

未来由配置项 `stardewMarriagePrivateDir` 指向本地私有目录，默认设计目标是：

- `surprises.json`：只读惊喜定义，包含触发条件与私有投递内容。
- `surprise-state.json`：公开结构的投递账本，只保存惊喜 ID、次数、时间、游戏总天数、每条惊喜的 occurrence key，以及最近 256 个已完成 occurrence 的选择记录。
- `surprise-state.json.bak`：每次替换账本前保留的上一版本。

仓库不提供真实 `surprises.json`，测试只使用临时目录和虚构内容。

## 定义格式

```json
{
  "version": 1,
  "surprises": [
    {
      "id": "example-rainy-home",
      "enabled": true,
      "priority": 10,
      "when": {
        "season": "spring",
        "dayOfMonth": 8,
        "weather": "rain",
        "location": "farmhouse",
        "eventType": "day_started",
        "anniversaryDay": 99,
        "married": true,
        "companionOnline": true
      },
      "policy": {
        "once": true,
        "cooldownDays": 0,
        "maxDeliveries": 1
      },
      "delivery": {
        "kind": "mail",
        "payload": {
          "text": "This is fictional test content, not a real surprise."
        }
      }
    }
  ]
}
```

`when` 中没有写出的字段不参与匹配。当前支持：`year`、`season`、`dayOfMonth`、`weather`、`location`、`eventType`、`anniversaryDay`、`married`、`companionOnline`。

`policy` 支持一次性、冷却天数和最大投递次数。同一 `occurrenceKey` 无论策略如何都不能重复投递。

## 两阶段投递

1. `collectEligible(context)` 只选择候选，不修改账本。
2. 外层集成真正把信件、对白、礼物或事件送进游戏。
3. 只有投递成功后才调用 `commitDelivery(id, context)`。

因此游戏离线、桥失败或投递报错时，惊喜不会被误记成已经发生。

`StardewMarriageSurpriseCoordinator` 会一次只选择最高优先级的一项，并把稳定的 `deliveryKey` 交给 delivery adapter。adapter 返回 `{ "ok": true }` 后才提交账本；抛错、未确认或不支持的 kind 都不消费惊喜。如果外部投递成功后本地提交恰好失败，下一次可能重试，因此真实 adapter 仍需按 `deliveryKey` 做幂等去重。

成功提交会把该 surprise 的 delivery history 与 occurrence 完成记录写进同一次原子状态替换。occurrence 记录只含 `surpriseId`、`completedAt` 与 `totalDays`；同一 occurrence 再次出现时，所有其他候选都会被跳过。这样 Cyberboss 重启后不会把同一事件里的低优先级惊喜继续补发。旧版只有 `deliveries` 的 v1 状态仍可直接读取；完成记录有界保留最近 256 项。

协调器会把上述歧义窗口显式返回为 `delivered:false`、`externalDeliveryConfirmed:true`、`reason:"commit_failed_after_delivery"`，并保留 delivery key、adapter 结果与本地错误。它不会把“游戏可能已经显示”误报成完整成功。同一 NagiBridge 进程内可用相同 key 重试并补账；双方都重启后，当前 HUD 对话仍可能重复。

`src/services/stardew-marriage-delivery-adapter.js` 已实现第一种 HTTP dialogue adapter。它向 NagiBridge 风格的 `/chat/push` 发送 `sender`、`message`、`deliveryKey` 和 `kind=stardew_marriage_dialogue`，并校验 HTTP 成功与响应 key。临时 fake NagiBridge 已验证网络失败重试与重复 key；NagiBridge 当前源码也已实现可选 key 的进程内去重并完成隔离编译，但尚未安装、重启或在游戏中验收。

NagiBridge 的 `CompanionDeliveryLedger` 是有界内存账本：同一 key 在 in-flight 或 delivered 时会被拒绝，失败可 `Abort` 后重试，成功才 `Commit`；超过窗口会淘汰最旧 key。它不保存正文，并随 Mod 进程重启清空。因此跨重启仍是 at-least-once，不能写成 exactly-once。

本机 Stardew 1.6.15 元数据探针另行确认，原生邮件路径会用 `hasOrWillReceiveMail(mailId)` 检查已收、明日待收与当前邮箱，并在 `addMail`/`addMailForTomorrow` 前防止相同 key 重复。因此邮件 adapter 后续应优先使用稳定 mail ID，而不是照搬 HUD 对话的进程内 key；正文恢复端点已有源码地基，正常新邮件排队端点尚未实现。

`createNagiBridgeMailAdapter` 已实现 fake 契约：默认向 `/companion/mail` 发送稳定 mail ID、sender/title/text、delivery key 与 `stardew_marriage_mail` kind。默认 ID 是 delivery key 的 SHA-256 前 32 位，格式为 `cyberboss_marriage_<hash>`，不会暴露正文。fake 游戏邮件集合跨 bridge 重启保留时，双方重启重试只产生一封并可补账。NagiBridge 目前只有 status/register 恢复端点，没有正常 `/companion/mail` 排队端点，因此该 adapter 尚不能连接当前游戏。

mail ID 持久与邮件正文可加载是两个不同问题。若 NagiBridge 只把 `mailId -> 正文` 放在内存，游戏重启会清空正文，但原生待收/邮箱 ID 可能仍在；Cyberboss 已提交成功后也不会自然重发。因此真实邮件端点在实现前必须先解决 open question 003 的正文重注入或私有持久化边界。

`src/services/stardew-marriage-mail-rehydrator.js` 已提供候选 1 的离线协议原型。它从私有定义与不含正文的投递状态恢复已投递邮件目录，查询 bridge 的待收/已注册 ID，只对当前缺失的自有正文发送 `queue:false` 注册。它不会重新排队邮件，不会接管外来 ID，重复握手保持幂等；对应 NagiBridge 源码已隔离编译，存档加载接线仍未实现。

2026-10-31，Decision 002 已接受“Cyberboss 私有定义权威 + NagiBridge 当前存档会话内存重注入”。NagiBridge 源码现有 `/companion/mail/status`、`/companion/mail/register`、`Data/Mail` asset edit 与返回标题清理；整个 Mod 隔离编译通过。正常新邮件排队端点、runtime 握手、已安装 DLL 与真实邮箱验收仍未实现。

## 游戏上下文

`src/services/stardew-marriage-context.js` 把现有 Stardew snapshot/event 转成惊喜上下文：年份、季节、日期、总天数、天气、地点、事件类型、纪念日、婚姻状态、阿星在线状态与 occurrence key。

- 有事件序号时，occurrence key 使用玩家 ID、事件类型和 seq；否则由游戏日期、时间和原因组成。
- 婚姻状态未知时保持 `null`，不会冒充未婚。
- snapshot 没有 `companions` 字段时，在线状态保持 `null`；明确空数组才表示离线。
- 只有完整且合法的游戏日期才能推导总天数。
- NagiBridge 当前源码已在 `/companion/state` 增加 `time.totalDays` 与 `playerRelationship.marriedToPlayer` 等玩家关系事实；context adapter 会优先使用明确传入的 relationship，否则读取这份观察。该源码已隔离编译，尚未安装或现场验收。

## 失败策略

- 定义文件缺失：视为空惊喜罐，不编造内容。
- 定义文件损坏：明确报错，保留原文件，不静默覆盖。
- 惊喜被禁用：不进入候选，也不能提交。
- 冷却策略缺少游戏总天数证据：宁可不触发，不猜测冷却已经结束。
- 状态写入：临时文件替换；已有账本先复制为 `.bak`。
- 账本不复制 `delivery.payload`，避免私有正文泄露到状态与备份。

## 默认关闭的运行时

新惊喜 runtime 复用既有 companion poller，并从同轮 snapshot/event 构建 context。它要求独立显式配置 `target` 或唯一 `companion`，只接受 loopback HTTP 与 `worldReady:true`，然后调用既有 dialogue/mail adapter。失败不会阻断普通陪伴 wake，也不会提交惊喜账本。

同一事件 occurrence 在同一 Cyberboss 进程中完成投递或确认无候选后不再处理；失败按最短间隔使用相同 key 重试。成功投递还会原子写入持久 occurrence 完成记录，所以 Cyberboss 重启后仍保持“一次事件只选择一个惊喜”。没有候选的 occurrence 只做进程内抑制，不写入持久账本。

`anniversaryDay` 只接受显式配置的 `CYBERBOSS_STARDEW_MARRIAGE_ANNIVERSARY_ID`：runtime 通过既有 life-calendar 纪念日服务读取该 ID 的 `daysSince`。没有 ID 时保持未知；配置存在但读取失败或不是正整数时，runtime 在加载私有惊喜定义前以 `anniversary_source_failed` 失败关闭。该接线仍默认关闭，尚未改有效配置或现场验收。

## 当前边界

- 已实现并通过离线单元测试：定义读取、上下文转换、条件匹配、稳定优先级、一次性、同 occurrence 去重、跨 Cyberboss 重启的 occurrence 单次选择、冷却、次数上限、两阶段协调、稳定 delivery key、HTTP 失败重试、fake server 幂等、成功后提交、提交失败后的显式歧义结果、同进程补账、HUD 双方重启重复窗口、fake 邮件 mail ID 双重启恢复、已投递邮件目录恢复、缺失正文重注册、原子账本、上一版备份、损坏拒绝和正文不落账本。
- 已接入 Cyberboss config/app，但默认关闭且仅完成 fake bridge 离线测试；NagiBridge 源码已支持可选 delivery key 与邮件正文内存注册，但尚未替换已安装 DLL、重启游戏或连接真实 7842/7843 验收。
- 尚未创建真实私有惊喜定义。

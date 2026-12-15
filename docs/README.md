# Cyberboss 代码总说明

> 本文是当前仓库的内部代码地图，面向维护 Cyberboss 的人和 Agent。
> 它帮助新窗口先看懂系统，再按任务进入少量相关文件；它不是人格提示词，也不替代源码、测试、有效配置和运行日志。

最后核对：2026-10-15，依据当前本地工作树。当前工作树包含未提交修改和未跟踪功能，因此本文描述的是“本机当前源码”，不代表某个已发布版本，也不证明相关服务正在运行。

## 1. 先知道 Cyberboss 是什么

Cyberboss 是一个本地优先的个人 Agent 桥接与生活能力运行层。它把微信、Telegram、QQ、IB 等外部入口接到持久化的 Codex 或 Claude Code 线程，并负责：

- 识别消息来自哪个人、渠道和工作区；
- 找到或创建对应的 runtime 线程；
- 组装文字、附件、视觉说明和记忆上下文；
- 串行化同一线程的 turn，处理审批、停止、压缩和失败；
- 把模型输出送回产生该 turn 的渠道；
- 通过 system turn 支持提醒、check-in、承诺追踪等主动行为；
- 向模型提供日记、时间线、日历、纪念物、资料篮子等项目工具。

它不是模型本身，也不是 Stone Memory 本身。模型运行在 Codex 或 Claude Code 中；Stone Memory 是独立项目/运行时，用于更长期的记忆观察、整理和重建。

## 2. 证据与状态标记

本文使用以下标记：

- **IMPLEMENTED**：当前本地源码存在完整调用入口；不等于运行中或已经部署。
- **VERIFIED**：在注明的范围内有测试或运行证据。
- **DECIDED-NOT-IMPLEMENTED**：方向已经确认，但当前源码还没有对应实现。
- **PROPOSAL**：候选方案，尚未确定。
- **OPEN**：事实或边界仍需检查。

判断优先级：

1. 当前源码、测试和实际运行结果；
2. 当前 Git diff、有效配置与本地状态；
3. 本文和专题文档；
4. 历史计划、聊天总结和旧快照。

计划文档不能证明功能已经实现；源码存在也不能证明运行时已经加载。涉及服务状态、线程绑定、当前模型、端口或数据库时必须重新检查。

## 3. 总体架构

```text
外部入口
Weixin / Telegram / QQ / IB
             |
             v
Channel Adapter
接收、鉴权、规范化、媒体保存、发送与 typing
             |
             v
CyberbossApp
身份映射 -> binding/workspace -> turn gate -> 上下文组装
             |
             v
Runtime Adapter
Codex app-server / Codex spawn / Claude Code process
             |
             v
持久线程中的一个 turn
             |
             v
StreamDelivery
按 turn 找回原渠道 -> 分片/延迟/结构化 action -> 发回用户
```

旁路能力：

```text
提醒 / check-in / 承诺 / 日历背景
             |
             v
system-message queue + SystemMessageDispatcher
             |
             v
同一套 binding、turn gate、runtime 和回复投递

Project Tools (MCP)
             |
             v
services/* -> 本地状态 / 外部独立项目 / 当前聊天渠道
```

## 4. 一条普通消息如何走完

入口位于 [`src/core/app.js`](../src/core/app.js)。典型流程如下：

1. `CyberbossApp.start()` 初始化启用的渠道和 runtime，恢复已绑定线程的订阅。
2. 每个渠道独立执行 `getUpdates()`；消息进入 `handleIncomingMessageFromChannel()`。
3. 渠道 adapter 将外部格式规范化为统一字段，例如 `workspaceId`、`accountId`、`senderId`、`contextToken`、`text`、`attachments`。
4. [`SessionStore`](../src/adapters/runtime/codex/session-store.js) 使用 `workspaceId + accountId + senderId` 形成 binding，再按 `workspaceRoot + runtimeId` 查找线程。
5. 命令消息进入命令处理；普通消息进入附件保存、视觉处理、记忆注入和 promise 检查。
6. [`TurnGateStore`](../src/core/turn-gate-store.js) 保证同一 binding/workspace 不并发占用线程；忙时的新消息进入待处理队列。
7. runtime adapter 将 turn 发送给 Codex 或 Claude Code。
8. runtime 事件进入 [`StreamDelivery`](../src/core/stream-delivery.js)。回复目标按具体 turn 绑定，避免多渠道之间串线。
9. turn 完成后释放 gate，继续处理排队消息、system message、自动压缩或失败通知。

附件的文字包络和视觉上下文在 [`src/core/inbound-turn.js`](../src/core/inbound-turn.js) 与 [`src/services/vision-context.js`](../src/services/vision-context.js) 中构建。

### 双模拟后端的会话交接

**2026-12-15 第三阶段**　[Codex 和 GPT 往返交接](backend-handoff-record.md#2026-12-15-第三阶段codex-和-gpt-往返交接) 已通过离线验证。GPT 能看到近期项目日记和 TG 碎碎念的操作状态。真实聊天请按 [TG 验收步骤](gpt-backend.md#用同一个-tg-窗口验收交接) 检查。

**2026-12-15 讨论与计划**　[后台切换、记忆与账本保留](backend-handoff-record.md#2026-12-15-后台切换记忆与账本保留) 记录了家庭试用结果、已确认的设计方向和待定选项。下一步先验证 GPT → Codex → GPT 时能否接上更正和工具成果。SM 归档、重建和账本清理仍在规划中。

**2026-12-14 第二阶段**　[GPT-5.6 Sol 试用说明](gpt-backend.md) 介绍专用密钥、连通性检查、从旧线程整理可选人设、上下文窗口、摘要、费用和夜间工具。默认关闭，SM 记忆为 0，已用模拟 API 和虚构聊天验证。

**2026-12-14 更新**　[后台注册入口](../src/adapters/backend/index.js) 已分离。现有 Codex 和 DS 继续使用原生线程。新增无原生线程的后台接口、分批滚动窗口和自定义上下文构建函数，已用模拟 API 验证。待处理数量、独立回合超时、配置和后续适配约定见 [后台命令切换与上下文接口](backend-command-switch.md)。下文保留早期验证记录。

需求取舍、尚待确认的方案和审查修正持续记录在 [后端切换的需求与协作记录](backend-handoff-record.md)。后续开发先核对该记录中的用户方向与当前证据。

**IMPLEMENTED + VERIFIED（本机模拟）**。测试通过应用构造参数注册 A 和 B，再向原有的消息入口送入虚构消息。测试里的 `/backend a` 和 `/backend b` 会在目标线程补齐记录后保存选择。2026-12-12 按用户确认修正为：会话仅按现有 canonical 身份绑定和工作目录区分；微信、TG、QQ 的已关联身份共用后台选择、记录和队列，渠道/聊天窗口仅用于每轮回复归属。不同身份/工作目录继续隔离。普通启动继续使用配置里原有的 runtime。

- [`BackendHandoff`](../src/core/backend-handoff.js) 将选中的后端、各配置的原线程 ID、同步进度和交接记录写入状态目录下的 `backend-handoff/`。普通文字先写入同一文件的 `inbox`；恢复线程、补取已有结果并补传后，再将新输入移入 `history` 并发送，避免旧回复排到新问题后面。故障时原文仍保留在收件记录或历史中。模拟聊天不另写一份 `chat-memory`，现有 `chat-memory` 仍负责原有路径的采集。
- 新后端主要实现 `openThread`、`resumeThread`、`importHistory` 和 `sendTurn`，通过应用的 `backendAdapters` 按配置 ID 注册。适配器把有序原始事件转换为后端输入，在目标确认接收后完成补传，用事件序号识别重试记录；工具操作完成时通过 `onEvent` 报告输入、输出或错误，聊天回复可以为空。接口传入 `AbortSignal`，真实适配器还需验证如何中止等待及处理已执行的工具。
- 回复中、待审批时切换提示“稍后再切”；回复中的普通消息先保存，正常结束后自动继续处理。切换进行中收到的新消息或命令只回复“切换中”，不保存、不排队。目标准备成功后才保存新选择，失败保留原选择和原线程。
- 一次后台操作默认最多等待 120 秒；超时释放会话，拒绝过期操作继续写入交接状态。回复失败或重启时遗留的 `inbox` 会在下一条普通消息到来时继续处理；已经进入历史的失败问题作为上下文补传，不自动重复执行。真实后端的工具取消和执行结果核对尚待接入验证。
- 补传失败时可以重发切换命令，已有进度保留。原线程无法恢复时，由用户输入 `/backend a new` 或 `/backend b new` 确认另开线程。用 `/backend default` 可回到原有路径，模拟记录保留；默认路径期间的旧聊天和工具历史尚未接入交接。成功通知发送失败不会撤销选择，可以用 `/backend` 查询。
- 安装仓库依赖后运行 `node --test test/backend-handoff.test.js`，目前有 12 项模拟测试。覆盖 A → B → A、碎碎念和静默日记、临时文件读取与修改、受控命令输出和工具错误的交接，以及正常渠道轮询、忙时与审批拦截、切换期间提示、窗口隔离、重启、失败和超时后的恢复。真实后端、真实工具接入、手机按钮和旧记忆适配留待后续验收。

2026-12-10 修复进展：提交 `87b495e` 审查发现的轮询阻塞、队列未自动继续、切换中消息投向旧后端、恢复失败遗漏新问题四项缺陷，已在提交 `12fd8f8` 修复。该轮三份测试共 34 项通过；该提交与 Codex 适配提交 `879c355` 已推送到 [PR #1](https://github.com/bryanpasternak/cyberboss_edited/pull/1)。其后的真实测试兼容修复尚未提交或推送。历史结论和验证边界见关联记录。

### Codex 适配试接入

**2026-12-12 更新：** 已在该 PR 基础上加入 `/backend codex` ↔ `/backend ds`、独立 provider/认证环境与 home、微信/TG/QQ 共用后台选择和聊天记录、逐轮来源投递、系统唤醒跟随路由、项目工具上下文隔离及重连 claim 修复。最新配置、真实双后台验收与边界见 [Codex / DeepSeek 命令切换](backend-command-switch.md)。下面保留 2026-12-10 试接入时的状态；“仅一个后台、未自动挂载项目工具”等限制已由新文档中的明确范围替代。

**IMPLEMENTED + VERIFIED（离线协议测试及本机真实隔离验收），未部署到运行机。** [CodexHandoffAdapter](../src/adapters/backend/codex.js) 复用原有 RPC 客户端，但独立管理交接线程，恢复失败不会自动重建。2026-12-10 经用户授权使用本机原有 ChatGPT 登录，在独立 CLI `0.175.0` 上验证文件、命令、Codex → 模拟 B → Codex，以及重启后恢复原线程；没有更换账号。桌面内置 `0.171.0-alpha.13` 的接口声明与实际能力存在差异，不能只凭生成类型判断可用。运行机仍需按实际版本验收。

- 默认不启用。确认试用后设置 `CYBERBOSS_HANDOFF_CODEX_ENABLED=1`，才注册 `/backend codex`。沿用现有 `CYBERBOSS_CODEX_COMMAND`、`CYBERBOSS_CODEX_ENDPOINT`、模型和供应商配置，以及该 Codex 的现有登录；没有新增账号登录或多账号隔离逻辑。未手动选择的会话继续原路径。
- 通过 `thread/inject_items` 把有序的对话和成果作为历史文本补入，不启动模型回合。文本保留原角色、原文、序号和工具结果，并标记为历史。只有确认接收才推进同步进度；确认丢失会明确报错并停止盲目重传，可以选择另开线程。没有悄悄降级成普通提问。
- 收到的本轮通知和读取的原生条目保存在状态目录的 `codex-handoff/`；普通回复、命令输出、文件改动和 MCP 工具结果进入共同交接记录。优先分页读取；服务明确不支持时使用 `thread/read(includeTurns=true)`。新线程使用 legacy 历史模式，尚未发消息的空线程直接复用已加载状态。旧式读取会重建回复 ID，现按同一回合的正文、阶段及出现次数识别同一回复，保留真正重复的发言。
- 本机实测的旧式历史接口只返回对话，未返回对应的命令条目；已收到的工具通知仍完整保存并交接，但无法保证补回断线期间漏掉的工具细节。原生接口未提供的内容不宣称已归档。思考和计划仅在实际取得时留在原始记录，不加入跨后端交接；未知条目保留原始对象并注明尚未转换。
- `/yes`、`/no` 回应当前 Codex 线程的一次审批；`/stop` 请求中止。支持原生命令、文件改动审批和已有 MCP elicitation 形式，其他交互明确报错并请求中止。选中交接后端后，其他原路径命令暂不转发，避免改到默认线程。
- 原生文件和命令采用工作目录可写、按需审批、默认禁用命令联网的策略。此适配器暂不自动挂载 CyberBoss 项目 MCP 工具；若 Codex 已配置 MCP，能采集它实际返回的结果。碎碎念与日记的真实工具挂载、发送归属尚未实测，不能把离线 MCP 样例视为已接通正式工具。
- 默认后台操作超时 120 秒，可设置 `CYBERBOSS_BACKEND_OPERATION_TIMEOUT_MS`。原生 RPC 请求上限 30 秒；超时或 `/stop` 后尝试中止原回合。再次切换前检查原线程是否空闲，中止请求不是工具回滚。补传结果不确定或原线程无法恢复时，明确使用 `/backend codex new` 才替换绑定；原线程和本地记录不会删除。

本机可复验：

```powershell
node --test test/codex-handoff.test.js test/backend-handoff.test.js test/system-inbound.test.js test/incremental-reply-buffer.test.js test/codex-rpc-client.test.js test/codex-reconnect.test.js test/codex-approval.test.js
npm run check
```

目前共 68 项通过，其中 `codex-handoff.test.js` 20 项。上述自动测试使用模拟服务，不调用账号。真实验收入口是 [codex-handoff-smoke.js](../scripts/codex-handoff-smoke.js)：不加参数仅显示说明；授权后加 `--live` 才使用当前 Codex 的 ChatGPT 登录，创建临时工作目录和新测试线程，检查文件、命令输出、Codex → 模拟 B → Codex、重启后选择与原线程恢复，以及再次确认时没有重复补传。脚本不启动聊天渠道，不加载 CyberBoss 人设，要求模型只做本机测试；保留测试记录便于核对。出现审批时需要交互终端。

本次独立 CLI 安装在 Git 忽略的 `.tmp/codex-standalone/`，没有覆盖全局安装。桌面环境继承的 `CODEX_WINDOWS_REGISTERED_CORE` 与 `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` 会影响这次独立进程的工具运行；在测试子进程中去掉这两个标记后成功，账号及工作目录沙箱策略不变。这是本机测试环境处理，不是修改所有启动环境的默认规则。具体可复验命令、失败记录与真实证据见 [交接记录](backend-handoff-record.md#2026-12-10-当前账号真实-codex-隔离验收)。

试用回退：能正常读取线程时用 `/backend default`；连接故障无法完成切换时，停止试用实例、关闭 `CYBERBOSS_HANDOFF_CODEX_ENABLED`，按原配置重启。保留 `backend-handoff/` 与 `codex-handoff/`，不迁移或删除旧会话数据。

## 5. 几个必须分清的核心概念

### Channel

用户消息的外部入口与回复出口。Channel 负责协议，不负责管理 Codex/Claude 线程。

当前本地源码：

| 渠道 | 入口 | 状态与边界 |
|---|---|---|
| Weixin | `src/adapters/channel/weixin/` | **IMPLEMENTED**；长轮询、context token、文字和媒体收发 |
| Telegram | `src/adapters/channel/telegram/` | **IMPLEMENTED**；Bot API、offset、媒体、分片与可选增量投递 |
| QQ | `src/adapters/channel/qq/` | **IMPLEMENTED**；OneBot WebSocket，依赖外部 NapCat 运行环境 |
| IB | `src/adapters/channel/ib/` | **IMPLEMENTED（当前本地未跟踪源码）**；本地 OpenAI-compatible HTTP 入口、隔离 binding、延迟整轮回复 |
| Stardew | 不使用 channel adapter | **IMPLEMENTED + PARTIAL LIVE VERIFIED（本地）**；NagiBridge 负责跟随/感知，`stardew-companion-service` 每三秒轮询并复用 system wake，工具负责游戏内说话；双实例跟随、感知、说话与表情已出现，婚姻/同住项目尚未实现 |

多渠道由 [`ChannelRouter`](../src/core/channel-router.js)、[`IdentityMapStore`](../src/core/identity-map-store.js) 和 [`LastActiveChannelStore`](../src/core/last-active-channel-store.js) 协作。身份关联与回复渠道是两件事：多个外部账号可以映射到同一人，而每个 turn 仍应回复到它自己的来源渠道。

### Runtime

真正执行模型 turn 的后端。

| Runtime | 入口 | 说明 |
|---|---|---|
| Codex | `src/adapters/runtime/codex/` | **IMPLEMENTED**；可连接共享 app-server，也可单独 spawn；处理 thread、model、reasoning effort、审批和 reconnect |
| Claude Code | `src/adapters/runtime/claudecode/` | **IMPLEMENTED**；进程/IPC 适配、事件规范化、项目 MCP 配置和审批 |

`CYBERBOSS_RUNTIME` 选择 runtime。切换 runtime 不应改变上层渠道与命令的业务含义。

### Binding、workspace 与 thread

- **binding**：外部身份在 Cyberboss 中的稳定键，由 `workspaceId + accountId + senderId` 构成。
- **workspaceRoot**：本次工作的真实目录；同一身份可以绑定多个 workspace。
- **thread**：Codex 或 Claude Code 中的持久会话。
- **turn**：线程中的一次输入到完成/失败的执行周期。

线程 ID 按 binding、workspaceRoot 和 runtime 分开保存到 `sessions.json`。Stone Memory 不创建 Cyberboss thread；它只能观察或处理已经存在的会话记录。

### contextToken 与 reply target

`contextToken` 是渠道侧回复上下文，不是 threadId。`StreamDelivery` 以 turn 为优先级绑定 `{channelId, userId, contextToken}`，避免在微信、Telegram、QQ、IB 同时使用时把回复送错地方。

## 6. 主动行为与 system turn

主动行为不是普通用户消息伪装出来的，而是内部 system message：

```text
Reminder / Check-in / Promise / Calendar trigger
                     |
                     v
SystemMessageQueueStore
                     |
                     v
SystemMessageDispatcher
                     |
                     v
dispatchPreparedTurn()
```

关键文件：

- [`src/core/system-message-queue-store.js`](../src/core/system-message-queue-store.js)：持久队列；
- [`src/core/system-message-dispatcher.js`](../src/core/system-message-dispatcher.js)：构建 system action prompt；
- [`src/app/system-checkin-poller.js`](../src/app/system-checkin-poller.js)：随机 check-in；
- [`src/app/midnight-trigger.js`](../src/app/midnight-trigger.js)：跨日触发入口；
- [`src/core/stream-delivery.js`](../src/core/stream-delivery.js)：解析 `silent` / `send_message`，只把允许的内容交给渠道。

同一线程繁忙时，system message 不应抢占；它会保留或重排。任何“定时器触发”都不代表模型一定会发话，最终可以选择 `silent`。

## 7. 记忆、上下文与线程连续性

### Cyberboss 内置 Chat Memory

[`src/services/chat-memory/`](../src/services/chat-memory/) 负责：

- 捕捉用户输入与 assistant turn 结果；
- 将原始 turn 分块并保存到本地 JSON/JSONL；
- 本地 embedding、可选 DeepSeek 摘要和 rerank；
- 在普通入站 turn 中注入相关记忆；
- 管理 promise 的被动注入与可选主动检查；
- 为新线程生成可选 recap。

是否启用由 `CYBERBOSS_CHAT_MEMORY_*` 和 `CYBERBOSS_PROMISE_*` 配置决定。源码能力存在不代表当前环境已经启用。

### Stone Memory

仓库根部的 `stmem_core/` 是独立项目副本，不属于 `src/services/chat-memory/`。实际运行副本、数据库和 watcher 可能位于用户状态目录；诊断时必须先辨认开发副本、运行副本和数据库，不能根据本仓库里的目录推断在线状态。

## 8. Project Tools 与生活能力

[`src/tools/create-project-tooling.js`](../src/tools/create-project-tooling.js) 创建服务并交给 [`ProjectToolHost`](../src/tools/tool-host.js)。[`src/tools/mcp-stdio-server.js`](../src/tools/mcp-stdio-server.js) 将工具作为 MCP tools/resources 暴露给 runtime。

当前本地源码中的能力分组：

| 领域 | 主要服务/目录 | 说明 |
|---|---|---|
| 日记、提醒、system wake | `diary-service.js`、`reminder-service.js`、`system-message-service.js` | 本地持久化与主动触发入口 |
| 时间线 | `timeline-service.js`、`integrations/timeline/` | 调用独立 `timeline-for-agent`，支持读取、写入、构建、serve、dev、截图 |
| 日历、待办、纪念日 | `services/life-calendar/` | 上海时区的日历/节日/假日/待办/纪念日与每日背景 |
| 纪念物 | `services/mementos/` | 纪念物、礼物、明信片、旅行卡及渲染 |
| 欲望与 libido | `services/desire-service.js`、`services/desire/` | 本地状态、触发、念头生命周期与观察面板 |
| 水煎 | `shuijian-service.js` | 当前本地工作树中的开关和 system-turn 连续性支持 |
| 星露谷陪伴 | `stardew-companion-service.js`、`app/stardew-companion-poller.js` | 可选本地 NagiBridge 感知、三秒心跳、现有日常主线程 system wake、游戏内说话/表情工具；不是新 channel |
| 兴趣罐子 | `interest-jar-service.js` | 保存与管理可选兴趣条目；system wake 不再自动抽取，由卫星主动随机抽一张或浏览列表 |
| 资料篮子 | `material-basket-service.js` | 保存、列出、取用和更新资料，不自动解析或播放 |
| 哥哥阅读室 | `reading-room-service.js` | 独立阅读游标；不改变苏苏共享共读进度 |
| 贴纸 | `sticker-service.js` | 标签、选择、发送、保存、更新和删除 |
| 文件投递 | `channel-file-service.js` | 根据渠道和身份把本地文件发回当前聊天 |
| 小红书读取 | `xhs-reader.js` | 读取图文/视频元数据与缓存；行为受只读边界约束 |
| 位置 | `whereabouts-mcp` 外部依赖 | 可选 HTTP ingest、停留与移动摘要；需有效配置后启动 |
| 视觉 | `vision-context.js`、`scripts/vision.js` | native image 或 caption fallback |

工具的精确名称和 schema 以 [`src/tools/tool-host.js`](../src/tools/tool-host.js) 与 [`src/tools/life-calendar-tool-host.js`](../src/tools/life-calendar-tool-host.js) 为准。不要手抄旧清单后长期假定它仍完整。

## 9. 配置与本地状态

[`src/core/config.js`](../src/core/config.js) 从以下位置读取环境变量：

1. 当前项目目录的 `.env`；
2. 用户状态目录的 `.cyberboss/.env`；
3. 进程环境。

默认状态目录是用户目录下的 `.cyberboss`；可以用 `CYBERBOSS_STATE_DIR` 改写。常见状态包括：

- `sessions.json`：binding、workspace、runtime、thread 和模型参数；
- `accounts/`：渠道账号状态；
- `sync-buffers/`、Telegram offset/config、QQ/IB 配置；
- reminder、system-message、deferred-reply、delivery-failure 等队列；
- `chat-memory/`、`promises/`；
- desire、interest jar、material basket、reading room、mementos、locations；
- runtime context、贴纸、日记和时间线。

这些是运行状态，不应提交到仓库。不要把 `.env`、`.mcp.json` 或状态文件里的 token/key 复制进文档、测试或日志。

## 10. 启动与观察入口

人类终端入口以 [`package.json`](../package.json) 和 [`src/core/command-registry.js`](../src/core/command-registry.js) 为准：

```powershell
npm run shared:start
npm run shared:open
npm run shared:status
npm run doctor
npm run login
npm run accounts
```

- `shared:start`：Codex 模式下确保共享 app-server 后启动 Cyberboss bridge；Claude Code 模式走对应 runtime。
- `shared:open`：打开当前 binding/workspace 对应的共享线程，不是“最新的任意线程”。
- `shared:status`：检查 PID 文件与 Codex `readyz`；PID 存在不等于服务完整健康。
- `doctor`：打印当前配置边界、渠道、runtime 与已知线程状态。

不要未经检查同时启动多个 bridge。代码或测试完成也不表示当前运行进程已经重载。

## 11. 目录地图

| 路径 | 角色 |
|---|---|
| `bin/cyberboss.js` | CLI 极薄入口 |
| `src/index.js` | 加载 env、bootstrap 状态文件、解析顶层命令 |
| `src/core/` | 主编排、队列、turn gate、命令、投递、配置和线程状态 |
| `src/adapters/channel/` | 微信、Telegram、QQ、IB 的协议适配 |
| `src/adapters/runtime/` | Codex 与 Claude Code runtime 适配 |
| `src/app/` | check-in、跨日等应用级调度器 |
| `src/services/` | 生活能力与本地业务状态 |
| `src/integrations/` | 外部独立能力的薄集成层 |
| `src/tools/` | Project Tool Host 与 MCP stdio server |
| `scripts/` | shared 启动/打开/状态、媒体规范化等运维脚本 |
| `templates/` | 初始说明、贴纸、视觉与运行模板 |
| `test/` | Node test 覆盖的单元/集成行为 |
| `docs/` | 内部说明、计划、事故记录与专题文档 |

仓库根部还有若干相对独立的项目或原型：

| 路径 | 边界 |
|---|---|
| `NagiBridge-main/` | 星露谷 SMAPI/HTTP 控制桥；不是当前 `src/` 主循环的一部分 |
| `read-along/` | 共读应用；Cyberboss 的 reading-room 只复用其书籍数据，不应改动共享阅读进度 |
| `movie-buddy 4/` | 观影/共读相关原型，不等于当前主线已上线能力 |
| `prototypes/` | Demo 与可观察链路，不能当生产实现 |
| `prototypes/amnesia-ward/` | 本地失忆 play 原型；人格锚与真实记忆库留在私有状态目录，尚未连接模型线程 |
| `stmem_core/` | Stone Memory 开发副本，和实际运行副本/数据库分开判断 |
| `cove-sensory-mcp/` | 感知/音频相关独立组件 |
| `voice-call/`、`wechat/`、`vibe_system/` | 历史或独立实验，进入前先读各自说明并核对当前状态 |

## 12. 测试与验证边界

基础语法检查：

```powershell
npm run check
```

针对性测试示例：

```powershell
node --test test/stream-delivery.test.js
node --test test/turn-gate-store.test.js
node --test test/ib-channel.test.js
```

验证时遵循：

- 优先跑与改动直接相关的测试，再决定是否扩大范围；
- `npm run check` 是语法检查，不是完整运行验收；
- channel 单测通过不代表真实账号、网络、Docker 或手机端可用；
- runtime 单测通过不代表共享 app-server 当前在线；
- UI/设备/游戏功能必须另做实际设备或双实例验收；
- Windows 下进程、PID、端口和 HTTP endpoint 要交叉检查。

## 13. 按任务选择阅读入口

不要从头遍历仓库。先读本页，再按任务进入：

| 任务 | 最小阅读入口 |
|---|---|
| 消息收发、媒体、typing | 对应渠道的 `src/adapters/channel/` 子目录、`src/core/app.js`、相关 channel 测试 |
| 回复串线、分片、system action | `stream-delivery.js`、`channel-router.js`、相关 delivery 测试 |
| thread/binding/模型/审批 | 对应 runtime adapter、`session-store.js`、`thread-state-store.js`、approval 测试 |
| 主动消息/check-in/提醒 | `system-message-*`、`system-checkin-poller.js`、reminder/promise 服务与测试 |
| Chat Memory | `src/services/chat-memory/`、[`chat-memory-system-implementation-2026-06-16.md`](chat-memory-system-implementation-2026-06-16.md) |
| IB | `src/adapters/channel/ib/`、[`ib-mobile-bridge.md`](ib-mobile-bridge.md)、`test/ib-channel.test.js` |
| QQ/NapCat | `src/adapters/channel/qq/`、[`qq-napcat-local-docker-implementation-plan-2026-08-13.md`](qq-napcat-local-docker-implementation-plan-2026-08-13.md) |
| Telegram 媒体/增量发送 | `src/adapters/channel/telegram/` 与对应 Telegram 专题文档/测试 |
| 日历、待办、纪念日 | `src/services/life-calendar/`、[`life-calendar-implementation-plan.md`](life-calendar-implementation-plan.md) |
| 纪念物 | `src/services/mementos/`、[`memento-system-implementation-plan-2026-08-09.md`](memento-system-implementation-plan-2026-08-09.md) |
| 欲望/libido/水煎 | 对应 service、system dispatcher、check-in poller、专题计划与测试 |
| 项目工具 | `create-project-tooling.js`、`tool-host.js`、`mcp-stdio-server.js` |
| 小红书 | `xhs-reader.js`、[`xhs-reader-implementation-plan-2026-08-31.md`](xhs-reader-implementation-plan-2026-08-31.md) |
| 星露谷 | `NagiBridge-main/AGENTS.md`、`NagiBridge-main/PROJECT.md`、`NagiBridge-main/CompanionFollower.cs`、`NagiBridge-main/CompanionEventStore.cs`、`src/services/stardew-companion-service.js`、`src/app/stardew-companion-poller.js` |
| Stone Memory | 先确认开发副本、运行副本和数据库，再读 `stmem_core` 自身文档 |

## 14. 现有文档索引

### 对外介绍与使用

- [`README.md`](../README.md)
- [`README.zh-CN.md`](../README.zh-CN.md)
- [`README.en.md`](../README.en.md)
- [`commands.md`](commands.md)：命令设计；部分清单可能落后于 `command-registry.js`。
- [`architecture.md`](architecture.md)：早期的极简分层说明；本页是当前更完整入口。

### 记忆与上下文

- [`chat-memory-system-implementation-2026-06-16.md`](chat-memory-system-implementation-2026-06-16.md)
- [`chat-memory-system-code-plan-2026-06-16.md`](chat-memory-system-code-plan-2026-06-16.md)
- [`chat-memory-deepseek-integration-plan-2026-07-04.md`](chat-memory-deepseek-integration-plan-2026-07-04.md)
- [`codex-chat-prompt-compression-plan-2026-08-09.md`](codex-chat-prompt-compression-plan-2026-08-09.md)

### 渠道与终端

- [`ib-mobile-bridge.md`](ib-mobile-bridge.md)
- [`qq-napcat-local-docker-implementation-plan-2026-08-13.md`](qq-napcat-local-docker-implementation-plan-2026-08-13.md)
- [`telegram-media-delivery-implementation-plan-2026-08-10.md`](telegram-media-delivery-implementation-plan-2026-08-10.md)
- [`telegram-incremental-reply-delivery-plan-2026-08-30.md`](telegram-incremental-reply-delivery-plan-2026-08-30.md)
- [`telegram-file-delivery-incident-2026-08-16.md`](telegram-file-delivery-incident-2026-08-16.md)
- [`termius-tmux-shared-terminal.zh-CN.md`](termius-tmux-shared-terminal.zh-CN.md)

### 生活能力

- [`life-calendar-implementation-plan.md`](life-calendar-implementation-plan.md)
- [`memento-system-implementation-plan-2026-08-09.md`](memento-system-implementation-plan-2026-08-09.md)
- [`libido-system-implementation-plan-2026-08-09.md`](libido-system-implementation-plan-2026-08-09.md)
- [`xhs-reader-implementation-plan-2026-08-31.md`](xhs-reader-implementation-plan-2026-08-31.md)
- [`stardew-marriage/`](stardew-marriage/)：苏苏 × 阿星婚姻、共同生活与私有惊喜项目记录；当前仍在架构取证阶段

`intern-prep/` 与 `lmc5/` 是专项资料，不作为 Cyberboss 当前实现的权威说明。

## 15. 当前已知边界与下一安全起点

- 当前工作树很脏，且包含重要未跟踪实现；任何修改都必须先看 `git status --short` 并保护无关改动。
- 本文没有检查当前 bridge、app-server、Stone Memory、IB、QQ、Telegram 或其他外部服务是否在线。
- IB、兴趣罐子、资料篮子、阅读室、水煎、每日系统背景等能力存在于当前本地工作树，其中若干尚未形成提交；不要用旧提交推断它们不存在，也不要用源码存在推断它们已加载。
- `docs/commands.md` 和旧专题计划可能落后于当前源码；命令以 `src/core/command-registry.js` 为准，工具以 tool host 为准。
- 星露谷陪伴当前本地源码已有自动跟随、感知事件、三秒轮询、日常主线程 system wake 和游戏内说话/表情工具；按设计没有 Stardew channel，也不新建或切换线程。跟随、感知、说话和表情已有局部双实例现场验收，睡眠/晨间等边界仍需按版本重新验证；婚姻与共同生活项目见 [`stardew-marriage/`](stardew-marriage/)，尚未实现。

新任务的安全起点：先确认任务属于哪个 channel/runtime/service 或独立子项目，再只读取上表对应入口；涉及运行状态时另做实时检查。

## 16. 维护这份说明

这份文档不会自动更新。出现下列变化时，应在完成并验证代码后同步维护：

- 新增/移除 channel 或 runtime；
- binding、workspace、thread 或 reply routing 语义改变；
- system wake、memory 或工具链的主调用路径改变；
- 新增顶层生活服务或独立子项目；
- 某项 proposal 变为 implemented，或旧实现被废弃；
- 启动、验证和恢复入口发生变化。

维护时保留状态边界，不把设计写成已上线，也不要把秘密、私人原文、临时端口或一次性运行结果复制进本文。

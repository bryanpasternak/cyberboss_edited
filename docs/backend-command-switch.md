# 后台命令切换与上下文接口

2026-12-14。已关联到同一身份、同一工作目录的微信、Telegram、QQ 共用聊天账本和后台选择。在任一端切换，其他端随之切换，每轮回复仍回到该轮来源渠道。可选原版 Codex、DeepSeek Codex 和 [GPT-5.6 Sol API](gpt-backend.md)。GPT 已通过离线模拟验证，尚未接入 Stone Memory 或 TG 按钮。

## 使用

安装项目依赖，双 Codex 使用 `CYBERBOSS_HANDOFF_CODEX_ENABLED=true`。GPT 另设 `CYBERBOSS_HANDOFF_GPT_ENABLED=true` 和专用密钥，按量计费，默认带最近 50 条聊天。重启桥接后可使用以下命令。

```text
/backend
/backend codex
/backend ds
/backend gpt
/yes
/no
/stop
/backend codex new
/backend ds new
```

`/backend` 在微信、TG、QQ 显示相同的当前后台、显式配置的模型和忙闲状态。首次进入原生后台创建或接管线程，再次切回恢复该后台原线程，先补入它离开期间所有已关联渠道的聊天、决定和已完成工具结果。`new` 明确替换该共享会话的当前后台线程绑定，其他端也使用新绑定，原线程和共同记录继续保留。GPT 按轮从本地组装上下文，不支持 `new`，可用 `/backend` 查看人设、摘要和用量。

回复或审批中暂不能切换。普通新消息先保存，回复结束后继续处理。每轮开始时重新计算超时，单次切换和每轮处理默认各有 120 秒。切换中收到消息仅提示“切换中”，按既有约定不保存、不排队。切换失败保留原选择。恢复失败或补传确认丢失时保留绑定并显示错误，确认丢失时不盲目再次注入。

`/backend` 显示待处理条数。若上一轮失败，还有消息留在收件箱，切换成功时会提示数量。下次发普通消息时，由新选的后台按顺序处理这些消息，仍各自回到原渠道。已提交给模型的失败回合保留在历史里，不会自动重发。回退到 `default` 时暂存队列，等切回已注册后台再继续。

系统唤醒跟随该身份/工作目录最近使用的聊天路由和当前后台，忙时重排，`silent` 不投递到普通聊天；`send_message` 只投递正文。系统输入和普通用户输入分开执行。

### 多渠道共享边界

共享键沿用原有 SessionStore 的 canonical `workspaceId + accountId + senderId` 与工作目录，不再把渠道或外部聊天窗口加入后台选择键。共享不是按显示名或未经绑定的外部账号合并：TG/QQ 先经原有 `/link` 身份映射，未关联账号仍不能控制主会话；不同身份/工作目录保持隔离，IB 等独立 binding 也保持原边界。

一个共享会话只有一条后台操作队列。微信回复中收到 TG、QQ 消息时，按到达次序处理；仅将相邻且回复目标相同的输入合为一轮。每轮持久化来源渠道、收件人和 context token，普通回复、审批提示、错误通知以及 MCP 上下文都随这一轮的来源走。关联身份可从另一端 `/yes`、`/no` 或 `/stop` 控制同一活动线程，命令确认回复到发命令的一端。切换中“提示并忽略输入”的既有规则同时适用于三端。

旧版未部署的分渠道试用记录：根据当前入口、身份映射和已保存路由识别旧账本。只发现一份时复制到共享键，保留其线程 ID、事件序号、同步游标及待处理消息目的地；原文件保持不变。发现多份旧账本，或共享账本之外又发现一份未迁移记录时，显式提示先离线核对合并，停止该次入口处理；不自动覆盖、清空或重编号。未知历史群聊等无法由现有绑定发现的旧记录仍需在升级前盘点，多个版本不应同时写同一状态目录。

## 如何接入一个新后台

在 [后台注册入口](../src/adapters/backend/index.js) 按开关注册后台名和适配器。测试可向 `CyberbossApp(config, { backendAdapters, contextBuilders })` 传入两个 Map，前者替代默认注册表，后者按后台名提供上下文构建函数。后台名使用小写字母或数字开头，可含连字符、下划线。保留 `default`，已有后台名不要改作其他用途。

| 适配器模式 | 接口与行为 |
|---|---|
| `native`（兼容未声明模式的旧适配器） | 实现 `openThread`、`resumeThread`、`importHistory` 和 `sendTurn`。原生线程保留各自的 ID、同步进度和补传逻辑。可选 `assertIdle`、`collectHistory`。 |
| `local`（上下文由本地组装） | 声明 `contextMode: "local"` 并实现 `sendTurn`。可用 `prepare` 在切换前检查配置，失败不切换。无需原生线程，不支持 `new`。切入只记录历史位置，每轮组装上下文。 |

两种模式都可以提供 `model` 展示名称、审批接口 `hasPendingApproval` 和 `respondApproval`、停止接口 `stop` 和清理接口 `close`。活动回合通过 `signal` 取消。适配器需要在本轮结束前用 `onEvent` 报告助手消息或工具成果，完成后返回。原生后台以 `threadId` 接续，本地组装的后台接收 `context.messages` 和单独的当前 `input`。历史只作上下文，不能把已执行的操作当作新任务。渠道投递由应用负责，适配器应只取模型所需字段，避免把内部路由和工具上下文直接发给模型。

### 可选的分批滚动

以下为未来后台 `demo` 的通用示例。适配器可以声明 `contextDefaults` 和 `buildContext`。显式配置和应用注入的构建函数分别优先。GPT 有自己的[默认值、摘要与缓存策略](gpt-backend.md)，不影响 `codex` 和 `ds`。

```dotenv
CYBERBOSS_BACKEND_CONTEXT_JSON='{"demo":{"initialMessages":50,"rollAt":80,"batchSize":30}}'
```

- `initialMessages` 为切入时最多携带的历史消息数，默认 0。用户和助手各一条算两条。连续选择同一后台、重启都沿用上次切入位置，切走再切回会重新计算。
- `rollAt` 与 `batchSize` 一起设置。示例中，组装下一轮上下文时，每满 80 条就从窗口开头移出 30 条。省略两者则保留切入以来的聊天，不自动滚动。当前输入另传一次。修改环境变量后重启生效。
- [默认构建函数](../src/core/backend-context.js) 只取聊天的序号、角色和正文，过滤系统唤醒回合、工具事件和路由字段。移出窗口的记录仍在本地账本里。这里不生成摘要，也不限制 token 数量。
- 切入 `local` 时账本增加可选字段 `contextStart`，记录切入前的最后一个事件序号。切回原生或默认路径时移除。旧版双 Codex 账本无需迁移。

自定义构建函数可异步接收 `{ backendId, scopeId, workspaceRoot, signal, selectedAt, history, input, options }`，返回 `{ messages: [...] }`，可另附其他上下文字段。`history` 是本会话完整历史副本，`input` 是本轮输入副本，`options` 只含本后台配置。构建函数在本地运行，可用 `buildChatWindow` 计算近期窗口。构建失败或取消时当前输入仍在收件箱。参考 [独立上下文测试](../test/backend-context.test.js) 和 [模拟 API 与 Codex 往返测试](../test/codex-handoff.test.js)。

GPT 使用核心模块的 `buildRollingContext`，按切入位置筛选聊天、分批滚动、处理摘要范围重叠和历史字节预算。[近期操作提示](../src/core/backend-actions.js)单独生成，不送进摘要。需要复用这套规则的后台可传入各自的摘要存储和生成函数，返回空摘要时保留预算内的原文，抛错时保留待处理输入。GPT 仍负责请求模型、缓存、计费和读写本会话的摘要文件。其他后台可以继续使用简单的 `buildChatWindow`。

## 凭据和配置

两边分别启动自己的 app-server，均不继承旧 runtime 的 `CYBERBOSS_CODEX_ENDPOINT`。

| 后台 | 认证 | Codex home | 模型配置 |
|---|---|---|---|
| `codex` | 现有 ChatGPT 登录，启动时检查认证类型 | `CYBERBOSS_HANDOFF_CODEX_HOME`，或进程 `CODEX_HOME`，或用户 `.codex` | `CYBERBOSS_HANDOFF_CODEX_MODEL` / `CYBERBOSS_HANDOFF_CODEX_REASONING_EFFORT`，未设置时兼容原 Codex 配置 |
| `ds` | 专用 DeepSeek Key | `CYBERBOSS_HANDOFF_DS_HOME`，默认 `STATE_DIR/backend-runtimes/ds` | 默认 `deepseek-flash`、`high`、官方 Responses endpoint；可单独配置 |

home 必须彼此独立，不能相等、互相包含或通过已有符号链接/junction 指向同处。原版沿用已有 home 中的登录，DS 不复制其登录文件。进程启动参数固定 provider 和认证方式；DS Key 仅注入 DS 进程的专用环境变量，不放在命令行参数或模型目录。继承的通用 OpenAI/DeepSeek 模型凭据及桌面独有的两个 helper 标记从子进程环境移除，父进程和系统环境不变。

这是防止配置、认证和线程串用的运行隔离，不是不同操作系统用户或容器的安全边界。两边按授权共用工作文件和 Cyberboss 服务；同一 OS 用户下具备文件工具的进程仍可能访问该用户可读文件。

Windows 优先使用 PATH 上的原生 `codex.exe`，或在 `CYBERBOSS_CODEX_COMMAND` 中指定其绝对路径；隔离后台不通过 cmd/bat 包装器传递 TOML 参数，以免引号被重解析。无需执行会改写全局配置的一键 provider 安装脚本。

### 保存 DS Key

任选一种方式：

1. 在本机进程环境或未入库的 `.env` 中设置 `CYBERBOSS_HANDOFF_DS_API_KEY`，也兼容 `DEEPSEEK_API_KEY`。
2. Windows 用户执行：

   ```powershell
   powershell.exe -NoProfile -STA -File scripts/set-deepseek-key.ps1
   ```

   在密码框粘贴后保存。默认保存到用户 `.cyberboss/backend-secrets/deepseek.dpapi`，由当前 Windows 用户 DPAPI 加密。桥接在启动 DS 进程时解密到内存。若使用自定义状态目录，指定 `CYBERBOSS_HANDOFF_DS_KEY_FILE`，或给脚本传 `-CredentialFile`。运行服务的 OS 用户必须与保存者相同。

Key 不需要发送到聊天；加密文件和各后台运行目录已加入 Git 忽略。Key 缺失只阻止 DS 准备，原后台继续可用。环境变量有值时优先使用，替换密钥后重启桥接。脚本只负责收集/加密，不联网验证。

DS 自动生成仅含所选模型的文本能力目录；若需要自备完整模型元数据，可设置 `CYBERBOSS_HANDOFF_DS_MODEL_CATALOG`。自定义模型应同时检查上下文窗口和工具能力，不把默认元数据当作所有 DS 模型的保证。

## 聊天和工具连续性

- 共同账本、收件箱、各后台同步游标位于 `STATE_DIR/backend-handoff/`；原生事件和补传确认位于 `STATE_DIR/codex-handoff/`。
- 来源去重同时使用 backend ID 和原生事件 ID，同名原生线程/事件跨后台不会互相吞掉。
- 第一次选择时，若默认 runtime 是 Codex 且已有绑定，可以接管其原线程，并导入读取到的原生用户消息、回复和工具成果。原线程不可读取时显式报错，仍可用明确的 `new` 创建交接线程。
- 项目 MCP 工具随每个共享聊天挂载；工具上下文文件按后台和共享会话分开，每轮刷新实际工作目录、来源渠道和收件目标。工具进程每次调用重读上下文，避免渠道切换/重启/换线程后沿用旧目标。日记等服务仍使用共同 Cyberboss 状态目录。
- 新 transport 对已有线程显式 resume/claim；仅本连接创建/认领过的 loaded 线程可省略 resume。保留未发首条消息的空线程特殊情况。此为 Issue #2 的重连竞态回归修复方向。

## 第一阶段边界

- `/backend default` 是旧 runtime 回退入口，明确提示不参与双后台历史同步；Claude Code 等旧 runtime 尚未成为统一 adapter，其旧线程迁移不属于本次双 Codex验收。
- 当前 handoff 渠道入口支持普通文字；附件仍明确提示未接入，回复按整轮完成后发送。其他旧线程命令不转发到错误后台，`/help` 可用。
- 旧式原生历史接口可能缺工具明细；实时收到的成果会保存，但不能保证补回断线期间服务端未提供的细节。工具取消不撤销已发生的文件改动。
- Stone Memory 没有改造，也没有迁移数据库或 watcher。内置 Chat Memory 与 handoff 账本尚未统一；先以共同事件来源为后续多线程记忆适配保留依据。
- 不修改用户全局 Codex 配置、原登录、正式 bridge 或系统环境。代码完成与部署启用是两个步骤。

## 验证与回退

离线协议/应用测试：

```powershell
node --test test/backend-context.test.js test/codex-backend-profiles.test.js test/codex-handoff.test.js test/backend-handoff.test.js test/backend-multichannel.test.js test/codex-rpc-client.test.js test/codex-reconnect.test.js test/codex-approval.test.js test/system-inbound.test.js test/incremental-reply-buffer.test.js test/stream-delivery.test.js test/system-message-dispatcher.test.js test/tool-host.test.js test/command-cli.test.js test/qq-adapter.test.js test/weixin-chunks.test.js test/weixin-config-store.test.js test/telegram-chunks.test.js test/channel-file-service.test.js test/life-calendar-tool-host.test.js test/voice-tool-integration.test.js
node --test test/gpt-backend.test.js test/inner-monologue-service.test.js test/inner-monologue-tool-integration.test.js
npm run check
git diff --check
```

真实双后台验收（消耗现有账号额度；显式授权后运行）：

```powershell
node scripts/codex-backends-smoke.js --live --interactive
```

不带 `--live` 只显示说明。验收只创建临时工作目录和测试线程，不启动聊天渠道；默认拒绝审批，`--interactive` 才逐项提示。检查双方实际文件/命令成果、Codex → DS → Codex、重启后的原线程恢复、再次确认无重复补传。保留测试目录便于检查，里面可能有原生记录，不提交到 Git。

原 Codex → 模拟 B smoke 可用 `--live --shared` 加显式 `CYBERBOSS_CODEX_ENDPOINT` 验证共享服务路径。只有专门获准测试该 endpoint 时运行。

2026-12-12 本机 `codex-cli 0.174.0-alpha.17`：真实双后台测试通过，DS 文件修改与读取经逐项审批；双方重启后原线程保持，补传确认未重复。最初默认拒绝审批的尝试没有完成 DS 文件改动，不计为成功。另用假 Key 建立空 DS 线程，真实 MCP 启动为 ready，列出 63 个项目工具，包含日记和碎碎念；该检查没有模型请求或实际渠道发送。

双后台阶段相关自动测试 134 项通过；后续多渠道共享回归结果在交接记录中追加，包含真实微信/TG/QQ 消息归一化、身份映射、应用入口和 Codex RPC 适配代码，模型与出站网络仍为测试替身。它不代表三端手机实测，正式服务保持未部署。语法及差异检查通过；文档全树审计仍有旧文档/结构问题。接入配置参考 [DeepSeek Codex 官方说明](https://api-docs.deepseek.com/quick_start/agent_integrations/codex/) 和 [Codex 自定义 provider 文档](https://developers.openai.com/codex/config-advanced#custom-model-providers)，本机实际调用结果为运行验收依据。

试用异常时先用 `/backend` 查看状态，可切回 `codex` 或显式回退 `default`。需要完全停用时先切回 `default`，关闭 `CYBERBOSS_HANDOFF_CODEX_ENABLED` 和 `CYBERBOSS_HANDOFF_GPT_ENABLED` 并按原配置重启桥接，保留上述状态目录、原生线程和凭据文件。不要通过删除历史来恢复。

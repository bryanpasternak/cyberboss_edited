# Codex / DeepSeek Codex 命令切换

2026-12-12。基于 PR #1 的交接协调器。目标是同一聊天窗口手动切换两个真实 Codex 配置，保存聊天并恢复各自原线程。Stone Memory 多线程适配、TG 按钮、直接 API 后台留待后续。

## 使用

安装项目依赖，设置 `CYBERBOSS_HANDOFF_CODEX_ENABLED=true` 后重启桥接，再使用：

```text
/backend
/backend codex
/backend ds
/yes
/no
/stop
/backend codex new
/backend ds new
```

`/backend` 显示当前后台、显式配置的模型和忙闲状态。首次进入创建线程；再次切回恢复该后台原线程，先补入它离开期间的聊天、决定和已完成工具结果。`new` 明确替换当前绑定，原线程和共同记录继续保留。

回复或审批中暂不能切换；普通新消息先持久化，回复结束后继续处理。切换中收到消息仅提示“切换中”，按既有约定不保存、不排队。切换失败保留原选择；恢复失败或补传确认丢失时保留绑定并显示错误。确认丢失时不盲目再次注入。

系统唤醒跟随该身份/工作目录最近使用的聊天路由和当前后台，忙时重排，`silent` 不投递到普通聊天；`send_message` 只投递正文。系统输入和普通用户输入分开执行。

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
- 项目 MCP 工具随每个聊天挂载；工具上下文文件按后台和逻辑聊天分开，含实际工作目录、渠道和收件目标。工具进程每次调用重读上下文，避免重启/换线程后沿用旧目标。日记等服务仍使用共同 Cyberboss 状态目录。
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
node --test test/codex-backend-profiles.test.js test/codex-handoff.test.js test/backend-handoff.test.js test/codex-rpc-client.test.js test/codex-reconnect.test.js test/codex-approval.test.js test/system-inbound.test.js test/incremental-reply-buffer.test.js test/stream-delivery.test.js test/system-message-dispatcher.test.js test/tool-host.test.js test/command-cli.test.js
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

最终相关自动测试 134 项通过（上述命令加 `test/inner-monologue-tool-integration.test.js`、`test/voice-tool-integration.test.js`）。语法及差异检查通过；文档全树审计仍有旧文档/结构问题，详见交接记录。接入配置参考 [DeepSeek Codex 官方说明](https://api-docs.deepseek.com/quick_start/agent_integrations/codex/) 和 [Codex 自定义 provider 文档](https://developers.openai.com/codex/config-advanced#custom-model-providers)，本机实际调用结果为运行验收依据。

试用异常时先用 `/backend` 查看状态；可切回 `codex` 或显式回退 `default`。需要完全停用时关闭 `CYBERBOSS_HANDOFF_CODEX_ENABLED` 并按原配置重启桥接，保留上述状态目录、原生线程和凭据文件。不要通过删除历史来恢复。

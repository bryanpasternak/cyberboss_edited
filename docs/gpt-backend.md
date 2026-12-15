# GPT-5.6 Sol 试用

GPT 可以通过 `/backend gpt` 接手文字聊天和已有的系统唤醒。默认关闭。它使用独立的 OpenAI API 密钥，按请求计费。当前完成了模拟 API 和模拟渠道验证。真实账号的模型权限、网络、缓存效果和回复风格要在运行机确认。

## 第一次试用

1. 在运行桥接的 Windows 用户下，从项目根目录运行下面第一行，在弹窗里保存专用密钥。第二行可选，会发一次**付费**连通性请求，只发基础提示和固定测试句，不启动聊天、不带人设、历史或工具。看到“已返回有效文本”表示接口可用。去掉 `--live` 只显示说明。

```powershell
powershell -NoProfile -File .\scripts\set-deepseek-key.ps1 -Provider GPT
node scripts/gpt-handoff-smoke.js --live
```

默认密钥文件是 `%USERPROFILE%\.cyberboss\backend-secrets\gpt.dpapi`。脚本名沿用旧版，必须带 `-Provider GPT` 才写 GPT 文件。自定义状态目录时给保存脚本传 `-CredentialFile` 指向该目录下的 `backend-secrets\gpt.dpapi`，或设置同一路径的 `CYBERBOSS_HANDOFF_GPT_KEY_FILE`。也支持 `CYBERBOSS_HANDOFF_GPT_API_KEY`，优先于密钥文件。无需设置通用 `OPENAI_API_KEY`。辅助脚本只读进程环境，若配置仅在项目 `.env`，用 `node --env-file=.env scripts/gpt-handoff-smoke.js --live` 等方式显式加载。不要把密钥填进聊天、示例文件或提交。

2. 保持原桥接、渠道和默认 runtime 能正常启动。在本地 `.env` 里启用需要的后台，重启桥接。沿用原来的 Codex 配置或要切回 Codex 时保留第一行。GPT 对话本身不创建原生线程。

```dotenv
CYBERBOSS_HANDOFF_CODEX_ENABLED=true
CYBERBOSS_HANDOFF_GPT_ENABLED=true
CYBERBOSS_HANDOFF_GPT_PERSONA_ENABLED=false
```

3. 在已关联聊天发 `/backend codex`，说“周六看电影”。发 `/backend gpt` 后查询 `/backend`，应看到 `gpt-5.6-sol`、人设状态、SM 记忆 0 条和待处理数。问“刚说哪天做什么？改到周日吧”。再切 `/backend codex` 问“最后定哪天？”。检查是否接得上，以及原生线程有没有保留。`/backend` 查看的用量属于当前会话、上海当天。切换和查询本身不发 GPT 请求，普通消息和后台唤醒会触发请求。

**传给 OpenAI 的内容**包括基础提示、已启用的人设、可用工具定义、配置范围内的聊天和短期摘要、当前输入或唤醒正文、近期日记与碎碎念等操作提示及本轮工具交互。默认带最近 50 条聊天，已关联的多个渠道共享。旧记录可能含私密文字。若不想带切换前的聊天，首次切入前将下方的 `initialMessages` 改为 0。等待处理的消息仍会由选定的后台接手。想完全避开真实聊天可只运行连通性检查。

### 用同一个 TG 窗口验收交接

在使用本版代码的桥接上，确认 TG 已绑定、双 Codex 和 GPT 已启用，保留默认历史窗口。以下试验会产生模型用量并可能写入真实日记、向当前 TG 发送碎碎念。用方便辨认的测试内容，等每轮结束再切换。

1. 发 `/backend gpt`，约好周六看电影。切到 `/backend codex`，把时间改到周日，请它用项目日记工具记录一次。先在本地确认确实写入。
2. 切回 `/backend gpt`，问“最后定了哪天？日记写过了吗？只回答，不要再写”。预期答周日且已记录，日记没有多一条。若提示未确认，先核对实际结果。想验证来自工具的状态，可让 Codex 写完后只回复“收到”。
3. 在 GPT 下请它发一条新的测试碎碎念，看到 TG 折叠消息后切回 `/backend codex`。问它刚做了什么，检查原线程仍能接上、碎碎念只收到一次。这里使用 `/backend codex`，`/backend default` 仍是旧路径。

## 用旧线程中熟悉的人设

基础提示可以独立运行。GPT 默认不打开 `weixin-instructions.md`、操作说明、日记原文或 SM 数据库，也不会额外附上日历背景。旧版 Codex 首轮可能由人设文件、操作说明、开场记忆和第一句话拼成。新版会从可识别的旧版首轮提取用户那句话，过滤已知的刷新和交接指令。自定义 SM 格式或聊天中已经说出的隐私无法通用识别。

如果家里的旧线程已经由 Codex 交接入口接管，可以在运行机本地提取一份候选草稿。

1. 切到 GPT 后从 `/backend` 看会话编号。在项目根目录运行 `node scripts/gpt-persona-draft.js --export 会话编号`。只有一份账本时可省略编号。若自定义了 `CYBERBOSS_STATE_DIR`，确保脚本使用同一个目录。
2. 打开脚本提示的 `persona.draft.md`。它只尝试提取已导入的当前 Codex 线程最后一次标准刷新或开场设定。人设和操作说明之间没有可靠标记，请只保留希望发给 OpenAI 的人设，另存为同目录的 `persona.md`。已有草稿不会被覆盖。找不到标准开场时，可以从自己的原始资料中选取人设，按提示路径手动保存。仅在对话中逐渐形成的语气无法由脚本完整恢复。
3. 设置 `CYBERBOSS_HANDOFF_GPT_PERSONA_ENABLED=true` 并重启。`/backend` 应显示“已加载本会话的 GPT 人设”。每个会话单独读取 `STATE_DIR/backend-handoff/gpt/<完整会话编号>/persona.md`。文件缺失、空白、不可读或开关关闭时只用基础提示。人设太长可能触发请求字节上限。草稿永远不会自动发送。

## 聊天、摘要和费用

可在本地 `.env` 中覆盖以下任意字段，重启后生效。示例为试用默认值。

```dotenv
CYBERBOSS_BACKEND_CONTEXT_JSON={"gpt":{"initialMessages":50,"rollAt":80,"batchSize":30,"summaries":true,"summaryLimit":5,"maxHistoryBytes":64000,"maxRequestBytes":160000,"cache":true,"stableTtl":"12h","effort":"medium"}}
```

- 切入时取最多 50 条历史原文，一问一答算两条。再次选择同后台和重启保留切入位置。达到 80 条或历史过长时，从最早的 30 条开始整理，尽量到一次答复结束再切分。当前输入单独附一次。`rollAt` 必须大于 `initialMessages`，`batchSize` 取 1 到 `rollAt`。
- 通过同一 Sol 模型的低推理强度额外请求生成短期摘要，每次只发该批原文和摘要要求，不带人设或工具。最多附上最近 5 份互不重叠的摘要，切回时与原文重叠的摘要让位给原文。摘要可能失真。`summaries:false` 只滚动原文窗口。摘要失败保留原始记录，下轮再尝试。摘要请求遇到 401、403、429 时停止本轮，保留待处理输入。超出历史预算时优先保留最近原文，`/backend` 提示省略数。整次请求超过上限会在联网前拒绝该请求。两个上限按 UTF-8 字节计算，不能充当金额上限。
- [提示缓存](https://developers.openai.com/api/docs/guides/prompt-caching) 对固定开头请求 12 小时，对对话部分请求 30 分钟。短前缀可能达不到 1,024 tokens 的缓存门槛，写入也有费用。`stableTtl` 可改成 `30m`，`cache:false` 关闭提示缓存。摘要请求不使用提示缓存。`store:false` 不代表服务端零留存，参见 [OpenAI 数据说明](https://developers.openai.com/api/docs/guides/your-data)。
- 费用按返回的用量和 [GPT-5.6 Sol 标准价格](https://developers.openai.com/api/docs/models/gpt-5.6-sol) 估算。摘要、唤醒和每次工具回传均可能单独计费。未收到响应的请求可能未计入，实际以供应商账单为准。缓存命中和节省金额没有实测。
- 完整聊天和已完成工具事件留在原共享账本，GPT 目录单独存 `summaries.json`、`usage-日期.json` 和 `effects/` 回执。切回原生后台会按现有规则补传事件，可能包含日记和碎碎念正文。GPT 摘要不会写成聊天或 SM 每日记忆。`conversationRows(history, afterSeq)` 是以后按会话和序号增量读取聊天的入口。本版不调用 SM，不更改旧监听器，也不提供原文搜索。

## 夜间和故障

已有系统唤醒跟随当前后台，不新增定时任务。GPT 可以写本地日记。只有当前目标为匹配的 Telegram 聊天时，才提供折叠碎碎念工具。想试夜间碎碎念，可睡前在 TG 发 `/backend` 并保持该渠道最后活跃。模型自行决定是否使用工具。普通回复可保持静默。

GPT 每轮最多接收 5 条近期操作提示，按账本记录顺序排列。补读的工具结果可能延迟。切换前的项目日记、TG 碎碎念只带时间和“已写日记”“已发送碎碎念”或“结果未确认”等状态，提示里不含原始参数、正文、文件路径和收件信息。当前这段 GPT 会话内的碎碎念和主动消息仍可带前 500 个字符。普通聊天里已经提及的内容仍按聊天窗口处理。

`initialMessages:0` 同时排除切换前的操作提示。只识别账本中已有的项目工具记录，直接用命令写文件或原生服务漏报的结果可能无法识别。切换和读取记录不会调用工具。不同新消息仍可能触发新的工具调用，不能仅凭交接提示保证模型绝不重复操作。

没有密钥时切换失败并保留原选择。密钥失效、模型权限、网络、限流或余额问题可能到第一次请求才暴露。`/stop` 取消等待，已执行的工具和已产生的费用不会撤销。遇到工具结果不确定时先核对日记或 TG，系统不会盲目重复执行同一轮工具。可以切回 `/backend codex` 或 `/backend default`。停用前先切走，再关闭 GPT 开关并重启，保留账本。更多细节见[后台切换说明](backend-command-switch.md)。

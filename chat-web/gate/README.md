# 单人配对聊天 · Windows 试用

本目录将 PR #4 的手机页面接入 PR #1 的 GPT 后台。它是**单用户、单浏览器**的独立入口：只运行一个网页服务，不需要启动 Codex、微信或 Telegram 桥接。普通 `npm run dev` 和 `npm run build` 继续使用虚构消息。两个版本分别产出 `dist` 和 `dist-paired`，不要将任一目录交给公共静态托管代替登录服务。

会话模块与可选新版 SM 参见[接口和数据边界](SESSION.md)。

## 先离线验证

使用 Windows、Node 24.14+ 和 npm，从仓库根目录执行：

```powershell
cd chat-web
npm ci
npm test
npm run build:paired
node --test gate/*.test.cjs gate/modules/*.test.cjs
```

`npm run test:paired` 包含配对版构建、服务端测试和一次本机 HTTPS 浏览器测试。后者需要 Edge（可用 `CHAT_TEST_BROWSER` 指定 Chrome）和 Git for Windows 自带的 OpenSSL 或 PATH 上的 OpenSSL。使用临时证书、虚构回复和隔离数据库，不连接真实账号、不调用付费模型。服务端直接引用仓库内的 GPT 适配器，请保留完整仓库结构。

## 启用真实 API

1. 在运行网页服务的同一个 Windows 用户下登录 Tailscale。首次使用参考 [Funnel 官方说明](https://tailscale.com/docs/features/tailscale-funnel)，确认愿意开启公网入口及 HTTPS。只有配对页应公开，网址本身不是凭据。
2. 在 `chat-web` 目录运行以下命令，在本机窗口输入 GPT 密钥。已有专用密钥可跳过。也支持服务进程环境变量 `CYBERBOSS_HANDOFF_GPT_API_KEY` 或 `CYBERBOSS_HANDOFF_GPT_KEY_FILE`，不自动载入仓库的 .env。

```powershell
powershell -NoProfile -File ..\scripts\set-deepseek-key.ps1 -Provider GPT
```

3. 可选：将服务进程的 `CYBERBOSS_CHAT_WEB_CONTEXT_FILE` 设为仓库外一个经过确认的 UTF-8 .md 或 .txt 文件的绝对路径。文件可包含希望使用的人设及手工选出的背景，重启时加载，按开发者消息每轮发给 OpenAI。仅使用可信、已检查的文本。默认只用基础提示，不会自动读取工作区、AGENTS.md、SM 或其他渠道的记录。
4. 在 `chat-web` 中双击 **Start-Phone-Chat.cmd**。脚本会启动仅监听 127.0.0.1:45871 的服务，并通过 Funnel 的 HTTPS 443 转发这个端口。它会检查已有共享，遇到冲突时先核对 `tailscale serve status --json`；首次授权尚未完成时检查本机 funnel 日志，完成授权后重试。此操作不会设置开机自启。
5. 双击 **Pair-Phone.cmd**，在手机常用浏览器访问电脑显示的地址，输入八位配对码。十分钟内有效，最多尝试五次。生成新码只替换待用码，成功配对才会替换上一浏览器。浏览器会话有效期 30 天。换浏览器或在微信内置浏览器重新配对，原浏览器下一次请求就会失效。所有获准的浏览器接续同一份记录。
6. 左上角 →「设置」→「用量与设备」可查看今日用量、退出。手机不在身边时在电脑上运行 **Revoke-Phone.cmd**，按提示确认。运行 **Stop-Phone-Preview.cmd** 关闭本次 Funnel 和网页服务，关闭后从手机确认无法再访问。退出或停服均不会清空历史。

## 独立运行目录

服务进程可通过 CYBERBOSS_WEB_STATE_DIR 指定聊天、配对和用量目录，用 CYBERBOSS_WEB_SM_DATA 指定新版 SM 的独立数据父目录（其中包含 memory-gateway），CYBERBOSS_SM_ROOT 只定位 SM 源码。使用仓库外的绝对路径；启动、配对、撤销和记忆管理共用同一组配置。迁移先备份、验证后再切换，不允许两个运行实例并行写入。构建时 CHAT_WEB_PUBLIC_TITLE 仅用于界面显示，属于浏览器可见信息，不能放秘密。

## 数据与费用

- 只有主动发消息才调用付费 API。模型为 GPT-5.6 Sol，默认推理强度 medium，使用适配器现有的缓存设置和费用估算。上层发送固定提示、可选背景和按设置选取最近的成功对话（默认 25 轮，可自定义非负整数），受字节预算限制。默认不做付费摘要、工具调用、自动唤醒、后台切换。可在单独配置后开启新版 SM 原文归档与回读，挖掘须在本机手动调用。
- 网页分配消息 ID；服务端先记账再生成回复。重复 ID 查询已有结果，不重发已接收请求。刷新页面会查询已接收的未完成消息，尚在浏览器排队的草稿不持久化。掉线时已发给供应商的请求仍可能计费。每次只处理一条新请求，每分钟最多 12 条，无每日费用上限。按上海日期统计网页会话用量，金额以供应商账单为准。
- `%LOCALAPPDATA%\Cyberboss\ChatWeb` 下保存配对校验、网页聊天原文和用量。聊天数据库未另行加密，请按私人文件保护；不要上传数据库、凭据、运行日志、真实网址或个人背景。密钥保留在服务端；浏览器只接收聊天展示内容、状态及用量。
- 登录使用 Secure、HttpOnly 的主机 Cookie。服务端校验请求主机、写入来源和会话；只提供配对构建中列入清单并核验摘要的静态资源。公网转发只指向此服务，不指向 Vite、项目目录或管理端口。

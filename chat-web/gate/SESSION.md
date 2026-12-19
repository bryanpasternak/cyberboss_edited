# 会话设置 v1

适用：单人配对网页。服务端 [chat.cjs](chat.cjs) 管理会话；[session.cjs](modules/session.cjs) 负责选取和归档策略。此接口设置当前网页会话，不是原生线程切换接口。保留 /api/history、/api/chat、/api/turn/:id 和 /api/usage 的含义。

## 在配对浏览器里使用

GET /api/session，带 X-Cyberboss-Web: 1 和原配对 Cookie。示例（虚构状态）：

```json
{
  "profile": {
    "pairs": 25, "effort": "medium",
    "legacy": true, "shared": true, "archive": true,
    "carry": false, "note": ""
  },
  "available": true, "pending": 0, "archived": 3, "latest": 1797600000000,
  "warning": false, "syncing": false, "selected": 2, "total": 2
}
```

POST /api/session 要求同源、同一请求头和 application/json。**只发上述 profile 对象本身**，七个字段均需提供。200 返回完整状态。400 为字段缺失、类型、值域或多余字段错误，401 需重新登录，403 来源或请求头不符，409 为未配置 SM 却要求读写，413 请求太大，415 格式错。旧服务的 404 仅表示没有面板，保留聊天。读写设置不调用模型。保存时替换整份配置，只影响之后进入服务端的新一轮；客户端保存失败保留草稿。

| 字段 | 含义 |
| --- | --- |
| pairs | 可自定义的非负安全整数（Number.isSafeInteger），表示最近完整对话的轮数上限。0、6、12、25 仅是快捷值；7、18、37 等同样可用。字节超限时只带能容纳的最近完整轮次。0 不删除记录。 |
| effort | low / medium / high / xhigh，网页 GPT 的推理强度，独立于挖掘模型。 |
| legacy | 携带已配置的固定背景。通用版为可选的本机背景文件。 |
| shared | 携带新版 SM 的已生成长期记忆；不把整份档案逐轮发给模型。 |
| archive | 本轮成功后异步复制原文到新版 SM。关闭期间的回合保留网页历史，再打开也不补录。已入队的归档继续完成。 |
| carry / note | 带入交接便签与便签正文（0–600 个 UTF-16 单元）。只存在网页设置里；关闭保留草稿，清空并保存可删除。便签作为背景，不另当用户消息写入 SM。 |

available 表示配置了 SM。archived、pending 分别为确认归档与等待归档的网页轮数；latest 为最后确认时间（Unix 毫秒或 null）。syncing 代表正在刷新，warning 表示上次导入或读取失败。selected/total 代表最新读取块选中的摘要数和已提炼的摘要总数，不是原文条数。关闭 shared 不影响计数。返回中没有 SM 正文、目录或模型凭据；便签仅供已配对用户编辑。

## 运行与验证

- 原网页服务无 SM 也能独立运行。接入时先在 Windows 进程环境设置 CYBERBOSS_SM_ROOT 为 [Stone Memory 1.2.1](https://github.com/wanyu445/stone_memory/tree/a886d20c41384f135bbd5df990307b68acdd2676) 的受信任本地源码绝对路径，并在该目录装好依赖。数据位置由 [local.cjs](modules/local.cjs) 单独划定。SM 子进程的用户根、临时目录、配置和数据库与日用 SM 分离。
- 在 chat-web 目录执行 `node gate/modules/admin.cjs init` 建立独立目标。在启用共享的首次启动前决定旧记录范围：明确同意导入所有已成功对话才运行 `node gate/modules/admin.cjs backfill`。未授权历史导入使用新消息模式；已选择的逐轮写入策略不会被补录覆盖。
- `node gate/modules/admin.cjs status` 只输出统计。网页用独立出站队列按序归档；恢复后校验导入指纹、数量和确认号。仅投影成功的双方原文，排除系统注入和失败回合。失败时保留队列与原始历史，定期重试，不会重发模型请求。
- 挖掘是单独的本机动作。运行 `node gate/modules/admin.cjs mine 2026-12-17` 时将示例日期改为已导入日期。该操作会将该日对话提交到已登录的 Codex CLI（gpt-6.2-sol / high），占用订阅额度，校验候选后发布到独立 SM；不提供网页远程挖掘，不定时挖掘。新摘要在重新读取后可用。读取策略按时间倒序选至多 32 条、正文合计至多 12000 字节，排除隐藏项，粗摘要使用粗粒度文本，选中后按时间正序注入。
- 在 chat-web 下运行 `node --test gate/*.test.cjs gate/modules/*.test.cjs`。设置 CYBERBOSS_SM_ROOT 可在独立临时目录验证真实 CLI，不请求模型。配对前端验证另见 [配对说明](README.md)。

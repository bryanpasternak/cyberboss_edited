# 默认关闭的新惊喜 runtime coordinator

日期：2026-11-03

## 结论

Cyberboss 源码现在有一个默认关闭的新惊喜 runtime。它复用既有 `StardewCompanionPoller`，从同一轮 snapshot/event 构建触发 context，只在接收角色明确、实例 `worldReady:true` 且 URL 为 loopback HTTP 时调用现有 dialogue/mail delivery adapter。

这证明的是源码接线和离线 fake bridge 行为，不是已安装、已启用或真实游戏投递成功。

## 实现证据

- `src/services/stardew-marriage-surprise-runtime.js`
  - 默认关闭；私有目录和接收角色不明确时 fail-closed。
  - `target` 与唯一 `companion` 必须显式选择，不从邮件 runtime 或端口顺序继承。
  - 复用 `buildStardewMarriageSurpriseContext`、`StardewMarriageSurpriseCoordinator`、dialogue adapter 与 mail adapter。
  - 同一进程内，同一事件 occurrence 完成投递或确认无候选后不会重复处理；失败按配置间隔保留同一 key 重试。
  - 对外结果只保留 ID、kind、key、原因和错误，不复制私有 payload。
- `src/app/stardew-companion-poller.js`
  - 在普通陪伴 wake 判定前调用 mail runtime 与 surprise runtime。
  - 没有新建 channel、thread、端口扫描器或第二个 poller。
- `src/services/stardew-companion-service.js`
  - `waiting` 候选现在携带当前 recent event batch，使没有普通聊天唤醒时的事件仍可供默认关闭 runtime 使用。
- `src/core/config.js`、`.env.example`、`src/tools/create-project-tooling.js`、`src/core/app.js`
  - 增加默认关闭开关、独立接收角色和最短检查间隔，并完成依赖注入。

## Fake bridge 验证

`test/stardew-marriage-surprise-runtime.test.js` 使用随机临时 loopback 端口与临时私有目录验证：

- 默认关闭时不读取私有定义，也不创建 adapter。
- `day_started` 事件可触发一条 dialogue，确认后才写入最小账本。
- 私有测试正文只出现在 fake bridge 请求中，不进入 `surprise-state.json`。
- 同一 occurrence 在同一进程中不会再次请求 bridge。
- 503 失败不提交；间隔内节流，间隔后使用相同 delivery key 重试并成功提交。
- 角色缺失、world 未就绪和非 loopback URL 都在创建 adapter 前停止。

## 验证结果

- 聚焦 runtime/coordinator/context/adapter/poller 测试：37/37 通过。
- 全部 `test/stardew-*.test.js`：55/55 通过，0 失败。
- 新增 runtime 与 poller 语法检查通过。

## 尚未证明

- 没有改有效 `.env`，runtime 仍默认关闭。
- 没有读取真实 `surprises.json`，也没有创建真实惊喜正文。
- 没有连接 7842/7843、替换 DLL、重启 Cyberboss/游戏或触碰存档。
- 进程内 occurrence 完成集合不会跨 Cyberboss 重启保存；每个 surprise 自身仍由持久账本去重，但同一事件下存在多条不同惊喜时的跨重启选择语义仍需单独决定。
- `anniversaryDay` 没有可靠 runtime 注入来源时保持未知，不猜测现实纪念日数字。
- 真实收信/对白实例、asset invalidation、读信时序与游戏内体验仍需要独立测试存档验收。

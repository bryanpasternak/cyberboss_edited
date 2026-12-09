# 2026-11-03 默认关闭的婚姻邮件重注入 runtime

## 范围

本切片只实现 Cyberboss 源码、环境变量说明、fake/临时状态测试和项目记录。没有连接真实 7842/7843，没有读取苏苏的私有惊喜定义，没有修改有效 `.env`、存档、已安装 DLL 或运行进程，也没有触发真实邮件。

## 已实现源码

- 新增 `StardewMarriageMailRuntime`，默认由 `CYBERBOSS_STARDEW_MARRIAGE_MAIL_RUNTIME_ENABLED=false` 关闭。
- 开启后仍必须显式设置 `CYBERBOSS_STARDEW_MARRIAGE_MAIL_TARGET_ROLE=target|companion`；`companion` 只接受唯一实例，多实例时 fail-closed。
- runtime 只接受 `http://localhost`、`127.0.0.1` 或 `::1` 的实例，并要求 snapshot 中 `worldReady:true`。
- 每分钟最多尝试一次；没有已投递邮件目录时在本地短路，不调用 bridge。
- 私有 definitions/state 继续从 `stateDir/stardew-marriage` 或显式私有目录读取，正文只交给既有 rehydrator。
- 现有 `StardewCompanionPoller` 每次取得 snapshot 后调用 runtime，对账不依赖本轮是否需要生成陪伴 system wake；没有新增 channel、thread 或独立 poller。
- runtime 错误被显式返回，不阻断普通陪伴心跳。

## 可重复验证

- runtime、rehydrator 与 poller 聚焦测试：16/16 通过。
- 全部 `test/stardew-*.test.js`：50/50 通过，0 失败。
- `test/tool-host.test.js` 与 `test/inner-monologue-tool-integration.test.js`：19/19 通过。
- 新增/修改 JavaScript 语法检查与 `git diff --check` 通过，只有既有 Windows 行尾提示。

## 状态边界

- 已验证：默认关闭、显式角色、唯一 companion、loopback、world-ready、空目录短路、节流、私有读取失败与 poller 注入的源码/离线行为。
- 已实现但未部署：Cyberboss 对“已投递且仍待收的私有邮件正文”进行 runtime 重注入的握手。
- 尚未实现：从 live snapshot/event 自动选择并投递新的婚姻惊喜；已安装 NagiBridge 邮件端点与真实邮箱时序也未验收。
- 尚未决定/验收：真实游戏中应配置 `target` 还是 `companion` 作为收信实例。

## 易失证据

- 测试终端输出是易失证据；稳定结论保存在本页与施工日志。
- 本轮没有生成、复制或安装 DLL，因为只修改 Cyberboss JavaScript/runtime 层。

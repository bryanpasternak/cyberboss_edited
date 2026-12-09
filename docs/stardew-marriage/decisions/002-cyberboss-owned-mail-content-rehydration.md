# Decision 002：私有邮件正文由 Cyberboss 持有并按需重注入

- 日期：2026-10-31
- 状态：superseded-by-decision-004

> 2026-11-30 现场证据触发本页的重新评估条件：玩家在正文重注入前打开并永久消费了三封空白邮件，且苏苏明确要求 Cyberboss/companion 离线时婚后信仍由存档生活触发。后续采用 [Decision 004](004-game-owned-offline-marriage-mail-lifecycle.md)；本页保留第一版判断与失败边界。

## 背景

Stardew 原生 mail ID 会跨重启保留在待收/邮箱集合，但自定义 `Data/Mail` 正文若只存在 NagiBridge 内存中会随 Mod 重启消失。把正文再写入 NagiBridge sidecar 或专用内容文件可以直接恢复，却会产生第二份私密长期存储及其备份、迁移、清理和卸载责任。

Cyberboss 已经是私有惊喜定义的权威来源，公开投递账本只保存 ID、次数、时间和 occurrence，不复制正文。

## 选项

1. Cyberboss 查询当前仍待收的 mail ID，并从私有定义按需重注入正文；NagiBridge 仅保存当前存档会话的内存目录。
2. NagiBridge 将 `mailId -> 正文` 持久化到 Mod 私有 sidecar，邮件读完后清理。
3. Cyberboss 原子生成一个专用私有内容文件，由 NagiBridge 启动时加载。
4. 第一版继续使用瞬时 HUD 对话，暂缓原生邮件。

## 决定

第一版采用选项 1。

- 私密正文仍只有 Cyberboss 私有定义这一份长期权威来源。
- NagiBridge 只在内存中保存当前存档会话所需的 mail ID、sender、title、text 与 delivery key。
- 返回标题时清空内存目录并 invalidates `Data/Mail`，避免跨存档残留。
- `/companion/mail/status` 只报告本地玩家仍待收的 ID 和本进程已注册 ID。
- `/companion/mail/register` 只接受 `queue:false` 的正文恢复，不承担再次排队。
- 正常新邮件投递端点、运行时握手和 host/farmhand 责任在后续证据充分后实现。

## 依据

- 保持 decision 001 的单一私密正文来源，不新增需要迁移和备份的副本。
- 重启恢复与首次投递分离，避免正文恢复意外生成第二封信。
- 只重注入“当前定义拥有 + 公开账本已投递 + 游戏仍待收 + 当前内存缺失”的 mail ID，不接管其他 Mod 的邮件。
- 方案可逆；若独立测试证明加载时序不可靠，仍可转向 sidecar 或专用内容文件。

## 影响与风险

- 玩家打开信前，Cyberboss 与 NagiBridge 必须完成状态查询和正文重注入；当前尚未验证时序。
- Cyberboss 暂时不可用时，待收 ID 可能存在而正文尚未恢复。
- host/farmhand 哪一实例负责本地邮件注册仍需独立存档证据。
- `Data/Mail` 正文格式、asset invalidation、返回标题清理与多存档切换只完成源码/编译证据，尚未现场验收。

## 实现进度

2026-10-30 已完成 Cyberboss 侧 delivered-mail catalog、status/register fake 协议与 fail-closed 测试。

2026-10-31 已完成 NagiBridge `CompanionMailRegistry`、`Data/Mail` asset edit、只读 status、`queue:false` register 与返回标题清理的源码；纯类行为夹具、静态接线测试和整个 Mod 隔离编译通过。当前没有正常 `/companion/mail` 排队端点、运行时握手、已安装 DLL 或真实存档验收。

2026-11-02 已让 `Data/Mail` 生产接线与离线生命周期夹具共享 `CompanionMailRegistry.ProjectInto`，验证重复投影幂等、无关邮件保留、清空后新资产不再带旧正文，以及旧已加载资产仍需缓存失效重载。真实 SMAPI asset 时序、正常排队端点、运行时握手与独立存档验收仍未完成。

2026-11-02 后续切片已完成 `POST /companion/mail` 正常排队端点源码：在当前本地玩家原生邮件集合中去重，只为新 ID 调用 `addMailForTomorrow(..., false, false)`。Cyberboss runtime 握手、目标实例选择、已安装 DLL 和独立存档验收仍未完成。

2026-11-03 已完成默认关闭的 Cyberboss 正文重注入 runtime 源码：复用现有 companion poller snapshot，要求显式 `target|companion`、loopback 与 `worldReady:true`，并用最短间隔节流。目标角色仍未通过真实存档决定，有效配置与运行服务均未改动。

## 重新评估触发条件

- 独立测试存档证明玩家能在重注入前打开并永久破坏待收信件；
- Cyberboss 离线时也必须保证邮件始终可读；
- 多人实例责任无法稳定路由到实际收信的本地玩家；
- 苏苏希望邮件正文能独立于 Cyberboss 私有定义长期保存。

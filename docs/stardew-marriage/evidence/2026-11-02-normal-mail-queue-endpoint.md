# 2026-11-02 NagiBridge 正常新邮件排队端点证据

## 范围

本切片实现 NagiBridge 源码中的 `POST /companion/mail`，补充静态契约测试、原生邮件元数据交叉验证与整个 Mod 隔离编译。没有连接 7842/7843，没有读取或写入存档，没有安装 DLL、改有效配置、重启游戏或 Cyberboss，也没有创建真实惊喜正文。

## 已实现源码

- `POST /companion/mail` 只接受 `kind=stardew_marriage_mail`，并要求世界与本地玩家已就绪。
- 请求复用 `CompanionMailRegistry` 注册 mail ID、sender、title、正文与 delivery key，并 invalidates `Data/Mail`。
- 端点在游戏主线程调用当前本地玩家的 `hasOrWillReceiveMail(mailId)`；仅当原生已收、明日待收与当前邮箱三处集合均无该 ID 时，调用 `Game1.addMailForTomorrow(mailId, false, false)`。
- 响应回显相同 mail ID 与 delivery key，并用 `duplicate` 和 `queuedForTomorrow` 明确区分原生去重与新排队。
- `sendToEveryone=false`，因此源码语义只作用于当前 NagiBridge 实例的本地玩家；该边界不等于已经解决 host/farmhand runtime 路由责任。

## 可重复验证

- 新增静态契约测试验证端点路由、POST/kind 门槛、registry 注册、当前本地玩家去重、`addMailForTomorrow(..., false, false)` 与响应字段。
- `node --test test/stardew-nagibridge-mail-registry.test.js test/stardew-mail-dedup-metadata-probe.test.js test/stardew-marriage-mail-delivery-adapter.test.js`：7/7 通过。
- 全部 `test/stardew-*.test.js`：44/44 通过，0 失败。
- 整个 NagiBridge 源码使用本机 Roslyn 与本机 Stardew/SMAPI 程序集隔离编译成功；产物 `.tmp/stardew-marriage-compile-20261102-mail-queue/NagiBridge.dll`，SHA-256 `ABFDFC048CEB256A639DC1E04E3C2E9ECDA51A28E08EF28129BAE5D30FA63B75`。只有既有 nullable 与未使用字段警告。

## 状态边界

- 已验证：源码路由、请求校验、主线程接线、原生 mail ID 去重调用、当前本地玩家的明日排队调用、Cyberboss adapter 契约与整个 Mod 隔离编译。
- 尚未验证：已安装 DLL、HTTP 端点现场响应、第二天邮箱显示、正文格式、读信、游戏重启、多存档切换与 host/farmhand 收信实例责任。
- 尚未实现：Cyberboss 默认关闭的 runtime 握手与自动选择正确收信实例。

## 易失证据

- 编译器与测试终端输出是易失证据；稳定结论和哈希保存在本页与施工日志。
- 编译产物位于仓库 `.tmp`，不是已安装 Mod，也不是发布包。

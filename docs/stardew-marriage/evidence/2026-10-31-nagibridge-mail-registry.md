# 2026-10-31 NagiBridge 私有邮件内存目录证据

## 范围

本切片实现 NagiBridge 源码、纯类行为夹具、静态接线测试与仓库内隔离编译。没有连接真实 7842/7843，没有读取或写入存档，没有安装 DLL、改有效配置、重启游戏或创建真实惊喜正文。

## 已实现源码

- `CompanionMailRegistry` 在内存中保存 mail ID、sender、title、text 与 delivery key。
- 相同 ID 与相同内容重复注册返回 `duplicate:true`；相同 ID 对应不同内容会拒绝覆盖。
- mail ID 与字段长度受限；目录无磁盘写入，返回标题时清空。
- `AssetRequested` 对 `Data/Mail` 追加当前内存条目；注册与清空后 invalidates `Data/Mail`。
- `GET /companion/mail/status` 返回本地玩家 `mailForTomorrow + mailbox` 的去重待收 ID、当前注册 ID 和 `worldReady`。
- `POST /companion/mail/register` 只接受 `kind=stardew_marriage_mail_registration` 与 `queue:false`；它不排队新邮件。
- Cyberboss 重注入端现在要求 `worldReady:true`，世界未加载时 fail-closed。

## 可重复验证

- `scripts/test-nagibridge-mail-registry.ps1`：注册、相同内容幂等、冲突拒绝、ID 校验、Stardew 邮件字符串渲染与清空通过。
- `test/stardew-nagibridge-mail-registry.test.js`：纯类行为和 ModEntry 静态接线 2/2 通过。
- `test/stardew-marriage-mail-rehydrator.test.js`：新增 world-not-ready 拒绝，当前 4/4 通过。
- 项目相关合并测试 43/43 通过。
- 整个 NagiBridge 源码以本机游戏/SMAPI 程序集隔离编译成功；产物位于 `.tmp/stardew-marriage-compile-20261031/NagiBridge.dll`，SHA-256 `B4910DE0EF6A6E4B1B75BA80CE0BC8BBD1399F76ECE3E8B82F207799DF1B90AA`。仅有既有 nullable 与未使用字段警告，无编译错误。

## 状态边界

- 已验证：源码、纯类行为、静态接线、Cyberboss fake HTTP 协议、整个 Mod 隔离编译。
- 尚未验证：已安装 DLL、SMAPI 实际加载、HTTP 端点现场响应、`Data/Mail` 游戏显示、标题/署名格式、asset invalidation 时序、返回标题、多存档切换、host/farmhand 收信责任。
- 尚未实现：正常 `/companion/mail` 新邮件排队端点、Cyberboss runtime 握手、真实私有定义与独立测试存档验收。

因此本证据支持 decision 002 的第一版源码地基，不证明游戏里已经能收到或读取自定义信件。

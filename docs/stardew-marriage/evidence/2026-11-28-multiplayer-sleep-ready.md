# 2026-11-28 联机睡眠 ReadyCheck 现场证据

## 范围

本页记录一次性试婚农场中 host 与 farmhand 的睡眠卡死、源码根因、可逆修复和隔离验证。测试存档为当日新建；苏苏原有存档与私有惊喜正文均未触碰。

## 现场复现

- 苏苏主机在主屋确认睡觉，游戏进入联机等待。
- 旧 `/sleep` 被调用一次后，主机 NagiBridge 端口消失，farmhand 端口仍可读。
- 重启双实例后再次复现；farmhand 状态停在春 2 日 21:50，联机列表仍包含苏苏，主机桥再次不可达。
- 因此当前证据支持：旧 farmhand 睡眠实现会让主机侧卡死；22:00 阈值不是两次复现共同的触发点。

## 根因与修复

旧 `BeginLocalSleep` 在 farmhand 侧直接写 `isInBed`，调用 `answerDialogueAction("Sleep_Yes")`，一秒后若存在菜单再调用一次并模拟按键。它把本地入床、原生睡眠对话和联机 ready 三层重复叠加。

当前源码改为：farmhand 回到自己的 home 后设置本地 in-bed 状态，并直接调用 `Game1.netReady.SetLocalReady("sleep", true)`。自动跟睡以主机同步的 `isInBed` 为确认信号，并要求当天已观察到主机醒着；22:00 只作为晚间连接兜底。状态端点同时暴露双方 in-bed 与晨起观察状态，供现场验收。

## 可重复验证

- `node --test test/stardew-nagibridge-sleep.test.js test/stardew-nagibridge-dialogue-menu.test.js`：6/6 通过。
- `node --test test/stardew-*.test.js`：68/68 通过。
- 整个 Mod 隔离编译成功：`.tmp/stardew-marriage-compile-20261128-sleep/NagiBridge.dll`。
- SHA-256：`3D2FD63D309C46040E24F4CACE18902C1C244CD18787E213F13CC819C35CE968`。

## 状态边界

- 已完成：现场复现、源码修复、静态契约、全部 Stardew 测试、整个 Mod 隔离编译。
- 2026-11-28 12:22，经苏苏明确允许，旧 DLL 已备份到 `.tmp/nagi-installed-backup-20261128-sleep-ready/NagiBridge.dll`；新 DLL 已复制到 Mods，安装后 SHA-256 与隔离产物一致。
- 尚未完成：游戏重启加载、22:00 前自动跟睡、春 3 日晨起保护、婚礼日与婚后睡眠现场验收。
- 未修改有效配置或存档；安装时没有 StardewModdingAPI 进程运行。

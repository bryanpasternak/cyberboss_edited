# 2026-11-02 NagiBridge 邮件资产生命周期离线夹具

## 范围

本切片只改仓库源码、纯内存 PowerShell 夹具、Node 静态接线测试和项目记录。没有连接 7842/7843，没有读取或写入存档，没有安装 DLL、改有效配置、重启游戏或 Cyberboss，也没有创建真实惊喜正文。

## 已实现源码

- `CompanionMailRegistry.ProjectInto` 成为内存正文投影到 `Data/Mail` 字典的单一生产函数。
- `ModEntry.OnAssetRequested` 改为调用同一个 `ProjectInto`，避免生产接线与离线夹具各自复制渲染循环。
- registry 清空只影响下一次投影；已经加载的资产字典仍保留旧值，明确体现为什么返回标题时必须 invalidates `Data/Mail` 并触发重新加载。

## 可重复验证

- `pwsh -NoProfile -File scripts/test-nagibridge-mail-registry.ps1`：注册 1 封私有信，首次投影 1 项，重复投影仍为 1 项且不复制；无关原生邮件保留；清空后向新字典投影 0 项，旧已加载字典仍保留旧值直到缓存重载。
- `node --test test/stardew-nagibridge-mail-registry.test.js`：纯类行为与 ModEntry 生产接线 2/2 通过。
- 全部 `test/stardew-*.test.js`：43/43 通过，0 失败。
- 整个 NagiBridge 源码使用本机 Roslyn 与本机 Stardew/SMAPI 程序集隔离编译成功；产物 `.tmp/stardew-marriage-compile-20261102/NagiBridge.dll`，SHA-256 `32C8B67F6FB7D9A9D57537096BC74327533B58D93C789233B6A12AF243610955`。只有既有 nullable 与未使用字段警告。

## 状态边界

- 已验证：纯内存 registry 的投影、重复投影、无关条目保留、清空后的新资产隔离，以及 ModEntry 对共享投影函数的静态接线。
- 尚未验证：SMAPI `AssetRequested` 的真实调用时机、`InvalidateCache("Data/Mail")` 后的游戏资产重载、返回标题、多存档切换、读信显示和 host/farmhand 收信责任。
- 尚未实现：正常新邮件排队端点、Cyberboss runtime 握手、已安装 DLL 与独立测试存档验收。

## 易失证据

- 编译器与测试终端输出是易失证据；稳定结论和哈希保存在本页与施工日志。
- 编译产物位于仓库 `.tmp`，不是已安装 Mod，也不是发布包。

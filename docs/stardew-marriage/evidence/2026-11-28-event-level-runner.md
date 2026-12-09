# 2026-11-28 事件级 farmhand runner 第一版

## 目标

让卫见衡在自己的 Stardew 窗口里完整经历事件：无选项对白由本地身体自动读取、缓存和翻页；只有真实选择才唤醒主线程一次。睡眠确认与 ShippingMenu 直接处理。苏苏无需逐页操作第二窗口。

## 实现

- NagiBridge：event transcript buffer、动画间隙保留、无选项翻页、睡眠 Yes、ShippingMenu 关闭、choice_required 事件、菜单 fingerprint 与 stale click 拒绝。
- Cyberboss：同时轮询 host/farmhand 事件流；choice 立即 wake，transcript 等下一次 ambient；新增菜单读取/选择工具与 Stardew system prompt 接线。
- 隐私与状态：transcript 只在现有本地事件流与主线程上下文中短暂出现，没有新增外部 channel 或持久私密正文文件。

## 验证

- 聚焦测试：24/24。
- Stardew + system dispatcher + tool host：99/99。
- NagiBridge 整体隔离编译成功。
- 产物：`.tmp/stardew-marriage-compile-20261128-event-runner/NagiBridge.dll`。
- SHA-256：`016D2DDD37A9B7C31AE327F7BD8E31CADD1386B264AC27AD9900A455A14102AD`。

## 状态边界

- 已完成：源码、静态/服务测试、整个 Mod 隔离编译。
- 尚未完成：安装 DLL、重启 Cyberboss/游戏、真实 DialogueBox 翻页、ShippingMenu 关闭、choice wake 与 fingerprint 点击现场验收。
- 当前同居测试副本与苏苏原主存档均未被本轮源码工作修改。

## 19:04 首次现场验收与第二版

第一版安装后在 `poopoo-同居测试` 真实运行。家庭箱子查询、婚后主屋睡眠与主屋晨起通过；事件 runner 暴露三处现场缺口：普通 DialogueBox 只能自动推进一页，选择点击真实成功却被同帧验证误报失败，choice wake 在菜单已经解决后迟到。

第二版将无选项推进改为直接点击 DialogueBox；选项先稳定观察 750ms；选择结果由 Cyberboss 跨帧轮询 fingerprint 验证；choice wake 入队前重新读取当前菜单并删除 stale fingerprint。新增测试覆盖“已解决选项不会迟到唤醒”与“异步推进会被正确验证”。

- 聚焦测试：19/19。
- 全部 Stardew 测试：82/82。
- Stardew + system dispatcher + tool host：108/108。
- 第二版隔离编译：`.tmp/stardew-marriage-compile-20261128-event-fix/NagiBridge.dll`。
- SHA-256：`18378EE667455F2C6BF9AC4A0DCCB44D7EC807211E4213FA01708070AA4D3761`。
- 当前状态：第二版已编译，尚未安装；Cyberboss JS 尚未重启加载。

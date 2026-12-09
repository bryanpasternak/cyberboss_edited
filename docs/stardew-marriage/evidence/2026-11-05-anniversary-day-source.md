# 2026-11-05 显式纪念日计数来源

## 目的

让默认关闭的新惊喜 runtime 可以从既有 life-calendar 纪念日服务读取一个明确指定的纪念日天数，并把它作为 `anniversaryDay` 注入惊喜上下文；没有配置时继续保持未知，不从当前日期、名称或聊天摘要猜测。

## 已实现源码

- `CYBERBOSS_STARDEW_MARRIAGE_ANNIVERSARY_ID` 只保存既有 life-calendar 纪念日的精确 ID。
- `createProjectTooling` 在创建 life-calendar 服务后，用该 ID 生成只读 `anniversaryDayProvider`，再注入现有 `StardewMarriageSurpriseRuntime`。
- runtime 保持默认关闭；关闭、目标不明确、世界未就绪、非 loopback、已完成 occurrence 或节流命中时，不读取纪念日来源。
- 启用且目标有效时，provider 调用 `anniversaries.getCount(id).daysSince`。返回值必须是正整数；读取失败或 ID 无效时返回 `anniversary_source_failed`，并在加载私有惊喜定义与创建 delivery adapter 前失败关闭。
- 没有配置 ID 时 provider 不存在，`anniversaryDay` 继续为 `null`；没有隐式按名称选择，也没有把现实纪念日内容复制进公开状态。

## 离线验证

`test/stardew-marriage-surprise-runtime.test.js` 新增验证：

- 明确 ID `relationship-start` 从 fake life-calendar 返回第 99 天后，只匹配 `anniversaryDay: 99` 的虚构惊喜。
- 相同 event occurrence 再次 reconcile 时先命中进程内完成集合，不重复读取纪念日来源。
- provider 抛错时返回 `anniversary_source_failed`，不加载私有定义，也不向 fake bridge 发请求。
- 空 ID 不创建 provider；默认关闭的 runtime 不触碰日历来源。

`test/stardew-marriage-anniversary-wiring.test.js` 另用临时 stateDir 与虚构纪念日文件验证：配置读取精确 ID 后，`createProjectTooling` 确实把现有 life-calendar 服务接入 surprise runtime；没有读取真实纪念日数据。

验证结果：

- 聚焦 companion/context/surprise runtime/service 测试：32/32 通过。
- 全部 `test/stardew-*.test.js`：59/59 通过，0 失败。
- 本轮修改的 JavaScript 通过 `node --check`。

## 边界

- 没有修改有效 `.env`、life-calendar 纪念日数据或私有惊喜定义。
- 没有启用 runtime，没有连接 7842/7843，没有安装 DLL、重启进程或触碰存档。
- 该来源只解决 `anniversaryDay` 的显式注入；同一 occurrence 下多条不同惊喜跨 Cyberboss 重启时的单次选择语义仍是开放问题。

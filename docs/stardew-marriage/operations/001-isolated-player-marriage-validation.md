# 独立测试存档：玩家婚姻与离线配偶验收

## 目的

用与苏苏当前存档完全分离的一次性测试存档，验证 Stardew 1.6 原生玩家婚姻在双实例、离线 farmhand、睡眠、次日加载和重新连接时的真实表现。该操作册只定义未来验收步骤；当前尚未执行。

## 当前授权状态

- 允许：只读设计、离线探针、临时夹具、记录预期观察项。
- 尚未允许：启动双实例验收、创建或复制测试存档、安装/替换 DLL、改有效 Mod 配置、触发求婚或婚礼。

执行前必须由苏苏在当次工作中明确授权，并重新核对游戏、SMAPI、NagiBridge 版本与目标目录。

## 隔离边界

1. 使用新建的一次性农场与 farmhand，不复制苏苏当前存档作为测试基线。
2. 测试前记录独立存档的绝对路径、文件列表与哈希；测试后保留或删除由苏苏决定。
3. 使用隔离 Mod 目录或明确备份/恢复当前 Mods；不得覆盖现有 NagiBridge DLL/config。
4. 所有 HTTP 调用只指向测试实例的确认端口；不假定 7842/7843 归属。
5. 每个阶段先记录观察，再执行下一状态变化；发现端口、存档或实例身份不确定时立即停线。

## 身份与基线

需要明确记录：

- host 名称、UniqueMultiplayerID、farm/cabin 归属；
- farmhand 名称、UniqueMultiplayerID、是否 active；
- 两端游戏/SMAPI/NagiBridge 版本与 DLL 哈希；
- 初始 `FarmerTeam` friendship、proposal、spouse 与 wedding date；
- host 农舍地图、升级等级、床位、`displayingSpouseRoom` 与命名 NPC spouse 状态；
- NagiBridge `/companion/state` 中的关系与在线字段。

## 验收场景

### A｜双方在线、婚前

1. host 与 farmhand 加入同一测试农场。
2. 记录双方位置、home location、床位和农舍布局。
3. 确认玩家配偶关系为未婚，NPC spouse 为空。

### B｜原生玩家求婚与婚礼

1. 在测试存档中触发原生玩家 proposal。
2. 记录 proposer、Engaged 状态与 WeddingDate。
3. 推进到婚礼并记录婚礼事件、关系状态与存档字段变化。
4. 回到农舍后记录地图、配偶房、床位与双方 spawn/home 行为。

### C｜婚后双方在线睡眠与次日

1. 分别测试同一农舍入睡、不同建筑入睡和 ready/sleep 流程。
2. 记录双方 `isInBed`、床位、次日 spawn 与关系状态。
3. 检查配偶房/配偶床是否出现，是否与 NPC spouse 路径有关。

### D｜farmhand 下线，host 继续

1. farmhand 正常退出，host 保持运行。
2. 记录 `getOfflineFarmhands`/`getFarmerMaybeOffline` 可见数据、`spousePlayerOnline`、农舍可见角色、碰撞、床位与布局。
3. host 睡眠并进入次日，重复记录。

### E｜仅 host 重启加载

1. 双方退出后，只启动 host 加载测试存档。
2. 记录婚姻关系、离线 farmhand 数据、农舍呈现、配偶房/床与任何缺失或报错。
3. 不在此阶段引入自定义离线呈现，先观察原生行为。

### F｜farmhand 重新连接

1. farmhand 加入已加载的婚后测试存档。
2. 记录 player ID、关系、位置、home、床位和任何重复实体。
3. 确认没有第二个阿星、幽灵碰撞或 NPC/farmhand 身份冲突。

### G｜回滚与卸载基线

1. 在测试副本中移除尚未启用的实验性呈现层（若未来存在）。
2. 确认原生玩家婚姻与 farmhand 数据仍可加载。
3. 对比测试前后存档字段与 Mod 私有状态，记录残留与清理责任。

## 每阶段必须保存的证据

- 原始游戏/SMAPI 日志路径与时间范围；
- `/companion/state` 与必要只读探针输出；
- 存档副本哈希与结构化字段差异；
- 农舍截图或短录屏（只限测试存档）；
- 实例、端口和 player ID 对照；
- 通过、失败、未知，以及下一阶段是否获准。

## 停线条件

- 无法确认正在操作的是一次性测试存档；
- 需要覆盖当前已安装 DLL/config 才能继续；
- host/farmhand 身份或端口映射不清；
- 游戏或 SMAPI 版本与只读证据基线不一致；
- 观察到存档损坏、角色重复、关系字段异常或无法回滚的写入；
- 需要改变苏苏当前存档、婚姻状态或农舍布局。

## 结果怎样进入决定

验收结果先进入新的 evidence 记录与施工日志。只有证据足以比较身份连续性、离线表现、存档字段与卸载成本时，才为 open question 001 形成 ADR；`ideas.md` 中的“单一 farmhand 身份离线家庭呈现”在此之前保持探索中。

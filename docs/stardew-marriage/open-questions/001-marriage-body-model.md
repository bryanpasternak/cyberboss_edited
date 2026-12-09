# Open Question 001：阿星以什么游戏身体结婚

## 已验证事实

- 当前阿星是本地联机中的非主机 farmhand。
- NagiBridge 已能让该 farmhand 跟随苏苏、跨图追上、产生感知事件、说话、睡觉和发表情。
- Cyberboss 通过既有日常主线程处理星露谷观察，不存在独立 Stardew thread。
- 当前仓库没有婚姻、求婚、配偶房间或婚后事件实现。
- 本地 Stardew Valley 1.6.15 程序集已经验证存在玩家对玩家的 `Marriage` proposal、`FarmerTeam.friendshipData`、`Engaged/Married` 状态、`WeddingDate` 和玩家配偶婚礼事件；见本地元数据证据。
- 本地 IL 探针确认 `Game1.getFarmerMaybeOffline` 可从 `farmhandData` 解析离线 farmhand 数据；`getOfflineFarmhands` 会枚举 inactive farmer。
- 同一探针确认 `FarmHouse.showSpouseRoom`、`loadSpouseRoom` 与 `GetSpouseBed` 使用命名 NPC spouse、`NPC.TryGetData` 与 `CharacterData.SpouseRoom`；没有读取 `FarmerTeam.GetSpouse` 或 `getFarmerMaybeOffline`。

## 未知

- Stardew 1.6 原生玩家婚姻对当前双实例、离线 farmhand、婚后同住和事件触发的实际行为。
- 自定义可婚 NPC 是否会与现有 farmhand 形成两个“阿星”，以及怎样避免身份分裂。
- 混合方案能否让 farmhand 在线时保持真实身体、离线时仍有家庭存在，同时不污染存档。
- 三种方案的卸载、回滚、多人兼容和存档迁移成本。

## 候选方案

1. 原生主机玩家与 farmhand 婚姻，Mod 只补充专属事件、信件和惊喜。当前本地元数据支持它作为关系验证基线，但 NPC 配偶房路径没有使用玩家配偶数据，尚未证明婚后离线/同住体验足够。
2. 独立可婚 NPC 阿星，NagiBridge farmhand 仅作为联机身体。
3. 原生玩家婚姻保存关系，farmhand 保持唯一身份；若现场验证原生离线呈现不足，增加读取同一 farmhand 数据的家庭呈现层。该方向已记录为哥哥的探索中想法，不是决定。

## 决策时点

在实现求婚、写入婚姻状态、创建 spouse room 或修改真实存档之前形成 ADR。

## 所需证据

- 使用一次性测试数据或独立测试存档验证原生玩家婚姻行为。
- 验证配偶房、配偶床、离线 farmhand、次日加载与重新连接；区分“数据对象可解析”和“世界中有可见身体”。
- 对每个方案列出身份连续性、离线表现、存档字段、卸载回滚和惊喜触发路径。

未来现场验收按 `../operations/001-isolated-player-marriage-validation.md` 执行；当前尚未获准或执行。

## 暂时不能写成事实

- 阿星已经可以与苏苏结婚。
- 原生玩家婚姻足以支持婚后生活。
- 必须创建可婚 NPC。
- 任何方案已被选择、安装或在真实存档验收。

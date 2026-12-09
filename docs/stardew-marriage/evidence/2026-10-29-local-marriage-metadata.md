# 2026-10-29 本地玩家婚姻元数据证据

## 证据范围

- 位置：本机已安装的 Stardew Valley 与 SMAPI 程序集；本地只读。
- Stardew Valley：`1.6.15.24356`，`Stardew Valley.dll` SHA-256 `7F1E5B8E58D2758B78570BA771BBEB03D33522F62188BF6C32EDF0CF626DEAEE`。
- SMAPI：`4.5.2.0`，`StardewModdingAPI.dll` SHA-256 `5E4C51BB3CD6616F5ADCB804769DBB7C6872B2478FAB786FB4CA00C72C7456BF`。
- 读取方式：随游戏安装的 XML 文档与 SMAPI 自带 `Mono.Cecil.dll` 元数据/IL 只读检查。
- 可重复入口：`pwsh -NoProfile -File scripts/inspect-stardew-marriage-metadata.ps1 -Pretty`。
- 自动验证：`node --test test/stardew-marriage-metadata-probe.test.js`。
- 敏感性：不含存档、账号、聊天原文或私有惊喜内容。
- 稳定性：游戏或 SMAPI 更新后需要重新取证；哈希只对应本次本地版本。

## 已验证事实

### 原生数据模型支持玩家与玩家的订婚和结婚

- `FarmerTeam` 包含 farmhand 间的 `friendshipData`、待处理 `proposals`、`GetFriendship(long,long)`、`GetSpouse(long)`、`IsEngaged(long)`、`IsMarried(long)` 与 `SendProposal(...)`。
- `ProposalType` 明确包含 `Marriage`。
- `FriendshipStatus` 的值为 `Friendly=0`、`Dating=1`、`Engaged=2`、`Married=3`、`Divorced=4`。
- `FarmerTeam.GetSpouse` 遍历玩家对关系，返回处于 `Engaged` 或 `Married` 状态的另一位玩家 ID。
- 游戏 XML 文档公开了 `PLAYER_PLAYER_RELATIONSHIP <player 1> <player 2> <type>+`，其中 type 支持 `Engaged` 与 `Married`。

### 原生求婚接受路径会安排玩家婚礼

对 `FarmerTeam.handleIncomingProposal` 的 IL 只读检查显示，接受 `Marriage` 提议时会：

1. 取双方 `UniqueMultiplayerID` 对应的 `Friendship`；
2. 将状态设为 `Engaged`；
3. 保存 proposer 的玩家 ID；
4. 从当前日期至少向后 3 天寻找可举办婚礼的日期；
5. 写入 `WeddingDate`；
6. 发送 `Engaged` 全局聊天事件。

### 婚礼事件原生认识玩家配偶

- `Utility.getWeddingEvent(Farmer)` 先调用 `FarmerTeam.GetSpouse(playerId)`。
- 若配偶是玩家，事件 actor 使用 `farmer<序号>`；若不是玩家，才回退到 NPC spouse 名称。
- `Data/Weddings` 提供 tokenizable wedding event script 与 attendees 数据。
- XML 文档将 `BillboardEventType.Wedding` 描述为“a wedding between a player and a player/NPC”。
- token 系统提供 `SpouseFarmerText` 与 `SpouseGenderedText`，会区分玩家配偶和 NPC 配偶。

### SMAPI 有足够的非侵入式扩展入口

当前 SMAPI XML 文档包含 `AssetRequested`、`SaveLoaded`、`Saving`、`Saved`、`DayStarted`、`TimeChanged`、`MenuChanged`、`PeerConnected` 与 `PeerDisconnected`。`IDataHelper.ReadSaveData/WriteSaveData` 可保存 Mod 自己的数据，但写入真实存档前仍需单独设计和授权。

## 当前推论

原生“玩家与玩家结婚”不是需要自行伪造的机制，因此候选方案 1（沿用 farmhand 原生婚姻，再补共同生活与惊喜）应成为下一轮验证的基线。

这仍不能证明：

- farmhand 离线时会以什么形式留在主机农舍；
- 原生玩家婚姻是否提供 NPC 式日常路线、房间、对话和持续在场；
- 当前真实存档适合直接求婚；
- Mod 卸载、离线配偶呈现与存档回滚已经安全。

## 下一证据

使用独立测试存档或不写盘的一次性夹具，观察玩家婚姻在订婚、婚礼、配偶离线、次日加载与睡眠时的状态变化。在证据完成前，不触发苏苏当前存档的求婚或婚礼。

## 可重复探针结果

2026-10-29 08:59，探针在当前本机版本上返回 14 项布尔检查全部为 `true`，`failedChecks` 为空；对应 Node 测试 1/1 通过。输出显式保留：`offlineSpousePresenceVerified=false`、`realSaveTouched=false`。

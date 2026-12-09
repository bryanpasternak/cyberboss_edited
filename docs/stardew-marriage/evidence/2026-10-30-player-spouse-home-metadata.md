# 2026-10-30 玩家配偶、离线 farmhand 与农舍呈现元数据

## 范围

本证据只读检查本机 Stardew Valley 1.6.15 程序集元数据与 IL。没有启动游戏、连接 NagiBridge、读取或修改存档、安装 DLL 或改变婚姻状态。

可重复探针：`scripts/inspect-stardew-player-spouse-home-metadata.ps1`

## 本机基线

- Stardew Valley 文件版本：`1.6.15.24356`
- `Stardew Valley.dll` SHA-256：`7F1E5B8E58D2758B78570BA771BBEB03D33522F62188BF6C32EDF0CF626DEAEE`
- 12 项检查全部通过，`failedChecks` 为空。

## 已验证元数据/IL

### 玩家婚姻关系

- `Farmer.isMarriedOrRoommates()` 会读取 `FarmerTeam.IsMarried(playerId)`。
- `Farmer.GetSpouseFriendship()` 会读取 `FarmerTeam.GetSpouse(playerId)` 与玩家间 friendship。

这与既有原生玩家求婚/婚礼证据一致：玩家婚姻关系以 team/player ID 为真相，不依赖 NPC spouse 名称。

### 离线 farmhand 数据

- `Game1.getFarmerMaybeOffline(id)` 以 `onlyConnected=false` 调用 `Game1.GetPlayer`。
- `Game1.GetPlayer` 在在线字典未命中且允许离线时读取 `NetWorldState.farmhandData`。
- `Game1.getOfflineFarmhands()` 枚举 `farmhandData` 并筛选 `Farmer.isActive()==false` 的 farmer。

因此，游戏运行时有读取离线 farmhand 数据对象的原生路径。它证明身份/数据可解析，不证明离线 farmhand 已作为世界角色出现在农舍。

### 农舍配偶房与配偶床

- `FarmHouse.HasNpcSpouseOrRoommate()` 要求 owner 的命名 `Farmer.spouse` 存在，再检查婚姻/室友状态。
- `FarmHouse.showSpouseRoom()` 先调用上述 NPC gate，并通过 `NPC.TryGetData(spouseName)` 读取 `CharacterData.SpouseRoom`。
- `FarmHouse.loadSpouseRoom()` 同样依赖命名 NPC 与 `CharacterData.SpouseRoom`。
- `FarmHouse.GetSpouseBed()` 调用返回 NPC 的 `Farmer.getSpouse()`。
- 上述 spouse-room 路径没有调用 `FarmerTeam.GetSpouse`，也没有调用 `Game1.getFarmerMaybeOffline`。

## 当前推论

- 原生玩家婚姻适合作为关系真相与唯一玩家身份的地基。
- 原生 NPC 配偶房/配偶床路径不能据此推定会为玩家配偶启用。
- 当前没有证据表明离线 farmhand 会自动以世界角色留在共同农舍；独立测试存档仍是必要证据。
- 如果苏苏希望阿星离线时仍在家，可能需要一个读取同一 farmhand 身份数据的自定义呈现层，而不是创建第二个独立 NPC 身份。这个方向只是探索中想法，尚未决定或实现。

## 尚未验证

- 玩家对玩家结婚后的真实农舍布局、床位、睡眠、次日加载与重连行为。
- farmhand 离线时 home location、位置与外观数据是否足够安全地驱动自定义呈现。
- 自定义呈现与 farmhand 重新上线时的切换、碰撞、事件和卸载边界。

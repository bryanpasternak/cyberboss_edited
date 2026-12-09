# 2026-11-28 婚后主屋与家庭箱子查询地基

## 范围

本切片在事件级 runner 之上增加已婚 farmhand 主屋 sleep/spawn、稳定 warp ready、全箱只读查询、持久箱名与满包 fail-fast。只改源码、测试与隔离编译产物；运行游戏、副本和苏苏原存档均未被本切片写入。

## 实现摘要

- 已婚 farmhand 睡眠目标优先在线玩家配偶主屋；床位来自 `FarmHouse.GetPlayerBedSpot()`。
- warp 真实稳定后才提交 ready；失败有明确事件。
- 次日仍在旧 Cabin 时主动搬到配偶主屋床边。
- 遍历顶层 location 与 Farm building interiors 中 Chest/Big Chest，提供列表和物品搜索。
- 家庭箱名保存在 chest modData，随对象持久化。
- Cyberboss 提供查物、列箱与命名工具。
- `/give` 满包 fail-fast，避免丢弃菜单冻结跟随。
- 已放置 Sign 可登记为家庭箱子布告栏；交互时在游戏内显示全部已命名箱子的地点、坐标和容量占用。

## 验证

- 聚焦测试：21/21。
- 最终合并测试：106/106。
- 整个 Mod 隔离编译成功。
- 产物：`.tmp/stardew-marriage-compile-20261128-home-chests/NagiBridge.dll`。
- 最终可靠性修订版 SHA-256：`D85E4A3CD7A27F2E91E5B86F41B6746179E0983160CC18468E41C8FD37132873`。

## 状态边界

- 已实现并离线验证：源码、Cyberboss 工具接线、整个 Mod 编译。
- 2026-11-28 15:13 经苏苏允许安装最终 DLL，并重启 Cyberboss shared bridge；安装哈希与产物一致，readyz 正常。
- 15:20 增加 choice 失败重试、晨起慢加载重试与单页布告栏后重新编译/安装；106 项测试继续通过，Cyberboss JS 无变化。
- 尚未验证：游戏重启后的主屋同床/晨起、真实箱子总量与 Big Chest 容量、标签随移动保存、查询中文显示名、选择 wake 与 transcript。
- 自动整理、出售策略、爸爸箱放置与布告栏仍是下一阶段；当前查询与标签地基可以先让苏苏整理现有箱子。

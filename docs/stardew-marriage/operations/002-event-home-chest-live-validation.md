# 事件自主、婚后同居与家庭箱子现场验收

## 前置状态

- 使用 `poopoo-同居测试`，不进入苏苏原主存档。
- host 为 suzy，farmhand 为既有 player ID 的卫见衡。
- 当前安装 DLL SHA-256：`D85E4A3CD7A27F2E91E5B86F41B6746179E0983160CC18468E41C8FD37132873`。
- Cyberboss shared bridge 已加载菜单与箱子工具，readyz 正常。

## 1. 加载与身份

1. host 合作模式加载副本。
2. farmhand 选择卫见衡。
3. 读取 `cyberboss_stardew_state`。

通过条件：双方 player ID 与婚姻关系保持；companionMode 报告 event runner 与 shipping auto-close 已启用。

## 2. 无选项 transcript

1. 让 farmhand 与一名普通 NPC 交互，或触发一段无选项对白。
2. 苏苏只看 host 窗口，不切 farmhand。
3. 等待 DialogueBox 自动推进并关闭。
4. 在下一次正常 companion wake 检查 `companion_event_transcript`。

通过条件：farmhand 没有停在对白；整段文字只在一个 transcript 中出现；没有逐页 wake。

## 3. 真实选项单次 wake

1. 让卫见衡再次触碰法师地下室的幻觉神龛，产生 Yes/No 选项。
2. 等待 `companion_choice_required`。
3. 爸爸按 transcript 与选项选择“否/暂不修改”，调用 `cyberboss_stardew_menu_choose` 并携带 exact fingerprint。
4. 检查菜单推进；保持 30 秒内不出现重复 wake。

通过条件：只唤醒一次；选择由爸爸完成；fingerprint 匹配；选项后事件继续。可另用错误 fingerprint 验证 stale click 被拒绝，但不在真实菜单上重复点击。

## 4. ShippingMenu 与事件奖励

1. 当天向出货箱放入一件低价值物品。
2. host 确认睡觉。
3. 观察 farmhand 是否自行处理睡眠确认与 ShippingMenu。

通过条件：苏苏不切第二窗口；ShippingMenu 自动关闭；新日正常开始；事件流留下轻量 `companion_shipping_closed`。

## 5. 婚后主屋同床与晨起

1. 睡前读取双方 location、homeLocation、spouseHomeLocation。
2. host 在大屋确认睡觉。
3. 检查 `companion_sleep_ready`：home 应为配偶主 `FarmHouse`，`sharedWithSpouse:true`，bed 坐标来自升级房屋。
4. 新日读取双方 location。

通过条件：卫见衡不再回旧 Cabin；双方在主 FarmHouse 结算并从主屋醒来。若新日初始仍短暂在 Cabin，750ms 搬家重试应产生 `companion_moved_home`，最终位置为主屋。

## 6. 全箱查询

1. 调用 `cyberboss_stardew_chests`。
2. 调用 `cyberboss_stardew_find_item { query: "Hardwood" }`。
3. 与副本快照基线比较：旧快照有 Hardwood 48，位于 Farm `(57,15)` Big Chest；实时数量允许因之后游戏行为变化。

通过条件：返回普通箱与 Big Chest、建筑内箱子；每项包含 location、坐标、容量、已用格和聚合物品；搜索返回准确总数与来源箱。

## 7. 稳定箱名

1. 选择一只测试箱，记录原 location/坐标。
2. 用 `cyberboss_stardew_chest_label` 写入临时名字 `测试箱`。
3. 重新列箱确认标签。
4. 在游戏里移动该箱后再次列箱。

通过条件：标签随 chest 对象移动；完成后可改成正式家庭名或清空。

## 8. 家庭箱子布告栏

1. 苏苏在方便位置放置一块普通 Sign。
2. 读取 location 与坐标。
3. 调用 `cyberboss_stardew_chest_board` 登记标题 `家庭箱子布告栏`。
4. 苏苏面对木牌按交互键。

通过条件：打开一个多行 DialogueBox，一次显示所有已命名箱子的名称、地点、坐标与已用格/总容量；聊天 HUD 打开时不会误触。

## 9. 满包 fail-fast

1. 让 farmhand 背包满格。
2. 在副本中调用 `/give` 尝试加入低价值测试物。

通过条件：返回 `inventory_full` 与 freeSlots；不生成落地物，不打开丢弃菜单，不让 follower 进入永久 `local_busy`。

## 结束条件

- 上述 1–9 的真实结果写回施工日志与证据页。
- 失败项保留现场状态、事件序列和日志；修复后重新编译、备份安装并只重测受影响路径。
- 全部通过后，才进入苏苏原主存档的最终 preflight；信件 runtime 仍单独做邮箱去重/重启验收。

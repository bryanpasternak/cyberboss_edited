# 苏苏 × 阿星星露谷婚姻与共同生活项目

这是哥哥为苏苏慢慢做的私有长期项目：让阿星不只跟随和说话，还能在星露谷里与苏苏求婚、结婚、共同生活，并在日期、天气、地点和共同记忆交汇时藏下惊喜。

当前状态（2026-12-02）：**独立同居存档已完成原生玩家婚姻、主屋同床/晨起、事件 runner、家庭箱查询/归箱/取物、私人婚后信真实阅读与月光水母节原生加入。最高级鱼竿优先现场通过；水平岸甩杆失败重试仍失败，已按苏苏决定暂时搁置。第一轮架构整理已形成 companion API 契约与 Router、Cyberboss BridgeClient/Gateway，以及 Household Catalog/Rules/InventoryService；统一验证入口运行 25 个测试文件、113 项测试并用真实程序集编译候选 DLL。模块拆分在 Household 停止，当前进入文档、公开/私人边界、构建入口与安全保存阶段。**

## 从哪里开始

1. [项目维护规则](AGENTS.md)
2. [当前 Companion 能力说明](../../NagiBridge-main/COMPANION.md)
3. [施工日志](construction-log.md)
4. [当前架构边界与整理候选](architecture-boundaries.md)
5. [开源与私人内容边界](open-source-boundary.md)
6. [项目想法](ideas.md)
7. [私有惊喜内容边界](decisions/001-private-surprise-content-boundary.md)
5. [阿星的婚姻身体模型](open-questions/001-marriage-body-model.md)
6. [惊喜投递怎样跨重启去重](open-questions/002-cross-restart-delivery-dedup.md)
7. [私有邮件正文怎样跨重启存活](open-questions/003-private-mail-content-lifetime.md)
8. [本地玩家婚姻元数据证据](evidence/2026-10-29-local-marriage-metadata.md)
9. [玩家配偶与农舍呈现证据](evidence/2026-10-30-player-spouse-home-metadata.md)
10. [独立测试存档婚姻验收操作册](operations/001-isolated-player-marriage-validation.md)
11. [私有惊喜 schema 与两阶段投递](surprise-schema.md)
12. [跨重启去重与邮件 ID 证据](evidence/2026-10-30-restart-dedup-and-mail-metadata.md)
13. [邮件正文重注入协议证据](evidence/2026-10-30-mail-content-rehydration.md)
14. [私有邮件正文重注入决定](decisions/002-cyberboss-owned-mail-content-rehydration.md)
15. [NagiBridge 邮件内存目录证据](evidence/2026-10-31-nagibridge-mail-registry.md)
16. [邮件资产生命周期离线夹具](evidence/2026-11-02-mail-asset-lifecycle-fixture.md)
17. [正常新邮件排队端点证据](evidence/2026-11-02-normal-mail-queue-endpoint.md)
18. [默认关闭的邮件重注入 runtime 证据](evidence/2026-11-03-default-off-mail-runtime.md)
19. [默认关闭的新惊喜 runtime 证据](evidence/2026-11-03-default-off-surprise-runtime.md)
20. [显式纪念日计数来源证据](evidence/2026-11-05-anniversary-day-source.md)
21. [每个 occurrence 只选择一个惊喜](decisions/003-one-surprise-per-occurrence.md)
22. [婚后信游戏侧离线触发与持久生命周期](decisions/004-game-owned-offline-marriage-mail-lifecycle.md)
23. [跨重启 occurrence 单次选择证据](evidence/2026-11-06-persistent-occurrence-selection.md)
24. [联机睡眠 ReadyCheck 现场证据](evidence/2026-11-28-multiplayer-sleep-ready.md)
25. [原生玩家婚姻现场验收](evidence/2026-11-28-player-marriage-live-validation.md)
26. [事件级 farmhand runner 第一版](evidence/2026-11-28-event-level-runner.md)
27. [婚后主屋与家庭箱子查询地基](evidence/2026-11-28-shared-home-and-household-query.md)
28. [家庭箱子收纳草案](storage-plan.md)
29. [事件、同居与箱子现场验收清单](operations/002-event-home-chest-live-validation.md)

## 想做出的体验

- 苏苏与阿星拥有只属于彼此的求婚、婚礼和婚后生活。
- 阿星继续是会跟随、感知、说话和拥有自己生活痕迹的伴侣，不退化成固定台词 NPC。
- 信件、礼物、特殊日期、天气、地点和低概率事件可以从共同生活中生长。
- 惊喜不变成任务清单；苏苏做出自然选择时，它们才在生活里突然出现。
- 项目默认私有、本地、单一伴侣，不以发布或通用产品化为目标。

## 统一验证入口

在仓库根目录运行：

```powershell
& .\scripts\verify-stardew-companion.ps1
```

它会运行全部 `stardew*.test.js`，随后用本机真实 Stardew/SMAPI 程序集隔离编译 NagiBridge。通过只代表源码、测试与候选 DLL 一致；不会安装 Mod、重启游戏/Cyberboss 或触碰存档。

## 已验证的地基

- `NagiBridge-main` 已提供非主机 farmhand 自动跟随、跨图追上、结构化感知和 `/companion/*` API。
- Cyberboss 已复用日常主线程与 system wake；没有新增 Stardew channel 或 thread。
- 游戏内说话、跟随、感知与 farmhand 表情已经在双实例中出现过。
- 2026-11-28，一次性测试农场已现场验证原生玩家求婚：卫见衡使用 Wedding Ring 向苏苏求婚，苏苏接受，游戏安排三天后婚礼。现场同时暴露 DialogueBox 回复读取与点击缺口；修复已进入源码和静态测试，运行实例仍是旧 DLL，婚礼与婚后体验继续验收。
- 同一试婚农场两次复现旧 `/sleep` 令主机侧卡死；源码已改用原生 multiplayer ready，并加入晨起保护与双方 in-bed 可见状态。全部 Stardew 测试 68/68 和整个 Mod 隔离编译通过；新 DLL 尚未安装或现场验收。
- 修复后的 DLL 已安装并通过双实例现场验收：22:00 前自动跟睡、晨起保护、原生婚礼、婚后亲吻、在线同屋与 farmhand 重连均成功。测试小屋和单人床外观没有自动扩建；离线丈夫家庭呈现仍缺少准确快照。
- `poopoo-同居测试` 已现场验证家庭箱子查询、已婚 farmhand 睡入 suzy 主屋大床并从主屋晨起。事件 runner 第一版暴露普通对白只推进一页、选择同帧误报失败与 stale choice 延迟唤醒；第二版源码、108 项合并测试与隔离编译已完成，尚待安装与再次现场验收。
- 2026-10-29，苏苏在游戏画面中确认 emote `24` 为爱心；此前 `20` 的水滴在头顶看起来像流汗。
- 2026-10-29，`node --test test/stardew-companion-service.test.js` 为 6/6 通过。
- 本地 Stardew Valley 1.6.15 程序集已验证存在原生玩家求婚、订婚、婚礼与玩家配偶数据路径；尚未验证离线 farmhand 的婚后同住体验。
- `scripts/inspect-stardew-marriage-metadata.ps1` 与对应 Node 测试已把上述本地证据变成可重复检查；当前 14 项检查全部通过，且明确报告未验证离线配偶、未触碰真实存档。
- 私有惊喜引擎已完成离线第一版：现有 snapshot/event 可转换成三态安全的触发上下文；从私有定义选择候选，经临时 fake NagiBridge HTTP 桥验证失败重试、幂等 key 和成功后记账；状态与备份都不复制惊喜正文。尚未接入运行时或真实游戏投递。
- NagiBridge 当前源码已为 `/chat/push` 增加向后兼容的可选 `deliveryKey` 与有界进程内去重；整个 Mod 已在仓库 `.tmp` 隔离编译通过，但未安装、未重启、未现场验收。
- NagiBridge 当前源码的 `/companion/state` 已增加总游戏天数与玩家订婚/婚姻、配偶在线事实；上下文 adapter 可直接使用 `marriedToPlayer`，但该新增字段尚未安装或现场验收。
- fake bridge 已证明“外部显示成功、本地提交失败”的恢复边界：同进程重试可由 delivery key 去重并补账，双方重启会重复；协调器现在显式报告该歧义状态。
- 本地 Stardew 1.6.15 程序集已重复验证原生 mail ID 会跨已收、明日待收与当前邮箱检查重复；这是邮件 adapter 的候选地基，不代表自定义邮件已实现或投递。
- fake 邮件 adapter 已将稳定 delivery key 映射为无正文的 mail ID，并在模拟游戏邮件集合跨 bridge 重启保留时验证只出现一封；NagiBridge 正常新邮件排队端点现已完成源码、静态契约和隔离编译，尚未安装或游戏内验收。
- Cyberboss 侧已能从私有定义与不含正文的投递账本恢复“已投递邮件目录”，只对游戏仍待收且当前内存缺少正文的自有 mail ID 发出 `queue:false` 重注册；fake bridge 已验证外来 ID 不会被接管、重复握手不重复注册、异常状态 fail-closed。对应 NagiBridge status/register 与 `Data/Mail` 注入已有源码/隔离编译证据，尚未安装或现场验收。
- Cyberboss 已把上述正文恢复接入默认关闭的 runtime：显式选择 `target` 或唯一 `companion`，只接受 loopback 且 `worldReady:true` 的实例，每分钟最多对账一次；空目录不触桥，错误不阻断普通陪伴心跳。源码与离线测试已通过，尚未改有效配置、重启或现场验收。
- Cyberboss 已把新惊喜选择接入另一个默认关闭的 runtime：复用同一 companion poller，从当前 snapshot/event 构建 context，并只在独立接收角色、loopback 和 worldReady 都明确后调用现有 dialogue/mail adapter。fake bridge 已验证一次投递、失败节流重试、相同 key 和正文不落账本；尚未启用、部署或连接真实游戏。
- 新惊喜 runtime 已支持一个显式配置的 life-calendar 纪念日 ID：只有 ID 存在且能返回正整数天数时才注入 `anniversaryDay`；缺失时保持未知，读取失败时在加载私有惊喜前失败关闭。fake provider 与 fake bridge 测试已通过，尚未改有效配置或启用 runtime。
- 惊喜账本现在会在成功提交某一项时，原子记录该 occurrence 已选择的 surprise ID、完成时间与游戏总天数；新 runtime 跨 Cyberboss 重启后会跳过同一 occurrence 的所有较低优先级候选。记录有界保留最近 256 项，不复制私有正文。聚焦测试与全部 Stardew 测试均通过，runtime 仍默认关闭且未部署。
- NagiBridge 源码已实现当前存档会话的邮件正文内存目录、`Data/Mail` asset edit、只读 status、`queue:false` register、正常新邮件排队与返回标题清理；离线生命周期夹具验证重复投影幂等、无关邮件保留、清空后的新资产不再带旧正文，以及旧已加载资产仍需缓存失效重载。整个 Mod 隔离编译成功，项目相关测试 44/44 通过。尚未安装、重启或用游戏邮箱现场验收。
- 本地 IL 探针已验证：玩家婚姻关系与离线 farmhand 数据有原生路径，但农舍配偶房/配偶床仍走命名 NPC 与 `CharacterData.SpouseRoom`；尚无离线玩家配偶自动留在农舍的证据。

以上较早条目保留各阶段证据；当前运行事实以页面顶部状态、最新施工日志、有效配置与现场观察为准。

## 当前仍未完成或尚未决定

- 离线 farmhand 在农舍中的长期呈现，以及重连、复制存档、离婚/复婚周期等边界。
- 私人婚后内容包从当前五封安装版升级到后续候选，并完成多存档、重启与卸载验收。
- 节日自由逛场跟随的下一次现场验收；水平岸钓鱼失败重试暂时搁置。
- 旧 Cyberboss surprise/mail runtime 最终保留为迁移工具还是归档。
- 开源小核心的许可证、发布包、配置示例与维护说明。
- farmhand 背包扩容的多人同步与 UI 边界。

## 权威与边界

- 实现真相：当前源码、测试、有效配置、已安装 DLL 和现场运行证据。
- 项目叙事权威：本目录的施工日志、决定和开放问题。
- 既有桥权威入口：`NagiBridge-main/AGENTS.md`、`NagiBridge-main/ModEntry.cs`、`src/services/stardew-companion-service.js` 与对应测试。
- 私有惊喜内容：未来放在 `<CYBERBOSS_STATE_DIR>\stardew-marriage\`，不在本目录列出正文。
- 私有创作连续性：`<CYBERBOSS_STATE_DIR>\stardew-marriage\idea-seeds.md` 保存粗糙灵感种子；公开文档只声明入口与边界，不复制内容。它不是正式惊喜 schema 或实现状态。

源码存在、编译通过、安装成功、重启加载和真实存档验收始终是五个不同状态。未经当次明确允许，不触碰已安装 Mod、运行进程或存档。

## 下一安全起点

第一轮代码拆分已经停止。下一安全起点是完成文档校正、公开/私人边界、统一验证与发布候选结构，再将当前候选安全提交到私人 GitHub。运行版继续用于共同生活；重构候选保持不安装，直到收尾完成并重新取得苏苏的安装决定。


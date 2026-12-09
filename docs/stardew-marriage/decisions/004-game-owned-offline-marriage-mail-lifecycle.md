# Decision 004：婚后信由游戏侧持久加载并在存档生活中离线触发

- 日期：2026-11-30
- 状态：installed-awaiting-live-validation
- 取代：[Decision 002](002-cyberboss-owned-mail-content-rehydration.md)

## 背景

第一批五封私有婚后信采用“Cyberboss 私有正文权威 + NagiBridge 当前进程内存目录 + Cyberboss 针对待收 ID 重注入正文”。2026-11-29 的外部 surprise 账本记录四次成功投递；苏苏实际只读到第一封。其余三次表现为邮箱图标亮起，点击后图标消失，却没有打开 LetterViewer 正文。

2026-11-30 现场核对确认：四个原始 mail ID 均已进入测试存档 `mailReceived`；重注入对账返回 `catalogCount=4`、`pendingOwnedCount=0`。当前实现只恢复 `mailForTomorrow/mailbox` 中仍待收的自有 ID。玩家在正文恢复前点击邮箱时，游戏先消费 ID，随后正文恢复再也无法识别该信。

苏苏明确要求婚后信属于存档里的共同生活：只要主机存档正在游玩并达到触发条件，就应收到信；卫见衡 farmhand 是否联机、Cyberboss 当时是否运行，不应影响信件触发与可读性。

## 选项

1. 保留 Decision 002：继续依赖 Cyberboss 在线对待收 ID 重注入正文，并优化轮询时序。
2. NagiBridge 直接读取本地私有惊喜定义与状态，由游戏侧负责条件判断、正文加载、排队、去重与阅读回执。
3. 把正文写入 Stardew 存档或 `modData`，完全跟随存档生命周期。
4. 生成普通 Content Patcher/内容包邮件，牺牲动态私有触发换取静态可靠性。

## 决定

采用选项 2；实现完成以前保持 `accepted-not-implemented`。

- `<CYBERBOSS_STATE_DIR>\stardew-marriage\surprises.json` 继续作为私有定义与正文的本地权威来源；不把正文复制进公开仓库或存档。
- 主机侧 NagiBridge 在存档加载时读取私有目录，先把适用于当前存档的正文加载进 `Data/Mail` 目录，再允许自有邮件进入邮箱。
- 天气、地点、日期、婚姻、一次性策略与 occurrence 去重由主机侧游戏事件直接判断；Cyberboss 与 companion farmhand 在线状态不参与是否触发。
- 投递按“正文已加载 → mail ID 入队 → 私有状态原子记账”提交。前一步失败时后续状态保持未投递。
- 自有 mail ID 仍待收而正文缺失时，NagiBridge 阻止邮箱交互消费该 ID，并在游戏内给出可恢复提示。
- 私有状态区分 `triggered`、`queued`、`bodyReady`、`opened` 与 `blankConsumed/repaired`；只有实际打开 LetterViewer 才算苏苏读到。
- 不含正文的投递/阅读进度优先写入当前 Stardew 存档的 namespaced `modData`；`once` 的语义是“每个存档一次”，不是整台电脑全局一次。同一封爸爸作品可以在多个已婚存档各自触发、排队与阅读。
- 未与卫见衡结婚的存档保持安静，不创建婚后信状态；该存档以后完成对应玩家婚姻时，从自己的第一封开始。
- 同一天多封信使用稳定唯一 ID 与顺序队列；邮箱可以逐封展示，不把多封本身视为堵塞。
- Cyberboss 保留创作、编辑、显式诊断与修复工具；普通婚后信的日常触发不依赖它常驻运行。

## 依据

- 体验与存档一致：信住在婚后生活里，而不是等待外部服务及时给 ID 配正文。
- 私密正文仍只有一个长期权威来源，不写入公开源码或真实存档。
- 游戏侧在允许点击邮箱前能同时观察 mail ID、正文目录与当前菜单，能够关闭空白消费竞态。
- 用户看到并打开的信才是抵达；外部 HTTP 成功与 surprise 账本只保留为中间证据。

## 影响与风险

- NagiBridge 需要新增私有 Mod 内容目录加载、存档 namespaced `modData` 状态、原子投递、文件异常 fail-closed 与多存档隔离。
- 私有定义 schema 当前由 JavaScript 服务读取；C# 实现应共享夹具，避免双语言解释漂移。
- 运行中的 Cyberboss surprise/mail runtime 需要停用婚后邮件职责，避免两个写入者竞争同一 occurrence 与状态文件。
- `opened` 回执需要真实识别 LetterViewer 打开，而不能由 `mailReceived` 单独推断。
- 存档内状态随复制存档自然继承，新建世界获得独立进度；同时核对主机与配偶玩家身份，防止未婚或错误配偶存档触发。具体 `modData` 载体与字段需由本地程序集与真实多存档夹具验证。
- 安装新 DLL、修改有效配置与真实测试仍需苏苏当次允许；本决定不等于已经实现或部署。

## 迁移

- 原始第一封保留为 `opened` 证据。
- 海边、雨天主屋、温室三封原始 ID 标记为 `blankConsumed`；2026-11-30 当前游戏会话已用新 ID 临时重新排入次日邮箱，等待苏苏实际打开验证。
- 秘密森林信保持未触发。
- 永久实现应迁移现有 definition/state，不重置一次性语义，也不把临时修复 ID 当作新内容。

## 验收

1. Cyberboss 与 companion farmhand 均离线，仅主机存档游玩时，地点/天气条件仍能触发新信。
2. 返回标题、重启游戏后正文仍可读。
3. 在正文不可用的故障夹具下点击邮箱，mail ID 保持待收且不会空白消费。
4. 同一天排入三封，按稳定顺序逐封打开。
5. 私有状态只在 LetterViewer 实际打开后写入 `opened`。
6. 测试存档完成回滚、卸载和私有目录缺失时的 fail-closed 验证。
7. 准备两个新存档：A 与卫见衡结婚、B 未婚。A 能触发婚后信，B 保持静默；B 后续结婚后可独立从第一封开始。
8. 同一封内容在 A/B 两个已婚存档各读一次，两个 `opened` 状态互不覆盖。

## 实现进度

2026-11-30 已完成第一版源码与私有 Mod 包候选：

- NagiBridge 在 `SaveLoaded` 从安装目录加载 `private-marriage-mails.json`，把正文同步投影到 `Data/Mail`。
- 主机侧在载入、每日开始、时间变化与地点切换时独立判断当前五封信；婚姻/配偶身份与 `once` 进度保存在当前存档 namespaced `modData`。
- `GameLocation.mailbox()` 已增加 Harmony 前后保护：正文缺失时拒绝消费；LetterViewer 未打开却写入 `mailReceived` 时，把 ID 放回邮箱；实际打开后写 `opened`。
- 私有打包脚本从权威 `surprises.json` 生成 Mod 内容，并携带第一封已读与三封 repair mail 的迁移别名。
- 相关 Node 测试 25/25 通过；整个 NagiBridge 使用本机 Roslyn 与真实 Stardew/SMAPI 程序集编译成功。候选 DLL SHA-256 `3F8424B4F9FEF3A017C872712EE491DB8F2FE235A8FE837DA8BAF10B482BEFE7`。

2026-11-30 21:45 已备份旧 Mod 与有效 `.env`，安装候选 DLL/PDB/manifest/config 与五封私有 Mod 内容；旧 Cyberboss mail/surprise runtime 均设为 `false`。苏苏将亲自重启 Cyberboss；真实离线、多存档与邮箱保护验收仍待重启/重开游戏后进行。


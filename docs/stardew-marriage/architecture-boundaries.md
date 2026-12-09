# 星露谷共同生活架构边界

> 状态：2026-12-02 第一轮整理后的当前结构图。Router、BridgeClient/Gateway 与 Household 领域边界已经落地并通过统一验证；目录整体迁移与公开发布尚未进行。

## 先看结论

当前系统已经有五层，只是边界仍被几个大文件和旧 runtime 叠在一起：

1. **游戏身体层**：SMAPI Mod 里的移动、事件、睡眠、劳动、战斗、钓鱼、家庭箱、邮件生命周期和 HTTP 端点。
2. **稳定桥接层**：`/companion/*` HTTP 契约，以及游戏内事件流、菜单指纹、背包请求和状态快照。
3. **Cyberboss 陪伴层**：轮询游戏、压缩近期生活、决定何时唤醒主线程，并把说话、表情、睡眠、工作和家庭操作暴露为工具。
4. **私人婚后内容层**：只属于苏苏与卫见衡的信件定义、触发条件、标题与正文；构建后作为本地内容包交给 Mod。
5. **历史兼容层**：早期由 Cyberboss 主动选择和重注入邮件的 surprise/mail runtime。代码仍保留，启用由配置控制；当前私人婚后信已经迁到游戏侧离线生命周期。

## 当前实现事实

### 游戏身体层

- `NagiBridge-main/ModEntry.cs` 仍是主要组合根，也承载大量通用 API、菜单、节日、小游戏和 companion glue。它已超过五千行，是当前最明显的整理压力点。
- 已抽出的 companion 组件：
  - `CompanionFollower.cs`：同图跟随、跨图追赶与手动暂停。
  - `CompanionWorkmate.cs`：局部劳动、护妻战斗、原生钓鱼和返回爱心。
  - `CompanionEventStore.cs`：供外部读取的结构化事件。
  - `CompanionMailRegistry.cs`：运行时 `Data/Mail` 正文注册。
  - `CompanionDeliveryLedger.cs`：进程内投递幂等。
  - `PrivateMarriageMailCatalog.cs`：安装在 Mod 内的私人婚后信内容、触发与迁移定义。
- `ModConfig.cs` 同时包含 companion、workmate、事件、睡眠、私人邮件和旧聊天/API 模式配置；配置尚未按层分组。
- `/companion/state|events|follow|work|mail|chests|household|items` 已由 `companion-api-contract.json` 记录，并通过 `CompanionApiRouter` 分发；具体 handler 与游戏主线程调度仍由 `ModEntry.cs` 组合。

### Cyberboss 陪伴层

- `src/services/stardew-companion-service.js` 负责快照、事件、近期生活、菜单与背包请求、说话、表情、睡眠、工作和家庭操作；它是线程与游戏身体之间的主要适配器。
- `src/app/stardew-companion-poller.js` 负责时间调度与 system wake，把普通心跳、聊天、选择和背包请求送进同一条日常主线程。
- `src/tools/tool-host.js` 暴露 `cyberboss_stardew_*` 工具；这些工具应继续只依赖稳定桥接契约，不直接认识私人信件正文。
- `src/core/app.js` 只负责装配和启停 poller；项目工具的具体服务由 `src/tools/create-project-tooling.js` 创建。

### 私人内容层

- 权威源位于 `<CYBERBOSS_STATE_DIR>\stardew-marriage\surprises.json`，不进入通用源码仓库。
- `scripts/build-stardew-private-marriage-mod-content.js` 把私有定义构建成 `private-marriage-mails.json`。
- `PrivateMarriageMailCatalog.cs` 在主机实例加载该内容包，把正文注册进 `Data/Mail`，以游戏事件触发、按存档 `modData` 记录 queued/opened，并保护正文缺失时的邮箱消费。
- 通用桥与公开仓库只保存 schema、构建器、生命周期代码和测试，不保存我们家的正文。

### 历史兼容层

- `stardew-marriage-surprise-service/runtime`、`delivery-adapter`、`mail-runtime` 与 `mail-rehydrator` 保存了早期外部投递路线和迁移证据。
- 这些模块仍由 `create-project-tooling.js` 实例化，实际运行由环境配置门控。
- 整理时先把它们标成 legacy-compatible；等私人 Mod 生命周期完成多存档和重启验收，再决定保留迁移工具、移入 `legacy/`，或删除运行时装配。这个选择需要单独决定，不能在搬目录时顺手完成。

## 候选目标结构

```text
NagiBridge-main/
  ModEntry.cs           启动、装配、SMAPI 事件与主线程调度
  Api/                  companion 路由与共享契约
  Companion/
    CompanionFollower.cs
    CompanionWorkmate.cs
    CompanionEventStore.cs
  Household/            Catalog、Rules、InventoryService 作为同一领域
  Mail/                 Registry、Ledger、通用私有内容 loader

Cyberboss 现有仓库位置
  stardew-bridge-client.js
  stardew-companion-gateway.js
  stardew-companion-service.js
  stardew-companion-poller.js

private content outside repo
  surprises.json
  generated private-marriage-mails.json
```

这只是职责地图，不要求每个名字都变成独立文件夹或类。第一轮整理只形成少数领域边界，不改端点、配置名、存档 key、邮件 ID、事件名或现场行为。

## 模块粒度停止规则

- 一个模块对应一个清楚的业务领域或跨层边界；文件数量不是目标。
- 同一领域的读取、规则与写入可以分文件，但共同住在一个领域目录，不继续拆成更多微型服务。
- 只有出现真实重复、独立测试需求或不同发布边界时才增加抽象层。
- 一轮测试全绿只说明当前切片安全，不自动授权继续拆下一块。
- 当理解一个功能需要来回跳转的成本超过单文件复杂度时，优先合并或停止拆分。
- 当前第一轮模块化到 Household 为止；接下来转向文档、公开/私人边界、构建入口与发布整理。

## 第一轮安全切片

1. 已建立 `NagiBridge-main/companion-api-contract.json`，锁住当前方法、路径、目标角色与用途。
2. 已把十三个 `/companion/*` route dispatch 搬入 `CompanionApiRouter.cs`；`ModEntry` 只负责注入现有 handler，所有请求/响应与动作实现保持原样。
3. 已新增 `src/services/stardew-bridge-client.js`，统一超时、JSON 编解码和 HTTP 错误；companion service、旧 mail delivery 与 mail rehydrator 已复用它，同时保留原有注入点和业务错误标签。
4. 已新增 `src/services/stardew-companion-gateway.js`：按 `target/companion` 发现在线实例、缓存已验证角色、处理瞬时 state 失败后的 status fallback，并可按角色发送请求；companion service 已把快照与角色解析委托给 gateway。
5. 已新增 `HouseholdCatalog.cs`，接管家庭箱位置扫描、建筑内部发现、标签读取、物品汇总与关键词查询；标签写入、自动归箱和取物仍由原逻辑负责。
6. 已新增 `HouseholdRules.cs`，集中保存九类箱子标签、旧标签兼容、物品分类、保留规则与查询匹配；Catalog 与原组织逻辑共享同一份纯规则。
7. 已新增 `HouseholdInventoryService.cs`，接管按分类归箱与从家庭箱取物；HTTP 参数、主线程调度和自动触发仍留在 `ModEntry`。
8. 第一轮代码拆分在 Household 停止；标签、布告栏、睡眠与事件 runner 保持现状，不继续制造新模块。
9. 下一阶段整理旧文档、公开/私人发布边界、统一构建测试入口和私人 GitHub 快照；完成后再按真实维护痛点决定是否需要第二轮拆分。

## 保护边界

- 私人信件正文、触发惊喜和成人事件继续只留在 `.cyberboss` 私密目录及本地生成内容包。
- 当前 `/companion/*` 路径、工具名、存档 `modData` key、婚姻关系与已读邮件状态保持兼容。
- 运行中的游戏不热替换 DLL；安装、重载与存档现场验收继续由苏苏明确决定。
- 当前工作树包含大量既有改动；整理按小切片提交或独立分支进行，并始终保留刚完成的私人 GitHub 快照。

## 尚未决定

- 旧 Cyberboss surprise/mail runtime 在私人 Mod 完成长期验收后是继续作为迁移工具，还是进入只读归档。
- `NagiBridge-main` 里的旧聊天 UI、API 模式与小游戏是否与 companion Mod 分包。
- 社区开源的最小范围：只开放桥与 companion body，还是连同通用 household/workmate 一起发布。



# 2026-10-30 私有邮件正文重注入协议证据

## 范围

本切片只实现 Cyberboss 侧目录恢复与 fake NagiBridge HTTP 协议。测试使用虚构正文、随机本地端口和 Node 临时进程；没有连接真实 7842/7843，没有创建真实惊喜定义，没有安装 DLL、改配置、重启服务或读写存档。

## 为什么需要重注入

原生 mail ID 能跨游戏重启留在 `mailForTomorrow` 或 `mailbox`，但自定义 `Data/Mail` 正文若只在 NagiBridge 内存中，Mod 重启后会消失。重复排队会带来新的投递歧义；把正文写进 sidecar 又会增加第二份私密长期存储。

候选 1 因此把两个动作分开：

1. 正常投递负责注册正文并把稳定 mail ID 排入游戏邮箱。
2. 重启恢复只重新注册仍待收的正文，明确 `queue:false`，不再次排队。

## 已实现

- `createMailEnvelope` 统一正常邮件投递与重注入使用的 mail ID、sender、title、text、delivery key 规范化。
- `buildDeliveredMailCatalog` 从私有定义和公开投递状态恢复已成功投递的邮件目录；公开状态本身仍不含正文。
- `createNagiBridgeMailRehydrator` 查询 `/companion/mail/status`，只选择同时满足以下条件的 ID：
  - 属于当前 Cyberboss 私有定义；
  - 已在公开账本中成功投递；
  - 仍存在于游戏待收集合；
  - 当前 NagiBridge 内存尚未注册正文。
- 缺失项发送到 `/companion/mail/register`，带 `queue:false` 与 `kind=stardew_marriage_mail_registration`。
- 外来待收 ID 被忽略；重复握手不重复注册；畸形列表、未确认响应和 mail ID 不匹配均拒绝继续。

## 可重复验证

测试入口：

- `test/stardew-marriage-mail-delivery-adapter.test.js`
- `test/stardew-marriage-mail-rehydrator.test.js`

本切片两文件 6/6 通过。加入既有陪伴桥、婚姻/邮件元数据、上下文、惊喜服务、HTTP adapters、NagiBridge ledger 与玩家配偶探针后，项目相关合并测试 40/40 通过。

fake bridge 首次状态包含一个自有待收 ID 与一个外来 ID：只注册自有 ID，正文请求带 `queue:false`。第二次握手把该 ID 报为已注册：没有第二次 POST。公开状态夹具不包含正文。

## 仍未证明

- NagiBridge 真实 `/companion/mail/status` 或 `/companion/mail/register` 已存在。
- `Data/Mail` asset 编辑与 invalidation 的正确时点。
- 游戏启动、存档加载、返回标题与切换存档时的握手顺序。
- 玩家打开邮箱前 Cyberboss 一定完成重注入。
- host/farmhand 哪一侧拥有邮件注册与投递责任。

因此候选 1 仍是探索中的协议原型，不是 ADR、运行时接入、已编译 Mod 或现场验收。

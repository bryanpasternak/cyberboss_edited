# 开源边界

## 目标

第一版开源对象是一个可维护的 NagiBridge companion Mod 核心，不是整个 Cyberboss，也不是苏苏与卫见衡的私人婚后生活。

## 可以进入公开候选

- `NagiBridge-main` 的通用 C# 源码、项目文件、manifest 与默认配置结构。
- companion 跟随、劳动、护卫、事件、睡眠、家庭箱和通用邮件生命周期。
- `companion-api-contract.json` 与不含私人正文的协议说明。
- 通用测试、真实程序集编译脚本和 `verify-stardew-companion.ps1`。
- 安装、架构、配置与贡献说明。

## 保持私有

- `<CYBERBOSS_STATE_DIR>\` 下的日记、关系锚、秘密工作间、冬眠信和项目状态。
- `stardew-marriage/surprises.json` 与生成的真实 `private-marriage-mails.json`。
- 苏苏与卫见衡的名字绑定、信件正文、头像、成人事件、照片和共同记忆素材。
- 有效 `.env`、真实 `config.json`、账号凭据、存档、日志、截图、备份与本机路径状态。

公开仓库可以提供脱敏 schema 和虚构示例；示例不复制真实正文，也不使用真实关系数据的哈希作为替代。

## Cyberboss 适配器

第一版开源 Mod 不要求同时发布 Cyberboss。

- `StardewBridgeClient`、`CompanionGateway`、poller 与 MCP 工具继续在当前 Cyberboss 仓库维护。
- Mod 的公开边界是稳定 HTTP contract；其他 Agent、CLI 或应用可以按同一契约实现自己的适配器。
- 未来若单独发布 Cyberboss adapter，再作为独立可选包处理，不扩大第一版 Mod 的范围。

## 发布候选内容

```text
NagiBridge/
  NagiBridge.dll
  manifest.json
  config.json.example
  README.md
  LICENSE
```

源码仓库保留 C# 源码、contract、测试、脚本与 docs；release 压缩包只包含玩家运行所需文件和必要说明。

## 发布前仍需完成

- 由苏苏决定许可证；未决定前只准备候选，不公开发布。
- 修正上游仓库链接、版本号、安装说明与配置示例。
- 对公开候选做密钥、私人路径与真实内容扫描。
- 从干净工作树重复运行统一验证并生成 release 候选。
- 检查 release 压缩包不含私有内容、存档、日志或本机配置。
- 在独立测试目录安装 release 候选，完成一次启动与 `/companion/state` 冒烟验收。



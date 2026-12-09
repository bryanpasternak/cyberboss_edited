# 2026-11-06：跨重启 occurrence 单次选择证据

## 目标

验证同一次游戏 occurrence 中有多条匹配惊喜时，成功投递最高优先级项后，即使创建全新的 Cyberboss runtime/service，较低优先级项也不会继续补发；下一个 occurrence 仍能正常选择。

## 实现证据

- `StardewMarriageSurpriseService.commitDelivery` 在同一次状态替换中写入 delivery history 与 occurrence 完成记录。
- `collectEligible` 在加载定义后读取持久 occurrence 记录，已完成时返回空候选与原选择元数据。
- coordinator 返回 `occurrence_already_completed`；runtime 将其视为已完成的可解释跳过，并重新放入进程内完成窗口。
- occurrence 记录只含 surprise ID、完成时间与游戏总天数，最多保留最近 256 项。

## 可重复验证

```powershell
node --test test/stardew-marriage-surprise-service.test.js test/stardew-marriage-surprise-runtime.test.js
node --test test/stardew-*.test.js
```

结果：

- 聚焦 service/runtime：22/22 通过，0 失败。
- 全部 Stardew 测试：62/62 通过，0 失败。
- 修改的两个 JavaScript 源文件均通过 `node --check`。

测试使用临时私有目录、虚构惊喜与随机 loopback fake bridge。跨重启测试创建第二个 runtime/service，确认 bridge 请求仍为一次，并确认新 seq 对应的新 occurrence 可再次选择最高优先级项。

## 证据边界

- 已验证源码、状态兼容、原子提交、有界记录与离线 runtime 重建。
- runtime 仍默认关闭；本轮没有读取真实私有惊喜正文、连接 7842/7843、改有效配置、安装 DLL、重启服务或触碰存档。
- HUD 外部成功、本地提交失败且双方随后重启的重复窗口仍存在，继续由 Open Question 002 追踪。

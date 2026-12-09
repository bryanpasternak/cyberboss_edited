# 2026-11-28 原生玩家求婚与 DialogueBox 选项缺口现场证据

## 现场范围

在一次性联机测试农场中，主机玩家苏苏与 farmhand 卫见衡同时在线。测试使用当前已安装的 Stardew Valley 1.6.15、SMAPI 4.5.2 与 NagiBridge；没有触碰苏苏原有存档。

## 已验证

- 两个 NagiBridge 实例分别在 `7842` 与 `7843` 就绪，主机与 farmhand 的玩家 ID、名字、角色和同图在线状态可读。
- farmhand 获得一枚原生 `Wedding Ring`，选中后面对苏苏执行一次互动，游戏真实打开“请苏苏与你结婚？”确认框。
- farmhand 手动确认后，苏苏主窗口收到并接受求婚；双方对话分别显示“婚礼将在 3 天后举行”与“苏苏接受了你的结婚提议”。
- 原生联机玩家求婚链路在当前版本与一次性测试存档中成立。

## 发现的缺口

- 当前 `/menu` 对求婚 `DialogueBox` 返回 `responses:null`。本地程序集反射确认 `DialogueBox.responses` 的实际类型为 `Response[]`，而源码按 `List<Response>` 转换，因此读取失败。
- `/key` 的通用 `confirm` 在 `DialogueBox` 上调用 `receiveLeftClick(0, 0)`；该求婚问题需要先选中具体回复，调用没有推进对话。
- `/menu/click { option: 0 }` 两次返回 `clicked:"response"`，实际确认框保持原样。IL 检查确认 `DialogueBox.receiveLeftClick` 依赖 `selectedResponse != -1`；旧实现没有先调用 `performHoverAction`，因此报告了假成功。
- Windows 窗口未完整显示只影响人工观察，不是 HTTP 自动选择失败的根因。

## 源码修复

- 统一从 `responses` 或 `dialogueResponses` 读取任意 `IEnumerable<Response>`，兼容当前 `Response[]`。
- 选项点击前先对对应组件执行 `performHoverAction`，再调用 `receiveLeftClick`。
- `/menu/click` 返回选项 key/text，并比较菜单与正文前后状态；未推进时返回 `ok:false`，避免再次把调用执行误报成游戏成功。
- 通用 confirm 在问题对话框中选择当前回复；没有当前选择时使用第一个可见回复。

## 状态边界

- 求婚与订婚已在当前一次性测试存档现场成功。
- 修复已写入仓库源码；聚焦静态契约测试 3/3、全部 Stardew 测试 65/65 通过。
- 修复尚未隔离编译；正在运行的游戏仍加载旧 DLL，尚未安装、重启或现场复验。
- 婚礼、婚后同住、离线 farmhand、次日加载与重新连接仍待后续现场验收。

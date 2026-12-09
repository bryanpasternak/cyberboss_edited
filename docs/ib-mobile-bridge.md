# IB 小手机接入 Cyberboss

IB 使用一个固定的渠道身份 `ib:local / ib:susu`。Cyberboss 会为这个 binding 创建并持续恢复独立 threadId；现有微信、Telegram、QQ 绑定不变。

## 第一版边界

- IB 前端可以直接本地打开，或部署到 Netlify / Cloudflare Pages。
- Cyberboss IB bridge 只监听 `127.0.0.1:8787`。
- Cloudflare Quick Tunnel 把这个本地端口临时映射为 HTTPS `*.trycloudflare.com` 地址。
- Quick Tunnel 不支持 SSE，所以 IB 中必须关闭该 API 配置的“流式回复”。
- IB 的当前画面通过 OpenAI `image_url` 进入桥，保存为 IB 独立状态目录中的图片附件，再交给 Cyberboss 的原生视觉附件通道。
- IB 内置 Auto Memory 暂时不作为关系记忆源；第一条真实对话生成 threadId 后，再让 Stone Memory 单独重建和监听它。

## 本地启动

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-ib-bridge.ps1
```

脚本第一次运行会在 `%USERPROFILE%\.cyberboss-ib\ib-api-token.txt` 生成一个随机 API token，并在控制台显示 IB 要填写的本地 Endpoint、模型名和 API Key。这个状态目录独立于现有 `~/.cyberboss`。

如果前端已经有固定地址，启动时传入精确 Origin：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-ib-bridge.ps1 `
  -AllowedOrigin "https://your-project.netlify.app"
```

## 临时公网地址

在另一个 PowerShell 窗口运行：

```powershell
cloudflared tunnel --url http://127.0.0.1:8787
```

Cloudflare 会打印一个临时地址，例如 `https://random-words.trycloudflare.com`。IB 中填写：

```text
服务商：自定义
Endpoint：https://random-words.trycloudflare.com/v1/chat/completions
API Key：start-ib-bridge.ps1 显示的随机 token
模型：cyberboss-ib
支持图片识别：开启
流式回复：关闭
```

Quick Tunnel 重启后域名会变化，只需替换 IB 的 Endpoint。正式域名不会改变线程绑定或 Stone Memory 数据。

## 验证独立线程

IB 完成第一轮回复后，检查独立状态目录里的 `sessions.json`。其中 `ib:ib:local:ib:susu` binding 对应的 threadId 就是 IB 线程；它不应等于现有主聊天 threadId。确认后再对该 threadId 执行 Stone Memory 的只读检查和重建流程。

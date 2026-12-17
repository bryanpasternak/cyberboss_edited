# CyberBoss 手机访问与部署方案

2026-12-15 · **待试用，尚未部署。** 当前可按 [README](README.md) 在本机体验虚构对话。远程访问、真实聊天接口和 Telegram Mini App 都还没有接入。

## 首选试用方案

先用已有的家庭电脑同时提供网页和聊天接口，通过 Tailscale Funnel 让手机浏览器访问。目标是让文字聊天尽量不增加固定开销，暂不购买域名、不租云服务器。可以接受网络中转，语音通话等有实际需求时再单独评估。

| 环节 | 拟议做法 |
| --- | --- |
| 打开网页 | 手机访问 Funnel 提供的 `*.ts.net` HTTPS 网址。手机端无需安装 Tailscale。家庭电脑上的 Web 服务只提供 `chat-web/dist/` 中的构建产物。 |
| 收发消息 | 网页向同一网址下的聊天接口发请求。服务端核验身份后，才将消息交给对应的 CyberBoss 会话。具体接口和登录方式待定。 |
| 保存记录 | 真实接入后，聊天原文仍由 CyberBoss 管理。计划沿用已绑定的 Telegram 身份和共享账本。前端只接收获准展示的内容。 |
| 家庭电脑离线 | 电脑关机、休眠或隧道中断时，新页面可能打不开，已打开的页面也无法收发。恢复后先核对消息状态，避免重复发送。 |

[Funnel 官方说明](https://tailscale.com/docs/features/tailscale-funnel)列明该功能面向所有套餐，当前处于 Beta，有带宽限制。以[个人套餐](https://tailscale.com/pricing)为试用起点。模型调用、家庭网络和用电开销另计。

## 公开入口和私人数据

**Funnel 提供的地址可从公网访问。** 仅知道网址不应获得聊天权限。后续只开放专用 Web 服务，保留现有机器人、管理端口、工作目录和状态文件的本地访问边界。[Vite 的开发和预览服务](https://vite.dev/guide/static-deploy)只用于本地测试。

- 在接入真实数据前，服务端须验证登录状态和允许访问的身份。直接请求历史、发消息或调用工具也要逐项检查权限。未登录、身份不匹配或会话过期时拒绝访问。
- 如接入 Telegram Mini App，服务端按[官方说明](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)验证 `initData` 签名和时间，再核对账号绑定。独立浏览器的登录方式另定。
- 模型密钥和 Bot Token 只留在服务端。公开仓库不记录真实访问地址、账号、聊天原文或凭据。

## 将来怎么验证

1. **先试网页。** 获准试用后，在家庭电脑用隔离的静态服务提供模拟版。手机分别用 Wi-Fi 和移动网络打开，检查首屏、键盘、翻页和重新加载。仅提供构建目录，保持真实后台断开。
2. **再试消息往返。** [当前模拟回复](src/mocks/chat.ts)在浏览器内生成。后续用独立测试接口回传每次新生成的测试编号，确认请求确实到达家庭电脑。再测首段回复耗时、连续发送、切换网络和断线恢复。
3. **验证访问权限和停用。** 用虚构数据确认本人可访问，未登录或其他身份无法读取和发送。按 [Funnel 命令说明](https://tailscale.com/docs/reference/tailscale-cli/funnel)关闭本次入口并停止测试服务，从手机确认外部地址失效，原聊天渠道仍可用。

以上通过后再决定是否接入真实账号。网页消息是否改变主动提醒的投递渠道，需要在接入前确认。

## 什么时候考虑其他方案

| 需求 | 备选与取舍 |
| --- | --- |
| 只允许已加入私人网络的设备访问 | 用 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)。手机需接入私人网络，需检查与现有 VPN 能否同时使用。 |
| 家庭电脑离线时也想打开界面 | 用 [Vercel Hobby](https://vercel.com/docs/plans/hobby) 或 [Cloudflare Pages](https://developers.cloudflare.com/pages/get-started/direct-upload/) 托管静态网页。平台提供网址，家庭聊天接口仍需单独连通。 |
| 想长期使用自己的域名，或 Funnel 实测不合适 | 可评估自有域名和 [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/)。常规公开入口需在 Cloudflare 管理域名。[临时隧道](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)重建会换网址，且不支持 SSE 流式推送。 |
| 文字聊天经常断线，或以后需要实时语音 | 先分别测网页加载、家庭接口往返和模型响应，再决定是否更换线路、增加中转服务器或采用独立音频方案。购买域名本身不保证提速。 |

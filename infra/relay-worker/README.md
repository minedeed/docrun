# DocRun Remote Link Relay Worker (`docrun.ink/relay/*`)

面向 **Cloudflare Workers 免费版** 设计的零知识端到端加密中继与信令服务。

## 特性
- **Workers Free 兼容**：使用 `new_sqlite_classes`（SQLite-backed Durable Objects）。
- **挂机 0 时长消耗**：启用 **WebSocket Hibernation API** 与 `setWebSocketAutoResponse("ping", "pong")`，电脑端 24 小时挂机待命不消耗每日 `13,000 GB-s` 计算配额。
- **零知识隐私**：所有业务帧均在客户端/桌面端使用 `X25519 + AES-256-GCM` 端到端加密，Worker 只做外层路由透传，无法读取任何对话、代码或凭据。
- **支持自由部署**：任何用户都可以部署到自己的免费 Cloudflare 账号并在 DocRun 设置中填入自定义中继地址。

## 部署到官方域名 (`docrun.ink/relay/*`)

```bash
cd infra/relay-worker
npx wrangler login
npx wrangler deploy
```

部署完成后验证健康检查：

```bash
curl https://docrun.ink/relay/health
```

## 开源用户自建部署（免费 `*.workers.dev`）

1. 复制 `wrangler.toml`，删掉 `routes = [...]` 段；
2. 执行 `npx wrangler deploy`，获取生成的 `https://docrun-relay.<your-subdomain>.workers.dev`；
3. 在 DocRun 桌面端和手机端的「远程联机 → 高级设置」中填入该 URL 即可。

# DocRun 百度网盘 OAuth 中转服务（Cloudflare Worker）

将本目录下的零依赖 `worker.js` 部署到 `https://docrun.ink/oauth/baidu/*` 后，所有 DocRun 桌面端（Linux / Windows / macOS）与 Android 客户端均可**免配置一键登录百度网盘**，无需在客户端或公开代码库中存放 `SecretKey`。

## 3 步完成部署（Cloudflare 控制台直接粘贴，无需安装 CLI）

1. **百度开放平台配置回调页**
   - 进入百度网盘开放平台控制台 → 应用详情 → 安全设置 → 添加 OAuth 授权回调页地址：
     ```text
     https://docrun.ink/oauth/baidu/callback
     ```
2. **创建 Cloudflare Worker 并配置加密机密**
   - 打开 Cloudflare 控制台 → **计算 (Workers) → Workers 和 Pages → 创建 → 从 Hello World 开始**，命名为 `docrun-baidu-oauth`。
   - 点击 **编辑代码**，将本目录下的 `worker.js` 完整粘贴进去并点击 **部署**。
   - 进入该 Worker 的 **设置 → 变量和机密**，添加：
     - `BAIDU_APP_KEY`：你的百度应用 AppKey
     - `BAIDU_SECRET_KEY`（务必勾选 **加密 / Secret**）：你的百度应用 SecretKey
     - `BAIDU_APP_NAME`（可选，默认 `docrun`）：你的百度开放平台应用名称
3. **绑定 `docrun.ink` 路由**
   - 进入该 Worker 的 **设置 → 域和路由 → 添加 → 路由**：
     - 路由：`docrun.ink/oauth/baidu/*`
     - 区域：`docrun.ink`
   - 浏览器访问 `https://docrun.ink/oauth/baidu/health`，看到 `"ok": true, "configured": true` 即部署成功！

## 或者使用 Wrangler CLI 部署

```bash
cd infra/baidu-oauth-worker
npx wrangler secret put BAIDU_APP_KEY
npx wrangler secret put BAIDU_SECRET_KEY
npx wrangler deploy
```

## 隐私与安全说明

- 本 Worker 为**纯无状态 OAuth 转发**，不连接任何数据库/KV/R2，不记录日志，不接触用户的任何笔记或网盘文件。
- 所有笔记同步流量均由用户本机 DocRun 客户端直连百度网盘官方 OpenAPI，不经过 `docrun.ink`。

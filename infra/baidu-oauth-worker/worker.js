/**
 * DocRun Official Baidu Netdisk OAuth 2.0 Relay (Cloudflare Worker)
 * Route: https://docrun.ink/oauth/baidu/*
 *
 * Stateless & zero-storage:
 * - Holds BAIDU_APP_KEY and encrypted BAIDU_SECRET_KEY exclusively in Cloudflare Worker Secrets.
 * - Never logs, persists, or inspects any user tokens or Netdisk files.
 *
 * Required Cloudflare Worker Secrets / Variables:
 *   - BAIDU_APP_KEY     (Secret or Plaintext)
 *   - BAIDU_SECRET_KEY  (Encrypted Secret — NEVER commit to Git)
 *   - BAIDU_APP_NAME    (Optional, defaults to "docrun")
 */

import { FAVICON_SVG, HOME_HTML, PRIVACY_HTML, ROBOTS_TXT } from "./site.js";
import { handleRssRequest } from "./rss.js";
import { PRESETS_JSON } from "./presets.js";

const BAIDU_AUTHORIZE_URL = "https://openapi.baidu.com/oauth/2.0/authorize";
const BAIDU_TOKEN_URL = "https://openapi.baidu.com/oauth/2.0/token";
const GITHUB_LATEST_RELEASE_API = "https://api.github.com/repos/minedeed/docrun/releases/latest";
const BAIDU_UA = "pan.baidu.com";
const DEFAULT_APP_NAME = "docrun";

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

function htmlResponse(title, bodyHtml, status = 200) {
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>${escapeHtml(title)} — DocRun</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans CJK SC", sans-serif; background: #0f172a; color: #e2e8f0; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 20px; }
    .card { max-width: 440px; width: 100%; background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.4); text-align: center; }
    h1 { margin: 0 0 12px; font-size: 18px; color: #f8fafc; }
    p { margin: 0 0 16px; font-size: 13px; line-height: 1.6; color: #94a3b8; }
    .btn { display: inline-block; background: #0284c7; color: #fff; text-decoration: none; font-size: 13px; font-weight: 600; padding: 10px 20px; border-radius: 8px; }
    .btn:hover { background: #0ea5e9; }
    .err { color: #fca5a5; background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.3); border-radius: 8px; padding: 10px 12px; font-size: 12px; word-break: break-word; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    ${bodyHtml}
  </div>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function base64UrlEncode(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str) {
  try {
    const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
    const bin = atob(padded);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function getCallbackUrl(requestUrl) {
  return `${requestUrl.origin}/oauth/baidu/callback`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");

    if (request.method === "OPTIONS") {
      return jsonResponse({ ok: true }, 204);
    }

    const isGetOrHead = request.method === "GET" || request.method === "HEAD";

    // --- Official Website Routes (`https://docrun.ink/`) ---
    if (isGetOrHead && (path === "" || path === "/index.html")) {
      return new Response(request.method === "HEAD" ? null : HOME_HTML, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=300",
        },
      });
    }

    if (isGetOrHead && (path === "/privacy" || path === "/privacy.html")) {
      return new Response(request.method === "HEAD" ? null : PRIVACY_HTML, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=300",
        },
      });
    }

    if (isGetOrHead && path === "/favicon.svg") {
      return new Response(request.method === "HEAD" ? null : FAVICON_SVG, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    if (isGetOrHead && path === "/robots.txt") {
      return new Response(request.method === "HEAD" ? null : ROBOTS_TXT, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    // --- DocRun Official RSS Bridge & Dynamic Presets (`https://docrun.ink/rss*`) ---
    if (path === "/rss" || path.startsWith("/rss/")) {
      return handleRssRequest(request, url, PRESETS_JSON);
    }

    if (request.method === "GET" && path === "/api/latest-release") {
      try {
        const ghResp = await fetch(GITHUB_LATEST_RELEASE_API, {
          headers: {
            "User-Agent": "DocRun-Site/1.0",
            Accept: "application/vnd.github+json",
          },
          cf: { cacheTtl: 600, cacheEverything: true },
        });
        if (!ghResp.ok) {
          return jsonResponse({ ok: false, error: `github_http_${ghResp.status}` }, 502);
        }
        const raw = await ghResp.json();
        const assets = Array.isArray(raw.assets)
          ? raw.assets.map((a) => ({
              name: a.name,
              size: a.size,
              url: a.browser_download_url,
            }))
          : [];
        return new Response(
          JSON.stringify({
            ok: true,
            tag: raw.tag_name || "",
            name: raw.name || raw.tag_name || "",
            published_at: raw.published_at || "",
            html_url: raw.html_url || "https://github.com/minedeed/docrun/releases/latest",
            assets,
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "public, max-age=600",
              "Access-Control-Allow-Origin": "*",
            },
          }
        );
      } catch {
        return jsonResponse({ ok: false, error: "fetch_failed" }, 502);
      }
    }

    const appKey = (env.BAIDU_APP_KEY || "").trim();
    const secretKey = (env.BAIDU_SECRET_KEY || "").trim();
    const appName = (env.BAIDU_APP_NAME || DEFAULT_APP_NAME).trim() || DEFAULT_APP_NAME;
    const callbackUrl = getCallbackUrl(url);

    // 1. Health / capability probe (never exposes SecretKey)
    if (path === "/oauth/baidu/health" || path === "/oauth/baidu/info") {
      return jsonResponse({
        ok: true,
        configured: Boolean(appKey && secretKey),
        app_name: appName,
        redirect_uri: callbackUrl,
      });
    }

    if (!appKey || !secretKey) {
      return htmlResponse(
        "OAuth 服务尚未完成配置",
        `<div class="err">请在 Cloudflare Worker 的环境变量与机密中设置 <code>BAIDU_APP_KEY</code> 和加密机密 <code>BAIDU_SECRET_KEY</code>。</div>`,
        500
      );
    }

    // 2. Start OAuth flow: GET /oauth/baidu/start?platform=desktop&port=17396&nonce=...
    if (path === "/oauth/baidu/start") {
      const platform = url.searchParams.get("platform") === "android" ? "android" : "desktop";
      const portRaw = Number(url.searchParams.get("port") || "0");
      const port = Number.isInteger(portRaw) && portRaw >= 1024 && portRaw <= 65535 ? portRaw : 0;
      const nonce = (url.searchParams.get("nonce") || "").trim().slice(0, 64);

      if (platform === "desktop" && port === 0) {
        return htmlResponse("缺少本地回调端口", `<div class="err">请从 DocRun 客户端发起百度网盘登录。</div>`, 400);
      }
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(nonce)) {
        return htmlResponse("无效的安全校验参数", `<div class="err">请从 DocRun 客户端重新发起登录。</div>`, 400);
      }

      const state = base64UrlEncode({ t: platform, p: port, n: nonce });
      const authUrl = new URL(BAIDU_AUTHORIZE_URL);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("client_id", appKey);
      authUrl.searchParams.set("redirect_uri", callbackUrl);
      authUrl.searchParams.set("scope", "basic,netdisk");
      authUrl.searchParams.set("display", platform === "android" ? "mobile" : "page");
      authUrl.searchParams.set("state", state);

      return Response.redirect(authUrl.toString(), 302);
    }

    // 3. OAuth Callback from Baidu: GET /oauth/baidu/callback?code=...&state=...
    if (path === "/oauth/baidu/callback") {
      const err = url.searchParams.get("error");
      if (err) {
        const desc = url.searchParams.get("error_description") || err;
        return htmlResponse("已取消百度网盘授权", `<div class="err">${escapeHtml(desc)}</div><p style="margin-top:14px">您可以关闭此页面并返回 DocRun。</p>`, 400);
      }

      const code = (url.searchParams.get("code") || "").trim();
      const stateRaw = (url.searchParams.get("state") || "").trim();
      const state = base64UrlDecode(stateRaw);
      if (!code || !state || typeof state.n !== "string") {
        return htmlResponse("授权回调参数无效", `<div class="err">缺少授权码 (code) 或 state 校验失败，请回到 DocRun 重新点击登录。</div>`, 400);
      }

      // Exchange code -> access_token + refresh_token server-side using encrypted SecretKey
      const tokenUrl = new URL(BAIDU_TOKEN_URL);
      tokenUrl.searchParams.set("grant_type", "authorization_code");
      tokenUrl.searchParams.set("code", code);
      tokenUrl.searchParams.set("client_id", appKey);
      tokenUrl.searchParams.set("client_secret", secretKey);
      tokenUrl.searchParams.set("redirect_uri", callbackUrl);

      const resp = await fetch(tokenUrl.toString(), {
        method: "GET",
        headers: { "User-Agent": BAIDU_UA },
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.error || !data.access_token) {
        const msg = data.error_description || data.error || `HTTP ${resp.status}`;
        return htmlResponse("换取百度网盘令牌失败", `<div class="err">${escapeHtml(msg)}</div><p style="margin-top:14px">请回到 DocRun 重新发起授权。</p>`, 502);
      }

      const params = new URLSearchParams();
      params.set("nonce", String(state.n));
      params.set("access_token", String(data.access_token));
      if (data.refresh_token) params.set("refresh_token", String(data.refresh_token));
      params.set("expires_in", String(data.expires_in || 2592000));
      if (data.scope) params.set("scope", String(data.scope));
      params.set("app_name", appName);

      // Desktop: redirect immediately to DocRun's ephemeral loopback listener (127.0.0.1:<port>)
      if (state.t === "desktop" && Number.isInteger(state.p) && state.p >= 1024 && state.p <= 65535) {
        const localTarget = `http://127.0.0.1:${state.p}/oauth/baidu/complete?${params.toString()}`;
        return new Response(null, {
          status: 302,
          headers: {
            Location: localTarget,
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
          },
        });
      }

      // Android / Mobile: redirect to custom deep-link `docrun://oauth/baidu?...`
      const deepLink = `docrun://oauth/baidu?${params.toString()}`;
      return htmlResponse(
        "百度网盘授权成功",
        `<p>正在自动返回 DocRun 客户端，如未自动跳转请点击下方按钮：</p>
         <a class="btn" href="${escapeHtml(deepLink)}">返回 DocRun 完成绑定</a>
         <script>setTimeout(function(){ window.location.href = ${JSON.stringify(deepLink)}; }, 120);</script>`,
        200
      );
    }

    // 4. Token Refresh: POST /oauth/baidu/refresh  { "refresh_token": "..." }
    if (path === "/oauth/baidu/refresh" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token.trim() : "";
      if (!refreshToken) {
        return jsonResponse({ error: "missing_refresh_token", error_description: "缺少 refresh_token" }, 400);
      }

      const refreshUrl = new URL(BAIDU_TOKEN_URL);
      refreshUrl.searchParams.set("grant_type", "refresh_token");
      refreshUrl.searchParams.set("refresh_token", refreshToken);
      refreshUrl.searchParams.set("client_id", appKey);
      refreshUrl.searchParams.set("client_secret", secretKey);

      const resp = await fetch(refreshUrl.toString(), {
        method: "GET",
        headers: { "User-Agent": BAIDU_UA },
      });
      const data = await resp.json().catch(() => ({ error: "invalid_json" }));
      return jsonResponse(data, resp.ok ? 200 : 400);
    }

    return jsonResponse({ error: "not_found" }, 404);
  },
};

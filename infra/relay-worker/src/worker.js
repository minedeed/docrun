/**
 * DocRun Remote Link Zero-Knowledge Relay (Cloudflare Workers Free Plan)
 * Route: https://docrun.ink/relay/*
 *
 * Architecture:
 * - Uses SQLite-backed Durable Objects (compatible with Workers Free plan).
 * - Uses WebSocket Hibernation API + AutoResponse("ping" -> "pong") so idle
 *   24/7 desktop hosts incur 0 GB-s compute duration while waiting for mobile clients.
 * - Zero-knowledge: only inspects outer routing envelope (`to`, `type`) and relays
 *   end-to-end encrypted payloads (X25519 + AES-256-GCM) untouched.
 * - Also serves as the encrypted signaling channel for Phase 2 WebRTC/ICE P2P hole-punching.
 */

import { DurableObject } from "cloudflare:workers";

const MAX_FRAME_BYTES = 2 * 1024 * 1024; // 2 MiB per frame
const MAX_CLIENTS_PER_HOST = 6;
const MAX_PAIR_TTL_MS = 5 * 60 * 1000; // 5 minutes
const PAIR_RATE_WINDOW_MS = 60 * 1000;
const PAIR_RATE_LIMIT = 15;

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  };
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(),
    },
  });
}

function sanitizeId(raw, maxLen = 64) {
  const s = String(raw || "").trim();
  if (!s || s.length > maxLen) return "";
  if (!/^[a-zA-Z0-9_-]+$/.test(s)) return "";
  return s;
}

function normalizePairCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 12);
}

/**
 * Global lightweight directory for short-lived 6-digit pairing codes (5-min TTL).
 */
export class PairingDirectoryDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS pairings (
        code TEXT PRIMARY KEY,
        host_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rate_limits (
        ip TEXT PRIMARY KEY,
        hits INTEGER NOT NULL,
        window_start INTEGER NOT NULL
      );
    `);
  }

  cleanupExpired(now) {
    this.sql.exec("DELETE FROM pairings WHERE expires_at <= ?", now);
    this.sql.exec(
      "DELETE FROM rate_limits WHERE window_start <= ?",
      now - PAIR_RATE_WINDOW_MS * 2
    );
  }

  checkRateLimit(ip, now) {
    const key = ip || "unknown";
    const rows = this.sql
      .exec("SELECT hits, window_start FROM rate_limits WHERE ip = ?", key)
      .toArray();
    if (rows.length === 0) {
      this.sql.exec(
        "INSERT INTO rate_limits (ip, hits, window_start) VALUES (?, 1, ?)",
        key,
        now
      );
      return true;
    }
    const row = rows[0];
    if (now - Number(row.window_start) > PAIR_RATE_WINDOW_MS) {
      this.sql.exec(
        "UPDATE rate_limits SET hits = 1, window_start = ? WHERE ip = ?",
        now,
        key
      );
      return true;
    }
    const nextHits = Number(row.hits) + 1;
    this.sql.exec("UPDATE rate_limits SET hits = ? WHERE ip = ?", nextHits, key);
    return nextHits <= PAIR_RATE_LIMIT;
  }

  async alarm() {
    this.cleanupExpired(Date.now());
  }

  async fetch(request) {
    const url = new URL(request.url);
    const now = Date.now();
    const clientIp =
      request.headers.get("CF-Connecting-IP") ||
      request.headers.get("X-Forwarded-For") ||
      "unknown";

    if (request.method === "POST" && url.pathname.endsWith("/register")) {
      this.cleanupExpired(now);
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonRes({ ok: false, error: "invalid_json" }, 400);
      }

      const code = normalizePairCode(body?.code);
      const hostId = sanitizeId(body?.host_id);
      const hostPubKey = String(body?.host_pub_key || "").trim();
      const pairNonce = String(body?.pair_nonce || "").trim();
      if (code.length < 6 || !hostId || !hostPubKey || !pairNonce) {
        return jsonRes({ ok: false, error: "missing_fields" }, 400);
      }

      const ttl = Math.min(
        MAX_PAIR_TTL_MS,
        Math.max(30_000, Number(body?.ttl_ms) || MAX_PAIR_TTL_MS)
      );
      const expiresAt = now + ttl;
      const record = {
        code,
        host_id: hostId,
        host_name: String(body?.host_name || "DocRun Desktop").slice(0, 80),
        host_pub_key: hostPubKey.slice(0, 128),
        pair_nonce: pairNonce.slice(0, 128),
        lan_hints: Array.isArray(body?.lan_hints)
          ? body.lan_hints.slice(0, 6).map((x) => String(x).slice(0, 128))
          : [],
        expires_at: expiresAt,
      };

      // Replace any previous code owned by this host so only 1 active code per host exists
      this.sql.exec("DELETE FROM pairings WHERE host_id = ?", hostId);
      this.sql.exec(
        "INSERT OR REPLACE INTO pairings (code, host_id, payload, expires_at) VALUES (?, ?, ?, ?)",
        code,
        hostId,
        JSON.stringify(record),
        expiresAt
      );

      await this.ctx.storage.setAlarm(expiresAt + 5000);
      return jsonRes({ ok: true, code, expires_at: expiresAt });
    }

    if (request.method === "POST" && url.pathname.endsWith("/resolve")) {
      this.cleanupExpired(now);
      if (!this.checkRateLimit(clientIp, now)) {
        return jsonRes(
          { ok: false, error: "尝试过于频繁，请 1 分钟后再试" },
          429
        );
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonRes({ ok: false, error: "invalid_json" }, 400);
      }
      const code = normalizePairCode(body?.code);
      if (code.length < 6) {
        return jsonRes({ ok: false, error: "配对码格式无效" }, 400);
      }
      const rows = this.sql
        .exec(
          "SELECT payload, expires_at FROM pairings WHERE code = ? AND expires_at > ?",
          code,
          now
        )
        .toArray();
      if (rows.length === 0) {
        return jsonRes({ ok: false, error: "配对码不存在或已过期" }, 404);
      }
      const parsed = JSON.parse(String(rows[0].payload));
      return jsonRes({ ok: true, pairing: parsed });
    }

    if (request.method === "POST" && url.pathname.endsWith("/unregister")) {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonRes({ ok: false, error: "invalid_json" }, 400);
      }
      const hostId = sanitizeId(body?.host_id);
      if (hostId) {
        this.sql.exec("DELETE FROM pairings WHERE host_id = ?", hostId);
      }
      return jsonRes({ ok: true });
    }

    return jsonRes({ ok: false, error: "not_found" }, 404);
  }
}

/**
 * Per-host relay room using Cloudflare WebSocket Hibernation API.
 * Keeps desktop hosts online 24/7 with zero idle GB-s duration charges.
 */
export class HostRoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    // Automatically reply "pong" to "ping" at the Cloudflare edge without waking the DO
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong")
    );
  }

  getHostSocket() {
    const sockets = this.ctx.getWebSockets("host");
    return sockets.length > 0 ? sockets[0] : null;
  }

  getClientSockets() {
    return this.ctx.getWebSockets("client");
  }

  safeSend(ws, obj) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {
      try {
        ws.close(1011, "send_failed");
      } catch {
        // ignore
      }
    }
  }

  broadcastHostPresence(online) {
    const payload = {
      type: "relay_presence",
      host_online: online,
      ts: Date.now(),
    };
    for (const cws of this.getClientSockets()) {
      this.safeSend(cws, payload);
    }
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname.endsWith("/status")) {
      const hostWs = this.getHostSocket();
      const clients = this.getClientSockets();
      return jsonRes({
        ok: true,
        host_online: Boolean(hostWs),
        client_count: clients.length,
      });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return jsonRes({ ok: false, error: "expected_websocket" }, 426);
    }

    const role = url.searchParams.get("role") === "host" ? "host" : "client";
    const deviceId =
      sanitizeId(url.searchParams.get("device_id")) ||
      `anon_${crypto.randomUUID().slice(0, 8)}`;

    if (role === "host") {
      // Close any stale host socket cleanly before attaching the fresh one
      for (const old of this.ctx.getWebSockets("host")) {
        try {
          old.close(4001, "replaced_by_new_host");
        } catch {
          // ignore
        }
      }
    } else {
      // Replace duplicate client connection for the same deviceId
      const existing = this.getClientSockets();
      let activeOthers = 0;
      for (const cws of existing) {
        const meta = cws.deserializeAttachment() || {};
        if (meta.deviceId === deviceId) {
          try {
            cws.close(4002, "replaced_by_reconnect");
          } catch {
            // ignore
          }
        } else {
          activeOthers += 1;
        }
      }
      if (activeOthers >= MAX_CLIENTS_PER_HOST) {
        return jsonRes(
          { ok: false, error: "该主机已达到最大同时联机设备数" },
          429
        );
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [role, `dev:${deviceId}`]);
    server.serializeAttachment({
      role,
      deviceId,
      connectedAt: Date.now(),
    });

    // Notify presence immediately upon connect
    if (role === "host") {
      this.broadcastHostPresence(true);
      this.safeSend(server, {
        type: "relay_ready",
        role: "host",
        client_count: this.getClientSockets().length,
      });
    } else {
      const hostWs = this.getHostSocket();
      this.safeSend(server, {
        type: "relay_presence",
        host_online: Boolean(hostWs),
        ts: Date.now(),
      });
      if (hostWs) {
        this.safeSend(hostWs, {
          type: "relay_peer_joined",
          device_id: deviceId,
          ts: Date.now(),
        });
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const raw =
      typeof message === "string"
        ? message
        : new TextDecoder().decode(message);
    if (raw.length > MAX_FRAME_BYTES) {
      this.safeSend(ws, { type: "relay_error", error: "frame_too_large" });
      return;
    }

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    const meta = ws.deserializeAttachment() || {};
    if (meta.role === "host") {
      const targetId = sanitizeId(msg?.to);
      const out = {
        type: msg?.type || "envelope",
        from: "host",
        payload: msg?.payload ?? null,
      };
      if (targetId) {
        const targets = this.ctx.getWebSockets(`dev:${targetId}`);
        for (const t of targets) {
          this.safeSend(t, out);
        }
      } else {
        for (const cws of this.getClientSockets()) {
          this.safeSend(cws, out);
        }
      }
      return;
    }

    // Client -> Host: always stamp `from` from trusted attachment
    const hostWs = this.getHostSocket();
    if (!hostWs) {
      this.safeSend(ws, {
        type: "relay_presence",
        host_online: false,
        ts: Date.now(),
      });
      return;
    }
    this.safeSend(hostWs, {
      type: msg?.type || "envelope",
      from: meta.deviceId || "client",
      payload: msg?.payload ?? null,
    });
  }

  async webSocketClose(ws) {
    const meta = ws.deserializeAttachment() || {};
    if (meta.role === "host") {
      // Only broadcast offline if no replacement host socket is active
      const remainingHosts = this.ctx
        .getWebSockets("host")
        .filter((s) => s !== ws);
      if (remainingHosts.length === 0) {
        this.broadcastHostPresence(false);
      }
    } else if (meta.deviceId) {
      const hostWs = this.getHostSocket();
      if (hostWs) {
        this.safeSend(hostWs, {
          type: "relay_peer_left",
          device_id: meta.deviceId,
          ts: Date.now(),
        });
      }
    }
  }

  async webSocketError(ws) {
    try {
      ws.close(1011, "ws_error");
    } catch {
      // ignore
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    // Strip optional `/relay` prefix so self-hosters can mount at `/` or `/relay/*`
    let path = url.pathname.replace(/\/+$/, "");
    if (path === "/relay") {
      path = "";
    } else if (path.startsWith("/relay/")) {
      path = path.slice("/relay".length);
    }

    if (request.method === "GET" && (path === "" || path === "/health")) {
      return jsonRes({
        ok: true,
        service: "docrun-relay",
        version: "1.0.0",
        hibernation: true,
        sqlite_do: true,
      });
    }

    // Pairing Directory routes
    if (
      path === "/pair/register" ||
      path === "/pair/resolve" ||
      path === "/pair/unregister"
    ) {
      const dirId = env.PAIRING_DIR.idFromName("global");
      const stub = env.PAIRING_DIR.get(dirId);
      return stub.fetch(request);
    }

    // Batch online status lookup for mobile host list (saves requests on Free plan!)
    if (request.method === "POST" && path === "/rooms/status") {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonRes({ ok: false, error: "invalid_json" }, 400);
      }
      const hostIds = Array.isArray(body?.host_ids)
        ? body.host_ids
            .map((x) => sanitizeId(x))
            .filter(Boolean)
            .slice(0, 10)
        : [];
      const statuses = {};
      await Promise.all(
        hostIds.map(async (hid) => {
          try {
            const id = env.HOST_ROOM.idFromName(hid);
            const stub = env.HOST_ROOM.get(id);
            const resp = await stub.fetch("https://room.internal/status");
            const data = await resp.json();
            statuses[hid] = Boolean(data?.host_online);
          } catch {
            statuses[hid] = false;
          }
        })
      );
      return jsonRes({ ok: true, statuses });
    }

    // Per-host room WebSocket & status routes: `/room/:host_id/ws` or `/room/:host_id/status`
    const roomMatch = path.match(/^\/room\/([a-zA-Z0-9_-]{4,64})\/(ws|status)$/);
    if (roomMatch) {
      const hostId = roomMatch[1];
      const id = env.HOST_ROOM.idFromName(hostId);
      const stub = env.HOST_ROOM.get(id);
      return stub.fetch(request);
    }

    return jsonRes({ ok: false, error: "not_found" }, 404);
  },
};

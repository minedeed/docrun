//! Wire protocol & 150ms streaming chunk coalescer for DocRun Remote Link.
//!
//! Designed to be transport-agnostic (LAN WebSocket, Cloudflare Relay WSS, or Phase 2 WebRTC P2P)
//! and ultra-frugal on Cloudflare Workers Free plan daily message quotas.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const DEFAULT_RELAY_URL: &str = "https://docrun.ink/relay";
pub const COALESCE_WINDOW_MS: u64 = 150;

/// Outer routing frame visible to the zero-knowledge relay.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelayWireMsg {
    #[serde(rename = "type")]
    pub msg_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default)]
    pub payload: Value,
    #[serde(default)]
    pub host_online: Option<bool>,
    #[serde(default)]
    pub device_id: Option<String>,
}

/// Decrypted application-level envelope inside an AES-256-GCM encrypted frame.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AppEnvelope {
    RpcReq {
        id: String,
        method: String,
        #[serde(default)]
        params: Value,
    },
    RpcRes {
        id: String,
        #[serde(default)]
        result: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    EventBatch {
        events: Vec<Value>,
    },
    /// Reserved for Phase 2 WebRTC / ICE P2P hole-punching signaling (SDP & ICE candidates).
    Signal {
        signal_type: String,
        data: Value,
    },
}

/// First-time pairing handshake payload (sent over relay before shared key is saved).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairRequestPayload {
    pub device_id: String,
    pub device_name: String,
    pub client_pub_key: String,
    pub pair_nonce: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairDecisionPayload {
    pub approved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_pub_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lan_hints: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Per-session mutual authentication handshake for already-paired devices.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthHelloPayload {
    pub device_id: String,
    pub device_name: String,
    pub client_nonce: String,
    pub mac: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthAckPayload {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_nonce: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mac: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lan_hints: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Coalesces high-frequency AI streaming deltas within a ~150ms window so Cloudflare Free
/// WebSocket message quotas drop by 15x-20x while keeping interactive events (permissions,
/// completion, errors) instant at 0ms latency.
#[derive(Default)]
pub struct EventCoalescer {
    pending: Vec<Value>,
}

impl EventCoalescer {
    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    /// Returns `true` if this event should flush immediately without waiting for the 150ms timer.
    pub fn push(&mut self, item: Value) -> bool {
        let ev_kind = item
            .get("event")
            .and_then(|e| e.get("kind"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let thread_id = item
            .get("thread_id")
            .and_then(Value::as_str)
            .unwrap_or("");

        // Coalesce consecutive streaming text chunks on the same thread + same kind
        if matches!(ev_kind, "message_chunk" | "thought_chunk") && !thread_id.is_empty() {
            if let Some(last) = self.pending.last_mut() {
                let last_tid = last.get("thread_id").and_then(Value::as_str).unwrap_or("");
                let last_kind = last
                    .get("event")
                    .and_then(|e| e.get("kind"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if last_tid == thread_id && last_kind == ev_kind {
                    let add_text = item
                        .get("event")
                        .and_then(|e| e.get("text"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if let Some(ev_obj) = last.get_mut("event").and_then(Value::as_object_mut) {
                        let cur = ev_obj
                            .get("text")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        ev_obj.insert("text".to_string(), json!(format!("{cur}{add_text}")));
                        if let Some(seq) = item.get("seq").cloned() {
                            last["seq"] = seq;
                        }
                        return false;
                    }
                }
            }
            self.pending.push(item);
            return false;
        }

        // Urgent / control events flush right away
        let urgent = matches!(
            ev_kind,
            "permission_request"
                | "permission_resolved"
                | "prompt_started"
                | "prompt_finished"
                | "turn_finished"
                | "error"
                | "connected"
                | "disconnected"
                | "state_changed"
                | ""
        );
        self.pending.push(item);
        urgent
    }

    pub fn drain_all(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.pending)
    }
}

pub fn normalize_relay_url(raw: Option<&str>) -> String {
    let trimmed = raw.unwrap_or("").trim().trim_end_matches('/');
    if trimmed.is_empty() {
        DEFAULT_RELAY_URL.to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn http_to_ws_url(base_http: &str, path_and_query: &str) -> String {
    let clean = base_http.trim().trim_end_matches('/');
    let ws_base = if let Some(rest) = clean.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = clean.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if clean.starts_with("ws://") || clean.starts_with("wss://") {
        clean.to_string()
    } else {
        format!("wss://{clean}")
    };
    format!("{ws_base}{path_and_query}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_event_coalescer_merges_text_chunks_and_flushes_urgent() {
        let mut c = EventCoalescer::default();
        assert!(!c.push(json!({
            "thread_id": "t1",
            "seq": 1,
            "event": { "kind": "message_chunk", "text": "Hel" }
        })));
        assert!(!c.push(json!({
            "thread_id": "t1",
            "seq": 2,
            "event": { "kind": "message_chunk", "text": "lo!" }
        })));
        assert!(c.push(json!({
            "thread_id": "t1",
            "seq": 3,
            "event": { "kind": "permission_request", "request_id": "p1" }
        })));

        let batch = c.drain_all();
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0]["event"]["text"], "Hello!");
        assert_eq!(batch[0]["seq"], 2);
        assert_eq!(batch[1]["event"]["kind"], "permission_request");
        assert!(c.is_empty());
    }

    #[test]
    fn test_http_to_ws_url() {
        assert_eq!(
            http_to_ws_url("https://docrun.ink/relay/", "/room/abc/ws?role=host"),
            "wss://docrun.ink/relay/room/abc/ws?role=host"
        );
        assert_eq!(
            http_to_ws_url("http://192.168.1.5:17396", "/ws"),
            "ws://192.168.1.5:17396/ws"
        );
    }
}

//! Mobile / Remote Client runtime for DocRun Remote Link.
//!
//! Handles:
//! - QR URI (`docrun://pair?...`) and 6-character pairing code resolution + SAS display.
//! - One-tap reconnect with dual-transport race: LAN direct WebSocket (< 800ms) preferred,
//!   falling back automatically to Cloudflare Relay WSS (`docrun.ink/relay/*`) over 5G.
//! - End-to-end encrypted RPC calls + re-emission of host `ai-workbench://event` stream.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message as WsMsg;
use tokio_util::sync::CancellationToken;

use crate::ai_workbench::AI_WORKBENCH_EVENT_NAME;
use crate::remote_link::crypto::{
    compute_auth_mac, compute_sas_code, derive_shared_secret_b64, random_b64, verify_auth_mac,
    EncryptedFrame, SessionCipher,
};
use crate::remote_link::p2p::{
    decode_p2p_session_id, establish_p2p_tunnel, gather_p2p_candidates, generate_p2p_session_id,
    P2pAnswerSignal, P2pKeys, P2pOfferSignal, P2pSocketPair,
};
use crate::remote_link::protocol::{
    http_to_ws_url, normalize_relay_url, AppEnvelope, AuthAckPayload, AuthHelloPayload,
    PairDecisionPayload, PairRequestPayload, RelayWireMsg,
};
use crate::remote_link::{
    load_or_create_identity, load_prefs, load_saved_hosts, now_ms, save_saved_hosts, ClientRuntime,
    PairStartResult, RemoteClientStatus, RemoteLinkManager, SavedRemoteHost,
    REMOTE_LINK_PAIR_PROGRESS_EVENT,
};
use crate::state::AppState;

#[derive(Debug, Clone)]
pub struct ParsedPairTarget {
    pub host_id: String,
    pub host_name: String,
    pub host_pub_key: String,
    pub pair_nonce: String,
    pub relay_url: String,
    pub lan_hints: Vec<String>,
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_pair_qr_uri(raw: &str, default_relay: &str) -> Option<ParsedPairTarget> {
    let trimmed = raw.trim();
    if !trimmed.starts_with("docrun://pair") {
        return None;
    }
    let query = trimmed.split_once('?')?.1;
    let mut map: HashMap<String, String> = HashMap::new();
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(k.trim().to_string(), percent_decode(v));
        }
    }
    let host_id = map.get("id")?.trim().to_string();
    let host_pub_key = map.get("pk")?.trim().to_string();
    let pair_nonce = map.get("n")?.trim().to_string();
    if host_id.is_empty() || host_pub_key.is_empty() || pair_nonce.is_empty() {
        return None;
    }
    let host_name = map
        .get("name")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "DocRun 电脑".to_string());
    let relay_url = normalize_relay_url(map.get("r").map(String::as_str).or(Some(default_relay)));
    let lan_hints = map
        .get("lan")
        .map(|s| {
            s.split(',')
                .map(|x| x.trim().to_string())
                .filter(|x| !x.is_empty())
                .collect()
        })
        .unwrap_or_default();

    Some(ParsedPairTarget {
        host_id,
        host_name,
        host_pub_key,
        pair_nonce,
        relay_url,
        lan_hints,
    })
}

async fn resolve_pair_target(
    input: &str,
    relay_url: &str,
) -> Result<ParsedPairTarget, String> {
    let trimmed = input.trim();
    if let Some(parsed) = parse_pair_qr_uri(trimmed, relay_url) {
        return Ok(parsed);
    }

    let code: String = trimmed
        .to_ascii_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if code.len() < 6 {
        return Err("请输入完整的 6 位配对码，或扫描电脑端配对二维码".to_string());
    }

    let url = format!("{}/pair/resolve", relay_url.trim_end_matches('/'));
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

    let resp = http
        .post(&url)
        .json(&json!({ "code": code }))
        .send()
        .await
        .map_err(|e| format!("无法连接中继服务器 ({relay_url}): {e}"))?;

    let status = resp.status();
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析中继响应失败: {e}"))?;

    if !status.is_success() || !body.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        let msg = body
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("配对码无效或已过期");
        return Err(msg.to_string());
    }

    let p = body
        .get("pairing")
        .ok_or_else(|| "中继返回缺少配对信息".to_string())?;
    let host_id = p
        .get("host_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let host_pub_key = p
        .get("host_pub_key")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let pair_nonce = p
        .get("pair_nonce")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if host_id.is_empty() || host_pub_key.is_empty() || pair_nonce.is_empty() {
        return Err("中继返回的配对信息不完整".to_string());
    }
    let host_name = p
        .get("host_name")
        .and_then(Value::as_str)
        .unwrap_or("DocRun 电脑")
        .to_string();
    let lan_hints = p
        .get("lan_hints")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    Ok(ParsedPairTarget {
        host_id,
        host_name,
        host_pub_key,
        pair_nonce,
        relay_url: relay_url.to_string(),
        lan_hints,
    })
}

async fn connect_ws_prefer_lan(
    lan_hints: &[String],
    relay_url: &str,
    host_id: &str,
    device_id: &str,
) -> Result<(tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, String), String> {
    // 1. Fast LAN probe (800ms timeout per hint)
    for hint in lan_hints {
        let lan_ws = if hint.starts_with("ws://") || hint.starts_with("wss://") {
            hint.clone()
        } else {
            format!("ws://{hint}/ws")
        };
        if let Ok(Ok((stream, _))) =
            tokio::time::timeout(Duration::from_millis(800), tokio_tungstenite::connect_async(&lan_ws)).await
        {
            return Ok((stream, "lan".to_string()));
        }
    }

    // 2. Fall back to Cloudflare Relay WSS (works over 5G / any NAT / firewall)
    let ws_url = http_to_ws_url(
        relay_url,
        &format!("/room/{host_id}/ws?role=client&device_id={device_id}"),
    );
    let (stream, _) = tokio::time::timeout(
        Duration::from_secs(12),
        tokio_tungstenite::connect_async(&ws_url),
    )
    .await
    .map_err(|_| format!("连接中继服务器超时 ({relay_url})"))?
    .map_err(|e| format!("连接中继服务器失败: {e}"))?;

    Ok((stream, "relay".to_string()))
}

pub async fn pair_with_input(
    app: &AppHandle,
    manager: &RemoteLinkManager,
    input: String,
    relay_url_override: Option<String>,
) -> Result<PairStartResult, String> {
    let identity = load_or_create_identity(app)?;
    let prefs = load_prefs(app);
    let relay = normalize_relay_url(relay_url_override.as_deref().or(Some(&prefs.relay_url)));

    let target = resolve_pair_target(&input, &relay).await?;
    let shared_secret =
        derive_shared_secret_b64(&identity.keypair.secret_b64, &target.host_pub_key)?;
    let sas_code = compute_sas_code(
        &shared_secret,
        &target.host_pub_key,
        &identity.keypair.public_b64,
    )?;

    // Notify frontend immediately so mobile shows the 6-digit SAS code while waiting for desktop click
    let _ = app.emit(
        REMOTE_LINK_PAIR_PROGRESS_EVENT,
        json!({
            "stage": "awaiting_approval",
            "host_id": target.host_id,
            "host_name": target.host_name,
            "sas_code": sas_code,
        }),
    );

    let (ws_stream, _transport) = connect_ws_prefer_lan(
        &target.lan_hints,
        &target.relay_url,
        &target.host_id,
        &identity.device_id,
    )
    .await?;

    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let req_msg = json!({
        "type": "pair_request",
        "payload": PairRequestPayload {
            device_id: identity.device_id.clone(),
            device_name: identity.device_name.clone(),
            client_pub_key: identity.keypair.public_b64.clone(),
            pair_nonce: target.pair_nonce.clone(),
        }
    });
    ws_tx
        .send(WsMsg::Text(req_msg.to_string().into()))
        .await
        .map_err(|e| format!("发送配对请求失败: {e}"))?;

    // Wait up to 95s for host approval
    let decision = tokio::time::timeout(Duration::from_secs(95), async {
        while let Some(frame) = ws_rx.next().await {
            let Ok(msg) = frame else { break; };
            let text = match msg {
                WsMsg::Text(t) => t.to_string(),
                WsMsg::Close(_) => break,
                _ => continue,
            };
            let Ok(wire) = serde_json::from_str::<RelayWireMsg>(&text) else { continue; };
            if wire.msg_type == "pair_decision" {
                if let Ok(dec) = serde_json::from_value::<PairDecisionPayload>(wire.payload) {
                    return Ok(dec);
                }
            }
        }
        Err("等待电脑端审批时连接已断开".to_string())
    })
    .await
    .map_err(|_| "等待电脑端确认超时（95秒），请重试".to_string())??;

    let _ = ws_tx.close().await;

    if !decision.approved {
        return Err(decision
            .error
            .unwrap_or_else(|| "电脑端拒绝了绑定请求".to_string()));
    }

    let final_host_id = decision.host_id.unwrap_or(target.host_id);
    let final_host_name = decision.host_name.unwrap_or(target.host_name);
    let final_host_pk = decision.host_pub_key.unwrap_or(target.host_pub_key);
    let final_lan_hints = decision.lan_hints.unwrap_or(target.lan_hints);
    let ts = now_ms();

    let mut saved = load_saved_hosts(app);
    saved.retain(|h| h.host_id != final_host_id);
    saved.insert(
        0,
        SavedRemoteHost {
            host_id: final_host_id.clone(),
            host_name: final_host_name.clone(),
            host_pub_key: final_host_pk,
            shared_secret,
            relay_url: target.relay_url,
            lan_hints: final_lan_hints,
            paired_at: ts,
            last_connected_at: ts,
        },
    );
    save_saved_hosts(app, &saved)?;
    manager.emit_client_status(app);

    // Automatically establish the authenticated E2EE session immediately after pairing!
    let _ = connect_saved_host(app, manager, &final_host_id).await;

    Ok(PairStartResult {
        host_id: final_host_id,
        host_name: final_host_name,
        sas_code,
        approved: true,
        message: "绑定成功并已建立端到端加密联机".to_string(),
    })
}

pub async fn connect_saved_host(
    app: &AppHandle,
    manager: &RemoteLinkManager,
    host_id: &str,
) -> Result<RemoteClientStatus, String> {
    let hosts = load_saved_hosts(app);
    let host = hosts
        .into_iter()
        .find(|h| h.host_id == host_id)
        .ok_or_else(|| "未找到该已绑定电脑，请重新扫码配对".to_string())?;

    disconnect_client(app, manager).await?;

    let cancel = CancellationToken::new();
    {
        let mut guard = manager.client.lock().map_err(|e| e.to_string())?;
        *guard = Some(ClientRuntime {
            cancel: cancel.clone(),
            host_id: host.host_id.clone(),
            host_name: host.host_name.clone(),
            relay_url: host.relay_url.clone(),
            connected: false,
            connecting: true,
            host_online: false,
            transport: "none".to_string(),
            p2p_detail: None,
            last_error: None,
            rpc_tx: None,
            p2p_tunnel: None,
            pending_rpcs: HashMap::new(),
        });
    }
    manager.emit_client_status(app);

    let app_c = app.clone();
    let client_arc = Arc::clone(&manager.client);
    let cancel_c = cancel.clone();
    let (ready_tx, ready_rx) = oneshot::channel::<Result<(), String>>();
    let ready_slot = Arc::new(Mutex::new(Some(ready_tx)));

    tauri::async_runtime::spawn(async move {
        run_client_loop(app_c, client_arc, host, cancel_c, ready_slot).await;
    });

    match tokio::time::timeout(Duration::from_secs(14), ready_rx).await {
        Ok(Ok(Ok(()))) => Ok(manager.client_status(app)),
        Ok(Ok(Err(e))) => Err(e),
        _ => Ok(manager.client_status(app)),
    }
}

pub async fn disconnect_client(
    app: &AppHandle,
    manager: &RemoteLinkManager,
) -> Result<RemoteClientStatus, String> {
    let old = {
        let mut guard = manager.client.lock().map_err(|e| e.to_string())?;
        guard.take()
    };
    if let Some(mut rt) = old {
        rt.cancel.cancel();
        for (_, tx) in rt.pending_rpcs.drain() {
            let _ = tx.send(Err("已断开远程联机".to_string()));
        }
    }
    manager.emit_client_status(app);
    Ok(manager.client_status(app))
}

pub fn remove_saved_host(
    app: &AppHandle,
    manager: &RemoteLinkManager,
    host_id: &str,
) -> Result<RemoteClientStatus, String> {
    let mut hosts = load_saved_hosts(app);
    hosts.retain(|h| h.host_id != host_id);
    save_saved_hosts(app, &hosts)?;
    if let Ok(mut guard) = manager.client.lock() {
        if guard.as_ref().map(|r| r.host_id.as_str()) == Some(host_id) {
            if let Some(rt) = guard.take() {
                rt.cancel.cancel();
            }
        }
    }
    manager.emit_client_status(app);
    Ok(manager.client_status(app))
}

pub async fn refresh_saved_hosts_online(
    app: &AppHandle,
    manager: &RemoteLinkManager,
) -> Result<RemoteClientStatus, String> {
    let hosts = load_saved_hosts(app);
    if hosts.is_empty() {
        return Ok(manager.client_status(app));
    }

    let mut by_relay: HashMap<String, Vec<String>> = HashMap::new();
    for h in &hosts {
        by_relay
            .entry(h.relay_url.clone())
            .or_default()
            .push(h.host_id.clone());
    }

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .build()
        .map_err(|e| e.to_string())?;

    for (relay, ids) in by_relay {
        let url = format!("{}/rooms/status", relay.trim_end_matches('/'));
        if let Ok(resp) = http.post(&url).json(&json!({ "host_ids": ids })).send().await {
            if let Ok(v) = resp.json::<Value>().await {
                if let Some(map) = v.get("statuses").and_then(Value::as_object) {
                    if let Ok(mut cache) = manager.host_online_cache.lock() {
                        for (hid, online) in map {
                            cache.insert(hid.clone(), online.as_bool().unwrap_or(false));
                        }
                    }
                }
            }
        }
    }

    manager.emit_client_status(app);
    Ok(manager.client_status(app))
}

pub async fn send_remote_rpc(
    manager: &RemoteLinkManager,
    method: &str,
    params: Value,
    timeout_secs: u64,
) -> Result<Value, String> {
    let req_id = uuid::Uuid::new_v4().to_string();
    let (tx_res, rx_res) = oneshot::channel::<Result<Value, String>>();

    let (rpc_tx, p2p_tunnel) = {
        let mut guard = manager.client.lock().map_err(|e| e.to_string())?;
        let rt = guard
            .as_mut()
            .ok_or_else(|| "尚未联机到远程电脑".to_string())?;
        let Some(tx) = rt.rpc_tx.clone() else {
            return Err("远程加密通道尚未就绪，请稍候重试".to_string());
        };
        let p2p = rt.p2p_tunnel.clone();
        rt.pending_rpcs.insert(req_id.clone(), tx_res);
        (tx, p2p)
    };

    let req_env = AppEnvelope::RpcReq {
        id: req_id.clone(),
        method: method.to_string(),
        params,
    };

    let sent_ok = if let Some(p2p) = p2p_tunnel.filter(|t| t.is_alive()) {
        match p2p.try_send(req_env) {
            Ok(()) => true,
            Err(fallback_env) => rpc_tx.send(fallback_env).is_ok(),
        }
    } else {
        rpc_tx.send(req_env).is_ok()
    };

    if !sent_ok {
        if let Ok(mut guard) = manager.client.lock() {
            if let Some(rt) = guard.as_mut() {
                rt.pending_rpcs.remove(&req_id);
            }
        }
        return Err("发送远程请求失败（连接已中断）".to_string());
    }

    match tokio::time::timeout(Duration::from_secs(timeout_secs), rx_res).await {
        Ok(Ok(res)) => res,
        Ok(Err(_)) => Err("远程连接已关闭".to_string()),
        Err(_) => {
            if let Ok(mut guard) = manager.client.lock() {
                if let Some(rt) = guard.as_mut() {
                    rt.pending_rpcs.remove(&req_id);
                }
            }
            Err(format!("远程调用 {method} 超时"))
        }
    }
}

async fn run_client_loop(
    app: AppHandle,
    client_arc: Arc<Mutex<Option<ClientRuntime>>>,
    mut host: SavedRemoteHost,
    cancel: CancellationToken,
    ready_slot: Arc<Mutex<Option<oneshot::Sender<Result<(), String>>>>>,
) {
    let Ok(identity) = load_or_create_identity(&app) else {
        if let Ok(mut s) = ready_slot.lock() {
            if let Some(tx) = s.take() {
                let _ = tx.send(Err("读取本机设备身份失败".to_string()));
            }
        }
        return;
    };

    let mut backoff_secs = 2u64;
    loop {
        if cancel.is_cancelled() {
            break;
        }
        update_client_flags(&app, &client_arc, false, true, false, "none", None);

        match connect_ws_prefer_lan(
            &host.lan_hints,
            &host.relay_url,
            &host.host_id,
            &identity.device_id,
        )
        .await
        {
            Ok((ws_stream, transport)) => {
                backoff_secs = 2;
                let fatal = run_authenticated_client_session(
                    &app,
                    &client_arc,
                    &mut host,
                    &identity.device_id,
                    &identity.device_name,
                    &transport,
                    ws_stream,
                    cancel.clone(),
                    &ready_slot,
                )
                .await;
                if fatal {
                    break;
                }
            }
            Err(e) => {
                update_client_flags(&app, &client_arc, false, false, false, "none", Some(e.clone()));
                if let Ok(mut s) = ready_slot.lock() {
                    if let Some(tx) = s.take() {
                        let _ = tx.send(Err(e));
                    }
                }
            }
        }

        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
        }
        backoff_secs = (backoff_secs * 2).min(20);
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_authenticated_client_session<S>(
    app: &AppHandle,
    client_arc: &Arc<Mutex<Option<ClientRuntime>>>,
    host: &mut SavedRemoteHost,
    device_id: &str,
    device_name: &str,
    transport: &str,
    ws_stream: tokio_tungstenite::WebSocketStream<S>,
    cancel: CancellationToken,
    ready_slot: &Arc<Mutex<Option<oneshot::Sender<Result<(), String>>>>>,
) -> bool
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let (wire_tx, mut wire_rx) = mpsc::unbounded_channel::<String>();

    let writer_cancel = cancel.child_token();
    let writer = tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = writer_cancel.cancelled() => break,
                msg = wire_rx.recv() => {
                    let Some(text) = msg else { break; };
                    if ws_tx.send(WsMsg::Text(text.into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    // Edge-handled keepalive ping
    let ping_tx = wire_tx.clone();
    let ping_cancel = cancel.child_token();
    let pinger = tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(25));
        interval.tick().await;
        loop {
            tokio::select! {
                _ = ping_cancel.cancelled() => break,
                _ = interval.tick() => {
                    if ping_tx.send("ping".to_string()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let Ok(client_nonce) = random_b64(24) else {
        writer.abort();
        pinger.abort();
        return true;
    };
    let Ok(mac) = compute_auth_mac(&host.shared_secret, "client", device_id, &client_nonce, None) else {
        writer.abort();
        pinger.abort();
        return true;
    };

    let send_hello = || {
        let _ = wire_tx.send(
            json!({
                "type": "auth_hello",
                "payload": AuthHelloPayload {
                    device_id: device_id.to_string(),
                    device_name: device_name.to_string(),
                    client_nonce: client_nonce.clone(),
                    mac: mac.clone(),
                }
            })
            .to_string(),
        );
    };
    send_hello();

    let mut cipher_arc: Option<Arc<Mutex<SessionCipher>>> = None;
    let mut env_forwarder: Option<tauri::async_runtime::JoinHandle<()>> = None;
    let mut fatal_auth_error = false;
    let pending_p2p_sockets: Arc<Mutex<HashMap<String, ([u8; 16], P2pSocketPair)>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let (p2p_retry_tx, mut p2p_retry_rx) = mpsc::unbounded_channel::<()>();
    let mut active_relay_rpc_tx: Option<mpsc::UnboundedSender<AppEnvelope>> = None;

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            Some(_) = p2p_retry_rx.recv() => {
                if transport == "relay" {
                    if let Some(rtx) = active_relay_rpc_tx.clone() {
                        spawn_client_p2p_offer(
                            app.clone(),
                            rtx,
                            Arc::clone(&pending_p2p_sockets),
                            cancel.child_token(),
                        );
                    }
                }
            }
            frame = ws_rx.next() => {
                let Some(Ok(msg)) = frame else { break; };
                let text = match msg {
                    WsMsg::Text(t) => t.to_string(),
                    WsMsg::Close(_) => break,
                    _ => continue,
                };
                if text == "pong" || text == "ping" {
                    continue;
                }
                let Ok(wire) = serde_json::from_str::<RelayWireMsg>(&text) else { continue; };
                match wire.msg_type.as_str() {
                    "relay_presence" => {
                        let online = wire.host_online.unwrap_or(false);
                        if !online {
                            update_client_flags(
                                app,
                                client_arc,
                                false,
                                true,
                                false,
                                transport,
                                Some("电脑端当前离线，正在等待上线…".to_string()),
                            );
                            cipher_arc = None;
                            if let Some(h) = env_forwarder.take() {
                                h.abort();
                            }
                        } else if cipher_arc.is_none() {
                            send_hello();
                        }
                    }
                    "auth_ack" => {
                        if let Ok(ack) = serde_json::from_value::<AuthAckPayload>(wire.payload) {
                            if !ack.ok {
                                let err = ack.error.unwrap_or_else(|| "主机认证失败".to_string());
                                update_client_flags(app, client_arc, false, false, false, "none", Some(err.clone()));
                                if let Ok(mut s) = ready_slot.lock() {
                                    if let Some(tx) = s.take() {
                                        let _ = tx.send(Err(err));
                                    }
                                }
                                fatal_auth_error = true;
                                break;
                            }
                            let h_nonce = ack.host_nonce.unwrap_or_default();
                            let h_mac = ack.mac.unwrap_or_default();
                            let mac_ok = verify_auth_mac(
                                &host.shared_secret,
                                "host",
                                &host.host_id,
                                &h_nonce,
                                Some(&client_nonce),
                                &h_mac,
                            )
                            .unwrap_or(false);
                            if !mac_ok {
                                let err = "主机身份校验失败，可能存在密钥不匹配".to_string();
                                update_client_flags(app, client_arc, false, false, false, "none", Some(err.clone()));
                                fatal_auth_error = true;
                                break;
                            }
                            if let Ok(sess) = SessionCipher::new(&host.shared_secret, &client_nonce, &h_nonce, false) {
                                let c_arc = Arc::new(Mutex::new(sess));
                                cipher_arc = Some(Arc::clone(&c_arc));

                                // Update cached LAN hints & host name
                                if let Some(new_name) = ack.host_name {
                                    host.host_name = new_name;
                                }
                                if let Some(hints) = ack.lan_hints {
                                    if !hints.is_empty() {
                                        host.lan_hints = hints;
                                    }
                                }
                                host.last_connected_at = now_ms();
                                let mut saved = load_saved_hosts(app);
                                if let Some(slot) = saved.iter_mut().find(|h| h.host_id == host.host_id) {
                                    slot.host_name = host.host_name.clone();
                                    slot.lan_hints = host.lan_hints.clone();
                                    slot.last_connected_at = host.last_connected_at;
                                    let _ = save_saved_hosts(app, &saved);
                                }

                                let (rpc_tx, mut rpc_rx) = mpsc::unbounded_channel::<AppEnvelope>();
                                active_relay_rpc_tx = Some(rpc_tx.clone());
                                if let Ok(mut guard) = client_arc.lock() {
                                    if let Some(rt) = guard.as_mut() {
                                        rt.connected = true;
                                        rt.connecting = false;
                                        rt.host_online = true;
                                        rt.transport = transport.to_string();
                                        rt.p2p_detail = None;
                                        rt.host_name = host.host_name.clone();
                                        rt.last_error = None;
                                        rt.rpc_tx = Some(rpc_tx.clone());
                                    }
                                }
                                emit_client_status_via_app(app);

                                // Kick off background P2P hole-punching upgrade when connected over CF Relay
                                if transport == "relay" {
                                    spawn_client_p2p_offer(
                                        app.clone(),
                                        rpc_tx.clone(),
                                        Arc::clone(&pending_p2p_sockets),
                                        cancel.child_token(),
                                    );
                                }

                                if let Ok(mut s) = ready_slot.lock() {
                                    if let Some(tx) = s.take() {
                                        let _ = tx.send(Ok(()));
                                    }
                                }

                                if let Some(h) = env_forwarder.take() {
                                    h.abort();
                                }
                                let wire_out = wire_tx.clone();
                                let c_send = Arc::clone(&c_arc);
                                let f_cancel = cancel.child_token();
                                env_forwarder = Some(tauri::async_runtime::spawn(async move {
                                    loop {
                                        tokio::select! {
                                            _ = f_cancel.cancelled() => break,
                                            env = rpc_rx.recv() => {
                                                let Some(env) = env else { break; };
                                                let enc = c_send.lock().ok().and_then(|mut c| c.encrypt_json(&env).ok());
                                                if let Some(frame) = enc {
                                                    let _ = wire_out.send(json!({
                                                        "type": "envelope",
                                                        "payload": frame,
                                                    }).to_string());
                                                }
                                            }
                                        }
                                    }
                                }));
                            }
                        }
                    }
                    "envelope" => {
                        if let Some(c_arc) = cipher_arc.as_ref() {
                            if let Ok(enc_frame) = serde_json::from_value::<EncryptedFrame>(wire.payload) {
                                let dec = c_arc.lock().ok().and_then(|mut c| c.decrypt_json::<AppEnvelope>(&enc_frame).ok());
                                if let Some(env) = dec {
                                    handle_client_envelope(
                                        app,
                                        client_arc,
                                        env,
                                        Some((
                                            host.shared_secret.clone(),
                                            Arc::clone(&pending_p2p_sockets),
                                            cancel.child_token(),
                                            p2p_retry_tx.clone(),
                                        )),
                                    );
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    if let Some(h) = env_forwarder {
        h.abort();
    }
    pinger.abort();
    writer.abort();

    if let Ok(mut guard) = client_arc.lock() {
        if let Some(rt) = guard.as_mut() {
            rt.connected = false;
            rt.rpc_tx = None;
            rt.p2p_detail = None;
            if let Some(p2p) = rt.p2p_tunnel.take() {
                p2p.cancel.cancel();
            }
            for (_, tx) in rt.pending_rpcs.drain() {
                let _ = tx.send(Err("远程连接已断开，正在重连…".to_string()));
            }
        }
    }
    emit_client_status_via_app(app);
    fatal_auth_error
}

fn spawn_client_p2p_offer(
    app: AppHandle,
    relay_rpc_tx: mpsc::UnboundedSender<AppEnvelope>,
    pending_sockets: Arc<Mutex<HashMap<String, ([u8; 16], P2pSocketPair)>>>,
    cancel: CancellationToken,
) {
    let prefs = load_prefs(&app);
    if !prefs.p2p_enabled {
        return;
    }
    let stuns = prefs.stun_servers;
    tauri::async_runtime::spawn(async move {
        // Brief delay so initial workspace state paints instantaneously over CF Relay first
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = tokio::time::sleep(Duration::from_millis(350)) => {}
        }
        let Ok((sid_bytes, sid_b64)) = generate_p2p_session_id() else {
            return;
        };
        let (sockets, candidates) = gather_p2p_candidates(&stuns).await;
        if candidates.is_empty() {
            return;
        }
        if let Ok(mut map) = pending_sockets.lock() {
            map.clear();
            map.insert(sid_b64.clone(), (sid_bytes, sockets));
        }
        let offer = P2pOfferSignal {
            session_id_b64: sid_b64,
            candidates,
        };
        if let Ok(data) = serde_json::to_value(&offer) {
            let _ = relay_rpc_tx.send(AppEnvelope::Signal {
                signal_type: "p2p_offer".to_string(),
                data,
            });
        }
    });
}

type P2pClientSignalCtx = (
    String,
    Arc<Mutex<HashMap<String, ([u8; 16], P2pSocketPair)>>>,
    CancellationToken,
    mpsc::UnboundedSender<()>,
);

fn handle_client_envelope(
    app: &AppHandle,
    client_arc: &Arc<Mutex<Option<ClientRuntime>>>,
    env: AppEnvelope,
    p2p_ctx: Option<P2pClientSignalCtx>,
) {
    match env {
        AppEnvelope::RpcRes { id, result, error } => {
            let waiter = client_arc
                .lock()
                .ok()
                .and_then(|mut g| g.as_mut().and_then(|rt| rt.pending_rpcs.remove(&id)));
            if let Some(tx) = waiter {
                if let Some(err) = error {
                    let _ = tx.send(Err(err));
                } else {
                    let _ = tx.send(Ok(result));
                }
            }
        }
        AppEnvelope::EventBatch { events } => {
            for ev in events {
                if let Some(ch) = ev.get("_channel").and_then(Value::as_str) {
                    let _ = app.emit(ch, &ev);
                } else if let Some(ch) = ev.get("channel").and_then(Value::as_str) {
                    let payload = ev.get("payload").cloned().unwrap_or(Value::Null);
                    let _ = app.emit(ch, &payload);
                } else if ev.get("thread_id").is_some() && ev.get("event").is_some() {
                    let _ = app.emit(AI_WORKBENCH_EVENT_NAME, &ev);
                }
            }
        }
        AppEnvelope::Signal { signal_type, data } => {
            if signal_type == "p2p_answer" {
                let Some((shared_secret, pending_sockets, session_cancel, retry_tx)) = p2p_ctx else {
                    return;
                };
                let Ok(answer) = serde_json::from_value::<P2pAnswerSignal>(data) else {
                    return;
                };
                let entry = pending_sockets
                    .lock()
                    .ok()
                    .and_then(|mut m| m.remove(&answer.session_id_b64));
                let Some((sid_bytes, sockets)) = entry else {
                    return;
                };
                if decode_p2p_session_id(&answer.session_id_b64).ok() != Some(sid_bytes) {
                    return;
                }
                let Ok(keys) = P2pKeys::derive(&shared_secret, &sid_bytes, false) else {
                    return;
                };

                let app_c = app.clone();
                let client_c = Arc::clone(client_arc);
                tauri::async_runtime::spawn(async move {
                    let app_env = app_c.clone();
                    let client_env = Arc::clone(&client_c);

                    let app_closed = app_c.clone();
                    let client_closed = Arc::clone(&client_c);
                    let retry_cancel = session_cancel.clone();

                    if let Ok(tunnel) = establish_p2p_tunnel(
                        sockets,
                        &answer.candidates,
                        sid_bytes,
                        keys,
                        session_cancel,
                        move |incoming| {
                            handle_client_envelope(&app_env, &client_env, incoming, None);
                        },
                        move || {
                            if let Ok(mut guard) = client_closed.lock() {
                                if let Some(rt) = guard.as_mut() {
                                    rt.p2p_tunnel = None;
                                    rt.p2p_detail = None;
                                    if rt.connected {
                                        rt.transport = "relay".to_string();
                                    }
                                }
                            }
                            emit_client_status_via_app(&app_closed);
                            // Automatically re-attempt hole-punching after 6s (e.g. Wi-Fi <-> 5G handoff)
                            tauri::async_runtime::spawn(async move {
                                tokio::select! {
                                    _ = retry_cancel.cancelled() => return,
                                    _ = tokio::time::sleep(Duration::from_secs(6)) => {}
                                }
                                let _ = retry_tx.send(());
                            });
                        },
                    )
                    .await
                    {
                        let detail = if tunnel.is_ipv6 {
                            "IPv6 直连".to_string()
                        } else {
                            "UDP 打洞".to_string()
                        };
                        let tunnel_arc = Arc::new(tunnel);
                        if let Ok(mut guard) = client_c.lock() {
                            if let Some(rt) = guard.as_mut() {
                                if rt.connected {
                                    if let Some(old) = rt.p2p_tunnel.replace(tunnel_arc) {
                                        old.cancel.cancel();
                                    }
                                    rt.transport = "p2p".to_string();
                                    rt.p2p_detail = Some(detail);
                                }
                            }
                        }
                        emit_client_status_via_app(&app_c);
                    }
                });
            }
        }
        _ => {}
    }
}

fn update_client_flags(
    app: &AppHandle,
    client_arc: &Arc<Mutex<Option<ClientRuntime>>>,
    connected: bool,
    connecting: bool,
    host_online: bool,
    transport: &str,
    last_error: Option<String>,
) {
    if let Ok(mut guard) = client_arc.lock() {
        if let Some(rt) = guard.as_mut() {
            rt.connected = connected;
            rt.connecting = connecting;
            rt.host_online = host_online;
            rt.transport = transport.to_string();
            rt.last_error = last_error;
        }
    }
    emit_client_status_via_app(app);
}

fn emit_client_status_via_app(app: &AppHandle) {
    if let Some(st) = app.try_state::<AppState>() {
        st.remote_link.emit_client_status(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_pair_qr_uri() {
        let uri = "docrun://pair?v=1&id=host_123456&name=My%20Linux&pk=abc%2B123%3D&n=nonce99&r=https%3A%2F%2Fdocrun.ink%2Frelay&lan=192.168.1.9%3A17396";
        let parsed = parse_pair_qr_uri(uri, "https://docrun.ink/relay").unwrap();
        assert_eq!(parsed.host_id, "host_123456");
        assert_eq!(parsed.host_name, "My Linux");
        assert_eq!(parsed.host_pub_key, "abc+123=");
        assert_eq!(parsed.pair_nonce, "nonce99");
        assert_eq!(parsed.relay_url, "https://docrun.ink/relay");
        assert_eq!(parsed.lan_hints, vec!["192.168.1.9:17396"]);
    }
}

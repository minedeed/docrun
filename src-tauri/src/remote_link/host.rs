//! Desktop Host runtime for DocRun Remote Link.
//!
//! Runs two concurrent transports using the exact same E2EE handshake & cipher:
//! 1. Local LAN WebSocket listener (millisecond latency on same Wi-Fi, 0 CF quota).
//! 2. Outbound WSS connection to Cloudflare Relay (`docrun.ink/relay/room/:host_id/ws?role=host`)
//!    with 25s edge-handled `"ping"` keepalive (0 GB-s DO hibernation duration).
//!
//! All AI Workbench events are mirrored through a 150ms Chunk Coalescer before E2EE broadcast.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Listener, Manager};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message as WsMsg;
use tokio_util::sync::CancellationToken;

use crate::ai_workbench::{AgentProviderKind, AiPromptImage, RemoteSshConfig, AI_WORKBENCH_EVENT_NAME};
use crate::commands::ai_workbench::{
    ai_wb_cli_quota, ai_wb_create_project_workspace, ai_wb_create_worktree,
    ai_wb_default_projects_dir, ai_wb_git_changes, ai_wb_git_file_diff, ai_wb_git_revert_file,
    ai_wb_inspect_workspace, ai_wb_list_project_files, ai_wb_list_providers, ai_wb_list_ssh_hosts,
    ai_wb_load_state, ai_wb_merge_worktree, ai_wb_patch_state_inner, ai_wb_read_context_file,
    ai_wb_read_local_file_preview, ai_wb_remove_worktree, ai_wb_save_state_inner,
    AiWorkbenchStatePatch,
};
use crate::remote_link::crypto::{
    compute_auth_mac, compute_sas_code, derive_shared_secret_b64, generate_pair_code_6,
    random_b64, verify_auth_mac, EncryptedFrame, SessionCipher,
};
use crate::remote_link::p2p::{
    decode_p2p_session_id, establish_p2p_tunnel, gather_p2p_candidates, P2pAnswerSignal, P2pKeys,
    P2pOfferSignal,
};
use crate::remote_link::protocol::{
    http_to_ws_url, normalize_relay_url, AppEnvelope, AuthAckPayload, AuthHelloPayload,
    EventCoalescer, PairDecisionPayload, PairRequestPayload, RelayWireMsg, COALESCE_WINDOW_MS,
    DEFAULT_RELAY_URL,
};
use crate::remote_link::{
    detect_lan_ipv4_hints, load_authorized_peers, load_or_create_identity, load_prefs, now_ms,
    save_authorized_peers, save_prefs, ActivePairingSession, ActivePeerConn, AuthorizedPeer,
    HostRuntime, PendingApprovalInternal, PendingPairApproval, RemoteHostStatus, RemoteLinkManager,
    DEFAULT_REMOTE_LAN_PORT, REMOTE_LINK_PAIR_REQUEST_EVENT,
};
use crate::state::AppState;

fn url_encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub async fn start_host(
    app: &AppHandle,
    manager: &RemoteLinkManager,
    relay_url: Option<String>,
    lan_port: Option<u16>,
) -> Result<RemoteHostStatus, String> {
    let identity = load_or_create_identity(app)?;
    let mut prefs = load_prefs(app);
    if let Some(r) = relay_url {
        prefs.relay_url = normalize_relay_url(Some(&r));
    }
    if let Some(p) = lan_port.filter(|&p| p > 0) {
        prefs.lan_port = p;
    }
    let prefs = save_prefs(app, prefs)?;

    // Stop any previous host runtime cleanly
    stop_host(app, manager).await?;

    let cancel = CancellationToken::new();

    // Bind local LAN WebSocket listener (fallback to ephemeral port if default busy)
    let listener = match TcpListener::bind(("0.0.0.0", prefs.lan_port)).await {
        Ok(l) => l,
        Err(_) => TcpListener::bind(("0.0.0.0", 0))
            .await
            .map_err(|e| format!("无法绑定局域网远程监听端口: {e}"))?,
    };
    let actual_lan_port = listener
        .local_addr()
        .map(|a| a.port())
        .unwrap_or(DEFAULT_REMOTE_LAN_PORT);
    let lan_hints = detect_lan_ipv4_hints(actual_lan_port);

    {
        let mut guard = manager.host.lock().map_err(|e| e.to_string())?;
        *guard = Some(HostRuntime {
            cancel: cancel.clone(),
            relay_url: prefs.relay_url.clone(),
            lan_port: actual_lan_port,
            lan_hints: lan_hints.clone(),
            relay_connected: false,
            last_error: None,
            active_pairing: None,
            peers: HashMap::new(),
            pending_approvals: HashMap::new(),
        });
    }

    // 1. Spawn LAN WebSocket accept loop
    {
        let app_c = app.clone();
        let host_arc = Arc::clone(&manager.host);
        let cancel_c = cancel.clone();
        tauri::async_runtime::spawn(async move {
            run_lan_ws_server(app_c, host_arc, listener, cancel_c).await;
        });
    }

    // 2. Spawn Outbound Cloudflare Relay WSS loop
    {
        let app_c = app.clone();
        let host_arc = Arc::clone(&manager.host);
        let cancel_c = cancel.clone();
        let relay_u = prefs.relay_url.clone();
        let host_id = identity.device_id.clone();
        tauri::async_runtime::spawn(async move {
            run_relay_host_loop(app_c, host_arc, relay_u, host_id, cancel_c).await;
        });
    }

    // 3. Spawn AI Workbench event listener + 150ms Chunk Coalescer broadcaster
    {
        let app_c = app.clone();
        let host_arc = Arc::clone(&manager.host);
        let cancel_c = cancel.clone();
        tauri::async_runtime::spawn(async move {
            run_event_coalescer_bridge(app_c, host_arc, cancel_c).await;
        });
    }

    manager.emit_host_status(app);
    Ok(manager.host_status(app))
}

pub async fn stop_host(
    app: &AppHandle,
    manager: &RemoteLinkManager,
) -> Result<RemoteHostStatus, String> {
    let old = {
        let mut guard = manager.host.lock().map_err(|e| e.to_string())?;
        guard.take()
    };
    if let Some(rt) = old {
        rt.cancel.cancel();
        for (_, peer) in rt.peers {
            peer.cancel.cancel();
        }
        // Best-effort unregister pairing code on relay
        if let Ok(id) = load_or_create_identity(app) {
            let url = format!("{}/pair/unregister", rt.relay_url.trim_end_matches('/'));
            tauri::async_runtime::spawn(async move {
                let client = reqwest::Client::new();
                let _ = client
                    .post(url)
                    .timeout(Duration::from_secs(4))
                    .json(&json!({ "host_id": id.device_id }))
                    .send()
                    .await;
            });
        }
    }
    manager.emit_host_status(app);
    Ok(manager.host_status(app))
}

pub async fn create_pairing_session(
    app: &AppHandle,
    manager: &RemoteLinkManager,
    ttl_ms: Option<u64>,
) -> Result<ActivePairingSession, String> {
    // Auto-start host if not already running
    let running = manager
        .host
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false);
    if !running {
        start_host(app, manager, None, None).await?;
    }

    let identity = load_or_create_identity(app)?;
    let (relay_url, lan_hints) = {
        let guard = manager.host.lock().map_err(|e| e.to_string())?;
        let rt = guard
            .as_ref()
            .ok_or_else(|| "远程主机尚未启动".to_string())?;
        (rt.relay_url.clone(), rt.lan_hints.clone())
    };

    let code = generate_pair_code_6()?;
    let pair_nonce = random_b64(18)?;
    let ttl = ttl_ms.unwrap_or(5 * 60 * 1000).clamp(60_000, 5 * 60 * 1000);

    // Register 6-char code with CF Relay PairingDirectoryDO
    let reg_url = format!("{}/pair/register", relay_url.trim_end_matches('/'));
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

    let mut expires_at = now_ms() + ttl;
    match http
        .post(&reg_url)
        .json(&json!({
            "code": code,
            "host_id": identity.device_id,
            "host_name": identity.device_name,
            "host_pub_key": identity.keypair.public_b64,
            "pair_nonce": pair_nonce,
            "lan_hints": lan_hints,
            "ttl_ms": ttl,
        }))
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(v) = resp.json::<Value>().await {
                if let Some(exp) = v.get("expires_at").and_then(Value::as_u64) {
                    expires_at = exp;
                }
            }
        }
        Ok(resp) => {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("中继注册配对码失败 ({status}): {text}"));
        }
        Err(e) => {
            return Err(format!("无法连接中继服务器 ({relay_url}): {e}"));
        }
    }

    // Keep QR URI compact so the pairing QR stays low-density (Version 6-7) and scans
    // instantaneously on mobile cameras. Full relay URL & all LAN hints are sent back in
    // `pair_decision` after approval.
    let short_name: String = identity.device_name.chars().take(20).collect();
    let mut qr_uri = format!(
        "docrun://pair?v=1&id={}&name={}&pk={}&n={}",
        url_encode_component(&identity.device_id),
        url_encode_component(&short_name),
        url_encode_component(&identity.keypair.public_b64),
        url_encode_component(&pair_nonce),
    );
    if relay_url != DEFAULT_RELAY_URL {
        qr_uri.push_str("&r=");
        qr_uri.push_str(&url_encode_component(&relay_url));
    }
    if let Some(primary_lan) = lan_hints.first() {
        qr_uri.push_str("&lan=");
        qr_uri.push_str(&url_encode_component(primary_lan));
    }

    let session = ActivePairingSession {
        code,
        qr_uri,
        pair_nonce,
        expires_at,
    };

    {
        let mut guard = manager.host.lock().map_err(|e| e.to_string())?;
        if let Some(rt) = guard.as_mut() {
            rt.active_pairing = Some(session.clone());
        }
    }

    manager.emit_host_status(app);
    Ok(session)
}

pub fn respond_pair_approval(
    app: &AppHandle,
    manager: &RemoteLinkManager,
    request_id: &str,
    approve: bool,
) -> Result<RemoteHostStatus, String> {
    let pending = {
        let mut guard = manager.host.lock().map_err(|e| e.to_string())?;
        let rt = guard
            .as_mut()
            .ok_or_else(|| "远程主机未运行".to_string())?;
        rt.pending_approvals.remove(request_id)
    };

    let Some(item) = pending else {
        return Err("配对请求已过期或不存在".to_string());
    };

    if approve {
        let mut peers = load_authorized_peers(app);
        let ts = now_ms();
        peers.retain(|p| p.device_id != item.public.device_id);
        peers.push(AuthorizedPeer {
            device_id: item.public.device_id.clone(),
            device_name: item.public.device_name.clone(),
            client_pub_key: item.client_pub_key,
            shared_secret: item.shared_secret,
            paired_at: ts,
            last_seen_at: ts,
        });
        save_authorized_peers(app, &peers)?;
    }

    let _ = item.respond_tx.send(approve);
    manager.emit_host_status(app);
    Ok(manager.host_status(app))
}

pub fn revoke_peer(
    app: &AppHandle,
    manager: &RemoteLinkManager,
    device_id: &str,
) -> Result<RemoteHostStatus, String> {
    let mut peers = load_authorized_peers(app);
    peers.retain(|p| p.device_id != device_id);
    save_authorized_peers(app, &peers)?;

    if let Ok(mut guard) = manager.host.lock() {
        if let Some(rt) = guard.as_mut() {
            if let Some(active) = rt.peers.remove(device_id) {
                active.cancel.cancel();
            }
        }
    }
    manager.emit_host_status(app);
    Ok(manager.host_status(app))
}

pub fn disconnect_peer(
    app: &AppHandle,
    manager: &RemoteLinkManager,
    device_id: &str,
) -> Result<RemoteHostStatus, String> {
    if let Ok(mut guard) = manager.host.lock() {
        if let Some(rt) = guard.as_mut() {
            if let Some(active) = rt.peers.remove(device_id) {
                active.cancel.cancel();
            }
        }
    }
    manager.emit_host_status(app);
    Ok(manager.host_status(app))
}

async fn run_event_coalescer_bridge(
    app: AppHandle,
    host_arc: Arc<Mutex<Option<HostRuntime>>>,
    cancel: CancellationToken,
) {
    let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<Value>();

    let tx_ai = ev_tx.clone();
    let id_ai = app.listen(AI_WORKBENCH_EVENT_NAME, move |event| {
        if let Ok(v) = serde_json::from_str::<Value>(event.payload()) {
            let _ = tx_ai.send(json!({ "channel": AI_WORKBENCH_EVENT_NAME, "payload": v }));
        }
    });

    let tx_state = ev_tx.clone();
    let id_state = app.listen("ai-workbench://state-changed", move |event| {
        if let Ok(v) = serde_json::from_str::<Value>(event.payload()) {
            // Avoid echoing remote-initiated saves back as redundant reloads
            if v.get("sourceLabel").and_then(Value::as_str) != Some("remote") {
                let _ = tx_state.send(json!({
                    "channel": "ai-workbench://state-changed",
                    "payload": v,
                    "event": { "kind": "state_changed" }
                }));
            }
        }
    });

    let tx_run = ev_tx.clone();
    let id_run = app.listen("run-event", move |event| {
        if let Ok(v) = serde_json::from_str::<Value>(event.payload()) {
            let _ = tx_run.send(json!({ "channel": "run-event", "payload": v }));
        }
    });

    let mut coalescer = EventCoalescer::default();
    let mut tick = tokio::time::interval(Duration::from_millis(COALESCE_WINDOW_MS));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            maybe_item = ev_rx.recv() => {
                let Some(item) = maybe_item else { break; };
                // Normalize AI workbench event for coalescing while preserving channel tag
                let normalized = if item.get("channel").and_then(Value::as_str) == Some(AI_WORKBENCH_EVENT_NAME) {
                    let mut p = item.get("payload").cloned().unwrap_or(Value::Null);
                    if let Some(obj) = p.as_object_mut() {
                        obj.insert("_channel".to_string(), json!(AI_WORKBENCH_EVENT_NAME));
                    }
                    p
                } else {
                    item
                };
                let flush_now = coalescer.push(normalized);
                if flush_now {
                    flush_coalesced_to_peers(&host_arc, &mut coalescer);
                }
            }
            _ = tick.tick() => {
                if !coalescer.is_empty() {
                    flush_coalesced_to_peers(&host_arc, &mut coalescer);
                }
            }
        }
    }

    app.unlisten(id_ai);
    app.unlisten(id_state);
    app.unlisten(id_run);
}

fn flush_coalesced_to_peers(
    host_arc: &Arc<Mutex<Option<HostRuntime>>>,
    coalescer: &mut EventCoalescer,
) {
    let events = coalescer.drain_all();
    if events.is_empty() {
        return;
    }
    let env = AppEnvelope::EventBatch { events };
    if let Ok(guard) = host_arc.lock() {
        if let Some(rt) = guard.as_ref() {
            for peer in rt.peers.values() {
                peer.send_best(env.clone());
            }
        }
    }
}

async fn run_lan_ws_server(
    app: AppHandle,
    host_arc: Arc<Mutex<Option<HostRuntime>>>,
    listener: TcpListener,
    cancel: CancellationToken,
) {
    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            accepted = listener.accept() => {
                let Ok((stream, _addr)) = accepted else { continue; };
                let app_c = app.clone();
                let host_c = Arc::clone(&host_arc);
                let cancel_c = cancel.child_token();
                tauri::async_runtime::spawn(async move {
                    if let Ok(ws_stream) = tokio_tungstenite::accept_async(stream).await {
                        handle_direct_lan_ws(app_c, host_c, ws_stream, cancel_c).await;
                    }
                });
            }
        }
    }
}

async fn handle_direct_lan_ws(
    app: AppHandle,
    host_arc: Arc<Mutex<Option<HostRuntime>>>,
    ws_stream: tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>,
    cancel: CancellationToken,
) {
    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();

    let writer_cancel = cancel.clone();
    let writer = tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = writer_cancel.cancelled() => break,
                msg = out_rx.recv() => {
                    let Some(text) = msg else { break; };
                    if ws_tx.send(WsMsg::Text(text.into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    let mut authed_device_id: Option<String> = None;
    let mut peer_cancel: Option<CancellationToken> = None;

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            frame = ws_rx.next() => {
                let Some(Ok(msg)) = frame else { break; };
                let text = match msg {
                    WsMsg::Text(t) => t.to_string(),
                    WsMsg::Ping(p) => {
                        let _ = out_tx.send(String::from_utf8_lossy(&p).to_string());
                        continue;
                    }
                    WsMsg::Close(_) => break,
                    _ => continue,
                };
                if text == "ping" {
                    let _ = out_tx.send("pong".to_string());
                    continue;
                }
                let Ok(wire) = serde_json::from_str::<RelayWireMsg>(&text) else { continue; };
                match wire.msg_type.as_str() {
                    "pair_request" => {
                        if let Ok(req) = serde_json::from_value::<PairRequestPayload>(wire.payload) {
                            let app_p = app.clone();
                            let host_p = Arc::clone(&host_arc);
                            let out_p = out_tx.clone();
                            tauri::async_runtime::spawn(async move {
                                let decision = process_pair_request(&app_p, &host_p, req).await;
                                let resp = json!({
                                    "type": "pair_decision",
                                    "payload": decision,
                                });
                                let _ = out_p.send(resp.to_string());
                            });
                        }
                    }
                    "auth_hello" => {
                        if let Ok(hello) = serde_json::from_value::<AuthHelloPayload>(wire.payload) {
                            match authenticate_peer(&app, &host_arc, &hello, "lan") {
                                Ok((ack, sess_cipher, p_cancel, mut p_rx)) => {
                                    authed_device_id = Some(hello.device_id.clone());
                                    peer_cancel = Some(p_cancel.clone());
                                    let _ = out_tx.send(json!({
                                        "type": "auth_ack",
                                        "payload": ack,
                                    }).to_string());

                                    // Forward outbound AppEnvelopes encrypted on LAN
                                    let out_e = out_tx.clone();
                                    let dev_id = hello.device_id.clone();
                                    let c_wrap = Arc::new(Mutex::new(sess_cipher));
                                    let c_recv = Arc::clone(&c_wrap);
                                    let c_send = Arc::clone(&c_wrap);
                                    let cancel_send = p_cancel.clone();
                                    tauri::async_runtime::spawn(async move {
                                        loop {
                                            tokio::select! {
                                                _ = cancel_send.cancelled() => break,
                                                env = p_rx.recv() => {
                                                    let Some(env) = env else { break; };
                                                    let enc = c_send.lock().ok().and_then(|mut c| c.encrypt_json(&env).ok());
                                                    if let Some(frame) = enc {
                                                        let _ = out_e.send(json!({
                                                            "type": "envelope",
                                                            "payload": frame,
                                                        }).to_string());
                                                    }
                                                }
                                            }
                                        }
                                    });

                                    // Enter authenticated message loop on LAN socket
                                    while let Some(Ok(m)) = tokio::select! {
                                        _ = cancel.cancelled() => None,
                                        _ = p_cancel.cancelled() => None,
                                        f = ws_rx.next() => f,
                                    } {
                                        let txt = match m {
                                            WsMsg::Text(t) => t.to_string(),
                                            WsMsg::Close(_) => break,
                                            _ => continue,
                                        };
                                        if txt == "ping" {
                                            let _ = out_tx.send("pong".to_string());
                                            continue;
                                        }
                                        let Ok(w) = serde_json::from_str::<RelayWireMsg>(&txt) else { continue; };
                                        if w.msg_type == "envelope" {
                                            if let Ok(enc_frame) = serde_json::from_value::<EncryptedFrame>(w.payload) {
                                                let dec = c_recv.lock().ok().and_then(|mut c| c.decrypt_json::<AppEnvelope>(&enc_frame).ok());
                                                if let Some(env) = dec {
                                                    handle_decrypted_envelope(&app, &host_arc, &dev_id, env);
                                                }
                                            }
                                        }
                                    }
                                    break;
                                }
                                Err(err) => {
                                    let _ = out_tx.send(json!({
                                        "type": "auth_ack",
                                        "payload": AuthAckPayload {
                                            ok: false,
                                            host_nonce: None,
                                            mac: None,
                                            host_name: None,
                                            lan_hints: None,
                                            error: Some(err),
                                        }
                                    }).to_string());
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    if let Some(pc) = peer_cancel {
        pc.cancel();
    }
    if let Some(dev_id) = authed_device_id {
        if let Ok(mut guard) = host_arc.lock() {
            if let Some(rt) = guard.as_mut() {
                if rt.peers.get(&dev_id).map(|p| p.transport == "lan").unwrap_or(false) {
                    rt.peers.remove(&dev_id);
                }
            }
        }
        emit_host_status_via_app(&app);
    }
    writer.abort();
}

async fn run_relay_host_loop(
    app: AppHandle,
    host_arc: Arc<Mutex<Option<HostRuntime>>>,
    relay_url: String,
    host_id: String,
    cancel: CancellationToken,
) {
    let mut backoff_secs = 2u64;
    let ws_url = http_to_ws_url(
        &relay_url,
        &format!("/room/{host_id}/ws?role=host&device_id={host_id}"),
    );

    loop {
        if cancel.is_cancelled() {
            break;
        }
        match tokio_tungstenite::connect_async(&ws_url).await {
            Ok((ws_stream, _)) => {
                backoff_secs = 2;
                set_relay_state(&app, &host_arc, true, None);
                run_relay_host_session(&app, &host_arc, ws_stream, cancel.clone()).await;
                set_relay_state(&app, &host_arc, false, None);
            }
            Err(e) => {
                set_relay_state(
                    &app,
                    &host_arc,
                    false,
                    Some(format!("中继连接失败，将在 {backoff_secs}s 后重试: {e}")),
                );
            }
        }

        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
        }
        backoff_secs = (backoff_secs * 2).min(30);
    }
}

async fn run_relay_host_session<S>(
    app: &AppHandle,
    host_arc: &Arc<Mutex<Option<HostRuntime>>>,
    ws_stream: tokio_tungstenite::WebSocketStream<S>,
    cancel: CancellationToken,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();

    // Per-device E2EE ciphers for peers connected through the CF relay
    let peer_ciphers: Arc<Mutex<HashMap<String, Arc<Mutex<SessionCipher>>>>> =
        Arc::new(Mutex::new(HashMap::new()));

    // Keepalive every 25s using plain `"ping"` so Cloudflare Edge AutoResponse replies `"pong"`
    // without waking the Durable Object (0 GB-s idle billing on Free plan!).
    let out_ping = out_tx.clone();
    let ping_cancel = cancel.child_token();
    let pinger = tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(25));
        interval.tick().await;
        loop {
            tokio::select! {
                _ = ping_cancel.cancelled() => break,
                _ = interval.tick() => {
                    if out_ping.send("ping".to_string()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let writer_cancel = cancel.child_token();
    let writer = tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = writer_cancel.cancelled() => break,
                msg = out_rx.recv() => {
                    let Some(text) = msg else { break; };
                    if ws_tx.send(WsMsg::Text(text.into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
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
                let from_dev = wire.from.clone().unwrap_or_default();

                match wire.msg_type.as_str() {
                    "relay_peer_left" => {
                        let left_id = wire.device_id.unwrap_or(from_dev);
                        if !left_id.is_empty() {
                            if let Ok(mut pc) = peer_ciphers.lock() {
                                pc.remove(&left_id);
                            }
                            if let Ok(mut guard) = host_arc.lock() {
                                if let Some(rt) = guard.as_mut() {
                                    if rt
                                        .peers
                                        .get(&left_id)
                                        .map(|p| p.base_transport == "relay" && p.p2p_tunnel.is_none())
                                        .unwrap_or(false)
                                    {
                                        if let Some(removed) = rt.peers.remove(&left_id) {
                                            removed.cancel.cancel();
                                        }
                                    }
                                }
                            }
                            emit_host_status_via_app(app);
                        }
                    }
                    "pair_request" => {
                        if let Ok(req) = serde_json::from_value::<PairRequestPayload>(wire.payload) {
                            let app_p = app.clone();
                            let host_p = Arc::clone(host_arc);
                            let out_p = out_tx.clone();
                            let to_target = if from_dev.is_empty() { req.device_id.clone() } else { from_dev };
                            tauri::async_runtime::spawn(async move {
                                let decision = process_pair_request(&app_p, &host_p, req).await;
                                let _ = out_p.send(json!({
                                    "to": to_target,
                                    "type": "pair_decision",
                                    "payload": decision,
                                }).to_string());
                            });
                        }
                    }
                    "auth_hello" => {
                        if let Ok(hello) = serde_json::from_value::<AuthHelloPayload>(wire.payload) {
                            let to_target = if from_dev.is_empty() { hello.device_id.clone() } else { from_dev };
                            match authenticate_peer(app, host_arc, &hello, "relay") {
                                Ok((ack, sess_cipher, p_cancel, mut p_rx)) => {
                                    let c_arc = Arc::new(Mutex::new(sess_cipher));
                                    if let Ok(mut pc) = peer_ciphers.lock() {
                                        pc.insert(hello.device_id.clone(), Arc::clone(&c_arc));
                                    }
                                    let _ = out_tx.send(json!({
                                        "to": to_target,
                                        "type": "auth_ack",
                                        "payload": ack,
                                    }).to_string());

                                    let out_e = out_tx.clone();
                                    let target_id = to_target.clone();
                                    let c_send = Arc::clone(&c_arc);
                                    tauri::async_runtime::spawn(async move {
                                        loop {
                                            tokio::select! {
                                                _ = p_cancel.cancelled() => break,
                                                env = p_rx.recv() => {
                                                    let Some(env) = env else { break; };
                                                    let enc = c_send.lock().ok().and_then(|mut c| c.encrypt_json(&env).ok());
                                                    if let Some(frame) = enc {
                                                        let _ = out_e.send(json!({
                                                            "to": target_id,
                                                            "type": "envelope",
                                                            "payload": frame,
                                                        }).to_string());
                                                    }
                                                }
                                            }
                                        }
                                    });
                                }
                                Err(err) => {
                                    let _ = out_tx.send(json!({
                                        "to": to_target,
                                        "type": "auth_ack",
                                        "payload": AuthAckPayload {
                                            ok: false,
                                            host_nonce: None,
                                            mac: None,
                                            host_name: None,
                                            lan_hints: None,
                                            error: Some(err),
                                        }
                                    }).to_string());
                                }
                            }
                        }
                    }
                    "envelope" => {
                        if !from_dev.is_empty() {
                            if let Ok(enc_frame) = serde_json::from_value::<EncryptedFrame>(wire.payload) {
                                let c_opt = peer_ciphers.lock().ok().and_then(|m| m.get(&from_dev).cloned());
                                if let Some(c_arc) = c_opt {
                                    let dec = c_arc.lock().ok().and_then(|mut c| c.decrypt_json::<AppEnvelope>(&enc_frame).ok());
                                    if let Some(env) = dec {
                                        handle_decrypted_envelope(app, host_arc, &from_dev, env);
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    pinger.abort();
    writer.abort();
    // Clean up relay-connected peers when relay socket drops
    if let Ok(mut guard) = host_arc.lock() {
        if let Some(rt) = guard.as_mut() {
            let relay_ids: Vec<String> = rt
                .peers
                .iter()
                .filter(|(_, p)| p.base_transport == "relay")
                .map(|(k, _)| k.clone())
                .collect();
            for id in relay_ids {
                if let Some(p) = rt.peers.remove(&id) {
                    if let Some(p2p) = p.p2p_tunnel {
                        p2p.cancel.cancel();
                    }
                    p.cancel.cancel();
                }
            }
        }
    }
    emit_host_status_via_app(app);
}

async fn process_pair_request(
    app: &AppHandle,
    host_arc: &Arc<Mutex<Option<HostRuntime>>>,
    req: PairRequestPayload,
) -> PairDecisionPayload {
    let identity = match load_or_create_identity(app) {
        Ok(id) => id,
        Err(e) => {
            return PairDecisionPayload {
                approved: false,
                host_id: None,
                host_name: None,
                host_pub_key: None,
                lan_hints: None,
                error: Some(e),
            };
        }
    };

    let lan_hints = {
        let Ok(guard) = host_arc.lock() else {
            return PairDecisionPayload {
                approved: false,
                host_id: None,
                host_name: None,
                host_pub_key: None,
                lan_hints: None,
                error: Some("内部状态锁异常".to_string()),
            };
        };
        let Some(rt) = guard.as_ref() else {
            return PairDecisionPayload {
                approved: false,
                host_id: None,
                host_name: None,
                host_pub_key: None,
                lan_hints: None,
                error: Some("电脑端未开启远程联机".to_string()),
            };
        };
        let Some(active) = rt.active_pairing.as_ref() else {
            return PairDecisionPayload {
                approved: false,
                host_id: None,
                host_name: None,
                host_pub_key: None,
                lan_hints: None,
                error: Some("电脑端当前未处于配对状态，请先点击「添加新设备」".to_string()),
            };
        };
        if active.expires_at <= now_ms() || active.pair_nonce != req.pair_nonce {
            return PairDecisionPayload {
                approved: false,
                host_id: None,
                host_name: None,
                host_pub_key: None,
                lan_hints: None,
                error: Some("配对码已过期或无效，请在电脑端刷新配对码".to_string()),
            };
        }
        rt.lan_hints.clone()
    };

    let shared_secret = match derive_shared_secret_b64(&identity.keypair.secret_b64, &req.client_pub_key) {
        Ok(s) => s,
        Err(e) => {
            return PairDecisionPayload {
                approved: false,
                host_id: None,
                host_name: None,
                host_pub_key: None,
                lan_hints: None,
                error: Some(e),
            };
        }
    };
    let sas_code = match compute_sas_code(&shared_secret, &identity.keypair.public_b64, &req.client_pub_key) {
        Ok(s) => s,
        Err(e) => {
            return PairDecisionPayload {
                approved: false,
                host_id: None,
                host_name: None,
                host_pub_key: None,
                lan_hints: None,
                error: Some(e),
            };
        }
    };

    let request_id = uuid::Uuid::new_v4().to_string();
    let public = PendingPairApproval {
        request_id: request_id.clone(),
        device_id: req.device_id.clone(),
        device_name: req.device_name.clone(),
        sas_code,
        received_at: now_ms(),
    };
    let (resp_tx, resp_rx) = oneshot::channel::<bool>();

    {
        if let Ok(mut guard) = host_arc.lock() {
            if let Some(rt) = guard.as_mut() {
                rt.pending_approvals.insert(
                    request_id.clone(),
                    PendingApprovalInternal {
                        public: public.clone(),
                        client_pub_key: req.client_pub_key,
                        shared_secret,
                        respond_tx: resp_tx,
                    },
                );
            }
        }
    }

    let _ = app.emit(REMOTE_LINK_PAIR_REQUEST_EVENT, &public);
    emit_host_status_via_app(app);

    // Wait up to 90s for user approval on desktop
    let approved = match tokio::time::timeout(Duration::from_secs(90), resp_rx).await {
        Ok(Ok(true)) => true,
        _ => {
            if let Ok(mut guard) = host_arc.lock() {
                if let Some(rt) = guard.as_mut() {
                    rt.pending_approvals.remove(&request_id);
                }
            }
            emit_host_status_via_app(app);
            false
        }
    };

    if approved {
        PairDecisionPayload {
            approved: true,
            host_id: Some(identity.device_id),
            host_name: Some(identity.device_name),
            host_pub_key: Some(identity.keypair.public_b64),
            lan_hints: Some(lan_hints),
            error: None,
        }
    } else {
        PairDecisionPayload {
            approved: false,
            host_id: None,
            host_name: None,
            host_pub_key: None,
            lan_hints: None,
            error: Some("电脑端拒绝了绑定请求或审批超时".to_string()),
        }
    }
}

fn authenticate_peer(
    app: &AppHandle,
    host_arc: &Arc<Mutex<Option<HostRuntime>>>,
    hello: &AuthHelloPayload,
    transport: &str,
) -> Result<
    (
        AuthAckPayload,
        SessionCipher,
        CancellationToken,
        mpsc::UnboundedReceiver<AppEnvelope>,
    ),
    String,
> {
    let mut peers = load_authorized_peers(app);
    let Some(peer) = peers.iter_mut().find(|p| p.device_id == hello.device_id) else {
        return Err("设备未授权或已被电脑端吊销，请重新扫码配对".to_string());
    };

    let valid = verify_auth_mac(
        &peer.shared_secret,
        "client",
        &hello.device_id,
        &hello.client_nonce,
        None,
        &hello.mac,
    )?;
    if !valid {
        return Err("设备密钥校验失败".to_string());
    }

    let host_nonce = random_b64(24)?;
    let identity = load_or_create_identity(app)?;
    let host_mac = compute_auth_mac(
        &peer.shared_secret,
        "host",
        &identity.device_id,
        &host_nonce,
        Some(&hello.client_nonce),
    )?;
    let cipher = SessionCipher::new(&peer.shared_secret, &hello.client_nonce, &host_nonce, true)?;

    peer.last_seen_at = now_ms();
    if !hello.device_name.trim().is_empty() {
        peer.device_name = hello.device_name.trim().chars().take(48).collect();
    }
    let shared_secret_owned = peer.shared_secret.clone();
    let display_name = peer.device_name.clone();
    let _ = save_authorized_peers(app, &peers);

    let (tx, rx) = mpsc::unbounded_channel();
    let p_cancel = CancellationToken::new();
    let mut lan_hints = Vec::new();
    if let Ok(mut guard) = host_arc.lock() {
        if let Some(rt) = guard.as_mut() {
            lan_hints = rt.lan_hints.clone();
            if let Some(old) = rt.peers.remove(&hello.device_id) {
                if let Some(p2p) = old.p2p_tunnel {
                    p2p.cancel.cancel();
                }
                old.cancel.cancel();
            }
            rt.peers.insert(
                hello.device_id.clone(),
                ActivePeerConn {
                    device_id: hello.device_id.clone(),
                    device_name: display_name,
                    shared_secret: shared_secret_owned,
                    base_transport: transport.to_string(),
                    transport: transport.to_string(),
                    connected_at: now_ms(),
                    tx,
                    p2p_tunnel: None,
                    cancel: p_cancel.clone(),
                },
            );
        }
    }
    emit_host_status_via_app(app);

    Ok((
        AuthAckPayload {
            ok: true,
            host_nonce: Some(host_nonce),
            mac: Some(host_mac),
            host_name: Some(identity.device_name),
            lan_hints: Some(lan_hints),
            error: None,
        },
        cipher,
        p_cancel,
        rx,
    ))
}

fn set_relay_state(
    app: &AppHandle,
    host_arc: &Arc<Mutex<Option<HostRuntime>>>,
    connected: bool,
    err: Option<String>,
) {
    if let Ok(mut guard) = host_arc.lock() {
        if let Some(rt) = guard.as_mut() {
            rt.relay_connected = connected;
            rt.last_error = err;
        }
    }
    emit_host_status_via_app(app);
}

fn emit_host_status_via_app(app: &AppHandle) {
    if let Some(st) = app.try_state::<AppState>() {
        st.remote_link.emit_host_status(app);
    }
}

fn handle_decrypted_envelope(
    app: &AppHandle,
    host_arc: &Arc<Mutex<Option<HostRuntime>>>,
    device_id: &str,
    env: AppEnvelope,
) {
    match env {
        AppEnvelope::RpcReq { id, method, params } => {
            let app_c = app.clone();
            let host_c = Arc::clone(host_arc);
            let dev_c = device_id.to_string();
            tauri::async_runtime::spawn(async move {
                let res = dispatch_remote_rpc(&app_c, &method, params).await;
                let reply = match res {
                    Ok(val) => AppEnvelope::RpcRes {
                        id,
                        result: val,
                        error: None,
                    },
                    Err(err) => AppEnvelope::RpcRes {
                        id,
                        result: Value::Null,
                        error: Some(err),
                    },
                };
                if let Ok(guard) = host_c.lock() {
                    if let Some(rt) = guard.as_ref() {
                        if let Some(peer) = rt.peers.get(&dev_c) {
                            peer.send_best(reply);
                        }
                    }
                }
            });
        }
        AppEnvelope::Signal { signal_type, data } => {
            if signal_type == "p2p_offer" {
                let Ok(offer) = serde_json::from_value::<P2pOfferSignal>(data) else {
                    return;
                };
                let prefs = load_prefs(app);
                if !prefs.p2p_enabled {
                    return;
                }
                let app_c = app.clone();
                let host_c = Arc::clone(host_arc);
                let dev_c = device_id.to_string();
                let stuns = prefs.stun_servers;
                tauri::async_runtime::spawn(async move {
                    handle_host_p2p_offer(app_c, host_c, dev_c, offer, stuns).await;
                });
            }
        }
        _ => {}
    }
}

async fn handle_host_p2p_offer(
    app: AppHandle,
    host_arc: Arc<Mutex<Option<HostRuntime>>>,
    device_id: String,
    offer: P2pOfferSignal,
    stun_servers: Vec<String>,
) {
    let Ok(session_id) = decode_p2p_session_id(&offer.session_id_b64) else {
        return;
    };

    let peer_ctx = host_arc.lock().ok().and_then(|g| {
        g.as_ref().and_then(|rt| {
            rt.peers
                .get(&device_id)
                .map(|p| (p.shared_secret.clone(), p.tx.clone(), p.cancel.clone()))
        })
    });
    let Some((shared_secret, relay_tx, peer_cancel)) = peer_ctx else {
        return;
    };
    let Ok(keys) = P2pKeys::derive(&shared_secret, &session_id, true) else {
        return;
    };

    let (sockets, local_candidates) = gather_p2p_candidates(&stun_servers).await;
    if local_candidates.is_empty() {
        return;
    }

    // Reply with our UDP candidates over the existing E2EE signaling channel
    let answer = P2pAnswerSignal {
        session_id_b64: offer.session_id_b64.clone(),
        candidates: local_candidates,
    };
    if let Ok(data) = serde_json::to_value(&answer) {
        let _ = relay_tx.send(AppEnvelope::Signal {
            signal_type: "p2p_answer".to_string(),
            data,
        });
    }

    let app_env = app.clone();
    let host_env = Arc::clone(&host_arc);
    let dev_env = device_id.clone();

    let app_closed = app.clone();
    let host_closed = Arc::clone(&host_arc);
    let dev_closed = device_id.clone();

    if let Ok(tunnel) = establish_p2p_tunnel(
        sockets,
        &offer.candidates,
        session_id,
        keys,
        peer_cancel,
        move |env| {
            handle_decrypted_envelope(&app_env, &host_env, &dev_env, env);
        },
        move || {
            if let Ok(mut guard) = host_closed.lock() {
                if let Some(rt) = guard.as_mut() {
                    if let Some(peer) = rt.peers.get_mut(&dev_closed) {
                        peer.p2p_tunnel = None;
                        peer.transport = peer.base_transport.clone();
                    }
                }
            }
            emit_host_status_via_app(&app_closed);
        },
    )
    .await
    {
        let tunnel_arc = Arc::new(tunnel);
        if let Ok(mut guard) = host_arc.lock() {
            if let Some(rt) = guard.as_mut() {
                if let Some(peer) = rt.peers.get_mut(&device_id) {
                    if let Some(old) = peer.p2p_tunnel.replace(tunnel_arc) {
                        old.cancel.cancel();
                    }
                    peer.transport = "p2p".to_string();
                }
            }
        }
        emit_host_status_via_app(&app);
    }
}

async fn dispatch_remote_rpc(
    app: &AppHandle,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let state = app.state::<AppState>();

    match method {
        "remote.host_info" => {
            let id = load_or_create_identity(app)?;
            Ok(json!({
                "host_id": id.device_id,
                "host_name": id.device_name,
                "platform": std::env::consts::OS,
                "version": env!("CARGO_PKG_VERSION"),
            }))
        }
        "ai_wb_list_providers" => {
            let custom_binary = params
                .get("customBinary")
                .and_then(Value::as_str)
                .map(String::from);
            let res = ai_wb_list_providers(custom_binary).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_cli_quota" => {
            let custom_binary = params
                .get("customBinary")
                .and_then(Value::as_str)
                .map(String::from);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_cli_quota(custom_binary, remote).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_list_ssh_hosts" => {
            let res = ai_wb_list_ssh_hosts().await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_default_projects_dir" => {
            let res = ai_wb_default_projects_dir().await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_create_project_workspace" => {
            let parent_dir = params
                .get("parentDir")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let project_name = params
                .get("projectName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let init_git = params.get("initGit").and_then(Value::as_bool);
            let res = ai_wb_create_project_workspace(parent_dir, project_name, init_git).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_inspect_workspace" => {
            let path = params
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_inspect_workspace(path, remote).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_load_state" => {
            let res = ai_wb_load_state(app.clone()).await?;
            let compacted = res.map(|raw| compact_workbench_state_for_remote(&raw));
            serde_json::to_value(compacted).map_err(|e| e.to_string())
        }
        "ai_wb_save_state" => {
            let json_payload = params
                .get("jsonPayload")
                .and_then(Value::as_str)
                .ok_or_else(|| "缺少 jsonPayload".to_string())?
                .to_string();
            ai_wb_save_state_inner(app, "remote", json_payload).await?;
            Ok(json!(true))
        }
        "ai_wb_patch_state" => {
            let patch: AiWorkbenchStatePatch = serde_json::from_value(
                params.get("patch").cloned().unwrap_or(Value::Null),
            )
            .map_err(|e| format!("无效的 patch 参数: {e}"))?;
            ai_wb_patch_state_inner(app, "remote", patch).await?;
            Ok(json!(true))
        }
        "ai_wb_thread_status" => {
            let thread_id = params
                .get("threadId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let provider: AgentProviderKind = params
                .get("provider")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or(AgentProviderKind::Antigravity);
            #[cfg(desktop)]
            {
                let res = state.ai_workbench.thread_status(&thread_id, provider).await;
                serde_json::to_value(res).map_err(|e| e.to_string())
            }
            #[cfg(not(desktop))]
            {
                let _ = (thread_id, provider, state);
                Err("宿主端非桌面环境".to_string())
            }
        }
        "ai_wb_connect_thread" => {
            let thread_id = params
                .get("threadId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let provider: AgentProviderKind = params
                .get("provider")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or(AgentProviderKind::Antigravity);
            let cwd = params
                .get("cwd")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let custom_binary = params
                .get("customBinary")
                .and_then(Value::as_str)
                .map(String::from);
            let sandbox = params.get("sandbox").and_then(Value::as_bool).unwrap_or(false);
            let auto_approve = params
                .get("autoApprove")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            #[cfg(desktop)]
            {
                let res = state
                    .ai_workbench
                    .connect_thread(
                        app.clone(),
                        thread_id,
                        provider,
                        PathBuf::from(cwd),
                        custom_binary,
                        sandbox,
                        auto_approve,
                        remote,
                    )
                    .await?;
                serde_json::to_value(res).map_err(|e| e.to_string())
            }
            #[cfg(not(desktop))]
            {
                let _ = (
                    thread_id,
                    provider,
                    cwd,
                    custom_binary,
                    sandbox,
                    auto_approve,
                    remote,
                );
                Err("宿主端非桌面环境".to_string())
            }
        }
        "ai_wb_disconnect_thread" => {
            let thread_id = params
                .get("threadId")
                .and_then(Value::as_str)
                .unwrap_or("");
            #[cfg(desktop)]
            {
                Ok(json!(state.ai_workbench.disconnect_thread(thread_id).await))
            }
            #[cfg(not(desktop))]
            {
                let _ = thread_id;
                Ok(json!(false))
            }
        }
        "ai_wb_send_prompt" => {
            let thread_id = params
                .get("threadId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let prompt = params
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let images: Vec<AiPromptImage> = params
                .get("images")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            let turn_id = params
                .get("turnId")
                .and_then(Value::as_str)
                .map(String::from);
            #[cfg(desktop)]
            {
                let res = state
                    .ai_workbench
                    .send_prompt(thread_id, prompt, images, turn_id)
                    .await?;
                serde_json::to_value(res).map_err(|e| e.to_string())
            }
            #[cfg(not(desktop))]
            {
                let _ = (thread_id, prompt, images, turn_id);
                Err("宿主端非桌面环境".to_string())
            }
        }
        "ai_wb_cancel_thread" => {
            let thread_id = params
                .get("threadId")
                .and_then(Value::as_str)
                .unwrap_or("");
            #[cfg(desktop)]
            {
                Ok(json!(state.ai_workbench.cancel_thread(thread_id).await?))
            }
            #[cfg(not(desktop))]
            {
                let _ = thread_id;
                Ok(json!(false))
            }
        }
        "ai_wb_set_config_option" => {
            let thread_id = params.get("threadId").and_then(Value::as_str).unwrap_or("");
            let config_id = params
                .get("configId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let value = params
                .get("value")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            #[cfg(desktop)]
            {
                let res = state
                    .ai_workbench
                    .set_config_option(thread_id, config_id, value)
                    .await?;
                serde_json::to_value(res).map_err(|e| e.to_string())
            }
            #[cfg(not(desktop))]
            {
                let _ = (thread_id, config_id, value);
                Err("宿主端非桌面环境".to_string())
            }
        }
        "ai_wb_set_mode" => {
            let thread_id = params.get("threadId").and_then(Value::as_str).unwrap_or("");
            let mode_id = params
                .get("modeId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            #[cfg(desktop)]
            {
                Ok(json!(state.ai_workbench.set_mode(thread_id, mode_id).await?))
            }
            #[cfg(not(desktop))]
            {
                let _ = (thread_id, mode_id);
                Err("宿主端非桌面环境".to_string())
            }
        }
        "ai_wb_respond_permission" => {
            let thread_id = params.get("threadId").and_then(Value::as_str).unwrap_or("");
            let request_id = params
                .get("requestId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let option_id = params
                .get("optionId")
                .and_then(Value::as_str)
                .map(String::from);
            #[cfg(desktop)]
            {
                Ok(json!(
                    state
                        .ai_workbench
                        .respond_permission(thread_id, request_id, option_id)
                        .await?
                ))
            }
            #[cfg(not(desktop))]
            {
                let _ = (thread_id, request_id, option_id);
                Ok(json!(false))
            }
        }
        "ai_wb_set_auto_approve" => {
            let thread_id = params.get("threadId").and_then(Value::as_str).unwrap_or("");
            let enabled = params
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            #[cfg(desktop)]
            {
                Ok(json!(
                    state.ai_workbench.set_auto_approve(thread_id, enabled).await?
                ))
            }
            #[cfg(not(desktop))]
            {
                let _ = (thread_id, enabled);
                Ok(json!(false))
            }
        }
        "ai_wb_create_worktree" => {
            let repo_path = params
                .get("repoPath")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let thread_id = params
                .get("threadId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let branch_hint = params
                .get("branchHint")
                .and_then(Value::as_str)
                .map(String::from);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res =
                ai_wb_create_worktree(app.clone(), repo_path, thread_id, branch_hint, remote)
                    .await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_remove_worktree" => {
            let repo_path = params
                .get("repoPath")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let worktree_path = params
                .get("worktreePath")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let delete_branch = params.get("deleteBranch").and_then(Value::as_bool);
            let branch_name = params
                .get("branchName")
                .and_then(Value::as_str)
                .map(String::from);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_remove_worktree(
                repo_path,
                worktree_path,
                delete_branch,
                branch_name,
                remote,
            )
            .await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_merge_worktree" => {
            let repo_path = params
                .get("repoPath")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let worktree_path = params
                .get("worktreePath")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let branch_name = params
                .get("branchName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let commit_message = params
                .get("commitMessage")
                .and_then(Value::as_str)
                .map(String::from);
            let cleanup_worktree = params.get("cleanupWorktree").and_then(Value::as_bool);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_merge_worktree(
                repo_path,
                worktree_path,
                branch_name,
                commit_message,
                cleanup_worktree,
                remote,
            )
            .await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_git_changes" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_git_changes(cwd, remote).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_git_file_diff" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
            let rel_path = params
                .get("relPath")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let untracked = params.get("untracked").and_then(Value::as_bool);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_git_file_diff(cwd, rel_path, untracked, remote).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_git_revert_file" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
            let rel_path = params
                .get("relPath")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let untracked = params.get("untracked").and_then(Value::as_bool);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_git_revert_file(cwd, rel_path, untracked, remote).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_list_project_files" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
            let query = params.get("query").and_then(Value::as_str).map(String::from);
            let limit = params.get("limit").and_then(Value::as_u64).map(|n| n as usize);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_list_project_files(cwd, query, limit, remote).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_read_context_file" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
            let rel_path = params
                .get("relPath")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let max_bytes = params
                .get("maxBytes")
                .and_then(Value::as_u64)
                .map(|n| n as usize);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_read_context_file(cwd, rel_path, max_bytes, remote).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "ai_wb_read_local_file_preview" => {
            let raw_href = params
                .get("rawHref")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let cwd = params.get("cwd").and_then(Value::as_str).map(String::from);
            let remote: Option<RemoteSshConfig> = params
                .get("remote")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok());
            let res = ai_wb_read_local_file_preview(raw_href, cwd, remote).await?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        _ => Err(format!("不支持的远程 RPC 方法: {method}")),
    }
}

/// Target ceiling for `ai_wb_load_state` JSON returned over Remote Link (P2P / CF Relay).
/// Must remain safely below Cloudflare Workers' 1 MiB WebSocket frame ceiling even after
/// JSON string escaping + AES-GCM + Base64 overhead (~1.4x expansion).
const REMOTE_STATE_TARGET_BYTES: usize = 520 * 1024;
const REMOTE_STATE_HARD_CAP_BYTES: usize = 680 * 1024;
const REMOTE_OMITTED_SUFFIX: &str = "\n…[远程预览已省略，桌面端保留完整内容]";

fn truncate_utf8_with_suffix(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{REMOTE_OMITTED_SUFFIX}", &s[..end])
}

/// Compact desktop `ai_workbench_state.json` for fast, reliable delivery to mobile clients.
///
/// Guarantees:
/// - Never drops any `project`, `folder`, `memory`, `pref`, or `thread` entry.
/// - Strips large inline base64 chat images (`dataUrl > 24 KB`), marking them `remoteOmitted: true`
///   so desktop's `ai_wb_patch_state_inner` preserves full-res images on later mobile edits.
/// - Progressively trims oversized tool outputs/diffs and older turn windows only if needed to
///   stay within the 5G/Relay frame budget.
pub(crate) fn compact_workbench_state_for_remote(raw: &str) -> String {
    let Ok(mut root) = serde_json::from_str::<Value>(raw) else {
        return raw.to_string();
    };
    let Some(root_obj) = root.as_object_mut() else {
        return raw.to_string();
    };
    let active_tid = root_obj
        .get("activeThreadId")
        .and_then(Value::as_str)
        .map(String::from);

    // Pass 1: Strip large inline base64 image dataUrls (> 24 KB) so mobile doesn't pull
    // megabytes of historical desktop screenshots over 5G/Relay on initial load.
    if let Some(threads) = root_obj.get_mut("threads").and_then(Value::as_array_mut) {
        for thread in threads.iter_mut() {
            if let Some(turns) = thread.get_mut("turns").and_then(Value::as_array_mut) {
                for turn in turns.iter_mut() {
                    if let Some(imgs) = turn.get_mut("images").and_then(Value::as_array_mut) {
                        for img in imgs.iter_mut() {
                            if let Some(img_obj) = img.as_object_mut() {
                                let dlen = img_obj
                                    .get("dataUrl")
                                    .and_then(Value::as_str)
                                    .map(|s| s.len())
                                    .unwrap_or(0);
                                if dlen > 24 * 1024 {
                                    img_obj.insert("dataUrl".to_string(), Value::String(String::new()));
                                    img_obj.insert("remoteOmitted".to_string(), Value::Bool(true));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if let Ok(s) = serde_json::to_string(root_obj) {
        if s.len() <= REMOTE_STATE_TARGET_BYTES {
            return s;
        }
    }

    // Pass 2: Trim oversized tool outputs / rawInput / diff text / thoughts on historical turns.
    if let Some(threads) = root_obj.get_mut("threads").and_then(Value::as_array_mut) {
        for thread in threads.iter_mut() {
            let is_active = thread.get("id").and_then(Value::as_str) == active_tid.as_deref();
            let keep_full_tail = if is_active { 4usize } else { 2usize };
            if let Some(turns) = thread.get_mut("turns").and_then(Value::as_array_mut) {
                let total = turns.len();
                for (idx, turn) in turns.iter_mut().enumerate() {
                    let is_recent = idx + keep_full_tail >= total;
                    let text_limit = if is_recent { 8 * 1024 } else { 2 * 1024 };
                    if let Some(t_obj) = turn.as_object_mut() {
                        if let Some(thought) = t_obj.get("thought").and_then(Value::as_str) {
                            if thought.len() > text_limit {
                                t_obj.insert(
                                    "thought".to_string(),
                                    Value::String(truncate_utf8_with_suffix(thought, text_limit)),
                                );
                            }
                        }
                        if let Some(tcs) = t_obj.get_mut("toolCalls").and_then(Value::as_array_mut) {
                            for tc in tcs.iter_mut() {
                                if let Some(tc_obj) = tc.as_object_mut() {
                                    for field in ["rawInput", "outputText"] {
                                        if let Some(v) = tc_obj.get(field).and_then(Value::as_str) {
                                            if v.len() > text_limit {
                                                tc_obj.insert(
                                                    field.to_string(),
                                                    Value::String(truncate_utf8_with_suffix(
                                                        v,
                                                        text_limit,
                                                    )),
                                                );
                                            }
                                        }
                                    }
                                    if let Some(diff_obj) =
                                        tc_obj.get_mut("diff").and_then(Value::as_object_mut)
                                    {
                                        for dfield in ["oldText", "newText"] {
                                            if let Some(v) =
                                                diff_obj.get(dfield).and_then(Value::as_str)
                                            {
                                                if v.len() > text_limit {
                                                    diff_obj.insert(
                                                        dfield.to_string(),
                                                        Value::String(truncate_utf8_with_suffix(
                                                            v,
                                                            text_limit,
                                                        )),
                                                    );
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if let Ok(s) = serde_json::to_string(root_obj) {
        if s.len() <= REMOTE_STATE_TARGET_BYTES {
            return s;
        }
    }

    // Pass 3: Keep a generous recent turn window per thread (older turns stay intact on desktop).
    if let Some(threads) = root_obj.get_mut("threads").and_then(Value::as_array_mut) {
        for thread in threads.iter_mut() {
            let is_active = thread.get("id").and_then(Value::as_str) == active_tid.as_deref();
            let max_turns = if is_active { 24usize } else { 10usize };
            if let Some(turns) = thread.get_mut("turns").and_then(Value::as_array_mut) {
                if turns.len() > max_turns {
                    let drop_n = turns.len() - max_turns;
                    turns.drain(0..drop_n);
                }
            }
        }
    }

    if let Ok(s) = serde_json::to_string(root_obj) {
        if s.len() <= REMOTE_STATE_HARD_CAP_BYTES {
            return s;
        }
    }

    // Pass 4 (emergency hard cap): keep 12 turns on active thread, 4 turns on others, and
    // cap individual turn content so the RPC response can NEVER exceed Relay limits.
    if let Some(threads) = root_obj.get_mut("threads").and_then(Value::as_array_mut) {
        for thread in threads.iter_mut() {
            let is_active = thread.get("id").and_then(Value::as_str) == active_tid.as_deref();
            let max_turns = if is_active { 12usize } else { 4usize };
            let content_cap = if is_active { 12 * 1024 } else { 4 * 1024 };
            if let Some(turns) = thread.get_mut("turns").and_then(Value::as_array_mut) {
                if turns.len() > max_turns {
                    let drop_n = turns.len() - max_turns;
                    turns.drain(0..drop_n);
                }
                for turn in turns.iter_mut() {
                    if let Some(t_obj) = turn.as_object_mut() {
                        if let Some(content) = t_obj.get("content").and_then(Value::as_str) {
                            if content.len() > content_cap {
                                t_obj.insert(
                                    "content".to_string(),
                                    Value::String(truncate_utf8_with_suffix(content, content_cap)),
                                );
                            }
                        }
                        if let Some(imgs) = t_obj.get_mut("images").and_then(Value::as_array_mut) {
                            for img in imgs.iter_mut() {
                                if let Some(img_obj) = img.as_object_mut() {
                                    img_obj.insert("dataUrl".to_string(), Value::String(String::new()));
                                    img_obj.insert("remoteOmitted".to_string(), Value::Bool(true));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    serde_json::to_string(&root).unwrap_or_else(|_| raw.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compact_workbench_state_for_remote_handles_multi_megabyte_state() {
        let huge_img = format!("data:image/png;base64,{}", "A".repeat(400_000));
        let huge_out = "log line\n".repeat(4000);
        let turns: Vec<Value> = (0..60)
            .map(|i| {
                json!({
                    "id": format!("turn_{i}"),
                    "role": if i % 2 == 0 { "user" } else { "assistant" },
                    "content": format!("message {i}"),
                    "images": if i % 5 == 0 {
                        vec![json!({ "id": format!("img_{i}"), "name": "shot.png", "mimeType": "image/png", "dataUrl": huge_img })]
                    } else {
                        vec![]
                    },
                    "toolCalls": [{
                        "id": format!("tc_{i}"),
                        "name": "bash",
                        "outputText": huge_out,
                    }]
                })
            })
            .collect();

        let state = json!({
            "version": 1,
            "activeProjectId": "p1",
            "activeThreadId": "t1",
            "projects": [{ "id": "p1", "name": "note", "path": "/tmp/note" }],
            "threads": [{ "id": "t1", "projectId": "p1", "title": "Main", "turns": turns }]
        });
        let raw = serde_json::to_string(&state).unwrap();
        assert!(raw.len() > 4 * 1024 * 1024);

        let compacted = compact_workbench_state_for_remote(&raw);
        assert!(
            compacted.len() <= REMOTE_STATE_HARD_CAP_BYTES,
            "compacted size {} exceeds hard cap",
            compacted.len()
        );
        let parsed: Value = serde_json::from_str(&compacted).unwrap();
        assert_eq!(parsed["projects"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["threads"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["projects"][0]["name"], "note");
    }
}

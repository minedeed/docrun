//! DocRun Remote Link — Zero-Knowledge E2EE Pairing & Multi-Transport Remote Control.
//!
//! Enables 5G / cross-network / LAN one-tap remote control of Desktop DocRun's
//! AI Workbench (`agy` / ACP CLI), Git Diff review, and code runner from Android/mobile.

pub mod client;
pub mod crypto;
pub mod host;
pub mod p2p;
pub mod protocol;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::remote_link::crypto::{generate_keypair, DeviceKeyPair};
use crate::remote_link::p2p::P2pTunnelHandle;
use crate::remote_link::protocol::{normalize_relay_url, AppEnvelope, DEFAULT_RELAY_URL};
use crate::secure_store;

pub const REMOTE_LINK_HOST_STATUS_EVENT: &str = "remote-link://host-status";
pub const REMOTE_LINK_CLIENT_STATUS_EVENT: &str = "remote-link://client-status";
pub const REMOTE_LINK_PAIR_REQUEST_EVENT: &str = "remote-link://pair-request";
pub const REMOTE_LINK_PAIR_PROGRESS_EVENT: &str = "remote-link://pair-progress";

const STORE_KEY_IDENTITY: &str = "remote_link_identity_v1";
const STORE_KEY_AUTH_PEERS: &str = "remote_link_authorized_peers_v1";
const STORE_KEY_SAVED_HOSTS: &str = "remote_link_saved_hosts_v1";
const STORE_KEY_PREFS: &str = "remote_link_prefs_v1";

pub const DEFAULT_REMOTE_LAN_PORT: u16 = 17396;
const CURRENT_PREFS_VERSION: u8 = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteLinkIdentity {
    pub device_id: String,
    pub device_name: String,
    pub keypair: DeviceKeyPair,
}

fn default_auto_start_host() -> bool {
    true
}

fn default_p2p_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteLinkPrefs {
    pub relay_url: String,
    pub lan_port: u16,
    #[serde(default = "default_auto_start_host")]
    pub auto_start_host: bool,
    #[serde(default = "default_p2p_enabled")]
    pub p2p_enabled: bool,
    #[serde(default)]
    pub stun_servers: Vec<String>,
    /// Internal migration marker: prefs saved before v2 had no UI toggle for `auto_start_host`
    /// and persisted `false` by default; upgrading to v2 enables auto-start once while respecting
    /// every subsequent explicit user toggle.
    #[serde(default)]
    pub prefs_version: u8,
}

impl Default for RemoteLinkPrefs {
    fn default() -> Self {
        Self {
            relay_url: DEFAULT_RELAY_URL.to_string(),
            lan_port: DEFAULT_REMOTE_LAN_PORT,
            auto_start_host: true,
            p2p_enabled: true,
            stun_servers: Vec::new(),
            prefs_version: CURRENT_PREFS_VERSION,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthorizedPeer {
    pub device_id: String,
    pub device_name: String,
    pub client_pub_key: String,
    pub shared_secret: String,
    pub paired_at: u64,
    pub last_seen_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthorizedPeerPublic {
    pub device_id: String,
    pub device_name: String,
    pub paired_at: u64,
    pub last_seen_at: u64,
    pub online: bool,
    pub transport: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p2p_rtt_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedRemoteHost {
    pub host_id: String,
    pub host_name: String,
    pub host_pub_key: String,
    pub shared_secret: String,
    pub relay_url: String,
    #[serde(default)]
    pub lan_hints: Vec<String>,
    pub paired_at: u64,
    pub last_connected_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedRemoteHostPublic {
    pub host_id: String,
    pub host_name: String,
    pub relay_url: String,
    pub lan_hints: Vec<String>,
    pub paired_at: u64,
    pub last_connected_at: u64,
    pub online: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingPairApproval {
    pub request_id: String,
    pub device_id: String,
    pub device_name: String,
    pub sas_code: String,
    pub received_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectedClientInfo {
    pub device_id: String,
    pub device_name: String,
    pub transport: String, // "lan" | "relay" | "p2p"
    pub connected_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p2p_rtt_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivePairingSession {
    pub code: String,
    pub qr_uri: String,
    pub pair_nonce: String,
    pub expires_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteHostStatus {
    pub running: bool,
    pub relay_connected: bool,
    pub relay_url: String,
    pub host_id: String,
    pub host_name: String,
    pub lan_port: u16,
    pub lan_hints: Vec<String>,
    pub active_pairing: Option<ActivePairingSession>,
    pub connected_clients: Vec<ConnectedClientInfo>,
    pub authorized_peers: Vec<AuthorizedPeerPublic>,
    pub pending_approvals: Vec<PendingPairApproval>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteClientStatus {
    pub connected: bool,
    pub connecting: bool,
    pub transport: String, // "none" | "lan" | "relay" | "p2p"
    pub host_id: Option<String>,
    pub host_name: Option<String>,
    pub host_online: bool,
    pub relay_url: String,
    pub device_id: String,
    pub device_name: String,
    pub last_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p2p_rtt_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub p2p_detail: Option<String>,
    pub saved_hosts: Vec<SavedRemoteHostPublic>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairStartResult {
    pub host_id: String,
    pub host_name: String,
    pub sas_code: String,
    pub approved: bool,
    pub message: String,
}

pub(crate) struct PendingApprovalInternal {
    pub public: PendingPairApproval,
    pub client_pub_key: String,
    pub shared_secret: String,
    pub respond_tx: oneshot::Sender<bool>,
}

pub(crate) struct ActivePeerConn {
    pub device_id: String,
    pub device_name: String,
    pub shared_secret: String,
    pub base_transport: String,
    pub transport: String,
    pub connected_at: u64,
    pub tx: mpsc::UnboundedSender<AppEnvelope>,
    pub p2p_tunnel: Option<Arc<P2pTunnelHandle>>,
    pub cancel: CancellationToken,
}

impl ActivePeerConn {
    /// Send an application envelope preferring an active P2P hole-punched tunnel (0 CF quota),
    /// transparently falling back to the underlying LAN/CF Relay channel if P2P is unavailable.
    pub fn send_best(&self, env: AppEnvelope) {
        if let Some(p2p) = self.p2p_tunnel.as_ref() {
            if p2p.is_alive() {
                match p2p.try_send(env) {
                    Ok(()) => return,
                    Err(returned) => {
                        let _ = self.tx.send(returned);
                        return;
                    }
                }
            }
        }
        let _ = self.tx.send(env);
    }
}

pub(crate) struct HostRuntime {
    pub cancel: CancellationToken,
    pub relay_url: String,
    pub lan_port: u16,
    pub lan_hints: Vec<String>,
    pub relay_connected: bool,
    pub last_error: Option<String>,
    pub active_pairing: Option<ActivePairingSession>,
    pub peers: HashMap<String, ActivePeerConn>,
    pub pending_approvals: HashMap<String, PendingApprovalInternal>,
}

pub(crate) struct ClientRuntime {
    pub cancel: CancellationToken,
    pub host_id: String,
    pub host_name: String,
    pub relay_url: String,
    pub connected: bool,
    pub connecting: bool,
    pub host_online: bool,
    pub transport: String,
    pub p2p_detail: Option<String>,
    pub last_error: Option<String>,
    pub rpc_tx: Option<mpsc::UnboundedSender<AppEnvelope>>,
    pub p2p_tunnel: Option<Arc<P2pTunnelHandle>>,
    pub pending_rpcs: HashMap<String, oneshot::Sender<Result<serde_json::Value, String>>>,
}

#[derive(Default)]
pub struct RemoteLinkManager {
    pub(crate) host: Arc<Mutex<Option<HostRuntime>>>,
    pub(crate) client: Arc<Mutex<Option<ClientRuntime>>>,
    pub(crate) host_online_cache: Arc<Mutex<HashMap<String, bool>>>,
}

impl RemoteLinkManager {
    pub fn has_connected_peers(&self) -> bool {
        self.host
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|rt| !rt.peers.is_empty()))
            .unwrap_or(false)
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn resolve_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))
}

fn default_device_name() -> String {
    if let Ok(h) = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .or_else(|_| std::env::var("USER"))
    {
        let clean = h.trim();
        if !clean.is_empty() {
            if cfg!(target_os = "android") {
                return format!("Android ({clean})");
            }
            return clean.to_string();
        }
    }
    if cfg!(target_os = "android") {
        "Android 手机".to_string()
    } else if cfg!(target_os = "macos") {
        "Mac 电脑".to_string()
    } else if cfg!(target_os = "windows") {
        "Windows 电脑".to_string()
    } else {
        "Linux 电脑".to_string()
    }
}

pub fn load_or_create_identity(app: &AppHandle) -> Result<RemoteLinkIdentity, String> {
    let dir = resolve_data_dir(app)?;
    if let Some(raw) = secure_store::get_secret(&dir, STORE_KEY_IDENTITY)? {
        if let Ok(id) = serde_json::from_str::<RemoteLinkIdentity>(&raw) {
            if !id.device_id.is_empty() && !id.keypair.public_b64.is_empty() {
                return Ok(id);
            }
        }
    }
    let prefix = if cfg!(target_os = "android") {
        "mob"
    } else {
        "host"
    };
    let short_uid = uuid::Uuid::new_v4().simple().to_string();
    let identity = RemoteLinkIdentity {
        device_id: format!("{prefix}_{}", &short_uid[..12]),
        device_name: default_device_name(),
        keypair: generate_keypair()?,
    };
    let encoded = serde_json::to_string(&identity).map_err(|e| e.to_string())?;
    secure_store::set_secret(&dir, STORE_KEY_IDENTITY, Some(encoded))?;
    Ok(identity)
}

pub fn update_device_name(app: &AppHandle, name: &str) -> Result<RemoteLinkIdentity, String> {
    let clean = name.trim();
    if clean.is_empty() {
        return Err("设备名称不能为空".to_string());
    }
    let mut id = load_or_create_identity(app)?;
    id.device_name = clean.chars().take(48).collect();
    let dir = resolve_data_dir(app)?;
    let encoded = serde_json::to_string(&id).map_err(|e| e.to_string())?;
    secure_store::set_secret(&dir, STORE_KEY_IDENTITY, Some(encoded))?;
    Ok(id)
}

pub(crate) fn parse_prefs_json(raw: &str) -> RemoteLinkPrefs {
    let mut prefs = serde_json::from_str::<RemoteLinkPrefs>(raw).unwrap_or_default();
    prefs.relay_url = normalize_relay_url(Some(&prefs.relay_url));
    if prefs.lan_port == 0 {
        prefs.lan_port = DEFAULT_REMOTE_LAN_PORT;
    }
    if prefs.prefs_version < CURRENT_PREFS_VERSION {
        prefs.auto_start_host = true;
        prefs.prefs_version = CURRENT_PREFS_VERSION;
    }
    prefs
}

pub(crate) fn normalize_prefs_for_save(mut prefs: RemoteLinkPrefs) -> RemoteLinkPrefs {
    prefs.relay_url = normalize_relay_url(Some(&prefs.relay_url));
    if prefs.lan_port == 0 {
        prefs.lan_port = DEFAULT_REMOTE_LAN_PORT;
    }
    prefs.prefs_version = CURRENT_PREFS_VERSION;
    prefs
}

pub fn load_prefs(app: &AppHandle) -> RemoteLinkPrefs {
    let Ok(dir) = resolve_data_dir(app) else {
        return RemoteLinkPrefs::default();
    };
    let Ok(Some(raw)) = secure_store::get_secret(&dir, STORE_KEY_PREFS) else {
        return RemoteLinkPrefs::default();
    };
    parse_prefs_json(&raw)
}

pub fn save_prefs(app: &AppHandle, prefs: RemoteLinkPrefs) -> Result<RemoteLinkPrefs, String> {
    let prefs = normalize_prefs_for_save(prefs);
    let dir = resolve_data_dir(app)?;
    let encoded = serde_json::to_string(&prefs).map_err(|e| e.to_string())?;
    secure_store::set_secret(&dir, STORE_KEY_PREFS, Some(encoded))?;
    Ok(prefs)
}

pub fn load_authorized_peers(app: &AppHandle) -> Vec<AuthorizedPeer> {
    let Ok(dir) = resolve_data_dir(app) else {
        return Vec::new();
    };
    let Ok(Some(raw)) = secure_store::get_secret(&dir, STORE_KEY_AUTH_PEERS) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_authorized_peers(app: &AppHandle, peers: &[AuthorizedPeer]) -> Result<(), String> {
    let dir = resolve_data_dir(app)?;
    let encoded = serde_json::to_string(peers).map_err(|e| e.to_string())?;
    secure_store::set_secret(&dir, STORE_KEY_AUTH_PEERS, Some(encoded))
}

pub fn load_saved_hosts(app: &AppHandle) -> Vec<SavedRemoteHost> {
    let Ok(dir) = resolve_data_dir(app) else {
        return Vec::new();
    };
    let Ok(Some(raw)) = secure_store::get_secret(&dir, STORE_KEY_SAVED_HOSTS) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_saved_hosts(app: &AppHandle, hosts: &[SavedRemoteHost]) -> Result<(), String> {
    let dir = resolve_data_dir(app)?;
    let encoded = serde_json::to_string(hosts).map_err(|e| e.to_string())?;
    secure_store::set_secret(&dir, STORE_KEY_SAVED_HOSTS, Some(encoded))
}

pub fn detect_lan_ipv4_hints(port: u16) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(local) = sock.local_addr() {
                let ip = local.ip();
                if ip.is_ipv4() && !ip.is_loopback() {
                    out.push(format!("{ip}:{port}"));
                }
            }
        }
    }
    out
}

impl RemoteLinkManager {
    pub fn host_status(&self, app: &AppHandle) -> RemoteHostStatus {
        let id = load_or_create_identity(app).unwrap_or(RemoteLinkIdentity {
            device_id: "host_unknown".to_string(),
            device_name: default_device_name(),
            keypair: DeviceKeyPair {
                secret_b64: String::new(),
                public_b64: String::new(),
            },
        });
        let prefs = load_prefs(app);
        let auth_peers = load_authorized_peers(app);
        let guard = self.host.lock().ok();
        let rt = guard.as_ref().and_then(|g| g.as_ref());

        let mut connected_clients = Vec::new();
        let mut online_map: HashMap<String, (String, Option<u64>)> = HashMap::new();
        let mut pending_approvals = Vec::new();

        if let Some(r) = rt {
            for peer in r.peers.values() {
                let p2p_rtt = peer
                    .p2p_tunnel
                    .as_ref()
                    .filter(|t| t.is_alive())
                    .map(|t| t.current_rtt_ms());
                connected_clients.push(ConnectedClientInfo {
                    device_id: peer.device_id.clone(),
                    device_name: peer.device_name.clone(),
                    transport: peer.transport.clone(),
                    connected_at: peer.connected_at,
                    p2p_rtt_ms: p2p_rtt,
                });
                online_map.insert(peer.device_id.clone(), (peer.transport.clone(), p2p_rtt));
            }
            for pend in r.pending_approvals.values() {
                pending_approvals.push(pend.public.clone());
            }
        }

        let authorized_peers = auth_peers
            .into_iter()
            .map(|p| {
                let (transport, p2p_rtt_ms) = online_map
                    .get(&p.device_id)
                    .cloned()
                    .unwrap_or_else(|| ("offline".to_string(), None));
                AuthorizedPeerPublic {
                    online: online_map.contains_key(&p.device_id),
                    transport,
                    p2p_rtt_ms,
                    device_id: p.device_id,
                    device_name: p.device_name,
                    paired_at: p.paired_at,
                    last_seen_at: p.last_seen_at,
                }
            })
            .collect();

        RemoteHostStatus {
            running: rt.is_some(),
            relay_connected: rt.map(|r| r.relay_connected).unwrap_or(false),
            relay_url: rt
                .map(|r| r.relay_url.clone())
                .unwrap_or_else(|| prefs.relay_url.clone()),
            host_id: id.device_id,
            host_name: id.device_name,
            lan_port: rt.map(|r| r.lan_port).unwrap_or(prefs.lan_port),
            lan_hints: rt.map(|r| r.lan_hints.clone()).unwrap_or_default(),
            active_pairing: rt.and_then(|r| r.active_pairing.clone()),
            connected_clients,
            authorized_peers,
            pending_approvals,
            last_error: rt.and_then(|r| r.last_error.clone()),
        }
    }

    pub fn client_status(&self, app: &AppHandle) -> RemoteClientStatus {
        let id = load_or_create_identity(app).unwrap_or(RemoteLinkIdentity {
            device_id: "mob_unknown".to_string(),
            device_name: default_device_name(),
            keypair: DeviceKeyPair {
                secret_b64: String::new(),
                public_b64: String::new(),
            },
        });
        let prefs = load_prefs(app);
        let online_cache = self
            .host_online_cache
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let saved_hosts = load_saved_hosts(app)
            .into_iter()
            .map(|h| SavedRemoteHostPublic {
                online: online_cache.get(&h.host_id).copied(),
                host_id: h.host_id,
                host_name: h.host_name,
                relay_url: h.relay_url,
                lan_hints: h.lan_hints,
                paired_at: h.paired_at,
                last_connected_at: h.last_connected_at,
            })
            .collect();

        let guard = self.client.lock().ok();
        let rt = guard.as_ref().and_then(|g| g.as_ref());

        let p2p_rtt_ms = rt
            .and_then(|r| r.p2p_tunnel.as_ref())
            .filter(|t| t.is_alive())
            .map(|t| t.current_rtt_ms());

        RemoteClientStatus {
            connected: rt.map(|r| r.connected).unwrap_or(false),
            connecting: rt.map(|r| r.connecting).unwrap_or(false),
            transport: rt
                .map(|r| r.transport.clone())
                .unwrap_or_else(|| "none".to_string()),
            host_id: rt.map(|r| r.host_id.clone()),
            host_name: rt.map(|r| r.host_name.clone()),
            host_online: rt.map(|r| r.host_online).unwrap_or(false),
            relay_url: rt
                .map(|r| r.relay_url.clone())
                .unwrap_or_else(|| prefs.relay_url),
            device_id: id.device_id,
            device_name: id.device_name,
            last_error: rt.and_then(|r| r.last_error.clone()),
            p2p_rtt_ms,
            p2p_detail: rt.and_then(|r| r.p2p_detail.clone()),
            saved_hosts,
        }
    }

    pub fn emit_host_status(&self, app: &AppHandle) {
        let st = self.host_status(app);
        let _ = app.emit(REMOTE_LINK_HOST_STATUS_EVENT, &st);
    }

    pub fn emit_client_status(&self, app: &AppHandle) {
        let st = self.client_status(app);
        let _ = app.emit(REMOTE_LINK_CLIENT_STATUS_EVENT, &st);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_prefs_enables_auto_start_host() {
        let prefs = RemoteLinkPrefs::default();
        assert!(prefs.auto_start_host);
        assert_eq!(prefs.prefs_version, CURRENT_PREFS_VERSION);
    }

    #[test]
    fn legacy_prefs_without_version_migrates_auto_start_host_to_true() {
        let legacy_json = r#"{
            "relay_url": "https://docrun.ink/relay",
            "lan_port": 17396,
            "auto_start_host": false,
            "p2p_enabled": true,
            "stun_servers": []
        }"#;
        let parsed = parse_prefs_json(legacy_json);
        assert!(parsed.auto_start_host);
        assert_eq!(parsed.prefs_version, CURRENT_PREFS_VERSION);
    }

    #[test]
    fn explicit_v2_auto_start_host_false_is_preserved() {
        let saved = normalize_prefs_for_save(RemoteLinkPrefs {
            auto_start_host: false,
            prefs_version: 0,
            ..RemoteLinkPrefs::default()
        });
        assert_eq!(saved.prefs_version, CURRENT_PREFS_VERSION);
        assert!(!saved.auto_start_host);

        let encoded = serde_json::to_string(&saved).expect("serialize prefs");
        let reloaded = parse_prefs_json(&encoded);
        assert!(!reloaded.auto_start_host);
        assert_eq!(reloaded.prefs_version, CURRENT_PREFS_VERSION);
    }
}

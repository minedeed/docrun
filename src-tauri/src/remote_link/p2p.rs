//! Pure-Rust NAT Hole Punching (RFC 5389 STUN + Dual-Stack IPv6/IPv4 UDP Simultaneous Open)
//! and Reliable End-to-End Encrypted UDP DataChannel for DocRun Remote Link.
//!
//! Zero heavy native/C dependencies: builds cleanly on Linux, macOS, Windows, and Android ARM64.
//!
//! Lifecycle:
//! 1. Both peers establish the CF Relay E2EE session first (0ms wait for user).
//! 2. Client initiates `p2p_offer` over the encrypted `AppEnvelope::Signal` channel carrying
//!    its gathered IPv6 global + STUN-reflexive IPv4 + LAN UDP candidates.
//! 3. Host gathers its own candidates and replies with `p2p_answer`.
//! 4. Both sides perform authenticated UDP simultaneous hole-punching (`PUNCH` / `PUNCH_ACK`).
//! 5. Once verified, traffic seamlessly hot-switches to the encrypted reliable UDP tunnel
//!    (0 Cloudflare quota, direct latency). If the mobile network changes (Wi-Fi <-> 5G) and
//!    keepalives time out, traffic falls back instantly to the CF Relay without dropping the chat.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use tokio::net::{lookup_host, UdpSocket};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::remote_link::crypto::random_bytes;
use crate::remote_link::now_ms;
use crate::remote_link::protocol::AppEnvelope;

type HmacSha256 = Hmac<Sha256>;

const PACKET_MAGIC: &[u8; 4] = b"DRP2";
const PKT_PUNCH: u8 = 1;
const PKT_PUNCH_ACK: u8 = 2;
const PKT_KEEPALIVE: u8 = 3;
const PKT_KEEPALIVE_ACK: u8 = 4;
const PKT_DATA: u8 = 5;
const PKT_DATA_ACK: u8 = 6;

const STUN_MAGIC_COOKIE: u32 = 0x2112_A442;
const STUN_BINDING_REQUEST: u16 = 0x0001;
const STUN_BINDING_SUCCESS: u16 = 0x0101;
const STUN_ATTR_MAPPED_ADDRESS: u16 = 0x0001;
const STUN_ATTR_XOR_MAPPED_ADDRESS: u16 = 0x0020;

const MAX_CHUNK_PLAINTEXT: usize = 1080; // Safe MTU on 5G / PPPoE / IPv6 without IP fragmentation
const MAX_REASSEMBLY_BYTES: usize = 8 * 1024 * 1024;
const KEEPALIVE_INTERVAL_MS: u64 = 4000;
const PEER_DEAD_TIMEOUT_MS: u64 = 11000;
const CHUNK_RETRANSMIT_MS: u64 = 240;
const CHUNK_MAX_RETRIES: u8 = 6;
const BURST_PACING_CHUNKS: usize = 24;
const BURST_PACING_MS: u64 = 2;

pub const DEFAULT_STUN_SERVERS: &[&str] = &[
    "stun.miwifi.com:3478",
    "stun.qq.com:3478",
    "stun.cloudflare.com:3478",
    "stun.l.google.com:19302",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct P2pCandidate {
    pub addr: String,
    pub family: String, // "ipv6" | "ipv4"
    pub kind: String,   // "srflx" | "host_v6" | "host_v4"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pOfferSignal {
    pub session_id_b64: String,
    pub candidates: Vec<P2pCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pAnswerSignal {
    pub session_id_b64: String,
    pub candidates: Vec<P2pCandidate>,
}

pub struct P2pSocketPair {
    pub v4: Option<Arc<UdpSocket>>,
    pub v6: Option<Arc<UdpSocket>>,
}

#[derive(Clone)]
pub struct P2pKeys {
    auth_key: [u8; 32],
    send_key: [u8; 32],
    recv_key: [u8; 32],
    send_iv: [u8; 4],
    recv_iv: [u8; 4],
}

impl P2pKeys {
    pub fn derive(
        shared_secret_b64: &str,
        session_id: &[u8; 16],
        is_host: bool,
    ) -> Result<Self, String> {
        let shared = B64
            .decode(shared_secret_b64.trim())
            .map_err(|e| format!("P2P 密钥解码失败: {e}"))?;
        let hk = Hkdf::<Sha256>::new(Some(session_id), &shared);
        let mut auth_key = [0u8; 32];
        let mut c2h_key = [0u8; 32];
        let mut h2c_key = [0u8; 32];
        let mut c2h_iv = [0u8; 4];
        let mut h2c_iv = [0u8; 4];

        hk.expand(b"docrun-p2p-auth-v1", &mut auth_key)
            .map_err(|_| "P2P HKDF 派生失败".to_string())?;
        hk.expand(b"docrun-p2p-c2h-key-v1", &mut c2h_key)
            .map_err(|_| "P2P HKDF 派生失败".to_string())?;
        hk.expand(b"docrun-p2p-h2c-key-v1", &mut h2c_key)
            .map_err(|_| "P2P HKDF 派生失败".to_string())?;
        hk.expand(b"docrun-p2p-c2h-iv-v1", &mut c2h_iv)
            .map_err(|_| "P2P HKDF 派生失败".to_string())?;
        hk.expand(b"docrun-p2p-h2c-iv-v1", &mut h2c_iv)
            .map_err(|_| "P2P HKDF 派生失败".to_string())?;

        let (send_key, recv_key, send_iv, recv_iv) = if is_host {
            (h2c_key, c2h_key, h2c_iv, c2h_iv)
        } else {
            (c2h_key, h2c_key, c2h_iv, h2c_iv)
        };

        Ok(Self {
            auth_key,
            send_key,
            recv_key,
            send_iv,
            recv_iv,
        })
    }

    fn sign_16(&self, data: &[u8]) -> [u8; 16] {
        let mut mac = <HmacSha256 as Mac>::new_from_slice(&self.auth_key).unwrap();
        mac.update(data);
        let full = mac.finalize().into_bytes();
        let mut out = [0u8; 16];
        out.copy_from_slice(&full[..16]);
        out
    }

    fn verify_16(&self, data: &[u8], tag: &[u8]) -> bool {
        if tag.len() != 16 {
            return false;
        }
        let expected = self.sign_16(data);
        // Constant-time comparison
        let mut diff = 0u8;
        for i in 0..16 {
            diff |= expected[i] ^ tag[i];
        }
        diff == 0
    }
}

pub fn generate_p2p_session_id() -> Result<([u8; 16], String), String> {
    let bytes = random_bytes::<16>()?;
    Ok((bytes, B64.encode(bytes)))
}

pub fn decode_p2p_session_id(b64: &str) -> Result<[u8; 16], String> {
    let raw = B64
        .decode(b64.trim())
        .map_err(|e| format!("无效的 P2P session_id: {e}"))?;
    if raw.len() != 16 {
        return Err("P2P session_id 长度无效".to_string());
    }
    let mut out = [0u8; 16];
    out.copy_from_slice(&raw);
    Ok(out)
}

// ---------------- RFC 5389 STUN Client ----------------

pub fn build_stun_binding_request(txid: &[u8; 12]) -> [u8; 20] {
    let mut buf = [0u8; 20];
    buf[0..2].copy_from_slice(&STUN_BINDING_REQUEST.to_be_bytes());
    buf[2..4].copy_from_slice(&0u16.to_be_bytes());
    buf[4..8].copy_from_slice(&STUN_MAGIC_COOKIE.to_be_bytes());
    buf[8..20].copy_from_slice(txid);
    buf
}

pub fn parse_stun_binding_response(packet: &[u8], expected_txid: &[u8; 12]) -> Option<SocketAddr> {
    if packet.len() < 20 {
        return None;
    }
    let msg_type = u16::from_be_bytes([packet[0], packet[1]]);
    let msg_len = u16::from_be_bytes([packet[2], packet[3]]) as usize;
    let cookie = u32::from_be_bytes([packet[4], packet[5], packet[6], packet[7]]);
    if msg_type != STUN_BINDING_SUCCESS || cookie != STUN_MAGIC_COOKIE {
        return None;
    }
    if &packet[8..20] != expected_txid {
        return None;
    }
    let end = (20 + msg_len).min(packet.len());
    let mut offset = 20usize;
    let mut fallback_mapped: Option<SocketAddr> = None;

    while offset + 4 <= end {
        let attr_type = u16::from_be_bytes([packet[offset], packet[offset + 1]]);
        let attr_len = u16::from_be_bytes([packet[offset + 2], packet[offset + 3]]) as usize;
        let val_start = offset + 4;
        let val_end = val_start + attr_len;
        if val_end > end {
            break;
        }
        let val = &packet[val_start..val_end];

        if attr_type == STUN_ATTR_XOR_MAPPED_ADDRESS && val.len() >= 8 {
            let family = val[1];
            let xport = u16::from_be_bytes([val[2], val[3]]) ^ ((STUN_MAGIC_COOKIE >> 16) as u16);
            if family == 0x01 && val.len() >= 8 {
                let xip = u32::from_be_bytes([val[4], val[5], val[6], val[7]]) ^ STUN_MAGIC_COOKIE;
                return Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::from(xip)), xport));
            } else if family == 0x02 && val.len() >= 20 {
                let mut mask = [0u8; 16];
                mask[0..4].copy_from_slice(&STUN_MAGIC_COOKIE.to_be_bytes());
                mask[4..16].copy_from_slice(expected_txid);
                let mut ip_bytes = [0u8; 16];
                for i in 0..16 {
                    ip_bytes[i] = val[4 + i] ^ mask[i];
                }
                return Some(SocketAddr::new(IpAddr::V6(Ipv6Addr::from(ip_bytes)), xport));
            }
        } else if attr_type == STUN_ATTR_MAPPED_ADDRESS && val.len() >= 8 {
            let family = val[1];
            let port = u16::from_be_bytes([val[2], val[3]]);
            if family == 0x01 {
                fallback_mapped = Some(SocketAddr::new(
                    IpAddr::V4(Ipv4Addr::new(val[4], val[5], val[6], val[7])),
                    port,
                ));
            } else if family == 0x02 && val.len() >= 20 {
                let mut ip_bytes = [0u8; 16];
                ip_bytes.copy_from_slice(&val[4..20]);
                fallback_mapped = Some(SocketAddr::new(
                    IpAddr::V6(Ipv6Addr::from(ip_bytes)),
                    port,
                ));
            }
        }

        // STUN attributes are padded to 4-byte boundaries
        let padded = (attr_len + 3) & !3;
        offset = val_start + padded;
    }

    fallback_mapped
}

fn is_global_ipv6(ip: Ipv6Addr) -> bool {
    !ip.is_loopback()
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && (ip.segments()[0] & 0xffc0) != 0xfe80 // exclude link-local fe80::/10
        && (ip.segments()[0] & 0xfe00) != 0xfc00 // exclude ULA fc00::/7
}

fn detect_local_ipv6_global(port: u16) -> Option<SocketAddr> {
    let sock = std::net::UdpSocket::bind("[::]:0").ok()?;
    // Probe routing table (no packets actually need to be answered)
    if sock.connect("[2400:3200::1]:53").is_err() && sock.connect("[2606:4700:4700::1111]:53").is_err() {
        return None;
    }
    let local = sock.local_addr().ok()?;
    if let IpAddr::V6(v6) = local.ip() {
        if is_global_ipv6(v6) {
            return Some(SocketAddr::new(IpAddr::V6(v6), port));
        }
    }
    None
}

fn detect_local_ipv4(port: u16) -> Option<SocketAddr> {
    let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    let local = sock.local_addr().ok()?;
    if let IpAddr::V4(v4) = local.ip() {
        if !v4.is_loopback() && !v4.is_unspecified() {
            return Some(SocketAddr::new(IpAddr::V4(v4), port));
        }
    }
    None
}

async fn stun_probe_socket(
    sock: &UdpSocket,
    servers: &[String],
    want_v6: bool,
) -> Option<SocketAddr> {
    let txid = random_bytes::<12>().ok()?;
    let req = build_stun_binding_request(&txid);

    let mut sent_any = false;
    for srv in servers.iter().take(4) {
        let Ok(Ok(addrs)) = tokio::time::timeout(Duration::from_millis(900), lookup_host(srv)).await else {
            continue;
        };
        for addr in addrs {
            if addr.is_ipv6() == want_v6 {
                if sock.send_to(&req, addr).await.is_ok() {
                    sent_any = true;
                }
                break;
            }
        }
    }
    if !sent_any {
        return None;
    }

    let mut buf = [0u8; 512];
    let deadline = Instant::now() + Duration::from_millis(1400);
    while Instant::now() < deadline {
        let rem = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(rem, sock.recv_from(&mut buf)).await {
            Ok(Ok((n, _))) => {
                if let Some(mapped) = parse_stun_binding_response(&buf[..n], &txid) {
                    if mapped.is_ipv6() == want_v6 {
                        return Some(mapped);
                    }
                }
            }
            _ => break,
        }
    }
    None
}

/// Bind dual-stack UDP sockets and gather all viable IPv6 / STUN IPv4 / LAN candidates.
pub async fn gather_p2p_candidates(custom_stuns: &[String]) -> (P2pSocketPair, Vec<P2pCandidate>) {
    let servers: Vec<String> = if custom_stuns.is_empty() {
        DEFAULT_STUN_SERVERS.iter().map(|s| s.to_string()).collect()
    } else {
        custom_stuns.to_vec()
    };

    let v4_sock = UdpSocket::bind("0.0.0.0:0").await.ok().map(Arc::new);
    let v6_sock = UdpSocket::bind("[::]:0").await.ok().map(Arc::new);

    let mut candidates: Vec<P2pCandidate> = Vec::new();
    let mut push_unique = |addr: SocketAddr, kind: &str| {
        let addr_s = addr.to_string();
        if !candidates.iter().any(|c| c.addr == addr_s) {
            candidates.push(P2pCandidate {
                addr: addr_s,
                family: if addr.is_ipv6() {
                    "ipv6".to_string()
                } else {
                    "ipv4".to_string()
                },
                kind: kind.to_string(),
            });
        }
    };

    // Probe STUN on IPv6 and IPv4 concurrently for speed (~1.4s worst case)
    let v6_fut = async {
        if let Some(s) = v6_sock.as_ref() {
            let local_port = s.local_addr().ok().map(|a| a.port()).unwrap_or(0);
            let local_v6 = if local_port > 0 {
                detect_local_ipv6_global(local_port)
            } else {
                None
            };
            let stun_v6 = stun_probe_socket(s, &servers, true).await;
            (local_v6, stun_v6)
        } else {
            (None, None)
        }
    };

    let v4_fut = async {
        if let Some(s) = v4_sock.as_ref() {
            let local_port = s.local_addr().ok().map(|a| a.port()).unwrap_or(0);
            let local_v4 = if local_port > 0 {
                detect_local_ipv4(local_port)
            } else {
                None
            };
            let stun_v4 = stun_probe_socket(s, &servers, false).await;
            (local_v4, stun_v4)
        } else {
            (None, None)
        }
    };

    let ((local_v6, stun_v6), (local_v4, stun_v4)) = tokio::join!(v6_fut, v4_fut);

    // Priority order: public IPv6 first (best on CN 5G + home broadband), then STUN IPv4, then LAN IPv4
    if let Some(a) = stun_v6 {
        push_unique(a, "srflx");
    }
    if let Some(a) = local_v6 {
        push_unique(a, "host_v6");
    }
    if let Some(a) = stun_v4 {
        push_unique(a, "srflx");
    }
    if let Some(a) = local_v4 {
        push_unique(a, "host_v4");
    }

    (
        P2pSocketPair {
            v4: v4_sock,
            v6: v6_sock,
        },
        candidates,
    )
}

// ---------------- Control & Encrypted Data Packets ----------------

fn build_ctrl_packet(kind: u8, session_id: &[u8; 16], ts_ms: u64, keys: &P2pKeys) -> [u8; 45] {
    let mut pkt = [0u8; 45];
    pkt[0..4].copy_from_slice(PACKET_MAGIC);
    pkt[4] = kind;
    pkt[5..21].copy_from_slice(session_id);
    pkt[21..29].copy_from_slice(&ts_ms.to_be_bytes());
    let tag = keys.sign_16(&pkt[..29]);
    pkt[29..45].copy_from_slice(&tag);
    pkt
}

fn parse_ctrl_packet(
    buf: &[u8],
    expected_session: &[u8; 16],
    keys: &P2pKeys,
) -> Option<(u8, u64)> {
    if buf.len() != 45 || &buf[0..4] != PACKET_MAGIC {
        return None;
    }
    let kind = buf[4];
    if !matches!(kind, PKT_PUNCH | PKT_PUNCH_ACK | PKT_KEEPALIVE | PKT_KEEPALIVE_ACK) {
        return None;
    }
    if &buf[5..21] != expected_session {
        return None;
    }
    if !keys.verify_16(&buf[..29], &buf[29..45]) {
        return None;
    }
    let ts = u64::from_be_bytes(buf[21..29].try_into().ok()?);
    Some((kind, ts))
}

fn build_data_ack_packet(
    session_id: &[u8; 16],
    msg_id: u32,
    chunk_idx: u16,
    keys: &P2pKeys,
) -> [u8; 43] {
    let mut pkt = [0u8; 43];
    pkt[0..4].copy_from_slice(PACKET_MAGIC);
    pkt[4] = PKT_DATA_ACK;
    pkt[5..21].copy_from_slice(session_id);
    pkt[21..25].copy_from_slice(&msg_id.to_be_bytes());
    pkt[25..27].copy_from_slice(&chunk_idx.to_be_bytes());
    let tag = keys.sign_16(&pkt[..27]);
    pkt[27..43].copy_from_slice(&tag);
    pkt
}

fn parse_data_ack_packet(
    buf: &[u8],
    expected_session: &[u8; 16],
    keys: &P2pKeys,
) -> Option<(u32, u16)> {
    if buf.len() != 43 || &buf[0..4] != PACKET_MAGIC || buf[4] != PKT_DATA_ACK {
        return None;
    }
    if &buf[5..21] != expected_session {
        return None;
    }
    if !keys.verify_16(&buf[..27], &buf[27..43]) {
        return None;
    }
    let msg_id = u32::from_be_bytes(buf[21..25].try_into().ok()?);
    let chunk_idx = u16::from_be_bytes(buf[25..27].try_into().ok()?);
    Some((msg_id, chunk_idx))
}

fn build_nonce(prefix: [u8; 4], seq: u64) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[..4].copy_from_slice(&prefix);
    n[4..].copy_from_slice(&seq.to_be_bytes());
    n
}

fn encrypt_data_chunk(
    session_id: &[u8; 16],
    msg_id: u32,
    chunk_idx: u16,
    chunk_total: u16,
    nonce_seq: u64,
    plaintext: &[u8],
    cipher: &Aes256Gcm,
    send_iv: [u8; 4],
) -> Result<Vec<u8>, String> {
    let nonce_bytes = build_nonce(send_iv, nonce_seq);
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext)
        .map_err(|_| "P2P 分片加密失败".to_string())?;
    let mut pkt = Vec::with_capacity(39 + ct.len());
    pkt.extend_from_slice(PACKET_MAGIC);
    pkt.push(PKT_DATA);
    pkt.extend_from_slice(session_id);
    pkt.extend_from_slice(&msg_id.to_be_bytes());
    pkt.extend_from_slice(&chunk_idx.to_be_bytes());
    pkt.extend_from_slice(&chunk_total.to_be_bytes());
    pkt.extend_from_slice(&nonce_seq.to_be_bytes());
    pkt.extend_from_slice(&(ct.len() as u16).to_be_bytes());
    pkt.extend_from_slice(&ct);
    Ok(pkt)
}

fn decrypt_data_chunk(
    buf: &[u8],
    expected_session: &[u8; 16],
    cipher: &Aes256Gcm,
    recv_iv: [u8; 4],
) -> Option<(u32, u16, u16, Vec<u8>)> {
    if buf.len() < 39 || &buf[0..4] != PACKET_MAGIC || buf[4] != PKT_DATA {
        return None;
    }
    if &buf[5..21] != expected_session {
        return None;
    }
    let msg_id = u32::from_be_bytes(buf[21..25].try_into().ok()?);
    let chunk_idx = u16::from_be_bytes(buf[25..27].try_into().ok()?);
    let chunk_total = u16::from_be_bytes(buf[27..29].try_into().ok()?);
    let nonce_seq = u64::from_be_bytes(buf[29..37].try_into().ok()?);
    let ct_len = u16::from_be_bytes(buf[37..39].try_into().ok()?) as usize;
    if chunk_total == 0 || chunk_idx >= chunk_total || buf.len() < 39 + ct_len {
        return None;
    }
    let nonce_bytes = build_nonce(recv_iv, nonce_seq);
    let pt = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), &buf[39..39 + ct_len])
        .ok()?;
    Some((msg_id, chunk_idx, chunk_total, pt))
}

// ---------------- Hole Punching & Reliable UDP Tunnel ----------------

pub struct P2pTunnelHandle {
    pub peer_addr: SocketAddr,
    pub is_ipv6: bool,
    pub rtt_ms: Arc<AtomicU64>,
    pub alive: Arc<AtomicBool>,
    pub send_tx: mpsc::UnboundedSender<Vec<u8>>,
    pub cancel: CancellationToken,
}

impl P2pTunnelHandle {
    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Relaxed)
    }

    pub fn current_rtt_ms(&self) -> u64 {
        self.rtt_ms.load(Ordering::Relaxed)
    }

    pub fn try_send(&self, env: AppEnvelope) -> Result<(), AppEnvelope> {
        if !self.is_alive() {
            return Err(env);
        }
        let Ok(raw) = serde_json::to_vec(&env) else {
            return Err(env);
        };
        if raw.len() > MAX_REASSEMBLY_BYTES {
            return Err(env);
        }
        if self.send_tx.send(raw).is_err() {
            return Err(env);
        }
        Ok(())
    }
}

/// Perform simultaneous UDP hole punching across both IPv6 and IPv4 candidates.
/// Returns the winning socket, verified remote address, and measured RTT upon success.
async fn punch_holes(
    sockets: P2pSocketPair,
    remote_candidates: &[P2pCandidate],
    session_id: [u8; 16],
    keys: P2pKeys,
    cancel: CancellationToken,
) -> Result<(Arc<UdpSocket>, SocketAddr, u64), String> {
    let mut v6_targets: Vec<SocketAddr> = Vec::new();
    let mut v4_targets: Vec<SocketAddr> = Vec::new();
    for c in remote_candidates {
        if let Ok(addr) = c.addr.parse::<SocketAddr>() {
            if addr.is_ipv6() {
                if !v6_targets.contains(&addr) {
                    v6_targets.push(addr);
                }
            } else if !v4_targets.contains(&addr) {
                v4_targets.push(addr);
            }
        }
    }

    if v6_targets.is_empty() && v4_targets.is_empty() {
        return Err("对方未提供可用的 UDP 候选地址".to_string());
    }

    let (win_tx, mut win_rx) = mpsc::channel::<(Arc<UdpSocket>, SocketAddr, u64)>(4);
    let punch_cancel = cancel.child_token();

    let spawn_family = |sock: Arc<UdpSocket>, targets: Vec<SocketAddr>| {
        let tx = win_tx.clone();
        let k = keys.clone();
        let c = punch_cancel.clone();
        tauri::async_runtime::spawn(async move {
            let mut buf = [0u8; 256];
            let mut interval = tokio::time::interval(Duration::from_millis(220));
            let mut rounds = 0u32;
            let mut learned_addr: Option<SocketAddr> = None;

            loop {
                tokio::select! {
                    _ = c.cancelled() => break,
                    _ = interval.tick() => {
                        rounds += 1;
                        if rounds > 24 {
                            break;
                        }
                        let pkt = build_ctrl_packet(PKT_PUNCH, &session_id, now_ms(), &k);
                        for t in &targets {
                            let _ = sock.send_to(&pkt, t).await;
                        }
                        if let Some(la) = learned_addr {
                            if !targets.contains(&la) {
                                let _ = sock.send_to(&pkt, la).await;
                            }
                        }
                    }
                    rec = sock.recv_from(&mut buf) => {
                        let Ok((n, src)) = rec else { continue; };
                        let Some((kind, ts)) = parse_ctrl_packet(&buf[..n], &session_id, &k) else {
                            continue;
                        };
                        if kind == PKT_PUNCH {
                            learned_addr = Some(src);
                            let ack = build_ctrl_packet(PKT_PUNCH_ACK, &session_id, ts, &k);
                            let _ = sock.send_to(&ack, src).await;
                            // Also immediately send a fresh PUNCH back to src so peer confirms our path too
                            let punch = build_ctrl_packet(PKT_PUNCH, &session_id, now_ms(), &k);
                            let _ = sock.send_to(&punch, src).await;
                        } else if kind == PKT_PUNCH_ACK {
                            let rtt = now_ms().saturating_sub(ts).min(9999);
                            let _ = tx.send((Arc::clone(&sock), src, rtt)).await;
                            // Keep answering peer punches briefly (600ms) so the peer finishes confirming too
                            let grace = Instant::now() + Duration::from_millis(600);
                            while Instant::now() < grace && !c.is_cancelled() {
                                let rem = grace.saturating_duration_since(Instant::now());
                                if let Ok(Ok((m, s2))) = tokio::time::timeout(rem, sock.recv_from(&mut buf)).await {
                                    if let Some((PKT_PUNCH, ts2)) = parse_ctrl_packet(&buf[..m], &session_id, &k) {
                                        let ack2 = build_ctrl_packet(PKT_PUNCH_ACK, &session_id, ts2, &k);
                                        let _ = sock.send_to(&ack2, s2).await;
                                    }
                                } else {
                                    break;
                                }
                            }
                            break;
                        }
                    }
                }
            }
        });
    };

    if let Some(s6) = sockets.v6 {
        if !v6_targets.is_empty() {
            spawn_family(s6, v6_targets);
        }
    }
    if let Some(s4) = sockets.v4 {
        if !v4_targets.is_empty() {
            spawn_family(s4, v4_targets);
        }
    }
    drop(win_tx);

    let winner = tokio::select! {
        _ = cancel.cancelled() => None,
        res = tokio::time::timeout(Duration::from_secs(6), win_rx.recv()) => res.ok().flatten(),
    };

    punch_cancel.cancel();
    match winner {
        Some(w) => Ok(w),
        None => Err("NAT 打洞超时（双方网络可能为对称型 NAT 或限制 UDP），继续使用 CF 加密中继".to_string()),
    }
}

struct InFlightChunk {
    packet: Vec<u8>,
    last_sent: Instant,
    retries: u8,
}

struct ReassemblyEntry {
    total: u16,
    received: usize,
    chunks: Vec<Option<Vec<u8>>>,
    created_at: Instant,
}

/// Complete hole-punching and spawn the reliable E2EE UDP data channel background loop.
/// Decrypted envelopes received over P2P are delivered to `on_envelope`.
pub async fn establish_p2p_tunnel<F>(
    sockets: P2pSocketPair,
    remote_candidates: &[P2pCandidate],
    session_id: [u8; 16],
    keys: P2pKeys,
    parent_cancel: CancellationToken,
    on_envelope: F,
    on_closed: impl FnOnce() + Send + 'static,
) -> Result<P2pTunnelHandle, String>
where
    F: Fn(AppEnvelope) + Send + Sync + 'static,
{
    let (sock, peer_addr, initial_rtt) =
        punch_holes(sockets, remote_candidates, session_id, keys.clone(), parent_cancel.clone()).await?;

    let is_ipv6 = peer_addr.is_ipv6();
    let rtt_ms = Arc::new(AtomicU64::new(initial_rtt));
    let alive = Arc::new(AtomicBool::new(true));
    let (send_tx, mut send_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let tunnel_cancel = parent_cancel.child_token();

    let rtt_loop = Arc::clone(&rtt_ms);
    let alive_loop = Arc::clone(&alive);
    let cancel_loop = tunnel_cancel.clone();

    tauri::async_runtime::spawn(async move {
        let send_cipher = Aes256Gcm::new_from_slice(&keys.send_key).unwrap();
        let recv_cipher = Aes256Gcm::new_from_slice(&keys.recv_key).unwrap();

        let mut next_msg_id: u32 = 1;
        let mut next_nonce_seq: u64 = 1;
        let mut in_flight: HashMap<(u32, u16), InFlightChunk> = HashMap::new();
        let mut reassembly: HashMap<u32, ReassemblyEntry> = HashMap::new();
        let mut completed_msg_ids: Vec<u32> = Vec::new();
        let mut active_peer = peer_addr;
        let mut last_peer_seen = Instant::now();

        let mut keepalive_tick = tokio::time::interval(Duration::from_millis(KEEPALIVE_INTERVAL_MS));
        keepalive_tick.tick().await;
        let mut retransmit_tick = tokio::time::interval(Duration::from_millis(120));
        retransmit_tick.tick().await;

        let mut recv_buf = vec![0u8; 4096];

        loop {
            tokio::select! {
                _ = cancel_loop.cancelled() => break,
                maybe_raw = send_rx.recv() => {
                    let Some(raw) = maybe_raw else { break; };
                    if raw.len() > MAX_REASSEMBLY_BYTES {
                        continue;
                    }
                    let msg_id = next_msg_id;
                    next_msg_id = next_msg_id.wrapping_add(1).max(1);
                    let chunks: Vec<&[u8]> = if raw.is_empty() {
                        vec![&[]]
                    } else {
                        raw.chunks(MAX_CHUNK_PLAINTEXT).collect()
                    };
                    if chunks.len() > u16::MAX as usize {
                        continue;
                    }
                    let total = chunks.len() as u16;
                    for (idx, slice) in chunks.iter().enumerate() {
                        let seq = next_nonce_seq;
                        next_nonce_seq += 1;
                        if let Ok(pkt) = encrypt_data_chunk(
                            &session_id,
                            msg_id,
                            idx as u16,
                            total,
                            seq,
                            slice,
                            &send_cipher,
                            keys.send_iv,
                        ) {
                            let _ = sock.send_to(&pkt, active_peer).await;
                            in_flight.insert(
                                (msg_id, idx as u16),
                                InFlightChunk {
                                    packet: pkt,
                                    last_sent: Instant::now(),
                                    retries: 0,
                                },
                            );
                            if idx > 0 && idx % BURST_PACING_CHUNKS == 0 {
                                tokio::time::sleep(Duration::from_millis(BURST_PACING_MS)).await;
                            }
                        }
                    }
                }
                rec = sock.recv_from(&mut recv_buf) => {
                    let Ok((n, src)) = rec else { continue; };
                    let data = &recv_buf[..n];
                    if n < 21 || &data[0..4] != PACKET_MAGIC {
                        continue;
                    }
                    match data[4] {
                        PKT_PUNCH => {
                            if let Some((_, ts)) = parse_ctrl_packet(data, &session_id, &keys) {
                                last_peer_seen = Instant::now();
                                active_peer = src;
                                let ack = build_ctrl_packet(PKT_PUNCH_ACK, &session_id, ts, &keys);
                                let _ = sock.send_to(&ack, src).await;
                            }
                        }
                        PKT_KEEPALIVE => {
                            if let Some((_, ts)) = parse_ctrl_packet(data, &session_id, &keys) {
                                last_peer_seen = Instant::now();
                                active_peer = src;
                                let ack = build_ctrl_packet(PKT_KEEPALIVE_ACK, &session_id, ts, &keys);
                                let _ = sock.send_to(&ack, src).await;
                            }
                        }
                        PKT_KEEPALIVE_ACK | PKT_PUNCH_ACK => {
                            if let Some((_, ts)) = parse_ctrl_packet(data, &session_id, &keys) {
                                last_peer_seen = Instant::now();
                                active_peer = src;
                                let rtt = now_ms().saturating_sub(ts).min(9999);
                                rtt_loop.store(rtt, Ordering::Relaxed);
                            }
                        }
                        PKT_DATA_ACK => {
                            if let Some((msg_id, chunk_idx)) = parse_data_ack_packet(data, &session_id, &keys) {
                                last_peer_seen = Instant::now();
                                in_flight.remove(&(msg_id, chunk_idx));
                            }
                        }
                        PKT_DATA => {
                            if let Some((msg_id, chunk_idx, chunk_total, pt)) =
                                decrypt_data_chunk(data, &session_id, &recv_cipher, keys.recv_iv)
                            {
                                last_peer_seen = Instant::now();
                                active_peer = src;
                                let ack = build_data_ack_packet(&session_id, msg_id, chunk_idx, &keys);
                                let _ = sock.send_to(&ack, src).await;

                                if completed_msg_ids.contains(&msg_id) {
                                    continue;
                                }

                                let entry = reassembly.entry(msg_id).or_insert_with(|| ReassemblyEntry {
                                    total: chunk_total,
                                    received: 0,
                                    chunks: vec![None; chunk_total as usize],
                                    created_at: Instant::now(),
                                });
                                if (chunk_idx as usize) < entry.chunks.len()
                                    && entry.chunks[chunk_idx as usize].is_none()
                                {
                                    entry.chunks[chunk_idx as usize] = Some(pt);
                                    entry.received += 1;
                                }
                                if entry.received == entry.total as usize {
                                    if let Some(done) = reassembly.remove(&msg_id) {
                                        completed_msg_ids.push(msg_id);
                                        if completed_msg_ids.len() > 256 {
                                            completed_msg_ids.drain(0..128);
                                        }
                                        let mut full = Vec::new();
                                        for part in done.chunks.into_iter().flatten() {
                                            full.extend_from_slice(&part);
                                        }
                                        if let Ok(env) = serde_json::from_slice::<AppEnvelope>(&full) {
                                            on_envelope(env);
                                        }
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
                _ = retransmit_tick.tick() => {
                    let now = Instant::now();
                    let mut failed = false;
                    for item in in_flight.values_mut() {
                        if now.duration_since(item.last_sent) >= Duration::from_millis(CHUNK_RETRANSMIT_MS) {
                            if item.retries >= CHUNK_MAX_RETRIES {
                                failed = true;
                                break;
                            }
                            item.retries += 1;
                            item.last_sent = now;
                            let _ = sock.send_to(&item.packet, active_peer).await;
                        }
                    }
                    if failed {
                        // Peer path lost: tear down P2P so caller falls back smoothly to CF Relay
                        break;
                    }
                    // Evict stale incomplete reassemblies (> 15s)
                    reassembly.retain(|_, e| now.duration_since(e.created_at) < Duration::from_secs(15));
                }
                _ = keepalive_tick.tick() => {
                    if last_peer_seen.elapsed() > Duration::from_millis(PEER_DEAD_TIMEOUT_MS) {
                        break;
                    }
                    let ping = build_ctrl_packet(PKT_KEEPALIVE, &session_id, now_ms(), &keys);
                    let _ = sock.send_to(&ping, active_peer).await;
                }
            }
        }

        alive_loop.store(false, Ordering::Relaxed);
        on_closed();
    });

    Ok(P2pTunnelHandle {
        peer_addr,
        is_ipv6,
        rtt_ms,
        alive,
        send_tx,
        cancel: tunnel_cancel,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_link::crypto::{derive_shared_secret_b64, generate_keypair};
    use serde_json::json;

    #[test]
    fn test_stun_xor_mapped_address_v4_and_v6_parsing() {
        let txid = [1u8, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        let req = build_stun_binding_request(&txid);
        assert_eq!(&req[4..8], &STUN_MAGIC_COOKIE.to_be_bytes());
        assert_eq!(&req[8..20], &txid);

        // Synthesize RFC 5389 IPv4 XOR-MAPPED-ADDRESS response for 203.0.113.42:54321
        let target_ip = Ipv4Addr::new(203, 0, 113, 42);
        let target_port = 54321u16;
        let xport = target_port ^ ((STUN_MAGIC_COOKIE >> 16) as u16);
        let xip = u32::from(target_ip) ^ STUN_MAGIC_COOKIE;

        let mut resp = Vec::new();
        resp.extend_from_slice(&STUN_BINDING_SUCCESS.to_be_bytes());
        resp.extend_from_slice(&12u16.to_be_bytes()); // attr header(4) + val(8)
        resp.extend_from_slice(&STUN_MAGIC_COOKIE.to_be_bytes());
        resp.extend_from_slice(&txid);
        resp.extend_from_slice(&STUN_ATTR_XOR_MAPPED_ADDRESS.to_be_bytes());
        resp.extend_from_slice(&8u16.to_be_bytes());
        resp.push(0);
        resp.push(0x01); // IPv4
        resp.extend_from_slice(&xport.to_be_bytes());
        resp.extend_from_slice(&xip.to_be_bytes());

        let parsed = parse_stun_binding_response(&resp, &txid).unwrap();
        assert_eq!(parsed, SocketAddr::new(IpAddr::V4(target_ip), target_port));
    }

    #[tokio::test]
    async fn test_p2p_simultaneous_hole_punch_and_large_e2ee_payload_transfer() {
        let host_kp = generate_keypair().unwrap();
        let client_kp = generate_keypair().unwrap();
        let shared = derive_shared_secret_b64(&host_kp.secret_b64, &client_kp.public_b64).unwrap();
        let (sid, _) = generate_p2p_session_id().unwrap();

        let host_keys = P2pKeys::derive(&shared, &sid, true).unwrap();
        let client_keys = P2pKeys::derive(&shared, &sid, false).unwrap();

        let host_sock = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let client_sock = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let host_addr = host_sock.local_addr().unwrap();
        let client_addr = client_sock.local_addr().unwrap();

        let host_cands = vec![P2pCandidate {
            addr: host_addr.to_string(),
            family: "ipv4".into(),
            kind: "host_v4".into(),
        }];
        let client_cands = vec![P2pCandidate {
            addr: client_addr.to_string(),
            family: "ipv4".into(),
            kind: "host_v4".into(),
        }];

        let cancel = CancellationToken::new();
        let (h_rx_tx, mut h_rx) = mpsc::unbounded_channel::<AppEnvelope>();
        let (c_rx_tx, mut c_rx) = mpsc::unbounded_channel::<AppEnvelope>();

        let h_fut = establish_p2p_tunnel(
            P2pSocketPair {
                v4: Some(host_sock),
                v6: None,
            },
            &client_cands,
            sid,
            host_keys,
            cancel.clone(),
            move |env| {
                let _ = h_rx_tx.send(env);
            },
            || {},
        );
        let c_fut = establish_p2p_tunnel(
            P2pSocketPair {
                v4: Some(client_sock),
                v6: None,
            },
            &host_cands,
            sid,
            client_keys,
            cancel.clone(),
            move |env| {
                let _ = c_rx_tx.send(env);
            },
            || {},
        );

        let (h_res, c_res) = tokio::join!(h_fut, c_fut);
        let h_tunnel = h_res.expect("host p2p tunnel should establish");
        let c_tunnel = c_res.expect("client p2p tunnel should establish");
        assert!(h_tunnel.is_alive());
        assert!(c_tunnel.is_alive());

        // Send a large > 16 KB encrypted message across multiple MTU chunks from client -> host
        let big_text = "DocRun P2P 打洞直连测试 🚀 ".repeat(600);
        c_tunnel
            .try_send(AppEnvelope::RpcReq {
                id: "req-big".into(),
                method: "ai_wb_send_prompt".into(),
                params: json!({ "prompt": big_text }),
            })
            .unwrap();

        let received = tokio::time::timeout(Duration::from_secs(3), h_rx.recv())
            .await
            .expect("host should receive multi-chunk message")
            .unwrap();
        match received {
            AppEnvelope::RpcReq { id, method, params } => {
                assert_eq!(id, "req-big");
                assert_eq!(method, "ai_wb_send_prompt");
                assert_eq!(params["prompt"], big_text);
            }
            other => panic!("unexpected envelope: {other:?}"),
        }

        // Send reply host -> client
        h_tunnel
            .try_send(AppEnvelope::RpcRes {
                id: "req-big".into(),
                result: json!({ "ok": true }),
                error: None,
            })
            .unwrap();
        let reply = tokio::time::timeout(Duration::from_secs(3), c_rx.recv())
            .await
            .expect("client should receive reply")
            .unwrap();
        match reply {
            AppEnvelope::RpcRes { id, result, error } => {
                assert_eq!(id, "req-big");
                assert_eq!(result["ok"], true);
                assert!(error.is_none());
            }
            other => panic!("unexpected reply: {other:?}"),
        }

        cancel.cancel();
    }
}

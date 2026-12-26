//! End-to-End Encryption (E2EE) primitives for DocRun Remote Link.
//!
//! Uses X25519 key agreement + HKDF-SHA256 per-session directional keys +
//! AES-256-GCM authenticated encryption with strictly monotonic 64-bit sequence
//! numbers to prevent replay or tampering across untrusted relay servers.

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

type HmacSha256 = Hmac<Sha256>;

const PAIR_ALPHABET: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceKeyPair {
    pub secret_b64: String,
    pub public_b64: String,
}

pub fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut buf = [0u8; N];
    getrandom::getrandom(&mut buf).map_err(|e| format!("安全随机数生成失败: {e}"))?;
    Ok(buf)
}

pub fn random_b64(len: usize) -> Result<String, String> {
    let mut buf = vec![0u8; len];
    getrandom::getrandom(&mut buf).map_err(|e| format!("安全随机数生成失败: {e}"))?;
    Ok(B64.encode(buf))
}

/// Generate a human-friendly 6-character pairing code (excludes ambiguous 0/O/1/I/L).
pub fn generate_pair_code_6() -> Result<String, String> {
    let bytes = random_bytes::<6>()?;
    let mut out = String::with_capacity(6);
    for b in bytes {
        let idx = (b as usize) % PAIR_ALPHABET.len();
        out.push(PAIR_ALPHABET[idx] as char);
    }
    Ok(out)
}

pub fn generate_keypair() -> Result<DeviceKeyPair, String> {
    let sk_bytes = random_bytes::<32>()?;
    let sk = StaticSecret::from(sk_bytes);
    let pk = PublicKey::from(&sk);
    Ok(DeviceKeyPair {
        secret_b64: B64.encode(sk.to_bytes()),
        public_b64: B64.encode(pk.to_bytes()),
    })
}

fn decode_key_32(b64: &str) -> Result<[u8; 32], String> {
    let bytes = B64
        .decode(b64.trim())
        .map_err(|e| format!("密钥 Base64 解码失败: {e}"))?;
    if bytes.len() != 32 {
        return Err(format!("密钥长度无效: 期望 32 字节，实际 {}", bytes.len()));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&bytes);
    Ok(out)
}

/// Compute 32-byte X25519 shared secret encoded as Base64.
pub fn derive_shared_secret_b64(my_secret_b64: &str, peer_public_b64: &str) -> Result<String, String> {
    let sk_arr = decode_key_32(my_secret_b64)?;
    let pk_arr = decode_key_32(peer_public_b64)?;
    let sk = StaticSecret::from(sk_arr);
    let pk = PublicKey::from(pk_arr);
    let shared = sk.diffie_hellman(&pk);
    // Reject all-zero low-order points
    if shared.as_bytes().iter().all(|&b| b == 0) {
        return Err("无效的 X25519 共享密钥".to_string());
    }
    Ok(B64.encode(shared.as_bytes()))
}

/// Compute a 6-digit Short Authentication String (SAS) shown on both desktop and phone
/// during first-time pairing approval to defeat active MITM attacks.
pub fn compute_sas_code(
    shared_secret_b64: &str,
    host_pub_b64: &str,
    client_pub_b64: &str,
) -> Result<String, String> {
    let shared = decode_key_32(shared_secret_b64)?;
    let host_pk = decode_key_32(host_pub_b64)?;
    let client_pk = decode_key_32(client_pub_b64)?;
    let mut hasher = Sha256::new();
    hasher.update(b"docrun-remote-sas-v1");
    hasher.update(shared);
    hasher.update(host_pk);
    hasher.update(client_pk);
    let digest = hasher.finalize();
    let num = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) % 1_000_000;
    Ok(format!("{num:06}"))
}

/// Compute HMAC-SHA256 authentication tag for session handshake.
pub fn compute_auth_mac(
    shared_secret_b64: &str,
    role: &str,
    device_id: &str,
    nonce_b64: &str,
    peer_nonce_b64: Option<&str>,
) -> Result<String, String> {
    let shared = decode_key_32(shared_secret_b64)?;
    let mut mac = <HmacSha256 as Mac>::new_from_slice(&shared)
        .map_err(|e| format!("初始化 HMAC 失败: {e}"))?;
    mac.update(b"docrun-remote-auth-v1|");
    mac.update(role.as_bytes());
    mac.update(b"|");
    mac.update(device_id.as_bytes());
    mac.update(b"|");
    mac.update(nonce_b64.as_bytes());
    if let Some(pn) = peer_nonce_b64 {
        mac.update(b"|");
        mac.update(pn.as_bytes());
    }
    Ok(B64.encode(mac.finalize().into_bytes()))
}

pub fn verify_auth_mac(
    shared_secret_b64: &str,
    role: &str,
    device_id: &str,
    nonce_b64: &str,
    peer_nonce_b64: Option<&str>,
    expected_mac_b64: &str,
) -> Result<bool, String> {
    let shared = decode_key_32(shared_secret_b64)?;
    let tag = B64
        .decode(expected_mac_b64.trim())
        .map_err(|_| "认证 MAC Base64 格式错误".to_string())?;
    let mut mac = <HmacSha256 as Mac>::new_from_slice(&shared)
        .map_err(|e| format!("初始化 HMAC 失败: {e}"))?;
    mac.update(b"docrun-remote-auth-v1|");
    mac.update(role.as_bytes());
    mac.update(b"|");
    mac.update(device_id.as_bytes());
    mac.update(b"|");
    mac.update(nonce_b64.as_bytes());
    if let Some(pn) = peer_nonce_b64 {
        mac.update(b"|");
        mac.update(pn.as_bytes());
    }
    Ok(mac.verify_slice(&tag).is_ok())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedFrame {
    pub seq: u64,
    pub ct: String,
}

/// Stateful per-connection E2EE cipher with separate directional keys and monotonic replay guard.
pub struct SessionCipher {
    send_cipher: Aes256Gcm,
    recv_cipher: Aes256Gcm,
    send_prefix: [u8; 4],
    recv_prefix: [u8; 4],
    next_send_seq: u64,
    last_recv_seq: u64,
}

impl SessionCipher {
    pub fn new(
        shared_secret_b64: &str,
        client_nonce_b64: &str,
        host_nonce_b64: &str,
        is_host: bool,
    ) -> Result<Self, String> {
        let shared = decode_key_32(shared_secret_b64)?;
        let mut salt = Vec::with_capacity(client_nonce_b64.len() + host_nonce_b64.len() + 1);
        salt.extend_from_slice(client_nonce_b64.as_bytes());
        salt.push(b'|');
        salt.extend_from_slice(host_nonce_b64.as_bytes());

        let hk = Hkdf::<Sha256>::new(Some(&salt), &shared);
        let mut c2h_key = [0u8; 32];
        let mut h2c_key = [0u8; 32];
        let mut c2h_iv = [0u8; 4];
        let mut h2c_iv = [0u8; 4];
        hk.expand(b"docrun-c2h-key-v1", &mut c2h_key)
            .map_err(|_| "HKDF 派生失败".to_string())?;
        hk.expand(b"docrun-h2c-key-v1", &mut h2c_key)
            .map_err(|_| "HKDF 派生失败".to_string())?;
        hk.expand(b"docrun-c2h-iv-v1", &mut c2h_iv)
            .map_err(|_| "HKDF 派生失败".to_string())?;
        hk.expand(b"docrun-h2c-iv-v1", &mut h2c_iv)
            .map_err(|_| "HKDF 派生失败".to_string())?;

        let (sk, rk, sp, rp) = if is_host {
            (h2c_key, c2h_key, h2c_iv, c2h_iv)
        } else {
            (c2h_key, h2c_key, c2h_iv, h2c_iv)
        };

        Ok(Self {
            send_cipher: Aes256Gcm::new_from_slice(&sk).map_err(|e| e.to_string())?,
            recv_cipher: Aes256Gcm::new_from_slice(&rk).map_err(|e| e.to_string())?,
            send_prefix: sp,
            recv_prefix: rp,
            next_send_seq: 1,
            last_recv_seq: 0,
        })
    }

    fn build_nonce(prefix: [u8; 4], seq: u64) -> [u8; 12] {
        let mut nonce = [0u8; 12];
        nonce[..4].copy_from_slice(&prefix);
        nonce[4..].copy_from_slice(&seq.to_be_bytes());
        nonce
    }

    pub fn encrypt_json<T: Serialize>(&mut self, value: &T) -> Result<EncryptedFrame, String> {
        let seq = self.next_send_seq;
        self.next_send_seq = self
            .next_send_seq
            .checked_add(1)
            .ok_or_else(|| "会话序列号耗尽，请重新建立连接".to_string())?;
        let plaintext = serde_json::to_vec(value).map_err(|e| format!("序列化帧失败: {e}"))?;
        let nonce_bytes = Self::build_nonce(self.send_prefix, seq);
        let ct = self
            .send_cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_ref())
            .map_err(|_| "AES-256-GCM 加密失败".to_string())?;
        Ok(EncryptedFrame {
            seq,
            ct: B64.encode(ct),
        })
    }

    pub fn decrypt_json<T: for<'de> Deserialize<'de>>(
        &mut self,
        frame: &EncryptedFrame,
    ) -> Result<T, String> {
        if frame.seq == 0 || frame.seq <= self.last_recv_seq {
            return Err(format!(
                "检测到重放或乱序加密帧 (seq={}, last={})",
                frame.seq, self.last_recv_seq
            ));
        }
        let ct = B64
            .decode(frame.ct.trim())
            .map_err(|_| "密文 Base64 解码失败".to_string())?;
        let nonce_bytes = Self::build_nonce(self.recv_prefix, frame.seq);
        let plaintext = self
            .recv_cipher
            .decrypt(Nonce::from_slice(&nonce_bytes), ct.as_ref())
            .map_err(|_| "密文解密校验失败（密钥不匹配或数据被篡改）".to_string())?;
        self.last_recv_seq = frame.seq;
        serde_json::from_slice(&plaintext).map_err(|e| format!("反序列化明文帧失败: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_x25519_sas_and_session_cipher_replay_guard() {
        let host = generate_keypair().unwrap();
        let client = generate_keypair().unwrap();

        let s_host = derive_shared_secret_b64(&host.secret_b64, &client.public_b64).unwrap();
        let s_client = derive_shared_secret_b64(&client.secret_b64, &host.public_b64).unwrap();
        assert_eq!(s_host, s_client);

        let sas_h = compute_sas_code(&s_host, &host.public_b64, &client.public_b64).unwrap();
        let sas_c = compute_sas_code(&s_client, &host.public_b64, &client.public_b64).unwrap();
        assert_eq!(sas_h, sas_c);
        assert_eq!(sas_h.len(), 6);

        let c_nonce = random_b64(24).unwrap();
        let h_nonce = random_b64(24).unwrap();
        let mac = compute_auth_mac(&s_client, "client", "dev-1", &c_nonce, None).unwrap();
        assert!(verify_auth_mac(&s_host, "client", "dev-1", &c_nonce, None, &mac).unwrap());
        assert!(!verify_auth_mac(&s_host, "client", "dev-2", &c_nonce, None, &mac).unwrap());

        let mut c_cipher = SessionCipher::new(&s_client, &c_nonce, &h_nonce, false).unwrap();
        let mut h_cipher = SessionCipher::new(&s_host, &c_nonce, &h_nonce, true).unwrap();

        let msg = serde_json::json!({"hello": "docrun", "n": 42});
        let f1 = c_cipher.encrypt_json(&msg).unwrap();
        let dec: serde_json::Value = h_cipher.decrypt_json(&f1).unwrap();
        assert_eq!(dec, msg);

        // Replaying f1 must be rejected
        assert!(h_cipher.decrypt_json::<serde_json::Value>(&f1).is_err());

        // Host -> Client direction uses independent key
        let reply = serde_json::json!({"ok": true});
        let f2 = h_cipher.encrypt_json(&reply).unwrap();
        let dec2: serde_json::Value = c_cipher.decrypt_json(&f2).unwrap();
        assert_eq!(dec2, reply);

        // Wrong key must fail decryption
        let other = generate_keypair().unwrap();
        let wrong_secret = derive_shared_secret_b64(&other.secret_b64, &host.public_b64).unwrap();
        let mut bad_cipher = SessionCipher::new(&wrong_secret, &c_nonce, &h_nonce, false).unwrap();
        assert!(bad_cipher.decrypt_json::<serde_json::Value>(&f2).is_err());
    }
}

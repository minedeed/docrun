//! App-local encrypted credential vault (`docrun_secrets.v1.enc`).
//!
//! Keeps cloud sync passwords, S3 secret keys, Baidu OAuth tokens, E2EE passphrases,
//! and AI API keys out of frontend `localStorage` and out of the synced Vault directory.
//! Pure Rust (AES-256-GCM) so it works identically on Linux, macOS, Windows, and Android.

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const SECRETS_FILE_NAME: &str = "docrun_secrets.v1.enc";
const KEY_FILE_NAME: &str = ".docrun_keystore";
const SECRETS_MAGIC: &[u8; 8] = b"DRSEC01\0";

fn set_owner_only_permissions(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn load_or_create_key(data_dir: &Path) -> Result<[u8; 32], String> {
    fs::create_dir_all(data_dir).map_err(|e| format!("无法创建应用数据目录: {e}"))?;
    let key_path = data_dir.join(KEY_FILE_NAME);
    if key_path.is_file() {
        let bytes = fs::read(&key_path).map_err(|e| format!("读取本地密钥失败: {e}"))?;
        if bytes.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return Ok(key);
        }
    }
    let mut key = [0u8; 32];
    getrandom::getrandom(&mut key).map_err(|e| format!("生成安全随机密钥失败: {e}"))?;
    fs::write(&key_path, key).map_err(|e| format!("保存本地密钥失败: {e}"))?;
    set_owner_only_permissions(&key_path);
    Ok(key)
}

fn secrets_path(data_dir: &Path) -> PathBuf {
    data_dir.join(SECRETS_FILE_NAME)
}

pub fn load_all_secrets(data_dir: &Path) -> Result<HashMap<String, String>, String> {
    let path = secrets_path(data_dir);
    if !path.is_file() {
        return Ok(HashMap::new());
    }
    let raw = fs::read(&path).map_err(|e| format!("读取凭据库失败: {e}"))?;
    if raw.len() < SECRETS_MAGIC.len() + 12 + 16 || &raw[..8] != SECRETS_MAGIC {
        return Ok(HashMap::new());
    }
    let key = load_or_create_key(data_dir)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let nonce = Nonce::from_slice(&raw[8..20]);
    let plaintext = cipher
        .decrypt(nonce, &raw[20..])
        .map_err(|_| "凭据库解密失败（本地密钥不匹配或文件受损）".to_string())?;
    serde_json::from_slice(&plaintext).map_err(|e| format!("凭据库 JSON 解析失败: {e}"))
}

pub fn save_all_secrets(data_dir: &Path, map: &HashMap<String, String>) -> Result<(), String> {
    let key = load_or_create_key(data_dir)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let mut nonce_bytes = [0u8; 12];
    getrandom::getrandom(&mut nonce_bytes).map_err(|e| format!("生成随机 Nonce 失败: {e}"))?;
    let plaintext = serde_json::to_vec(map).map_err(|e| e.to_string())?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_ref())
        .map_err(|_| "凭据库加密失败".to_string())?;

    let mut out = Vec::with_capacity(8 + 12 + ciphertext.len());
    out.extend_from_slice(SECRETS_MAGIC);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);

    let path = secrets_path(data_dir);
    let tmp = data_dir.join(format!("{SECRETS_FILE_NAME}.tmp"));
    fs::write(&tmp, &out).map_err(|e| format!("写入凭据库失败: {e}"))?;
    set_owner_only_permissions(&tmp);
    fs::rename(&tmp, &path).map_err(|e| format!("更新凭据库失败: {e}"))?;
    set_owner_only_permissions(&path);
    Ok(())
}

pub fn get_secret(data_dir: &Path, key: &str) -> Result<Option<String>, String> {
    let map = load_all_secrets(data_dir)?;
    Ok(map.get(key).cloned())
}

pub fn set_secret(data_dir: &Path, key: &str, value: Option<String>) -> Result<(), String> {
    let mut map = load_all_secrets(data_dir)?;
    match value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
        Some(v) => {
            map.insert(key.to_string(), v);
        }
        None => {
            map.remove(key);
        }
    }
    save_all_secrets(data_dir, &map)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_secure_store_roundtrip_and_encrypted_on_disk() {
        let dir = std::env::temp_dir().join(format!(
            "docrun-secure-store-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(get_secret(&dir, "webdav_pass").unwrap(), None);

        set_secret(&dir, "webdav_pass", Some("super-secret-123".into())).unwrap();
        set_secret(&dir, "ai_key", Some("sk-test-xyz".into())).unwrap();

        let disk_raw = fs::read(dir.join(SECRETS_FILE_NAME)).unwrap();
        let disk_str = String::from_utf8_lossy(&disk_raw);
        assert!(!disk_str.contains("super-secret-123"));
        assert!(!disk_str.contains("sk-test-xyz"));

        assert_eq!(
            get_secret(&dir, "webdav_pass").unwrap().as_deref(),
            Some("super-secret-123")
        );
        assert_eq!(
            get_secret(&dir, "ai_key").unwrap().as_deref(),
            Some("sk-test-xyz")
        );

        set_secret(&dir, "webdav_pass", None).unwrap();
        assert_eq!(get_secret(&dir, "webdav_pass").unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }
}

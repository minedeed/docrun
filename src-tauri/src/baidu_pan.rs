use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use docrun_vault::{normalize_rel_path, rebuild_vault_index};
use serde::{Deserialize, Serialize};

use crate::sync_common::{
    archive_overwritten_markdown, decide_three_way_action, decide_timestamp_winner,
    evaluate_post_sync_orphans, format_compact_bytes, format_utc_backup_stamp,
    is_auto_merge_metadata_path, merge_docrun_metadata_json, safe_delete_local_synced_file,
    decrypt_from_sync, encrypt_for_sync, set_file_mtime_unix, should_download_book_rel_path,
    should_guard_remote_wipe, should_sync_rel_path, SyncConflictStrategy, ThreeWayAction,
    TimestampWinner,
};

/// Official Baidu Netdisk Open Platform User-Agent required by OAuth, file APIs & dlink downloads.
const BAIDU_PAN_UA: &str = "pan.baidu.com";
const BAIDU_LOCATE_APPID: &str = "250528";
/// Official DocRun stateless OAuth relay hosted on Cloudflare Workers (`https://docrun.ink/oauth/baidu/*`).
pub const DEFAULT_BAIDU_OAUTH_RELAY_URL: &str = "https://docrun.ink/oauth/baidu";
/// Official chunk size for Baidu Netdisk OpenAPI uploads (4 MiB).
const CHUNK_SIZE_BYTES: usize = 4 * 1024 * 1024;
/// Official `slice-md5` prefix size for rapid-upload (256 KiB).
const SLICE_MD5_BYTES: usize = 256 * 1024;

/// Optional compile-time official app credentials (never hardcoded in public source;
/// can be injected at build time via `DOCRUN_BAIDU_APP_KEY`, `DOCRUN_BAIDU_SECRET_KEY`, `DOCRUN_BAIDU_APP_NAME`).
const BUILTIN_APP_KEY: Option<&str> = option_env!("DOCRUN_BAIDU_APP_KEY");
const BUILTIN_SECRET_KEY: Option<&str> = option_env!("DOCRUN_BAIDU_SECRET_KEY");
const BUILTIN_APP_NAME: Option<&str> = option_env!("DOCRUN_BAIDU_APP_NAME");

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaiduPanBuiltinDefaults {
    pub has_builtin_app: bool,
    pub has_builtin_secret: bool,
    pub app_key: String,
    pub app_name: String,
    pub default_remote_root: String,
}

pub fn get_baidu_builtin_defaults() -> BaiduPanBuiltinDefaults {
    let app_key = BUILTIN_APP_KEY.unwrap_or("").trim().to_string();
    let has_builtin_secret = !BUILTIN_SECRET_KEY.unwrap_or("").trim().is_empty();
    let app_name = BUILTIN_APP_NAME.unwrap_or("").trim().to_string();
    let default_remote_root = if !app_name.is_empty() {
        format!("/apps/{app_name}/Vault")
    } else {
        "/apps/docrun/Vault".to_string()
    };
    BaiduPanBuiltinDefaults {
        has_builtin_app: !app_key.is_empty(),
        has_builtin_secret,
        app_key,
        app_name,
        default_remote_root,
    }
}

pub fn resolve_effective_app_key(input: &str) -> String {
    let trimmed = input.trim();
    if !trimmed.is_empty() {
        trimmed.to_string()
    } else {
        BUILTIN_APP_KEY.unwrap_or("").trim().to_string()
    }
}

pub fn resolve_effective_secret_key(input: &str) -> String {
    let trimmed = input.trim();
    if !trimmed.is_empty() {
        trimmed.to_string()
    } else {
        BUILTIN_SECRET_KEY.unwrap_or("").trim().to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaiduPanConfig {
    /// Stateless OAuth relay base URL (default `https://docrun.ink/oauth/baidu`) used for zero-config login & refresh.
    #[serde(default)]
    pub oauth_relay_url: String,
    #[serde(default)]
    pub app_key: String,
    #[serde(default)]
    pub secret_key: String,
    #[serde(default)]
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: String,
    #[serde(default)]
    pub expires_at_unix: u64,
    /// Remote directory inside Baidu Netdisk, e.g. `/apps/docrun/Vault`
    #[serde(default = "default_baidu_remote_root")]
    pub remote_root: String,
    /// Whether to also sync large e-book binaries (`source.epub` / `source.pdf` / etc.)
    #[serde(default)]
    pub sync_ebook_files: bool,
    /// Conflict resolution strategy (`newest_wins` by default; `keep_conflict` preserves conflict files)
    #[serde(default)]
    pub conflict_strategy: SyncConflictStrategy,
    /// When true, automatically removes purely unreferenced orphan images/assets locally & on cloud after sync completes
    #[serde(default)]
    pub auto_clean_orphans: bool,
    /// Optional passphrase for client-side AES-256-GCM end-to-end encryption (E2EE)
    #[serde(default)]
    pub e2ee_passphrase: Option<String>,
}

fn default_baidu_remote_root() -> String {
    get_baidu_builtin_defaults().default_remote_root
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaiduPanTokenResult {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: u64,
    pub expires_at_unix: u64,
    pub scope: String,
}

/// Result of official `GET /oauth/2.0/device/code` (`AuthApi::oauth_token_device_code`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaiduDeviceCodeResult {
    pub device_code: String,
    pub user_code: String,
    pub verification_url: String,
    pub qrcode_url: String,
    /// Official QR content: `https://openapi.baidu.com/device?display=mobile&code=<user_code>`
    pub qr_content: String,
    pub expires_in: u64,
    /// Polling interval in seconds (clamped to >= 5s per official specification).
    pub interval: u64,
}

/// Result of official `GET /oauth/2.0/token?grant_type=device_token` (`AuthApi::oauth_token_device_token`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaiduDeviceTokenPollResult {
    /// `"pending"` | `"authorized"` | `"expired"` | `"denied"` | `"error"`
    pub status: String,
    pub token: Option<BaiduPanTokenResult>,
    pub user: Option<BaiduPanUserInfo>,
    pub message: String,
}

/// Event emitted when OAuth login (relay or built-in window) completes automatically.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaiduOAuthSuccessEvent {
    pub mode: String, // `"relay"`, `"code"`, or `"implicit"`
    pub token: BaiduPanTokenResult,
    pub user: Option<BaiduPanUserInfo>,
    #[serde(default)]
    pub app_name: Option<String>,
    #[serde(default)]
    pub oauth_relay_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaiduPanUserInfo {
    pub ok: bool,
    pub baidu_name: String,
    pub netdisk_name: String,
    pub vip_type: u32,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub free_bytes: u64,
    pub message: String,
    #[serde(default)]
    pub refreshed_token: Option<BaiduPanTokenResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaiduPanSyncReport {
    pub ok: bool,
    pub uploaded: usize,
    pub downloaded: usize,
    #[serde(default)]
    pub deleted_local: usize,
    #[serde(default)]
    pub deleted_remote: usize,
    #[serde(default)]
    pub orphan_detected: usize,
    #[serde(default)]
    pub orphan_cleaned: usize,
    pub conflicts: usize,
    pub skipped: usize,
    pub summary: String,
    pub details: Vec<String>,
    #[serde(default)]
    pub refreshed_token: Option<BaiduPanTokenResult>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BaiduOAuthCallbackParsed {
    AuthCode(String),
    ImplicitToken {
        access_token: String,
        expires_in: u64,
        scope: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct BaiduSyncStateFile {
    /// Normalized lowercase remote root this baseline belongs to (prevents cross-folder accidental deletions).
    #[serde(default)]
    remote_scope: String,
    #[serde(default)]
    entries: BTreeMap<String, BaiduSyncRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BaiduSyncRecord {
    local_mtime: u64,
    local_size: u64,
    local_md5: String,
    remote_md5: String,
    /// Canonical `server_mtime` from Baidu `listall` / `filemetas`.
    #[serde(default)]
    remote_mtime: u64,
    #[serde(default)]
    remote_fs_id: u64,
    /// Remote file size recorded at last sync (falls back to `local_size` if 0).
    #[serde(default)]
    remote_size: u64,
    /// True once `remote_mtime` & `remote_md5` were populated from Baidu `listall` / `filemetas`.
    #[serde(default)]
    remote_meta_verified: bool,
}

#[derive(Debug, Clone)]
struct RemoteEntry {
    fs_id: u64,
    size: u64,
    md5: String,
    local_mtime: u64,
    server_mtime: u64,
    full_path: String,
}

#[derive(Debug, Clone)]
struct BaiduFileMetaInfo {
    fs_id: u64,
    size: u64,
    md5: String,
    server_mtime: u64,
    dlink: String,
}

fn effective_remote_mtime(r: &RemoteEntry) -> u64 {
    if r.local_mtime > 0 {
        r.local_mtime
    } else {
        r.server_mtime
    }
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Pure-Rust RFC 1321 MD5 implementation (zero external crate dependencies)
/// required by Baidu Netdisk `block_list`, `content-md5`, `slice-md5` & incremental diffing.
pub fn md5_hex(input: &[u8]) -> String {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5,
        9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10,
        15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];

    let mut msg = input.to_vec();
    let orig_bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&orig_bit_len.to_le_bytes());

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            let j = i * 4;
            m[i] = u32::from_le_bytes([chunk[j], chunk[j + 1], chunk[j + 2], chunk[j + 3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut digest = [0u8; 16];
    digest[0..4].copy_from_slice(&a0.to_le_bytes());
    digest[4..8].copy_from_slice(&b0.to_le_bytes());
    digest[8..12].copy_from_slice(&c0.to_le_bytes());
    digest[12..16].copy_from_slice(&d0.to_le_bytes());

    let mut hex = String::with_capacity(32);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn encode_form_urlencoded(pairs: &[(&str, String)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn parse_kv_params(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in raw.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            let key = percent_decode(k.trim());
            let val = percent_decode(v.trim());
            if !key.is_empty() {
                map.insert(key, val);
            }
        }
    }
    map
}

fn normalize_baidu_remote_root(raw: &str) -> Result<String, String> {
    let segs: Vec<&str> = raw
        .trim()
        .split('/')
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .collect();
    if segs.is_empty() {
        return Err("远程同步目录不能为空，例如 /apps/<你的应用名称>/DocRunVault".to_string());
    }
    Ok(format!("/{}", segs.join("/")))
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(BAIDU_PAN_UA)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("初始化百度网盘网络客户端失败: {e}"))
}

fn describe_baidu_errno(errno: i64, errmsg: &str) -> String {
    let hint = match errno {
        -1 => "权益已过期或访问受限",
        -3 => "云端文件不存在",
        -6 => "身份验证失败（access_token 无效或已过期，请重新授权登录）",
        -7 => "文件或目录名非法或无权访问（开放平台个人应用仅允许访问 /apps/<你的应用名称>/ 目录）",
        -8 => "目标文件或目录已存在",
        -9 => "文件或目录不存在",
        -10 => "百度网盘云端剩余容量不足",
        2 => "接口参数错误（请检查目录路径是否以 /apps/<你的应用名称> 开头）",
        6 => "暂不允许接入用户数据（官方建议 10 分钟后重新授权重试）",
        111 => "百度网盘有其他异步任务正在执行，请稍后重试",
        20011 => "应用审核中，仅限前 10 个完成 OAuth 授权的测试用户访问",
        20012 => "接口调用触发限流，请稍后再试",
        20013 => "权限不足，当前应用尚未开通此接口权限",
        20015 => "该开放平台应用已失效",
        20016 => "access_token 已过期，请刷新或重新授权",
        20017 => "access_token 无效或已被撤销，请重新授权",
        20020 => "同步路径不在允许的访问范围内，请确认为 /apps/<你的应用名称>/ 下的目录",
        20021 => "无法获取应用名称，请检查 AppKey 是否正确",
        31024 => "当前应用没有上传权限，请在开放平台控制台确认已开启基础网盘上传能力",
        31034 => "命中百度网盘接口频率限制，已自动重试仍受限，请稍等几秒再试",
        31064 => "上传路径不合法（必须位于 /apps/<你的应用名称>/ 目录内）",
        31066 => "云端文件或目录不存在",
        31299 | 31363 | 31364 => "分片校验或大小异常，请重新尝试同步",
        _ => "百度网盘 OpenAPI 返回错误",
    };
    if errmsg.is_empty() {
        format!("{hint} (errno={errno})")
    } else {
        format!("{hint} (errno={errno}, {errmsg})")
    }
}

/// Official OAuth 2.0 Authorization URL builder:
/// - `use_implicit = false`: Authorization Code (`response_type=code`, supports `refresh_token` auto-renewal)
/// - `use_implicit = true`: Implicit Grant (`response_type=token`, serverless client mode — no `SecretKey` needed)
pub fn build_baidu_auth_url(app_key: &str, use_implicit: bool) -> Result<String, String> {
    let key = resolve_effective_app_key(app_key);
    if key.is_empty() {
        return Err("请先填写百度网盘开放平台 AppKey".to_string());
    }
    if use_implicit {
        Ok(format!(
            "https://openapi.baidu.com/oauth/2.0/authorize?response_type=token&client_id={}&redirect_uri=oob&scope=basic,netdisk&display=popup",
            percent_encode(&key)
        ))
    } else {
        Ok(format!(
            "https://openapi.baidu.com/oauth/2.0/authorize?response_type=code&client_id={}&redirect_uri=oob&scope=basic,netdisk&display=popup&qrcode=1",
            percent_encode(&key)
        ))
    }
}

/// Parse official OAuth 2.0 `oob` callback URL (`login_success?code=...` or `login_success#access_token=...`).
pub fn parse_baidu_oauth_callback_url(raw_url: &str) -> Option<BaiduOAuthCallbackParsed> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return None;
    }

    // 1. Check fragment first (`#access_token=...&expires_in=...` for Implicit Grant)
    if let Some((_, frag)) = trimmed.split_once('#') {
        let params = parse_kv_params(frag);
        if let Some(tok) = params.get("access_token").filter(|v| !v.is_empty()) {
            let expires_in = params
                .get("expires_in")
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(2_592_000);
            let scope = params.get("scope").cloned().unwrap_or_default();
            return Some(BaiduOAuthCallbackParsed::ImplicitToken {
                access_token: tok.clone(),
                expires_in,
                scope,
            });
        }
        if let Some(code) = params.get("code").filter(|v| !v.is_empty()) {
            return Some(BaiduOAuthCallbackParsed::AuthCode(code.clone()));
        }
    }

    // 2. Check query string (`?code=...` on `login_success`)
    let before_frag = trimmed.split('#').next().unwrap_or(trimmed);
    if let Some((base, query)) = before_frag.split_once('?') {
        let is_oauth_callback = base.contains("login_success") || base.contains("openapi.baidu.com/oauth");
        let params = parse_kv_params(query);
        if is_oauth_callback {
            if let Some(code) = params.get("code").filter(|v| !v.is_empty()) {
                return Some(BaiduOAuthCallbackParsed::AuthCode(code.clone()));
            }
            if let Some(tok) = params.get("access_token").filter(|v| !v.is_empty()) {
                let expires_in = params
                    .get("expires_in")
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(2_592_000);
                let scope = params.get("scope").cloned().unwrap_or_default();
                return Some(BaiduOAuthCallbackParsed::ImplicitToken {
                    access_token: tok.clone(),
                    expires_in,
                    scope,
                });
            }
        }
    }

    None
}

/// Parse callback query from `docrun.ink` OAuth relay:
/// - Desktop loopback: `http://127.0.0.1:<port>/oauth/baidu/complete?nonce=...&access_token=...&refresh_token=...&expires_in=...&scope=...&app_name=...`
/// - Mobile deep link: `docrun://oauth/baidu?nonce=...&access_token=...&...`
pub fn parse_baidu_relay_callback_url(
    raw_url: &str,
    expected_nonce: Option<&str>,
) -> Result<(BaiduPanTokenResult, Option<String>), String> {
    let trimmed = raw_url.trim();
    let query = trimmed
        .split_once('?')
        .map(|(_, q)| q.split('#').next().unwrap_or(q))
        .unwrap_or("");
    let params = parse_kv_params(query);

    if let Some(expected) = expected_nonce {
        let got = params.get("nonce").map(|s| s.as_str()).unwrap_or("");
        if got != expected {
            return Err("安全校验参数 (nonce) 不匹配，已拒绝本次回调".to_string());
        }
    }

    if let Some(err) = params.get("error").filter(|v| !v.is_empty()) {
        let desc = params.get("error_description").cloned().unwrap_or_default();
        return Err(format!("百度网盘授权失败: {err} {desc}").trim().to_string());
    }

    let access_token = params
        .get("access_token")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if access_token.is_empty() {
        return Err("回调链接中缺少 access_token".to_string());
    }
    let refresh_token = params
        .get("refresh_token")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let expires_in = params
        .get("expires_in")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(2_592_000);
    let scope = params.get("scope").cloned().unwrap_or_default();
    let app_name = params
        .get("app_name")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    Ok((
        BaiduPanTokenResult {
            access_token,
            refresh_token,
            expires_in,
            expires_at_unix: now_unix().saturating_add(expires_in),
            scope,
        },
        app_name,
    ))
}

/// Probe the stateless `docrun.ink` OAuth relay health endpoint before launching the browser.
pub async fn check_baidu_relay_health(relay_url: &str) -> Result<String, String> {
    let base = relay_url.trim().trim_end_matches('/');
    if !(base.starts_with("https://")
        || base.starts_with("http://127.0.0.1")
        || base.starts_with("http://localhost"))
    {
        return Err("OAuth 中转服务地址必须使用 https://".to_string());
    }
    let client = reqwest::Client::builder()
        .user_agent("DocRun-Client")
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {e}"))?;
    let health_url = format!("{base}/health");
    let resp = client.get(&health_url).send().await.map_err(|e| {
        format!(
            "无法连接官方授权服务 ({base})：{e}。若你尚未将 infra/baidu-oauth-worker/worker.js 部署到 Cloudflare，请先完成部署，或展开下方「自定义开放平台 AppKey」使用。"
        )
    })?;
    if !resp.status().is_success() {
        return Err(format!(
            "官方授权服务 ({base}) 返回 HTTP {}，请确认 Cloudflare 路由 docrun.ink/oauth/baidu/* 已正确绑定 Worker。",
            resp.status().as_u16()
        ));
    }
    let val: serde_json::Value = resp.json().await.map_err(|_| {
        format!(
            "官方授权服务 ({base}) 未返回预期 JSON（可能路由尚未指向 Worker，请先按 infra/baidu-oauth-worker/README.md 部署）。"
        )
    })?;
    let configured = val
        .get("configured")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !configured {
        return Err(format!(
            "Cloudflare Worker 已上线，但尚未配置 BAIDU_APP_KEY / BAIDU_SECRET_KEY 加密机密（请前往 Worker 设置 → 变量和机密中填入）。"
        ));
    }
    let app_name = val
        .get("app_name")
        .and_then(|v| v.as_str())
        .unwrap_or("docrun")
        .to_string();
    Ok(app_name)
}

/// Refresh an expired Baidu Access Token via the stateless `docrun.ink` OAuth relay (`POST /refresh`),
/// keeping `BAIDU_SECRET_KEY` strictly on Cloudflare Worker Secrets.
pub async fn refresh_baidu_token_via_relay(
    relay_url: &str,
    refresh_token: &str,
) -> Result<BaiduPanTokenResult, String> {
    let base = relay_url.trim().trim_end_matches('/');
    let rtok = refresh_token.trim();
    if base.is_empty() || rtok.is_empty() {
        return Err("缺少 OAuth 中转地址或 RefreshToken，请重新登录百度网盘".to_string());
    }
    let client = build_client()?;
    let url = format!("{base}/refresh");
    let resp = client
        .post(&url)
        .json(&serde_json::json!({ "refresh_token": rtok }))
        .send()
        .await
        .map_err(|e| format!("通过授权服务刷新百度网盘 Token 失败: {e}"))?;
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析刷新 Token 响应失败: {e}"))?;
    parse_oauth_token_response(&val).map_err(|e| {
        format!("{e}（旧 refresh_token 已失效，请重新点击「一键登录百度网盘」）")
    })
}

fn parse_oauth_token_response(val: &serde_json::Value) -> Result<BaiduPanTokenResult, String> {
    if let Some(err) = val.get("error").and_then(|v| v.as_str()) {
        let desc = val
            .get("error_description")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return Err(format!("百度 OAuth 授权失败: {err} ({desc})"));
    }
    let access_token = val
        .get("access_token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if access_token.is_empty() {
        return Err(format!("百度 OAuth 响应缺少 access_token: {val}"));
    }
    let refresh_token = val
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let expires_in = val
        .get("expires_in")
        .and_then(|v| v.as_u64())
        .unwrap_or(2_592_000);
    let scope = val
        .get("scope")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Ok(BaiduPanTokenResult {
        access_token,
        refresh_token,
        expires_in,
        expires_at_unix: now_unix().saturating_add(expires_in),
        scope,
    })
}

/// Official `AuthApi::oauth_token_device_code` (`GET /oauth/2.0/device/code`).
pub async fn request_baidu_device_code(app_key: &str) -> Result<BaiduDeviceCodeResult, String> {
    let key = resolve_effective_app_key(app_key);
    if key.is_empty() {
        return Err("请先填写百度网盘开放平台 AppKey".to_string());
    }
    let client = build_client()?;
    let url = format!(
        "https://openapi.baidu.com/oauth/2.0/device/code?response_type=device_code&client_id={}&scope=basic,netdisk",
        percent_encode(&key)
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("获取百度网盘设备授权码失败: {e}"))?;
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析设备授权码响应失败: {e}"))?;

    if let Some(err) = val.get("error").and_then(|v| v.as_str()) {
        let desc = val
            .get("error_description")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return Err(format!("获取设备码失败: {err} ({desc})"));
    }

    let device_code = val
        .get("device_code")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let user_code = val
        .get("user_code")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if device_code.is_empty() || user_code.is_empty() {
        return Err(format!("百度开放平台未返回有效的 device_code / user_code: {val}"));
    }
    let verification_url = val
        .get("verification_url")
        .and_then(|v| v.as_str())
        .unwrap_or("https://openapi.baidu.com/device")
        .to_string();
    let qrcode_url = val
        .get("qrcode_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let expires_in = val
        .get("expires_in")
        .and_then(|v| v.as_u64())
        .unwrap_or(300);
    // Official spec: polling interval must not be lower than 5 seconds.
    let interval = val
        .get("interval")
        .and_then(|v| v.as_u64())
        .unwrap_or(5)
        .max(5);
    let qr_content = format!(
        "https://openapi.baidu.com/device?display=mobile&code={}",
        percent_encode(&user_code)
    );

    Ok(BaiduDeviceCodeResult {
        device_code,
        user_code,
        verification_url,
        qrcode_url,
        qr_content,
        expires_in,
        interval,
    })
}

/// Official `AuthApi::oauth_token_device_token` (`GET /oauth/2.0/token?grant_type=device_token`).
pub async fn poll_baidu_device_token(
    app_key: &str,
    secret_key: &str,
    device_code: &str,
) -> Result<BaiduDeviceTokenPollResult, String> {
    let key = resolve_effective_app_key(app_key);
    let secret = resolve_effective_secret_key(secret_key);
    let dcode = device_code.trim();
    if key.is_empty() || secret.is_empty() {
        return Err("设备码模式换取 Token 需要配置 AppKey 和 SecretKey（若无 SecretKey 请改用「窗口登录授权」简化模式）".to_string());
    }
    if dcode.is_empty() {
        return Err("缺少 device_code，请重新生成二维码".to_string());
    }

    let client = build_client()?;
    let url = format!(
        "https://openapi.baidu.com/oauth/2.0/token?grant_type=device_token&code={}&client_id={}&client_secret={}",
        percent_encode(dcode),
        percent_encode(&key),
        percent_encode(&secret),
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("轮询百度网盘授权状态失败: {e}"))?;
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析设备码轮询响应失败: {e}"))?;

    if let Some(err) = val.get("error").and_then(|v| v.as_str()) {
        let desc = val
            .get("error_description")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return match err {
            "authorization_pending" | "slow_down" => Ok(BaiduDeviceTokenPollResult {
                status: "pending".to_string(),
                token: None,
                user: None,
                message: "等待手机扫码并在百度网盘确认授权...".to_string(),
            }),
            "expired_token" => Ok(BaiduDeviceTokenPollResult {
                status: "expired".to_string(),
                token: None,
                user: None,
                message: "二维码已过期，请重新生成二维码。".to_string(),
            }),
            "access_denied" => Ok(BaiduDeviceTokenPollResult {
                status: "denied".to_string(),
                token: None,
                user: None,
                message: "用户取消了授权。".to_string(),
            }),
            _ => Ok(BaiduDeviceTokenPollResult {
                status: "error".to_string(),
                token: None,
                user: None,
                message: format!("授权轮询失败: {err} ({desc})"),
            }),
        };
    }

    let token = parse_oauth_token_response(&val)?;
    let test_cfg = BaiduPanConfig {
        oauth_relay_url: String::new(),
        app_key: key,
        secret_key: secret,
        access_token: token.access_token.clone(),
        refresh_token: token.refresh_token.clone(),
        expires_at_unix: token.expires_at_unix,
        remote_root: default_baidu_remote_root(),
        sync_ebook_files: false,
        conflict_strategy: SyncConflictStrategy::default(),
        auto_clean_orphans: false,
        e2ee_passphrase: None,
    };
    let user = test_baidu_pan_connection(&test_cfg).await.ok();
    let msg = user
        .as_ref()
        .map(|u| u.message.clone())
        .unwrap_or_else(|| "百度网盘扫码授权成功（Access Token 已保存，支持自动续期）".to_string());

    Ok(BaiduDeviceTokenPollResult {
        status: "authorized".to_string(),
        token: Some(token),
        user,
        message: msg,
    })
}

/// Official `AuthApi::oauth_token_code2token` (`GET /oauth/2.0/token?grant_type=authorization_code`).
pub async fn exchange_baidu_auth_code(
    app_key: &str,
    secret_key: &str,
    code: &str,
) -> Result<BaiduPanTokenResult, String> {
    let key = resolve_effective_app_key(app_key);
    let secret = resolve_effective_secret_key(secret_key);
    let auth_code = code.trim();
    if key.is_empty() || secret.is_empty() {
        return Err("授权码模式换取 Token 需要填写 AppKey 和 SecretKey".to_string());
    }
    if auth_code.is_empty() {
        return Err("请先粘贴百度授权后显示的授权码 (code)".to_string());
    }

    let client = build_client()?;
    let url = format!(
        "https://openapi.baidu.com/oauth/2.0/token?grant_type=authorization_code&code={}&client_id={}&client_secret={}&redirect_uri=oob",
        percent_encode(auth_code),
        percent_encode(&key),
        percent_encode(&secret),
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("请求百度 OAuth 换取 Token 失败: {e}"))?;
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析百度 OAuth 响应失败: {e}"))?;
    parse_oauth_token_response(&val)
}

/// Official `AuthApi::oauth_token_refresh_token` (`GET /oauth/2.0/token?grant_type=refresh_token`).
/// Note: per official spec, `refresh_token` is single-use; callers must persist the newly returned `refresh_token`.
pub async fn refresh_baidu_access_token(
    app_key: &str,
    secret_key: &str,
    refresh_token: &str,
) -> Result<BaiduPanTokenResult, String> {
    let key = resolve_effective_app_key(app_key);
    let secret = resolve_effective_secret_key(secret_key);
    let rtok = refresh_token.trim();
    if key.is_empty() || secret.is_empty() || rtok.is_empty() {
        return Err("缺少 AppKey / SecretKey / RefreshToken，无法自动续期，请重新登录授权".to_string());
    }
    let client = build_client()?;
    let url = format!(
        "https://openapi.baidu.com/oauth/2.0/token?grant_type=refresh_token&refresh_token={}&client_id={}&client_secret={}",
        percent_encode(rtok),
        percent_encode(&key),
        percent_encode(&secret),
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("刷新百度网盘 Token 失败: {e}"))?;
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("解析刷新 Token 响应失败: {e}"))?;
    parse_oauth_token_response(&val).map_err(|e| {
        format!("{e}（按官方规范，刷新失败后旧 refresh_token 已失效，请重新点击登录授权）")
    })
}

async fn resolve_valid_token(
    config: &BaiduPanConfig,
) -> Result<(String, Option<BaiduPanTokenResult>), String> {
    let now = now_unix();
    let near_expiry = config.expires_at_unix > 0 && now + 300 >= config.expires_at_unix;
    let effective_key = resolve_effective_app_key(&config.app_key);
    let effective_secret = resolve_effective_secret_key(&config.secret_key);

    if !config.access_token.trim().is_empty() && !near_expiry {
        return Ok((config.access_token.trim().to_string(), None));
    }
    if !config.refresh_token.trim().is_empty() {
        if !effective_key.is_empty() && !effective_secret.is_empty() {
            let refreshed = refresh_baidu_access_token(
                &effective_key,
                &effective_secret,
                &config.refresh_token,
            )
            .await?;
            let tok = refreshed.access_token.clone();
            return Ok((tok, Some(refreshed)));
        }
        let relay = if config.oauth_relay_url.trim().is_empty() {
            DEFAULT_BAIDU_OAUTH_RELAY_URL
        } else {
            config.oauth_relay_url.trim()
        };
        let refreshed = refresh_baidu_token_via_relay(relay, &config.refresh_token).await?;
        let tok = refreshed.access_token.clone();
        return Ok((tok, Some(refreshed)));
    }
    if !config.access_token.trim().is_empty() {
        if near_expiry {
            return Err("当前 Access Token 已过期（简化模式不支持 refresh_token 续期），请重新点击「登录授权」".to_string());
        }
        return Ok((config.access_token.trim().to_string(), None));
    }
    Err("尚未完成百度网盘账号授权，请先扫码或弹窗登录授权".to_string())
}

/// Official `UserinfoApi::xpannasuinfo` + `UserinfoApi::apiquota`.
pub async fn test_baidu_pan_connection(config: &BaiduPanConfig) -> Result<BaiduPanUserInfo, String> {
    let (token, refreshed) = resolve_valid_token(config).await?;
    let client = build_client()?;

    let uinfo_url = format!(
        "https://pan.baidu.com/rest/2.0/xpan/nas?method=uinfo&access_token={}",
        percent_encode(&token)
    );
    let uinfo_val: serde_json::Value = client
        .get(&uinfo_url)
        .send()
        .await
        .map_err(|e| format!("查询百度网盘用户信息失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析百度用户信息失败: {e}"))?;

    let errno = uinfo_val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
    if errno != 0 {
        let errmsg = uinfo_val
            .get("errmsg")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return Err(describe_baidu_errno(errno, errmsg));
    }

    let baidu_name = uinfo_val
        .get("baidu_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let netdisk_name = uinfo_val
        .get("netdisk_name")
        .and_then(|v| v.as_str())
        .unwrap_or(&baidu_name)
        .to_string();
    let vip_type = uinfo_val
        .get("vip_type")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;

    let quota_url = format!(
        "https://pan.baidu.com/api/quota?access_token={}&checkfree=1&checkexpire=1",
        percent_encode(&token)
    );
    let mut total_bytes = 0u64;
    let mut used_bytes = 0u64;
    let mut free_bytes = 0u64;
    if let Ok(resp) = client.get(&quota_url).send().await {
        if let Ok(qval) = resp.json::<serde_json::Value>().await {
            if qval.get("errno").and_then(|v| v.as_i64()).unwrap_or(-1) == 0 {
                total_bytes = qval.get("total").and_then(|v| v.as_u64()).unwrap_or(0);
                used_bytes = qval.get("used").and_then(|v| v.as_u64()).unwrap_or(0);
                free_bytes = qval
                    .get("free")
                    .and_then(|v| v.as_u64())
                    .unwrap_or_else(|| total_bytes.saturating_sub(used_bytes));
            }
        }
    }

    let display = if !netdisk_name.is_empty() {
        netdisk_name.clone()
    } else if !baidu_name.is_empty() {
        baidu_name.clone()
    } else {
        "百度网盘用户".to_string()
    };
    let used_gb = (used_bytes as f64) / (1024.0 * 1024.0 * 1024.0);
    let total_gb = (total_bytes as f64) / (1024.0 * 1024.0 * 1024.0);
    let message = if total_bytes > 0 {
        format!("已连接百度网盘：{display}（已用 {used_gb:.1} GB / 共 {total_gb:.0} GB）")
    } else {
        format!("已连接百度网盘：{display}")
    };

    Ok(BaiduPanUserInfo {
        ok: true,
        baidu_name,
        netdisk_name,
        vip_type,
        total_bytes,
        used_bytes,
        free_bytes,
        message,
        refreshed_token: refreshed,
    })
}

/// Case-insensitive prefix stripping for Baidu Netdisk remote root paths
/// (e.g. `/apps/DocRun/Vault/foo.md` matches configured `/apps/docrun/Vault/`).
fn strip_remote_root_prefix<'a>(full_path: &'a str, prefix: &str) -> Option<&'a str> {
    if let Some(rest) = full_path.strip_prefix(prefix) {
        return Some(rest);
    }
    let full_chars: Vec<(usize, char)> = full_path.char_indices().collect();
    let pref_chars: Vec<char> = prefix.chars().collect();
    if full_chars.len() < pref_chars.len() {
        return None;
    }
    for (idx, p_ch) in pref_chars.iter().enumerate() {
        if full_chars[idx].1.to_ascii_lowercase() != p_ch.to_ascii_lowercase() {
            return None;
        }
    }
    let split_byte = if full_chars.len() == pref_chars.len() {
        full_path.len()
    } else {
        full_chars[pref_chars.len()].0
    };
    Some(&full_path[split_byte..])
}

fn is_retryable_baidu_errno(errno: i64) -> bool {
    matches!(errno, 31034 | 20012 | 111)
}

async fn baidu_get_json_retry(
    client: &reqwest::Client,
    url: &str,
    action_label: &str,
) -> Result<serde_json::Value, String> {
    let delays_ms = [600u64, 1500, 3000];
    for attempt in 0..=delays_ms.len() {
        let resp = match client.get(url).send().await {
            Ok(r) => r,
            Err(e) => {
                if attempt < delays_ms.len() {
                    tokio::time::sleep(Duration::from_millis(delays_ms[attempt])).await;
                    continue;
                }
                return Err(format!("{action_label}失败: {e}"));
            }
        };
        let status = resp.status().as_u16();
        if matches!(status, 429 | 502 | 503 | 504) && attempt < delays_ms.len() {
            tokio::time::sleep(Duration::from_millis(delays_ms[attempt])).await;
            continue;
        }
        let val: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("解析{action_label}响应失败: {e}"))?;
        let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
        if is_retryable_baidu_errno(errno) && attempt < delays_ms.len() {
            tokio::time::sleep(Duration::from_millis(delays_ms[attempt])).await;
            continue;
        }
        return Ok(val);
    }
    Err(format!("{action_label}失败：触发频率限制且重试耗尽"))
}

async fn baidu_post_form_json_retry(
    client: &reqwest::Client,
    url: &str,
    body: &str,
    action_label: &str,
) -> Result<serde_json::Value, String> {
    let delays_ms = [600u64, 1500, 3000];
    for attempt in 0..=delays_ms.len() {
        let resp = match client
            .post(url)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(body.to_string())
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                if attempt < delays_ms.len() {
                    tokio::time::sleep(Duration::from_millis(delays_ms[attempt])).await;
                    continue;
                }
                return Err(format!("{action_label}失败: {e}"));
            }
        };
        let status = resp.status().as_u16();
        if matches!(status, 429 | 502 | 503 | 504) && attempt < delays_ms.len() {
            tokio::time::sleep(Duration::from_millis(delays_ms[attempt])).await;
            continue;
        }
        let val: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("解析{action_label}响应失败: {e}"))?;
        let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
        if is_retryable_baidu_errno(errno) && attempt < delays_ms.len() {
            tokio::time::sleep(Duration::from_millis(delays_ms[attempt])).await;
            continue;
        }
        return Ok(val);
    }
    Err(format!("{action_label}失败：触发频率限制且重试耗尽"))
}

fn push_baidu_list_item(
    item: &serde_json::Value,
    prefix: &str,
    out: &mut HashMap<String, RemoteEntry>,
) {
    let isdir = item.get("isdir").and_then(|v| v.as_u64()).unwrap_or(0);
    if isdir != 0 {
        return;
    }
    let Some(full_path) = item.get("path").and_then(|v| v.as_str()) else {
        return;
    };
    let Some(rel_raw) = strip_remote_root_prefix(full_path, prefix) else {
        return;
    };
    let Ok(rel) = normalize_rel_path(Path::new(rel_raw)) else {
        return;
    };
    let fs_id = item.get("fs_id").and_then(|v| v.as_u64()).unwrap_or(0);
    let size = item.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    let md5 = item
        .get("md5")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let local_mtime = item
        .get("local_mtime")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let server_mtime = item
        .get("server_mtime")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    out.insert(
        rel,
        RemoteEntry {
            fs_id,
            size,
            md5,
            local_mtime,
            server_mtime,
            full_path: full_path.to_string(),
        },
    );
}

/// Fallback recursive folder walk via `xpan/file?method=list` (used when `listall` skips hidden
/// dot-folders like `.docrun` or is restricted on a specific path).
async fn list_remote_tree_via_file_list(
    client: &reqwest::Client,
    token: &str,
    start_dir: &str,
    root_prefix: &str,
    out: &mut HashMap<String, RemoteEntry>,
) -> Result<(), String> {
    let mut queue = vec![start_dir.trim_end_matches('/').to_string()];
    let mut visited = HashSet::new();
    let mut dir_ops = 0usize;

    while let Some(dir) = queue.pop() {
        let key = dir.to_ascii_lowercase();
        if !visited.insert(key) || dir_ops >= 300 {
            continue;
        }
        dir_ops += 1;

        let mut start = 0u64;
        for _ in 0..50 {
            let url = format!(
                "https://pan.baidu.com/rest/2.0/xpan/file?method=list&access_token={}&dir={}&start={}&limit=1000",
                percent_encode(token),
                percent_encode(&dir),
                start,
            );
            let val = baidu_get_json_retry(client, &url, "拉取百度网盘目录列表").await?;
            let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
            if errno == 31066 || errno == -9 {
                break;
            }
            if errno != 0 {
                let errmsg = val.get("errmsg").and_then(|v| v.as_str()).unwrap_or("");
                return Err(describe_baidu_errno(errno, errmsg));
            }
            let Some(items) = val.get("list").and_then(|v| v.as_array()) else {
                break;
            };
            let count = items.len();
            for item in items {
                let isdir = item.get("isdir").and_then(|v| v.as_u64()).unwrap_or(0);
                if isdir != 0 {
                    if let Some(sub_path) = item.get("path").and_then(|v| v.as_str()) {
                        if let Some(rel_sub) = strip_remote_root_prefix(sub_path, root_prefix) {
                            // Avoid recursing into heavy cache/backup folders if any exist remotely
                            let lower = rel_sub.to_ascii_lowercase();
                            if !matches!(
                                lower.as_str(),
                                ".git"
                                    | ".docrun/backups"
                                    | ".docrun/trash"
                                    | ".docrun/history"
                                    | ".docrun/reader/images"
                            ) {
                                queue.push(sub_path.to_string());
                            }
                        }
                    }
                } else {
                    push_baidu_list_item(item, root_prefix, out);
                }
            }
            if count < 1000 {
                break;
            }
            start += count as u64;
        }
    }
    Ok(())
}

/// Official `MultimediafileApi::xpanfilelistall` (`GET /rest/2.0/xpan/multimedia?method=listall&recursion=1`),
/// with case-insensitive root matching, retry on QPS throttling, and `.docrun/` dot-folder fallback scan.
async fn list_remote_files(
    client: &reqwest::Client,
    token: &str,
    remote_root: &str,
) -> Result<HashMap<String, RemoteEntry>, String> {
    let mut out = HashMap::new();
    let mut cursor: u64 = 0;
    let prefix = format!("{}/", remote_root.trim_end_matches('/'));
    let mut listall_failed = false;

    for _ in 0..200 {
        let url = format!(
            "https://pan.baidu.com/rest/2.0/xpan/multimedia?method=listall&access_token={}&path={}&recursion=1&start={}&limit=1000",
            percent_encode(token),
            percent_encode(remote_root),
            cursor,
        );
        let val = baidu_get_json_retry(client, &url, "拉取百度网盘文件列表").await?;

        let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
        if errno == 31066 || errno == -9 {
            // Remote directory does not exist yet — treat as empty so first sync creates it.
            return Ok(out);
        }
        if errno != 0 {
            // Some restricted scopes reject `listall` but allow `xpan/file?method=list`
            if matches!(errno, 20020 | 31064) && out.is_empty() {
                listall_failed = true;
                break;
            }
            let errmsg = val.get("errmsg").and_then(|v| v.as_str()).unwrap_or("");
            return Err(describe_baidu_errno(errno, errmsg));
        }

        if let Some(items) = val.get("list").and_then(|v| v.as_array()) {
            for item in items {
                push_baidu_list_item(item, &prefix, &mut out);
            }
        }

        let has_more = val.get("has_more").and_then(|v| v.as_u64()).unwrap_or(0);
        if has_more == 0 {
            break;
        }
        let next_cursor = val.get("cursor").and_then(|v| v.as_u64()).unwrap_or(0);
        if next_cursor <= cursor {
            break;
        }
        cursor = next_cursor;
    }

    if listall_failed {
        list_remote_tree_via_file_list(client, token, remote_root, &prefix, &mut out).await?;
        return Ok(out);
    }

    // Safety fallback: if `listall` returned nothing inside `.docrun/`, probe `{remote_root}/.docrun`
    // via `xpan/file?method=list` in case Baidu's recursive multimedia index skipped dot-folders.
    let has_docrun_entries = out.keys().any(|k| k.starts_with(".docrun/"));
    if !has_docrun_entries {
        let dot_dir = format!("{}/.docrun", remote_root.trim_end_matches('/'));
        let _ = list_remote_tree_via_file_list(client, token, &dot_dir, &prefix, &mut out).await;
    }

    Ok(out)
}

/// Official `创建文件夹`: `POST /rest/2.0/xpan/file?method=create` with `isdir=1&rtype=0`.
async fn ensure_remote_dir(
    client: &reqwest::Client,
    token: &str,
    dir_path: &str,
    created_cache: &mut HashSet<String>,
) -> Result<(), String> {
    let clean = dir_path.trim_end_matches('/');
    if clean.is_empty() || clean == "/" || clean == "/apps" || created_cache.contains(clean) {
        return Ok(());
    }
    let segs: Vec<&str> = clean.split('/').filter(|s| !s.is_empty()).collect();
    let mut cur = String::new();
    for (idx, seg) in segs.iter().enumerate() {
        cur.push('/');
        cur.push_str(seg);
        // Never attempt to mkdir `/apps` itself (managed by Baidu)
        if idx == 0 && *seg == "apps" {
            continue;
        }
        if created_cache.contains(&cur) {
            continue;
        }
        let url = format!(
            "https://pan.baidu.com/rest/2.0/xpan/file?method=create&access_token={}",
            percent_encode(token)
        );
        let now_str = now_unix().to_string();
        let body = encode_form_urlencoded(&[
            ("path", cur.clone()),
            ("isdir", "1".to_string()),
            ("rtype", "0".to_string()),
            ("local_ctime", now_str.clone()),
            ("local_mtime", now_str),
        ]);
        let val = baidu_post_form_json_retry(client, &url, &body, &format!("创建百度网盘目录 {cur}")).await?;
        let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
        // errno 0 = created; -8 = already exists; -7 on `/apps/<AppName>` may happen if pre-created by platform
        if errno != 0 && errno != -8 {
            if idx == 1 && segs.first() == Some(&"apps") {
                created_cache.insert(cur.clone());
                continue;
            }
            let errmsg = val.get("errmsg").and_then(|v| v.as_str()).unwrap_or("");
            return Err(format!(
                "创建远程目录 {cur} 失败: {}",
                describe_baidu_errno(errno, errmsg)
            ));
        }
        created_cache.insert(cur.clone());
    }
    Ok(())
}

/// Official `获取上传域名`: `GET https://d.pcs.baidu.com/rest/2.0/pcs/file?method=locateupload`.
async fn locate_upload_origin(
    client: &reqwest::Client,
    token: &str,
    remote_path: &str,
    uploadid: &str,
) -> String {
    let url = format!(
        "https://d.pcs.baidu.com/rest/2.0/pcs/file?method=locateupload&appid={BAIDU_LOCATE_APPID}&access_token={}&path={}&uploadid={}&upload_version=2.0",
        percent_encode(token),
        percent_encode(remote_path),
        percent_encode(uploadid),
    );
    if let Ok(resp) = client.get(&url).send().await {
        if let Ok(val) = resp.json::<serde_json::Value>().await {
            if let Some(servers) = val.get("servers").and_then(|v| v.as_array()) {
                for s in servers {
                    if let Some(origin) = s.get("server").and_then(|v| v.as_str()) {
                        let trimmed = origin.trim().trim_end_matches('/');
                        if trimmed.starts_with("https://") {
                            return trimmed.to_string();
                        }
                    }
                }
            }
            if let Some(host) = val.get("host").and_then(|v| v.as_str()) {
                let h = host.trim();
                if !h.is_empty() {
                    if h.starts_with("https://") || h.starts_with("http://") {
                        return h.trim_end_matches('/').to_string();
                    }
                    return format!("https://{h}");
                }
            }
        }
    }
    "https://d.pcs.baidu.com".to_string()
}

fn build_multipart_file_body(boundary: &str, filename: &str, data: &[u8]) -> Vec<u8> {
    let safe_name = filename.replace('"', "_");
    let mut body = Vec::with_capacity(data.len() + 256);
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{safe_name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

/// Official `FileuploadApi` 4-step upload (`precreate` -> `locateupload` -> `superfile2` -> `create`)
/// with automatic single-step upload fallback for 0-byte files.
async fn upload_remote_file(
    client: &reqwest::Client,
    token: &str,
    remote_path: &str,
    bytes: &[u8],
    local_mtime: u64,
    dir_cache: &mut HashSet<String>,
) -> Result<(u64, String, u64), String> {
    if let Some((parent, _)) = remote_path.rsplit_once('/') {
        if !parent.is_empty() {
            ensure_remote_dir(client, token, parent, dir_cache).await?;
        }
    }

    let filename = remote_path.rsplit('/').next().unwrap_or("file.bin");

    // 0-byte files: use official single-step upload (`POST /rest/2.0/pcs/file?method=upload&ondup=overwrite`)
    if bytes.is_empty() {
        let boundary = format!("DocRunBaiduEmpty{:016x}", now_unix());
        let multipart = build_multipart_file_body(&boundary, filename, &[]);
        let single_url = format!(
            "https://d.pcs.baidu.com/rest/2.0/pcs/file?method=upload&access_token={}&path={}&ondup=overwrite",
            percent_encode(token),
            percent_encode(remote_path),
        );
        let resp = client
            .post(&single_url)
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(multipart)
            .send()
            .await
            .map_err(|e| format!("上传空文件失败 ({remote_path}): {e}"))?;
        let val: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("解析空文件上传响应失败: {e}"))?;
        let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
        if errno != 0 {
            let errmsg = val.get("errmsg").and_then(|v| v.as_str()).unwrap_or("");
            return Err(format!(
                "上传空文件失败 ({remote_path}): {}",
                describe_baidu_errno(errno, errmsg)
            ));
        }
        let fs_id = val.get("fs_id").and_then(|v| v.as_u64()).unwrap_or(0);
        let md5 = val
            .get("md5")
            .and_then(|v| v.as_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_else(|| md5_hex(&[]));
        let mtime = val
            .get("server_mtime")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        return Ok((fs_id, md5, mtime));
    }

    let chunks: Vec<&[u8]> = bytes.chunks(CHUNK_SIZE_BYTES).collect();
    let mut block_md5s: Vec<String> = chunks.iter().map(|c| md5_hex(c)).collect();
    let content_md5 = md5_hex(bytes);
    let slice_md5 = md5_hex(&bytes[..bytes.len().min(SLICE_MD5_BYTES)]);
    let block_list_json =
        serde_json::to_string(&block_md5s).map_err(|e| format!("序列化分片清单失败: {e}"))?;
    let mtime_str = if local_mtime > 0 {
        local_mtime.to_string()
    } else {
        now_unix().to_string()
    };

    // Step 1: Official Precreate (`xpanfileprecreate`)
    let pre_url = format!(
        "https://pan.baidu.com/rest/2.0/xpan/file?method=precreate&access_token={}",
        percent_encode(token)
    );
    let pre_body = encode_form_urlencoded(&[
        ("path", remote_path.to_string()),
        ("size", bytes.len().to_string()),
        ("isdir", "0".to_string()),
        ("autoinit", "1".to_string()),
        ("rtype", "3".to_string()),
        ("block_list", block_list_json),
        ("content-md5", content_md5.clone()),
        ("slice-md5", slice_md5),
        ("local_ctime", mtime_str.clone()),
        ("local_mtime", mtime_str.clone()),
    ]);
    let pre_val = baidu_post_form_json_retry(
        client,
        &pre_url,
        &pre_body,
        &format!("预上传 ({remote_path})"),
    )
    .await?;

    let pre_errno = pre_val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
    if pre_errno != 0 {
        let errmsg = pre_val.get("errmsg").and_then(|v| v.as_str()).unwrap_or("");
        return Err(format!(
            "预上传失败 ({remote_path}): {}",
            describe_baidu_errno(pre_errno, errmsg)
        ));
    }

    // return_type == 2 means cloud rapid-upload (秒传) succeeded immediately
    let return_type = pre_val
        .get("return_type")
        .and_then(|v| v.as_u64())
        .unwrap_or(1);
    if return_type == 2 {
        let info = pre_val.get("info").unwrap_or(&pre_val);
        let fs_id = info.get("fs_id").and_then(|v| v.as_u64()).unwrap_or(0);
        let md5 = info
            .get("md5")
            .and_then(|v| v.as_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or(content_md5);
        let mtime = info
            .get("server_mtime")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        return Ok((fs_id, md5, mtime));
    }

    let uploadid = pre_val
        .get("uploadid")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if uploadid.is_empty() {
        return Err(format!("预上传未返回 uploadid ({remote_path})"));
    }

    let needed_parts: Vec<usize> = pre_val
        .get("block_list")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_u64().map(|n| n as usize))
                .collect()
        })
        .unwrap_or_else(|| (0..chunks.len()).collect());

    // Step 2: Official Locate Upload Host (`locateupload`)
    let upload_origin = if needed_parts.is_empty() {
        "https://d.pcs.baidu.com".to_string()
    } else {
        locate_upload_origin(client, token, remote_path, &uploadid).await
    };

    // Step 3: Official Superfile2 chunk upload (`pcssuperfile2`)
    for partseq in needed_parts {
        let Some(chunk) = chunks.get(partseq) else {
            continue;
        };
        let boundary = format!("DocRunBaiduPart{partseq}{:016x}", now_unix());
        let multipart = build_multipart_file_body(&boundary, filename, chunk);

        let upload_url = format!(
            "{upload_origin}/rest/2.0/pcs/superfile2?method=upload&access_token={}&type=tmpfile&path={}&uploadid={}&partseq={partseq}",
            percent_encode(token),
            percent_encode(remote_path),
            percent_encode(&uploadid),
        );
        let up_resp = client
            .post(&upload_url)
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(multipart)
            .send()
            .await
            .map_err(|e| format!("分片 #{partseq} 上传失败 ({remote_path}): {e}"))?;
        let up_val: serde_json::Value = up_resp
            .json()
            .await
            .map_err(|e| format!("解析分片 #{partseq} 响应失败: {e}"))?;
        if let Some(err) = up_val.get("error_code").and_then(|v| v.as_i64()) {
            if err != 0 {
                let msg = up_val
                    .get("error_msg")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                return Err(format!(
                    "分片 #{partseq} 上传失败 ({remote_path}): {}",
                    describe_baidu_errno(err, msg)
                ));
            }
        }
        if let Some(err) = up_val.get("errno").and_then(|v| v.as_i64()) {
            if err != 0 {
                return Err(format!(
                    "分片 #{partseq} 上传失败 ({remote_path}): {}",
                    describe_baidu_errno(err, "")
                ));
            }
        }
        if let Some(server_md5) = up_val.get("md5").and_then(|v| v.as_str()) {
            let m = server_md5.trim().to_ascii_lowercase();
            if !m.is_empty() && partseq < block_md5s.len() {
                block_md5s[partseq] = m;
            }
        }
    }

    // Step 4: Official Create (`xpanfilecreate`) to merge chunks and commit file
    let final_block_list =
        serde_json::to_string(&block_md5s).map_err(|e| format!("序列化最终分片清单失败: {e}"))?;
    let create_url = format!(
        "https://pan.baidu.com/rest/2.0/xpan/file?method=create&access_token={}",
        percent_encode(token)
    );
    let create_body = encode_form_urlencoded(&[
        ("path", remote_path.to_string()),
        ("size", bytes.len().to_string()),
        ("isdir", "0".to_string()),
        ("rtype", "3".to_string()),
        ("uploadid", uploadid),
        ("block_list", final_block_list),
        ("local_ctime", mtime_str.clone()),
        ("local_mtime", mtime_str),
    ]);
    let create_val = baidu_post_form_json_retry(
        client,
        &create_url,
        &create_body,
        &format!("合并创建云端文件 ({remote_path})"),
    )
    .await?;

    let c_errno = create_val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
    if c_errno != 0 {
        let errmsg = create_val
            .get("errmsg")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return Err(format!(
            "创建云端文件失败 ({remote_path}): {}",
            describe_baidu_errno(c_errno, errmsg)
        ));
    }

    let fs_id = create_val.get("fs_id").and_then(|v| v.as_u64()).unwrap_or(0);
    let md5 = create_val
        .get("md5")
        .and_then(|v| v.as_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or(content_md5);
    let server_mtime = create_val
        .get("server_mtime")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    Ok((fs_id, md5, server_mtime))
}

/// Official batched `MultimediafileApi::xpanmultimediafilemetas` (`GET /rest/2.0/xpan/multimedia?method=filemetas`).
/// Fetches canonical `server_mtime`, `local_mtime`, `md5`, `size`, and optional `dlink` in chunks of 50.
async fn fetch_baidu_filemetas_batch(
    client: &reqwest::Client,
    token: &str,
    fs_ids: &[u64],
    need_dlink: bool,
) -> Result<HashMap<u64, BaiduFileMetaInfo>, String> {
    let mut out = HashMap::new();
    let unique: Vec<u64> = {
        let mut seen = HashSet::new();
        fs_ids
            .iter()
            .copied()
            .filter(|id| *id > 0 && seen.insert(*id))
            .collect()
    };
    if unique.is_empty() {
        return Ok(out);
    }

    for chunk in unique.chunks(50) {
        let ids_str = chunk
            .iter()
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let dlink_flag = if need_dlink { "1" } else { "0" };
        let meta_url = format!(
            "https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&access_token={}&fsids=%5B{ids_str}%5D&dlink={dlink_flag}",
            percent_encode(token)
        );
        let meta_val = baidu_get_json_retry(client, &meta_url, "批量查询文件元信息").await?;
        let errno = meta_val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
        if errno != 0 {
            let errmsg = meta_val
                .get("errmsg")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            return Err(describe_baidu_errno(errno, errmsg));
        }
        if let Some(list) = meta_val.get("list").and_then(|v| v.as_array()) {
            for item in list {
                let fs_id = item.get("fs_id").and_then(|v| v.as_u64()).unwrap_or(0);
                if fs_id == 0 {
                    continue;
                }
                out.insert(
                    fs_id,
                    BaiduFileMetaInfo {
                        fs_id,
                        size: item.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                        md5: item
                            .get("md5")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_ascii_lowercase(),
                        server_mtime: item
                            .get("server_mtime")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0),
                        dlink: item
                            .get("dlink")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                    },
                );
            }
        }
    }
    Ok(out)
}

async fn download_via_dlink(
    client: &reqwest::Client,
    token: &str,
    dlink: &str,
) -> Result<Vec<u8>, String> {
    let sep = if dlink.contains('?') { '&' } else { '?' };
    let dl_url = format!("{dlink}{sep}access_token={}", percent_encode(token));
    let delays_ms = [600u64, 1500, 3000];
    for attempt in 0..=delays_ms.len() {
        let dl_resp = match client
            .get(&dl_url)
            .header("User-Agent", BAIDU_PAN_UA)
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                if attempt < delays_ms.len() {
                    tokio::time::sleep(Duration::from_millis(delays_ms[attempt])).await;
                    continue;
                }
                return Err(format!("下载百度网盘文件失败: {e}"));
            }
        };
        let status = dl_resp.status().as_u16();
        if matches!(status, 429 | 502 | 503 | 504) && attempt < delays_ms.len() {
            tokio::time::sleep(Duration::from_millis(delays_ms[attempt])).await;
            continue;
        }
        if !(200..300).contains(&status) {
            return Err(format!("下载百度网盘文件返回 HTTP {status}"));
        }
        return dl_resp
            .bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(|e| format!("读取下载内容失败: {e}"));
    }
    Err("下载百度网盘文件失败：重试耗尽".to_string())
}

/// Official 3-stage Download using pre-fetched `dlink` cache when available (falls back to single `filemetas`).
async fn download_remote_file(
    client: &reqwest::Client,
    token: &str,
    fs_id: u64,
    prefetched_dlinks: &HashMap<u64, BaiduFileMetaInfo>,
) -> Result<Vec<u8>, String> {
    if let Some(meta) = prefetched_dlinks.get(&fs_id) {
        if !meta.dlink.is_empty() {
            return download_via_dlink(client, token, &meta.dlink).await;
        }
    }
    let single = fetch_baidu_filemetas_batch(client, token, &[fs_id], true).await?;
    let dlink = single
        .get(&fs_id)
        .map(|m| m.dlink.as_str())
        .unwrap_or("");
    if dlink.is_empty() {
        return Err(format!("文件 fs_id={fs_id} 未返回下载链接 dlink"));
    }
    download_via_dlink(client, token, dlink).await
}

/// Official `FilemanagerApi::filemanagerdelete`:
/// `POST /rest/2.0/xpan/file?method=filemanager&access_token=...&opera=delete`
/// with `async=0&filelist=["/apps/..."]` (moves files to Baidu Netdisk Recycle Bin safely).
async fn delete_remote_files(
    client: &reqwest::Client,
    token: &str,
    remote_paths: &[String],
) -> Result<(), String> {
    if remote_paths.is_empty() {
        return Ok(());
    }
    let url = format!(
        "https://pan.baidu.com/rest/2.0/xpan/file?method=filemanager&access_token={}&opera=delete",
        percent_encode(token)
    );
    for chunk in remote_paths.chunks(50) {
        let filelist_json = serde_json::to_string(chunk)
            .map_err(|e| format!("序列化云端删除清单失败: {e}"))?;
        let body = encode_form_urlencoded(&[
            ("async", "0".to_string()),
            ("filelist", filelist_json),
        ]);
        let val = baidu_post_form_json_retry(client, &url, &body, "删除百度网盘云端文件").await?;
        let errno = val.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
        // errno 0 = deleted; -9 = already absent; 12 = partial batch failure (ignore -9 items)
        if errno == 0 || errno == -9 {
            continue;
        }
        if errno == 12 {
            let fatal_item = val
                .get("info")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter().find(|it| {
                        let e = it.get("errno").and_then(|v| v.as_i64()).unwrap_or(0);
                        e != 0 && e != -9
                    })
                });
            if fatal_item.is_none() {
                continue;
            }
        }
        let errmsg = val.get("errmsg").and_then(|v| v.as_str()).unwrap_or("");
        return Err(format!(
            "删除云端文件失败：{}",
            describe_baidu_errno(errno, errmsg)
        ));
    }
    Ok(())
}

fn collect_local_files(
    vault_root: &Path,
    sync_ebook_files: bool,
) -> Result<HashMap<String, (PathBuf, u64, u64)>, String> {
    let mut out = HashMap::new();
    let mut stack = vec![vault_root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let Ok(rel_os) = path.strip_prefix(vault_root) else {
                continue;
            };
            let rel_raw = rel_os.to_string_lossy().replace('\\', "/");
            if meta.is_dir() {
                if rel_raw == ".git"
                    || rel_raw == ".docrun/backups"
                    || rel_raw == ".docrun/trash"
                    || rel_raw == ".docrun/history"
                    || rel_raw == ".docrun/reader/images"
                {
                    continue;
                }
                stack.push(path);
            } else if meta.is_file() {
                let Ok(rel) = normalize_rel_path(Path::new(&rel_raw)) else {
                    continue;
                };
                if !should_sync_rel_path(&rel, sync_ebook_files) {
                    continue;
                }
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                out.insert(rel, (path, meta.len(), mtime));
            }
        }
    }
    Ok(out)
}

fn sync_state_path(vault_root: &Path) -> PathBuf {
    vault_root
        .join(".docrun")
        .join("baidu_pan_sync_state.json")
}

fn load_sync_state(vault_root: &Path) -> BaiduSyncStateFile {
    let path = sync_state_path(vault_root);
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_sync_state(vault_root: &Path, state: &BaiduSyncStateFile) -> Result<(), String> {
    let path = sync_state_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建同步状态目录失败: {e}"))?;
    }
    let json =
        serde_json::to_string_pretty(state).map_err(|e| format!("序列化百度同步状态失败: {e}"))?;
    fs::write(path, json).map_err(|e| format!("写入百度同步状态失败: {e}"))
}

fn make_conflict_rel_path(rel: &str) -> String {
    let stamp = now_unix();
    if let Some((stem, ext)) = rel.rsplit_once('.') {
        format!("{stem}.baidu-conflict-{stamp}.{ext}")
    } else {
        format!("{rel}.baidu-conflict-{stamp}")
    }
}

fn baidu_remote_changed(prev: &BaiduSyncRecord, r: &RemoteEntry) -> bool {
    let expected_size = if prev.remote_size > 0 {
        prev.remote_size
    } else {
        prev.local_size
    };
    if prev.remote_fs_id > 0 && r.fs_id > 0 && prev.remote_fs_id != r.fs_id {
        return true;
    }
    if r.size != expected_size {
        return true;
    }
    if prev.remote_meta_verified {
        if !prev.remote_md5.is_empty() && !r.md5.is_empty() && prev.remote_md5 != r.md5 {
            return true;
        }
        if prev.remote_mtime > 0
            && r.server_mtime > 0
            && r.server_mtime.abs_diff(prev.remote_mtime) > 2
        {
            return true;
        }
        false
    } else if prev.remote_fs_id == 0 {
        (!prev.remote_md5.is_empty() && !r.md5.is_empty() && prev.remote_md5 != r.md5)
            || (prev.remote_mtime > 0
                && r.server_mtime > 0
                && r.server_mtime.abs_diff(prev.remote_mtime) > 2)
    } else {
        false
    }
}

/// Bidirectional 3-way incremental sync between local DocRun Vault and Baidu Netdisk via Official OpenAPI.
/// Supports:
/// - True 3-way deletion & rename propagation (remotely deleted notes move safely to `.docrun/trash/`)
/// - Mass-wipe protection when cloud root is freshly switched or empty
/// - Smart semantic JSON merge for RSS, ebook progress/annotations, and saved articles
/// - Batched `filemetas` dlink prefetch & canonical metadata verification (eliminates false conflicts)
/// - Automatic retry on Baidu QPS throttling & incremental sync state checkpointing
pub async fn sync_vault_baidu_pan(
    vault_root: &Path,
    config: &BaiduPanConfig,
) -> Result<BaiduPanSyncReport, String> {
    let remote_root = normalize_baidu_remote_root(&config.remote_root)?;
    let current_scope = remote_root.to_ascii_lowercase();
    let (token, refreshed) = resolve_valid_token(config).await?;
    let client = build_client()?;

    let mut dir_cache: HashSet<String> = HashSet::new();
    let local_files = collect_local_files(vault_root, config.sync_ebook_files)?;
    let remote_files_all = list_remote_files(&client, &token, &remote_root).await?;
    let remote_files: HashMap<String, RemoteEntry> = remote_files_all
        .into_iter()
        .filter(|(rel, _)| should_sync_rel_path(rel, config.sync_ebook_files))
        .collect();

    let mut state = load_sync_state(vault_root);
    // Scope sync baseline to the exact remote directory so switching folders never wipes files
    if !state.remote_scope.is_empty() && state.remote_scope != current_scope {
        state.entries.clear();
    }
    state.remote_scope = current_scope;

    // Prune stale baseline entries that exist on neither side anymore
    let stale_keys: Vec<String> = state
        .entries
        .keys()
        .filter(|k| !local_files.contains_key(*k) && !remote_files.contains_key(*k))
        .cloned()
        .collect();
    for k in stale_keys {
        state.entries.remove(&k);
    }

    // Safety guard: never wipe local vault if a previously populated remote root suddenly looks 100% empty
    let scoped_prev_count = state.entries.len();
    let local_matching_prev = state
        .entries
        .keys()
        .filter(|k| local_files.contains_key(*k))
        .count();
    let guard_remote_wipe =
        should_guard_remote_wipe(remote_files.len(), scoped_prev_count, local_matching_prev);

    let mut all_keys: Vec<String> = local_files
        .keys()
        .chain(remote_files.keys())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    all_keys.sort();

    // First pass: plan per-file 3-way actions so we can batch-prefetch `dlink`s in 1-2 API calls
    struct PlannedItem {
        rel: String,
        action: ThreeWayAction,
        local_bytes: Option<Vec<u8>>,
        local_md5: Option<String>,
    }

    let mut planned: Vec<PlannedItem> = Vec::with_capacity(all_keys.len());
    let mut download_fs_ids: Vec<u64> = Vec::new();

    for rel in all_keys {
        let local = local_files.get(&rel);
        let remote = remote_files.get(&rel);
        let prev = state.entries.get(&rel);

        let (local_bytes, local_md5, local_changed) = match local {
            Some((local_path, local_size, _)) => {
                let bytes =
                    fs::read(local_path).map_err(|e| format!("读取本地文件 {rel} 失败: {e}"))?;
                let md5 = md5_hex(&bytes);
                let changed = match prev {
                    Some(p) => p.local_md5 != md5,
                    None => match remote {
                        Some(r) => r.md5.is_empty() || r.md5 != md5 || r.size != *local_size,
                        None => true,
                    },
                };
                (Some(bytes), Some(md5), changed)
            }
            None => (None, None, prev.is_some()),
        };

        let remote_changed = match remote {
            Some(r) => match prev {
                Some(p) => baidu_remote_changed(p, r),
                None => local_changed,
            },
            None => prev.is_some(),
        };

        let action = decide_three_way_action(
            local.is_some(),
            remote.is_some(),
            prev.is_some(),
            local_changed,
            remote_changed,
            guard_remote_wipe,
        );

        if matches!(
            action,
            ThreeWayAction::DownloadRemote | ThreeWayAction::ResolveDiverged
        ) {
            if let Some(r) = remote {
                if r.fs_id > 0
                    && should_download_book_rel_path(vault_root, &rel, config.sync_ebook_files)
                {
                    download_fs_ids.push(r.fs_id);
                }
            }
        }

        planned.push(PlannedItem {
            rel,
            action,
            local_bytes,
            local_md5,
        });
    }

    let prefetched_dlinks = if !download_fs_ids.is_empty() {
        fetch_baidu_filemetas_batch(&client, &token, &download_fs_ids, true)
            .await
            .unwrap_or_default()
    } else {
        HashMap::new()
    };

    let mut uploaded = 0usize;
    let mut downloaded = 0usize;
    let mut deleted_local = 0usize;
    let mut deleted_remote = 0usize;
    let mut conflicts = 0usize;
    let mut archived_history = 0usize;
    let mut skipped = 0usize;
    let mut details: Vec<String> = Vec::new();
    let mut any_local_changed = false;
    let mut pending_remote_deletes: Vec<(String, String)> = Vec::new();
    let mut uploaded_verify_queue: Vec<(String, u64)> = Vec::new();
    let mut mutations_since_save = 0usize;
    let mut fatal_err: Option<String> = None;

    if guard_remote_wipe {
        details.push(
            "⚠ 安全保护：云端同步目录为空而本地已有历史基线，已拒绝清空本地并改为重新上传".to_string(),
        );
    }

    for item in planned {
        let rel = item.rel;
        let local = local_files.get(&rel);
        let remote = remote_files.get(&rel);
        let remote_path = format!("{remote_root}/{rel}");

        let step_result: Result<(), String> = async {
            match item.action {
                ThreeWayAction::Skip => {
                    if let (Some((_, local_size, local_mtime)), Some(r), Some(local_md5)) =
                        (local, remote, item.local_md5)
                    {
                        let needs_upgrade = state
                            .entries
                            .get(&rel)
                            .map(|p| !p.remote_meta_verified || p.remote_fs_id != r.fs_id)
                            .unwrap_or(true);
                        if needs_upgrade {
                            state.entries.insert(
                                rel.clone(),
                                BaiduSyncRecord {
                                    local_mtime: *local_mtime,
                                    local_size: *local_size,
                                    local_md5,
                                    remote_md5: r.md5.clone(),
                                    remote_mtime: r.server_mtime,
                                    remote_fs_id: r.fs_id,
                                    remote_size: r.size,
                                    remote_meta_verified: true,
                                },
                            );
                        }
                    }
                    skipped += 1;
                }
                ThreeWayAction::UploadLocal => {
                    let Some((_, local_size, local_mtime)) = local else {
                        return Ok(());
                    };
                    let bytes = item.local_bytes.unwrap_or_default();
                    let local_md5 = item.local_md5.unwrap_or_else(|| md5_hex(&bytes));
                    let target_remote_path = remote
                        .map(|r| r.full_path.as_str())
                        .unwrap_or(remote_path.as_str());
                    let wire_bytes =
                        encrypt_for_sync(config.e2ee_passphrase.as_deref(), &bytes)?;
                    let (fs_id, r_md5, r_server_mtime) = upload_remote_file(
                        &client,
                        &token,
                        target_remote_path,
                        &wire_bytes,
                        *local_mtime,
                        &mut dir_cache,
                    )
                    .await?;
                    let is_update = remote.is_some();
                    state.entries.insert(
                        rel.clone(),
                        BaiduSyncRecord {
                            local_mtime: *local_mtime,
                            local_size: *local_size,
                            local_md5,
                            remote_md5: r_md5,
                            remote_mtime: r_server_mtime,
                            remote_fs_id: fs_id,
                            remote_size: *local_size,
                            remote_meta_verified: r_server_mtime > 0,
                        },
                    );
                    if fs_id > 0 {
                        uploaded_verify_queue.push((rel.clone(), fs_id));
                    }
                    uploaded += 1;
                    mutations_since_save += 1;
                    details.push(if is_update {
                        format!("↑ 更新云端 {rel}")
                    } else {
                        format!("↑ 上传 {rel}")
                    });
                }
                ThreeWayAction::DownloadRemote => {
                    let Some(r) = remote else {
                        return Ok(());
                    };
                    if !should_download_book_rel_path(vault_root, &rel, config.sync_ebook_files) {
                        skipped += 1;
                        return Ok(());
                    }
                    let raw_remote_bytes =
                        download_remote_file(&client, &token, r.fs_id, &prefetched_dlinks).await?;
                    let remote_bytes = decrypt_from_sync(
                        config.e2ee_passphrase.as_deref(),
                        &raw_remote_bytes,
                    )?;
                    let remote_dl_md5 = md5_hex(&remote_bytes);
                    if let (Some((_, local_size, local_mtime)), Some(ref local_md5)) =
                        (local, &item.local_md5)
                    {
                        if remote_dl_md5 == *local_md5 {
                            state.entries.insert(
                                rel.clone(),
                                BaiduSyncRecord {
                                    local_mtime: *local_mtime,
                                    local_size: *local_size,
                                    local_md5: local_md5.clone(),
                                    remote_md5: r.md5.clone(),
                                    remote_mtime: r.server_mtime,
                                    remote_fs_id: r.fs_id,
                                    remote_size: r.size,
                                    remote_meta_verified: true,
                                },
                            );
                            skipped += 1;
                            return Ok(());
                        }
                    }
                    let target = vault_root.join(&rel);
                    if let Some(parent) = target.parent() {
                        fs::create_dir_all(parent)
                            .map_err(|e| format!("创建本地目录失败 ({rel}): {e}"))?;
                    }
                    fs::write(&target, &remote_bytes)
                        .map_err(|e| format!("写入本地文件失败 ({rel}): {e}"))?;
                    let mtime = set_file_mtime_unix(&target, effective_remote_mtime(r));
                    state.entries.insert(
                        rel.clone(),
                        BaiduSyncRecord {
                            local_mtime: mtime,
                            local_size: remote_bytes.len() as u64,
                            local_md5: remote_dl_md5,
                            remote_md5: r.md5.clone(),
                            remote_mtime: r.server_mtime,
                            remote_fs_id: r.fs_id,
                            remote_size: r.size,
                            remote_meta_verified: true,
                        },
                    );
                    downloaded += 1;
                    any_local_changed = true;
                    mutations_since_save += 1;
                    details.push(if local.is_some() {
                        format!("↓ 更新本地 {rel}")
                    } else {
                        format!("↓ 下载 {rel}")
                    });
                }
                ThreeWayAction::DeleteLocal => {
                    let removed = safe_delete_local_synced_file(vault_root, &rel)?;
                    state.entries.remove(&rel);
                    if removed {
                        deleted_local += 1;
                        any_local_changed = true;
                        mutations_since_save += 1;
                        let hint = if !rel.starts_with(".docrun/")
                            && rel.to_ascii_lowercase().ends_with(".md")
                        {
                            "（已移入回收站）"
                        } else {
                            ""
                        };
                        details.push(format!("🗑 同步删除本地 {rel}{hint}"));
                    }
                }
                ThreeWayAction::DeleteRemote => {
                    if let Some(r) = remote {
                        pending_remote_deletes.push((rel.clone(), r.full_path.clone()));
                    } else {
                        state.entries.remove(&rel);
                    }
                }
                ThreeWayAction::ResolveDiverged => {
                    let (Some((local_path, local_size, local_mtime)), Some(r)) = (local, remote)
                    else {
                        return Ok(());
                    };
                    let local_bytes = item.local_bytes.unwrap_or_default();
                    let local_md5 = item.local_md5.unwrap_or_else(|| md5_hex(&local_bytes));
                    let remote_ts = effective_remote_mtime(r);
                    let raw_remote_bytes =
                        download_remote_file(&client, &token, r.fs_id, &prefetched_dlinks).await?;
                    let remote_bytes = decrypt_from_sync(
                        config.e2ee_passphrase.as_deref(),
                        &raw_remote_bytes,
                    )?;
                    let remote_dl_md5 = md5_hex(&remote_bytes);

                    if remote_dl_md5 == local_md5 {
                        state.entries.insert(
                            rel.clone(),
                            BaiduSyncRecord {
                                local_mtime: *local_mtime,
                                local_size: *local_size,
                                local_md5,
                                remote_md5: r.md5.clone(),
                                remote_mtime: r.server_mtime,
                                remote_fs_id: r.fs_id,
                                remote_size: r.size,
                                remote_meta_verified: true,
                            },
                        );
                        skipped += 1;
                        return Ok(());
                    }

                    // Smart semantic JSON merge for multi-device RSS / ebook progress / annotations / articles
                    if let Some(merged_bytes) =
                        merge_docrun_metadata_json(&rel, &local_bytes, &remote_bytes)
                    {
                        let merged_md5 = md5_hex(&merged_bytes);
                        let merged_len = merged_bytes.len() as u64;
                        let target_ts = (*local_mtime).max(remote_ts).max(now_unix());

                        let local_updated = merged_md5 != local_md5;
                        if local_updated {
                            fs::write(local_path, &merged_bytes)
                                .map_err(|e| format!("写入合并后的本地状态失败 ({rel}): {e}"))?;
                            let _ = set_file_mtime_unix(local_path, target_ts);
                            any_local_changed = true;
                        }

                        if merged_md5 != remote_dl_md5 {
                            let wire_merged = encrypt_for_sync(
                                config.e2ee_passphrase.as_deref(),
                                &merged_bytes,
                            )?;
                            let (fs_id, r_md5, r_server_mtime) = upload_remote_file(
                                &client,
                                &token,
                                &r.full_path,
                                &wire_merged,
                                target_ts,
                                &mut dir_cache,
                            )
                            .await?;
                            state.entries.insert(
                                rel.clone(),
                                BaiduSyncRecord {
                                    local_mtime: target_ts,
                                    local_size: merged_len,
                                    local_md5: merged_md5,
                                    remote_md5: r_md5,
                                    remote_mtime: r_server_mtime,
                                    remote_fs_id: fs_id,
                                    remote_size: merged_len,
                                    remote_meta_verified: r_server_mtime > 0,
                                },
                            );
                            if fs_id > 0 {
                                uploaded_verify_queue.push((rel.clone(), fs_id));
                            }
                            uploaded += 1;
                            if local_updated {
                                downloaded += 1;
                            }
                        } else {
                            state.entries.insert(
                                rel.clone(),
                                BaiduSyncRecord {
                                    local_mtime: target_ts,
                                    local_size: merged_len,
                                    local_md5: merged_md5,
                                    remote_md5: r.md5.clone(),
                                    remote_mtime: r.server_mtime,
                                    remote_fs_id: r.fs_id,
                                    remote_size: r.size,
                                    remote_meta_verified: true,
                                },
                            );
                            if local_updated {
                                downloaded += 1;
                            }
                        }
                        mutations_since_save += 1;
                        details.push(format!("⇄ 智能合并双端状态 {rel}"));
                        return Ok(());
                    }

                    let effective_strategy = if is_auto_merge_metadata_path(&rel) {
                        SyncConflictStrategy::NewestWins
                    } else {
                        config.conflict_strategy
                    };

                    match effective_strategy {
                        SyncConflictStrategy::NewestWins => {
                            match decide_timestamp_winner(*local_mtime, remote_ts) {
                                TimestampWinner::Remote => {
                                    let archived = archive_overwritten_markdown(
                                        vault_root,
                                        &rel,
                                        &local_bytes,
                                    );
                                    if archived {
                                        archived_history += 1;
                                    }
                                    fs::write(local_path, &remote_bytes)
                                        .map_err(|e| format!("更新本地文件失败 ({rel}): {e}"))?;
                                    let mtime = set_file_mtime_unix(local_path, remote_ts);
                                    state.entries.insert(
                                        rel.clone(),
                                        BaiduSyncRecord {
                                            local_mtime: mtime,
                                            local_size: remote_bytes.len() as u64,
                                            local_md5: remote_dl_md5,
                                            remote_md5: r.md5.clone(),
                                            remote_mtime: r.server_mtime,
                                            remote_fs_id: r.fs_id,
                                            remote_size: r.size,
                                            remote_meta_verified: true,
                                        },
                                    );
                                    downloaded += 1;
                                    any_local_changed = true;
                                    mutations_since_save += 1;
                                    details.push(if archived {
                                        format!("↓ 云端较新，已更新本地 {rel}（本地旧版已存历史）")
                                    } else {
                                        format!("↓ 云端较新，已更新本地 {rel}")
                                    });
                                }
                                TimestampWinner::Local => {
                                    let archived = archive_overwritten_markdown(
                                        vault_root,
                                        &rel,
                                        &remote_bytes,
                                    );
                                    if archived {
                                        archived_history += 1;
                                    }
                                    let wire_local = encrypt_for_sync(
                                        config.e2ee_passphrase.as_deref(),
                                        &local_bytes,
                                    )?;
                                    let (fs_id, r_md5, r_server_mtime) = upload_remote_file(
                                        &client,
                                        &token,
                                        &r.full_path,
                                        &wire_local,
                                        *local_mtime,
                                        &mut dir_cache,
                                    )
                                    .await?;
                                    state.entries.insert(
                                        rel.clone(),
                                        BaiduSyncRecord {
                                            local_mtime: *local_mtime,
                                            local_size: *local_size,
                                            local_md5,
                                            remote_md5: r_md5,
                                            remote_mtime: r_server_mtime,
                                            remote_fs_id: fs_id,
                                            remote_size: *local_size,
                                            remote_meta_verified: r_server_mtime > 0,
                                        },
                                    );
                                    if fs_id > 0 {
                                        uploaded_verify_queue.push((rel.clone(), fs_id));
                                    }
                                    uploaded += 1;
                                    mutations_since_save += 1;
                                    details.push(if archived {
                                        format!("↑ 本地较新，已更新云端 {rel}（云端旧版已存历史）")
                                    } else {
                                        format!("↑ 本地较新，已更新云端 {rel}")
                                    });
                                }
                            }
                        }
                        SyncConflictStrategy::KeepConflict => {
                            let conflict_rel = make_conflict_rel_path(&rel);
                            let conflict_path = vault_root.join(&conflict_rel);
                            if let Some(parent) = conflict_path.parent() {
                                fs::create_dir_all(parent).ok();
                            }
                            fs::write(&conflict_path, &remote_bytes)
                                .map_err(|e| format!("写入冲突副本失败 ({conflict_rel}): {e}"))?;
                            let wire_local = encrypt_for_sync(
                                config.e2ee_passphrase.as_deref(),
                                &local_bytes,
                            )?;
                            let (fs_id, r_md5, r_server_mtime) = upload_remote_file(
                                &client,
                                &token,
                                &r.full_path,
                                &wire_local,
                                *local_mtime,
                                &mut dir_cache,
                            )
                            .await?;
                            state.entries.insert(
                                rel.clone(),
                                BaiduSyncRecord {
                                    local_mtime: *local_mtime,
                                    local_size: *local_size,
                                    local_md5,
                                    remote_md5: r_md5,
                                    remote_mtime: r_server_mtime,
                                    remote_fs_id: fs_id,
                                    remote_size: *local_size,
                                    remote_meta_verified: r_server_mtime > 0,
                                },
                            );
                            if fs_id > 0 {
                                uploaded_verify_queue.push((rel.clone(), fs_id));
                            }
                            conflicts += 1;
                            any_local_changed = true;
                            mutations_since_save += 1;
                            details.push(format!(
                                "⚠ 双端冲突 {rel} → 已保留云端副本 {conflict_rel}"
                            ));
                        }
                    }
                }
            }
            Ok(())
        }
        .await;

        if let Err(err) = step_result {
            fatal_err = Some(err);
            break;
        }

        if mutations_since_save >= 10 {
            let _ = save_sync_state(vault_root, &state);
            mutations_since_save = 0;
        }
    }

    // Execute batched remote deletions (only when the main loop had no fatal error)
    if fatal_err.is_none() && !pending_remote_deletes.is_empty() {
        let paths: Vec<String> = pending_remote_deletes
            .iter()
            .map(|(_, full)| full.clone())
            .collect();
        match delete_remote_files(&client, &token, &paths).await {
            Ok(()) => {
                for (rel, _) in pending_remote_deletes {
                    state.entries.remove(&rel);
                    deleted_remote += 1;
                    details.push(format!("🗑 同步删除云端 {rel}"));
                }
            }
            Err(err) => {
                fatal_err = Some(err);
            }
        }
    }

    // Backfill canonical `filemetas` (`server_mtime`, `md5`, `size`) for newly uploaded files
    // so the next sync has 100% exact cloud metadata matching `listall` with zero false positives.
    if !uploaded_verify_queue.is_empty() {
        let ids: Vec<u64> = uploaded_verify_queue.iter().map(|(_, id)| *id).collect();
        if let Ok(metas) = fetch_baidu_filemetas_batch(&client, &token, &ids, false).await {
            for (rel, fs_id) in uploaded_verify_queue {
                if let (Some(rec), Some(meta)) = (state.entries.get_mut(&rel), metas.get(&fs_id)) {
                    rec.remote_fs_id = meta.fs_id;
                    if !meta.md5.is_empty() {
                        rec.remote_md5 = meta.md5.clone();
                    }
                    if meta.server_mtime > 0 {
                        rec.remote_mtime = meta.server_mtime;
                    }
                    if meta.size > 0 || rec.local_size == 0 {
                        rec.remote_size = meta.size;
                    }
                    rec.remote_meta_verified = true;
                }
            }
        }
    }

    let mut orphan_detected = 0usize;
    let mut orphan_cleaned = 0usize;

    // Post-sync orphan image/asset scan (runs ONLY after all remote & local notes are synced cleanly)
    if fatal_err.is_none() && !guard_remote_wipe {
        let orphan_res = evaluate_post_sync_orphans(vault_root, config.auto_clean_orphans, 15);
        if !orphan_res.cleaned_rel_paths.is_empty() {
            orphan_cleaned = orphan_res.cleaned_rel_paths.len();
            deleted_local += orphan_cleaned;
            let mut cloud_paths: Vec<String> = Vec::new();
            for rel in &orphan_res.cleaned_rel_paths {
                let on_cloud = remote_files.contains_key(rel) || state.entries.contains_key(rel);
                if on_cloud {
                    let p = remote_files
                        .get(rel)
                        .map(|r| r.full_path.clone())
                        .unwrap_or_else(|| format!("{remote_root}/{rel}"));
                    cloud_paths.push(p);
                }
                state.entries.remove(rel);
            }
            let mut cloud_deleted_count = 0usize;
            if !cloud_paths.is_empty() {
                if delete_remote_files(&client, &token, &cloud_paths).await.is_ok() {
                    cloud_deleted_count = cloud_paths.len();
                    deleted_remote += cloud_deleted_count;
                }
            }
            details.push(format!(
                "🧹 同步自动清理孤儿图片/附件 {orphan_cleaned} 个（释放 {}，云端同步删除 {cloud_deleted_count} 个）",
                format_compact_bytes(orphan_res.cleaned_bytes)
            ));
        } else if orphan_res.detected_count > 0 {
            orphan_detected = orphan_res.detected_count;
            details.push(format!(
                "ℹ 检测到 {orphan_detected} 个未引用的孤儿图片/附件（共 {}），可在「设置 → 云同步」一键清理",
                format_compact_bytes(orphan_res.detected_bytes)
            ));
        }
    }

    let _ = save_sync_state(vault_root, &state);
    if any_local_changed {
        let _ = rebuild_vault_index(vault_root);
    }

    if let Some(err) = fatal_err {
        return Err(err);
    }

    let total_deleted = deleted_local + deleted_remote;
    let mut summary = format!("百度网盘同步完成：上传 {uploaded}、下载 {downloaded}");
    if total_deleted > 0 {
        summary.push_str(&format!("、删除 {total_deleted}"));
    }
    if orphan_cleaned > 0 {
        summary.push_str(&format!("、清理孤儿图 {orphan_cleaned}"));
    }
    if archived_history > 0 {
        summary.push_str(&format!("、旧版入历史 {archived_history}"));
    }
    if conflicts > 0 {
        summary.push_str(&format!("、冲突副本 {conflicts}"));
    }
    summary.push_str(&format!("、跳过 {skipped}"));
    if orphan_detected > 0 {
        summary.push_str(&format!("（发现 {orphan_detected} 个孤儿图可清理）"));
    }
    Ok(BaiduPanSyncReport {
        ok: true,
        uploaded,
        downloaded,
        deleted_local,
        deleted_remote,
        orphan_detected,
        orphan_cleaned,
        conflicts,
        skipped,
        summary,
        details: details.into_iter().take(60).collect(),
        refreshed_token: refreshed,
    })
}

fn backup_state_path(vault_root: &Path) -> PathBuf {
    vault_root
        .join(".docrun")
        .join("baidu_pan_backup_state.json")
}

fn load_backup_state(vault_root: &Path) -> BaiduSyncStateFile {
    let path = backup_state_path(vault_root);
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_backup_state(vault_root: &Path, state: &BaiduSyncStateFile) -> Result<(), String> {
    let path = backup_state_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建备份状态目录失败: {e}"))?;
    }
    let json =
        serde_json::to_string_pretty(state).map_err(|e| format!("序列化百度备份状态失败: {e}"))?;
    fs::write(path, json).map_err(|e| format!("写入百度备份状态失败: {e}"))
}

/// Strictly one-way cloud backup (local Vault -> Baidu Netdisk backup directory).
/// Never downloads, never modifies local files, and never touches the bidirectional sync state.
pub async fn backup_vault_baidu_pan(
    vault_root: &Path,
    config: &BaiduPanConfig,
    backup_root: &str,
    timestamped_subfolder: bool,
) -> Result<BaiduPanSyncReport, String> {
    let raw_root = if backup_root.trim().is_empty() {
        "/apps/docrun/Backups"
    } else {
        backup_root.trim()
    };
    let base_root = normalize_baidu_remote_root(raw_root)?;
    let target_root = if timestamped_subfolder {
        format!("{base_root}/{}", format_utc_backup_stamp(now_unix()))
    } else {
        base_root
    };

    let (token, refreshed) = resolve_valid_token(config).await?;
    let client = build_client()?;

    let mut dir_cache: HashSet<String> = HashSet::new();
    let local_files = collect_local_files(vault_root, config.sync_ebook_files)?;

    let mut state = if timestamped_subfolder {
        BaiduSyncStateFile::default()
    } else {
        load_backup_state(vault_root)
    };
    let remote_files: HashMap<String, RemoteEntry> = if timestamped_subfolder {
        HashMap::new()
    } else {
        list_remote_files(&client, &token, &target_root)
            .await
            .unwrap_or_default()
    };

    let mut sorted_keys: Vec<String> = local_files.keys().cloned().collect();
    sorted_keys.sort();

    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut details: Vec<String> = Vec::new();

    for rel in sorted_keys {
        let Some((local_path, local_size, local_mtime)) = local_files.get(&rel) else {
            continue;
        };
        let bytes = fs::read(local_path).map_err(|e| format!("读取本地文件 {rel} 失败: {e}"))?;
        let local_md5 = md5_hex(&bytes);
        let state_key = format!("{target_root}::{rel}");

        if !timestamped_subfolder {
            if let Some(rem) = remote_files.get(&rel) {
                let prev_matches = state
                    .entries
                    .get(&state_key)
                    .map(|p| {
                        p.local_md5 == local_md5
                            && (p.remote_fs_id == 0 || rem.fs_id == 0 || p.remote_fs_id == rem.fs_id)
                    })
                    .unwrap_or(false);
                let direct_matches =
                    !rem.md5.is_empty() && rem.md5 == local_md5 && rem.size == *local_size;
                if prev_matches || direct_matches {
                    if !prev_matches {
                        state.entries.insert(
                            state_key,
                            BaiduSyncRecord {
                                local_mtime: *local_mtime,
                                local_size: *local_size,
                                local_md5,
                                remote_md5: rem.md5.clone(),
                                remote_mtime: rem.server_mtime,
                                remote_fs_id: rem.fs_id,
                                remote_size: rem.size,
                                remote_meta_verified: true,
                            },
                        );
                    }
                    skipped += 1;
                    continue;
                }
            }
        }

        let remote_path = format!("{target_root}/{rel}");
        let (fs_id, r_md5, r_mtime) = upload_remote_file(
            &client,
            &token,
            &remote_path,
            &bytes,
            *local_mtime,
            &mut dir_cache,
        )
        .await?;
        if !timestamped_subfolder {
            state.entries.insert(
                state_key,
                BaiduSyncRecord {
                    local_mtime: *local_mtime,
                    local_size: *local_size,
                    local_md5,
                    remote_md5: r_md5,
                    remote_mtime: r_mtime,
                    remote_fs_id: fs_id,
                    remote_size: *local_size,
                    remote_meta_verified: r_mtime > 0,
                },
            );
        }
        uploaded += 1;
        if details.len() < 40 {
            details.push(format!("↑ 备份 {rel}"));
        }
    }

    if !timestamped_subfolder {
        let _ = save_backup_state(vault_root, &state);
    }

    let summary = format!(
        "百度网盘备份完成（{target_root}）：上传 {uploaded}、跳过 {skipped}"
    );
    Ok(BaiduPanSyncReport {
        ok: true,
        uploaded,
        downloaded: 0,
        deleted_local: 0,
        deleted_remote: 0,
        orphan_detected: 0,
        orphan_cleaned: 0,
        conflicts: 0,
        skipped,
        summary,
        details,
        refreshed_token: refreshed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_md5_rfc1321_vectors() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            md5_hex(b"message digest"),
            "f96b697d7cb7938d525a2f31aaf161d0"
        );
        assert_eq!(
            md5_hex(b"abcdefghijklmnopqrstuvwxyz"),
            "c3fcd3d76192e4007dfb496cca67e13b"
        );
    }

    #[test]
    fn test_baidu_oauth_urls_and_callback_parsing() {
        let code_url = build_baidu_auth_url("TEST_APP_KEY", false).unwrap();
        assert!(code_url.contains("response_type=code"));
        assert!(code_url.contains("client_id=TEST_APP_KEY"));
        assert!(code_url.contains("redirect_uri=oob"));
        assert!(code_url.contains("scope=basic,netdisk"));

        let implicit_url = build_baidu_auth_url("TEST_APP_KEY", true).unwrap();
        assert!(implicit_url.contains("response_type=token"));
        assert!(implicit_url.contains("redirect_uri=oob"));

        let parsed_code = parse_baidu_oauth_callback_url(
            "https://openapi.baidu.com/oauth/2.0/login_success?code=abc123xyz&state=foo",
        );
        assert_eq!(
            parsed_code,
            Some(BaiduOAuthCallbackParsed::AuthCode("abc123xyz".to_string()))
        );

        let parsed_tok = parse_baidu_oauth_callback_url(
            "http://openapi.baidu.com/oauth/2.0/login_success#access_token=126.tok.val&expires_in=2592000&scope=basic+netdisk",
        );
        assert_eq!(
            parsed_tok,
            Some(BaiduOAuthCallbackParsed::ImplicitToken {
                access_token: "126.tok.val".to_string(),
                expires_in: 2_592_000,
                scope: "basic netdisk".to_string(),
            })
        );

        assert_eq!(
            normalize_baidu_remote_root("apps/MyApp/DocRunVault/").unwrap(),
            "/apps/MyApp/DocRunVault"
        );
        assert_eq!(
            strip_remote_root_prefix("/apps/DocRun/Vault/notes/A.md", "/apps/docrun/Vault/"),
            Some("notes/A.md")
        );
        assert_eq!(
            strip_remote_root_prefix(
                "/apps/DocRun/Vault/.docrun/reader/rss_feeds.json",
                "/apps/docrun/vault/"
            ),
            Some(".docrun/reader/rss_feeds.json")
        );
        assert_eq!(
            strip_remote_root_prefix("/apps/Other/Vault/a.md", "/apps/docrun/Vault/"),
            None
        );

        assert!(should_sync_rel_path("notes/rust.md", false));
        assert!(!should_sync_rel_path(
            "notes/rust.baidu-conflict-1797850123.md",
            false
        ));
        assert!(!should_sync_rel_path(
            "notes/rust.conflict-1797850123.md",
            false
        ));
        assert!(!should_sync_rel_path(".docrun/baidu_pan_sync_state.json", false));
        assert!(should_sync_rel_path(".docrun/reader/rss_feeds.json", false));
        assert!(!should_sync_rel_path(".docrun/books/b1/source.epub", false));
        assert!(should_sync_rel_path(".docrun/books/b1/source.epub", true));

        let with_local = RemoteEntry {
            fs_id: 1,
            size: 10,
            md5: "abc".into(),
            local_mtime: 1_700_000_100,
            server_mtime: 1_700_000_999,
            full_path: "/apps/docrun/Vault/a.md".into(),
        };
        assert_eq!(effective_remote_mtime(&with_local), 1_700_000_100);
        let without_local = RemoteEntry {
            local_mtime: 0,
            ..with_local.clone()
        };
        assert_eq!(effective_remote_mtime(&without_local), 1_700_000_999);

        // Unverified legacy record with same fs_id/size should NOT false-positive on server_mtime drift
        let legacy_rec = BaiduSyncRecord {
            local_mtime: 1_700_000_100,
            local_size: 10,
            local_md5: "abc".into(),
            remote_md5: "abc".into(),
            remote_mtime: 1_700_000_100,
            remote_fs_id: 1,
            remote_size: 0,
            remote_meta_verified: false,
        };
        assert!(!baidu_remote_changed(&legacy_rec, &with_local));

        // Verified canonical record detects same-fs_id overwrite via md5 or server_mtime
        let verified_rec = BaiduSyncRecord {
            local_mtime: 1_700_000_100,
            local_size: 10,
            local_md5: "abc".into(),
            remote_md5: "abc".into(),
            remote_mtime: 1_700_000_999,
            remote_fs_id: 1,
            remote_size: 10,
            remote_meta_verified: true,
        };
        assert!(!baidu_remote_changed(&verified_rec, &with_local));
        let modified_same_fsid = RemoteEntry {
            md5: "def".into(),
            server_mtime: 1_700_001_500,
            ..with_local.clone()
        };
        assert!(baidu_remote_changed(&verified_rec, &modified_same_fsid));

        // Relay loopback & Android deep link callback parsing
        let (tok, app_name) = parse_baidu_relay_callback_url(
            "http://127.0.0.1:17396/oauth/baidu/complete?nonce=abc12345&access_token=126.at&refresh_token=127.rt&expires_in=2592000&scope=basic+netdisk&app_name=docrun",
            Some("abc12345"),
        )
        .unwrap();
        assert_eq!(tok.access_token, "126.at");
        assert_eq!(tok.refresh_token, "127.rt");
        assert_eq!(app_name.as_deref(), Some("docrun"));

        assert!(parse_baidu_relay_callback_url(
            "http://127.0.0.1:17396/oauth/baidu/complete?nonce=wrong&access_token=126.at",
            Some("abc12345"),
        )
        .is_err());

        let (mob_tok, mob_app) = parse_baidu_relay_callback_url(
            "docrun://oauth/baidu?nonce=xyz98765&access_token=126.mob&refresh_token=127.mob&app_name=docrun",
            None,
        )
        .unwrap();
        assert_eq!(mob_tok.access_token, "126.mob");
        assert_eq!(mob_app.as_deref(), Some("docrun"));
    }
}

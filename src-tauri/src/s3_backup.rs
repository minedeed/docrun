use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use docrun_vault::{normalize_rel_path, rebuild_vault_index};
use reqwest::Method;
use serde::{Deserialize, Serialize};

use crate::baidu_pan::md5_hex;
use crate::sync_common::{
    archive_overwritten_markdown, decide_three_way_action, decide_timestamp_winner,
    evaluate_post_sync_orphans, format_compact_bytes, format_utc_amz_date_and_stamp,
    format_utc_backup_stamp, is_auto_merge_metadata_path, merge_docrun_metadata_json,
    decrypt_from_sync, encrypt_for_sync, parse_http_date_unix, safe_delete_local_synced_file,
    set_file_mtime_unix, should_download_book_rel_path, should_guard_remote_wipe,
    should_sync_rel_path, SyncConflictStrategy, ThreeWayAction, TimestampWinner,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct S3BackupConfig {
    /// S3 API endpoint URL, e.g. `https://<account_id>.r2.cloudflarestorage.com`,
    /// `https://s3.us-east-1.amazonaws.com`, `https://oss-cn-hangzhou.aliyuncs.com`, `http://127.0.0.1:9000`
    pub endpoint_url: String,
    /// S3 region (`auto` for Cloudflare R2, `us-east-1` for MinIO/AWS, etc.)
    #[serde(default = "default_s3_region")]
    pub region: String,
    /// Target bucket name
    pub bucket: String,
    /// S3 Access Key ID
    pub access_key_id: String,
    /// S3 Secret Access Key
    pub secret_access_key: String,
    /// Optional object key prefix inside the bucket, e.g. `DocRunBackups`
    #[serde(default = "default_s3_prefix")]
    pub prefix: String,
    /// `true` = Path-Style (`https://endpoint/bucket/key`, works for R2 / MinIO / AWS);
    /// `false` = Virtual-Hosted Style (`https://bucket.endpoint/key`, required by Aliyun OSS / Tencent COS).
    #[serde(default = "default_force_path_style")]
    pub force_path_style: bool,
    /// Whether to also include large e-book binaries (`source.epub`, `source.pdf`, etc.)
    #[serde(default)]
    pub sync_ebook_files: bool,
    /// Conflict resolution strategy for bidirectional S3 sync (`newest_wins` by default)
    #[serde(default)]
    pub conflict_strategy: SyncConflictStrategy,
    /// When true, automatically removes purely unreferenced orphan images/assets locally & on cloud after sync
    #[serde(default)]
    pub auto_clean_orphans: bool,
    /// Optional passphrase for client-side AES-256-GCM end-to-end encryption (E2EE)
    #[serde(default)]
    pub e2ee_passphrase: Option<String>,
}

fn default_s3_region() -> String {
    "auto".to_string()
}

fn default_s3_prefix() -> String {
    "DocRunBackups".to_string()
}

fn default_force_path_style() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct S3TestResult {
    pub ok: bool,
    pub status_code: u16,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct S3BackupReport {
    pub ok: bool,
    pub uploaded: usize,
    pub skipped: usize,
    pub summary: String,
    pub details: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct S3SyncReport {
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
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct S3BackupStateFile {
    #[serde(default)]
    entries: BTreeMap<String, S3BackupRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct S3BackupRecord {
    local_mtime: u64,
    local_size: u64,
    local_md5: String,
    remote_etag: String,
    #[serde(default)]
    remote_mtime: u64,
}

#[derive(Debug, Clone)]
struct S3ObjectInfo {
    key: String,
    size: u64,
    etag: String,
    last_modified_unix: u64,
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ============================================================================
// Pure-Rust FIPS 180-4 SHA-256 & RFC 2104 HMAC-SHA256 (zero external deps)
// ============================================================================

pub fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

pub fn hex_lower(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

pub fn sha256_hex(input: &[u8]) -> String {
    hex_lower(&sha256_bytes(input))
}

pub fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256_bytes(key);
        k_block[..32].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut o_key_pad = [0u8; 64];
    let mut i_key_pad = [0u8; 64];
    for i in 0..64 {
        o_key_pad[i] = k_block[i] ^ 0x5c;
        i_key_pad[i] = k_block[i] ^ 0x36;
    }

    let mut inner = Vec::with_capacity(64 + data.len());
    inner.extend_from_slice(&i_key_pad);
    inner.extend_from_slice(data);
    let inner_hash = sha256_bytes(&inner);

    let mut outer = Vec::with_capacity(64 + 32);
    outer.extend_from_slice(&o_key_pad);
    outer.extend_from_slice(&inner_hash);
    sha256_bytes(&outer)
}

// ============================================================================
// AWS Signature Version 4 (SigV4) Request Builder
// ============================================================================

fn aws_uri_encode(input: &str, encode_slash: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric()
            || matches!(ch, '-' | '_' | '.' | '~')
            || (!encode_slash && ch == '/')
        {
            out.push(ch);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn normalize_s3_prefix(raw: &str) -> String {
    raw.trim()
        .trim_matches('/')
        .split('/')
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .collect::<Vec<_>>()
        .join("/")
}

struct ResolvedS3Target {
    scheme: String,
    host_header: String,
    canonical_uri: String,
    full_url: String,
}

fn validate_s3_config(config: &S3BackupConfig) -> Result<reqwest::Url, String> {
    let ep = config.endpoint_url.trim();
    if ep.is_empty() {
        return Err("S3 API 端点 URL 不能为空（例如 https://<account>.r2.cloudflarestorage.com）".to_string());
    }
    let parsed = reqwest::Url::parse(ep).map_err(|_| "S3 端点 URL 格式无效".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("S3 端点仅支持 http:// 或 https:// 协议".to_string());
    }
    if parsed.host_str().unwrap_or("").is_empty() {
        return Err("S3 端点 URL 缺少主机名".to_string());
    }
    if config.bucket.trim().is_empty() {
        return Err("Bucket（存储桶名称）不能为空".to_string());
    }
    if config.access_key_id.trim().is_empty() || config.secret_access_key.trim().is_empty() {
        return Err("请填写完整的 Access Key ID 和 Secret Access Key".to_string());
    }
    Ok(parsed)
}

fn resolve_s3_target(
    endpoint: &reqwest::Url,
    config: &S3BackupConfig,
    object_key: Option<&str>,
    query_params: &[(&str, &str)],
) -> Result<ResolvedS3Target, String> {
    let scheme = endpoint.scheme().to_string();
    let base_host = endpoint
        .host_str()
        .ok_or_else(|| "无效的 S3 端点主机名".to_string())?;
    let port_suffix = match (scheme.as_str(), endpoint.port()) {
        ("http", Some(80)) | ("https", Some(443)) | (_, None) => String::new(),
        (_, Some(p)) => format!(":{p}"),
    };

    let bucket = config.bucket.trim().trim_matches('/');
    let ep_base_path = endpoint.path().trim_matches('/');
    let key_clean = object_key.map(|k| k.trim_start_matches('/')).unwrap_or("");

    let (host_header, raw_path) = if config.force_path_style {
        let mut path = String::new();
        if !ep_base_path.is_empty() {
            path.push('/');
            path.push_str(ep_base_path);
        }
        path.push('/');
        path.push_str(bucket);
        if !key_clean.is_empty() {
            path.push('/');
            path.push_str(key_clean);
        }
        (format!("{base_host}{port_suffix}"), path)
    } else {
        let mut path = String::from("/");
        if !key_clean.is_empty() {
            path.push_str(key_clean);
        }
        (format!("{bucket}.{base_host}{port_suffix}"), path)
    };

    let canonical_uri = aws_uri_encode(&raw_path, false);

    let mut full_url = format!("{scheme}://{host_header}{canonical_uri}");
    if !query_params.is_empty() {
        let qs = build_canonical_query_string(query_params);
        full_url.push('?');
        full_url.push_str(&qs);
    }

    Ok(ResolvedS3Target {
        scheme,
        host_header,
        canonical_uri,
        full_url,
    })
}

fn build_canonical_query_string(params: &[(&str, &str)]) -> String {
    let mut encoded: Vec<(String, String)> = params
        .iter()
        .map(|(k, v)| (aws_uri_encode(k, true), aws_uri_encode(v, true)))
        .collect();
    encoded.sort();
    encoded
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

struct SignedSigV4 {
    amz_date: String,
    payload_sha256: String,
    authorization: String,
}

fn sign_s3_v4(
    method: &str,
    canonical_uri: &str,
    query_params: &[(&str, &str)],
    host_header: &str,
    extra_headers: &[(&str, &str)],
    payload: &[u8],
    region: &str,
    access_key_id: &str,
    secret_access_key: &str,
    unix_secs: u64,
) -> SignedSigV4 {
    let (amz_date, date_stamp) = format_utc_amz_date_and_stamp(unix_secs);
    let payload_sha256 = sha256_hex(payload);
    let eff_region = if region.trim().is_empty() {
        "auto"
    } else {
        region.trim()
    };

    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    headers.insert("host".to_string(), host_header.trim().to_string());
    headers.insert("x-amz-content-sha256".to_string(), payload_sha256.clone());
    headers.insert("x-amz-date".to_string(), amz_date.clone());
    for (k, v) in extra_headers {
        headers.insert(k.to_ascii_lowercase(), v.trim().to_string());
    }

    let mut canonical_headers = String::new();
    let mut signed_headers_list = Vec::with_capacity(headers.len());
    for (k, v) in &headers {
        canonical_headers.push_str(k);
        canonical_headers.push(':');
        canonical_headers.push_str(v);
        canonical_headers.push('\n');
        signed_headers_list.push(k.as_str());
    }
    let signed_headers = signed_headers_list.join(";");
    let canonical_qs = build_canonical_query_string(query_params);

    let canonical_request = format!(
        "{method}\n{canonical_uri}\n{canonical_qs}\n{canonical_headers}\n{signed_headers}\n{payload_sha256}"
    );
    let canonical_request_hash = sha256_hex(canonical_request.as_bytes());
    let credential_scope = format!("{date_stamp}/{eff_region}/s3/aws4_request");
    let string_to_sign =
        format!("AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{canonical_request_hash}");

    let k_secret = format!("AWS4{}", secret_access_key.trim());
    let k_date = hmac_sha256(k_secret.as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, eff_region.as_bytes());
    let k_service = hmac_sha256(&k_region, b"s3");
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex_lower(&hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}",
        access_key_id.trim()
    );

    SignedSigV4 {
        amz_date,
        payload_sha256,
        authorization,
    }
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("DocRun/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("初始化 S3 HTTP 客户端失败: {e}"))
}

fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    Some(decode_xml_entities(xml[start..end].trim()))
}

fn describe_s3_http_error(status: u16, body: &str, force_path_style: bool) -> String {
    let code = extract_xml_tag(body, "Code").unwrap_or_default();
    let msg = extract_xml_tag(body, "Message").unwrap_or_default();
    let hint = match code.as_str() {
        "NoSuchBucket" => "存储桶不存在，请检查 Bucket 名称是否正确。",
        "InvalidAccessKeyId" => "Access Key ID 无效，请核对密钥。",
        "SignatureDoesNotMatch" => "签名校验失败，请核对 Secret Access Key 与 Region（Cloudflare R2 填 auto）。",
        "AccessDenied" => "访问被拒绝，请确认该 API 令牌拥有目标存储桶的对象读写权限。",
        "SecondLevelDomainForbidden" => "该服务商要求使用 Virtual-Hosted 域名模式，请取消勾选「Path-Style 路径模式」。",
        _ if status == 403 && force_path_style => {
            "权限或签名被拒（若使用阿里云 OSS / 腾讯云 COS，请取消勾选「Path-Style 路径模式」重试）。"
        }
        _ => "",
    };
    let mut parts = vec![format!("HTTP {status}")];
    if !code.is_empty() {
        parts.push(code);
    }
    if !msg.is_empty() {
        parts.push(msg);
    }
    if !hint.is_empty() {
        parts.push(hint.to_string());
    }
    parts.join(" · ")
}

/// Parse S3 `ListObjectsV2` XML response into `(objects, next_continuation_token)`.
fn parse_list_objects_v2_xml(xml: &str) -> (Vec<S3ObjectInfo>, Option<String>) {
    let mut out = Vec::new();
    let mut cursor = 0;
    while let Some(start_rel) = xml[cursor..].find("<Contents>") {
        let start = cursor + start_rel + "<Contents>".len();
        let Some(end_rel) = xml[start..].find("</Contents>") else {
            break;
        };
        let block = &xml[start..start + end_rel];
        if let Some(key) = extract_xml_tag(block, "Key") {
            let size = extract_xml_tag(block, "Size")
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            let etag = extract_xml_tag(block, "ETag")
                .unwrap_or_default()
                .trim_matches('"')
                .to_ascii_lowercase();
            let last_modified_unix = extract_xml_tag(block, "LastModified")
                .as_deref()
                .and_then(parse_http_date_unix)
                .unwrap_or(0);
            out.push(S3ObjectInfo {
                key,
                size,
                etag,
                last_modified_unix,
            });
        }
        cursor = start + end_rel + "</Contents>".len();
    }

    let is_truncated = extract_xml_tag(xml, "IsTruncated")
        .map(|v| v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let next_token = if is_truncated {
        extract_xml_tag(xml, "NextContinuationToken").filter(|s| !s.is_empty())
    } else {
        None
    };
    (out, next_token)
}

async fn send_signed_s3(
    client: &reqwest::Client,
    endpoint: &reqwest::Url,
    config: &S3BackupConfig,
    method: Method,
    object_key: Option<&str>,
    query_params: &[(&str, &str)],
    extra_headers: &[(&str, &str)],
    content_type: Option<&str>,
    payload: Vec<u8>,
) -> Result<reqwest::Response, String> {
    let target = resolve_s3_target(endpoint, config, object_key, query_params)?;
    let _ = &target.scheme;
    let signed = sign_s3_v4(
        method.as_str(),
        &target.canonical_uri,
        query_params,
        &target.host_header,
        extra_headers,
        &payload,
        &config.region,
        &config.access_key_id,
        &config.secret_access_key,
        now_unix(),
    );

    let mut req = client
        .request(method, &target.full_url)
        .header("Host", &target.host_header)
        .header("x-amz-date", &signed.amz_date)
        .header("x-amz-content-sha256", &signed.payload_sha256)
        .header("Authorization", &signed.authorization);
    if let Some(ct) = content_type {
        req = req.header("Content-Type", ct);
    }
    for (k, v) in extra_headers {
        req = req.header(*k, *v);
    }
    if !payload.is_empty() {
        req = req.body(payload);
    }
    req.send()
        .await
        .map_err(|e| format!("S3 网络请求失败: {e}"))
}

/// Test S3 bucket connectivity and credentials via signed `ListObjectsV2?max-keys=1`.
pub async fn test_s3_connection(config: &S3BackupConfig) -> Result<S3TestResult, String> {
    let endpoint = validate_s3_config(config)?;
    let client = build_client()?;
    let resp = send_signed_s3(
        &client,
        &endpoint,
        config,
        Method::GET,
        None,
        &[("list-type", "2"), ("max-keys", "1")],
        &[],
        None,
        Vec::new(),
    )
    .await?;

    let status = resp.status().as_u16();
    let body = resp.text().await.unwrap_or_default();
    if (200..300).contains(&status) {
        Ok(S3TestResult {
            ok: true,
            status_code: status,
            message: format!(
                "S3 存储桶连接成功（bucket: {}，region: {}）",
                config.bucket.trim(),
                if config.region.trim().is_empty() {
                    "auto"
                } else {
                    config.region.trim()
                }
            ),
        })
    } else {
        Err(format!(
            "S3 连接失败：{}",
            describe_s3_http_error(status, &body, config.force_path_style)
        ))
    }
}

async fn list_s3_objects(
    client: &reqwest::Client,
    endpoint: &reqwest::Url,
    config: &S3BackupConfig,
    prefix: &str,
) -> Result<HashMap<String, S3ObjectInfo>, String> {
    let mut map = HashMap::new();
    let mut token: Option<String> = None;

    loop {
        let mut params: Vec<(&str, &str)> = vec![("list-type", "2")];
        if !prefix.is_empty() {
            params.push(("prefix", prefix));
        }
        let tok_ref = token.as_deref().unwrap_or("");
        if !tok_ref.is_empty() {
            params.push(("continuation-token", tok_ref));
        }

        let resp = send_signed_s3(
            client,
            endpoint,
            config,
            Method::GET,
            None,
            &params,
            &[],
            None,
            Vec::new(),
        )
        .await?;
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        if !(200..300).contains(&status) {
            return Err(format!(
                "列举 S3 对象失败：{}",
                describe_s3_http_error(status, &body, config.force_path_style)
            ));
        }

        let (items, next_token) = parse_list_objects_v2_xml(&body);
        for item in items {
            map.insert(item.key.clone(), item);
        }
        match next_token {
            Some(t) if !t.is_empty() => token = Some(t),
            _ => break,
        }
    }

    Ok(map)
}

fn should_backup_rel_path(rel: &str, sync_ebook_files: bool) -> bool {
    should_sync_rel_path(rel, sync_ebook_files)
}

fn collect_local_backup_files(
    vault_root: &Path,
    sync_ebook_files: bool,
) -> Result<BTreeMap<String, (PathBuf, u64, u64)>, String> {
    let mut out = BTreeMap::new();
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
                if !should_backup_rel_path(&rel, sync_ebook_files) {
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

fn infer_content_type(rel: &str) -> &'static str {
    let lower = rel.to_ascii_lowercase();
    if lower.ends_with(".md") || lower.ends_with(".markdown") {
        "text/markdown; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".toml") || lower.ends_with(".txt") {
        "text/plain; charset=utf-8"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".pdf") {
        "application/pdf"
    } else if lower.ends_with(".epub") {
        "application/epub+zip"
    } else {
        "application/octet-stream"
    }
}

fn load_s3_backup_state(vault_root: &Path) -> S3BackupStateFile {
    let path = vault_root.join(".docrun").join("s3_backup_state.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_s3_backup_state(vault_root: &Path, state: &S3BackupStateFile) -> Result<(), String> {
    let dir = vault_root.join(".docrun");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("s3_backup_state.json");
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

/// Strictly one-way cloud backup (local Vault -> S3-compatible bucket).
/// Never downloads, never modifies local files, and supports both fast incremental mirroring
/// and timestamped point-in-time snapshot prefixes.
pub async fn backup_vault_s3(
    vault_root: &Path,
    config: &S3BackupConfig,
    timestamped_subfolder: bool,
) -> Result<S3BackupReport, String> {
    let endpoint = validate_s3_config(config)?;
    let client = build_client()?;

    let base_prefix = normalize_s3_prefix(&config.prefix);
    let target_prefix = if timestamped_subfolder {
        let stamp = format_utc_backup_stamp(now_unix());
        if base_prefix.is_empty() {
            stamp
        } else {
            format!("{base_prefix}/{stamp}")
        }
    } else {
        base_prefix
    };

    let local_files = collect_local_backup_files(vault_root, config.sync_ebook_files)?;
    let mut state = if timestamped_subfolder {
        S3BackupStateFile::default()
    } else {
        load_s3_backup_state(vault_root)
    };
    let remote_objects = if timestamped_subfolder {
        HashMap::new()
    } else {
        let list_prefix = if target_prefix.is_empty() {
            String::new()
        } else {
            format!("{target_prefix}/")
        };
        list_s3_objects(&client, &endpoint, config, &list_prefix).await?
    };

    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut details = Vec::new();

    for (rel, (local_path, local_size, local_mtime)) in local_files {
        let object_key = if target_prefix.is_empty() {
            rel.clone()
        } else {
            format!("{target_prefix}/{rel}")
        };
        let bytes = fs::read(&local_path).map_err(|e| format!("读取本地文件 {rel} 失败: {e}"))?;
        let local_md5 = md5_hex(&bytes);
        let state_key = format!("{}::{}::{object_key}", config.bucket.trim(), config.endpoint_url.trim());

        if !timestamped_subfolder {
            if let Some(rem) = remote_objects.get(&object_key) {
                let etag_match = !rem.etag.is_empty() && rem.etag == local_md5 && rem.size == local_size;
                let state_match = state
                    .entries
                    .get(&state_key)
                    .map(|p| p.local_md5 == local_md5 && rem.size == local_size)
                    .unwrap_or(false);
                if etag_match || state_match {
                    if !state_match {
                        state.entries.insert(
                            state_key,
                            S3BackupRecord {
                                local_mtime,
                                local_size,
                                local_md5,
                                remote_etag: rem.etag.clone(),
                                remote_mtime: rem.last_modified_unix,
                            },
                        );
                    }
                    skipped += 1;
                    continue;
                }
            }
        }

        let mtime_str = local_mtime.to_string();
        let resp = send_signed_s3(
            &client,
            &endpoint,
            config,
            Method::PUT,
            Some(&object_key),
            &[],
            &[("x-amz-meta-mtime", mtime_str.as_str())],
            Some(infer_content_type(&rel)),
            bytes,
        )
        .await?;
        let status = resp.status().as_u16();
        let etag = resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .trim_matches('"')
            .to_ascii_lowercase();
        if !(200..300).contains(&status) {
            let body = resp.text().await.unwrap_or_default();
            return Err(format!(
                "上传 S3 对象 {object_key} 失败：{}",
                describe_s3_http_error(status, &body, config.force_path_style)
            ));
        }

        if !timestamped_subfolder {
            state.entries.insert(
                state_key,
                S3BackupRecord {
                    local_mtime,
                    local_size,
                    local_md5,
                    remote_etag: etag,
                    remote_mtime: now_unix(),
                },
            );
        }
        uploaded += 1;
        if details.len() < 40 {
            details.push(format!("↑ 备份 {rel}"));
        }
    }

    if !timestamped_subfolder {
        let _ = save_s3_backup_state(vault_root, &state);
    }

    let target_label = if target_prefix.is_empty() {
        format!("s3://{}", config.bucket.trim())
    } else {
        format!("s3://{}/{target_prefix}", config.bucket.trim())
    };
    let summary = format!("S3 备份完成（{target_label}）：上传 {uploaded}、跳过 {skipped}");
    Ok(S3BackupReport {
        ok: true,
        uploaded,
        skipped,
        summary,
        details,
    })
}

fn load_s3_sync_state(vault_root: &Path) -> S3BackupStateFile {
    let path = vault_root.join(".docrun").join("s3_sync_state.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_s3_sync_state(vault_root: &Path, state: &S3BackupStateFile) -> Result<(), String> {
    let dir = vault_root.join(".docrun");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("s3_sync_state.json");
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

fn make_s3_conflict_rel_path(rel: &str) -> String {
    let stamp = now_unix();
    if let Some((stem, ext)) = rel.rsplit_once('.') {
        format!("{stem}.s3-conflict-{stamp}.{ext}")
    } else {
        format!("{rel}.s3-conflict-{stamp}")
    }
}

async fn download_s3_object(
    client: &reqwest::Client,
    endpoint: &reqwest::Url,
    config: &S3BackupConfig,
    object_key: &str,
    fallback_mtime: u64,
    fallback_etag: &str,
) -> Result<(Vec<u8>, u64, String), String> {
    let resp = send_signed_s3(
        client,
        endpoint,
        config,
        Method::GET,
        Some(object_key),
        &[],
        &[],
        None,
        Vec::new(),
    )
    .await?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "下载 S3 对象 {object_key} 失败：{}",
            describe_s3_http_error(status, &body, config.force_path_style)
        ));
    }

    let meta_mtime = resp
        .headers()
        .get("x-amz-meta-mtime")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(0);
    let header_lm = resp
        .headers()
        .get("last-modified")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_http_date_unix)
        .unwrap_or(0);
    let effective_mtime = if meta_mtime > 0 {
        meta_mtime
    } else if header_lm > 0 {
        header_lm
    } else {
        fallback_mtime
    };

    let etag = resp
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim_matches('"').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_etag.to_string());

    let raw_bytes = resp
        .bytes()
        .await
        .map(|b| b.to_vec())
        .map_err(|e| format!("读取 S3 下载内容失败 ({object_key}): {e}"))?;
    let bytes = decrypt_from_sync(config.e2ee_passphrase.as_deref(), &raw_bytes)?;

    Ok((bytes, effective_mtime, etag))
}

async fn upload_s3_object(
    client: &reqwest::Client,
    endpoint: &reqwest::Url,
    config: &S3BackupConfig,
    rel: &str,
    object_key: &str,
    bytes: Vec<u8>,
    local_mtime: u64,
) -> Result<(String, u64), String> {
    let payload = encrypt_for_sync(config.e2ee_passphrase.as_deref(), &bytes)?;
    let mtime_str = local_mtime.to_string();
    let resp = send_signed_s3(
        client,
        endpoint,
        config,
        Method::PUT,
        Some(object_key),
        &[],
        &[("x-amz-meta-mtime", mtime_str.as_str())],
        Some(infer_content_type(rel)),
        payload,
    )
    .await?;
    let status = resp.status().as_u16();
    let etag = resp
        .headers()
        .get("etag")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim_matches('"')
        .to_ascii_lowercase();
    let server_lm = resp
        .headers()
        .get("last-modified")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_http_date_unix)
        .unwrap_or_else(now_unix);
    if !(200..300).contains(&status) {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "上传 S3 对象 {object_key} 失败：{}",
            describe_s3_http_error(status, &body, config.force_path_style)
        ));
    }
    Ok((etag, server_lm))
}

async fn delete_s3_object(
    client: &reqwest::Client,
    endpoint: &reqwest::Url,
    config: &S3BackupConfig,
    object_key: &str,
) -> Result<(), String> {
    let resp = send_signed_s3(
        client,
        endpoint,
        config,
        Method::DELETE,
        Some(object_key),
        &[],
        &[],
        None,
        Vec::new(),
    )
    .await?;
    let status = resp.status().as_u16();
    if matches!(status, 200 | 202 | 204 | 404) {
        return Ok(());
    }
    let body = resp.text().await.unwrap_or_default();
    Err(format!(
        "删除 S3 对象 {object_key} 失败：{}",
        describe_s3_http_error(status, &body, config.force_path_style)
    ))
}

fn s3_remote_changed(prev: &S3BackupRecord, rem: &S3ObjectInfo) -> bool {
    if rem.size != prev.local_size {
        return true;
    }
    // When both ETags are available, S3/R2 ETag is immutable & exact — never trigger false
    // positives from client vs server clock skew on `LastModified`!
    if !rem.etag.is_empty() && !prev.remote_etag.is_empty() {
        return prev.remote_etag != rem.etag;
    }
    prev.remote_mtime > 0
        && rem.last_modified_unix > 0
        && rem.last_modified_unix.abs_diff(prev.remote_mtime) > 2
}

/// Bidirectional 3-way incremental sync between local DocRun Vault and an S3-compatible bucket.
/// Supports safe deletion & rename propagation, smart JSON merge for RSS/books/articles,
/// ETag-authoritative change detection (immune to client clock skew), and mass-wipe protection.
pub async fn sync_vault_s3(
    vault_root: &Path,
    config: &S3BackupConfig,
    sync_prefix_raw: &str,
) -> Result<S3SyncReport, String> {
    let endpoint = validate_s3_config(config)?;
    let client = build_client()?;

    let raw = if sync_prefix_raw.trim().is_empty() {
        "DocRunVault"
    } else {
        sync_prefix_raw.trim()
    };
    let sync_prefix = normalize_s3_prefix(raw);
    let list_prefix = if sync_prefix.is_empty() {
        String::new()
    } else {
        format!("{sync_prefix}/")
    };
    let scope_prefix = format!(
        "{}::{}::{list_prefix}",
        config.bucket.trim(),
        config.endpoint_url.trim()
    );

    let local_files = collect_local_backup_files(vault_root, config.sync_ebook_files)?;
    let remote_raw = list_s3_objects(&client, &endpoint, config, &list_prefix).await?;
    let mut remote_files: HashMap<String, S3ObjectInfo> = HashMap::new();
    for (full_key, obj) in remote_raw {
        let rel_raw = if list_prefix.is_empty() {
            full_key.as_str()
        } else if let Some(rest) = full_key.strip_prefix(&list_prefix) {
            rest
        } else {
            continue;
        };
        if rel_raw.is_empty() || rel_raw.ends_with('/') {
            continue;
        }
        let Ok(rel) = normalize_rel_path(Path::new(rel_raw)) else {
            continue;
        };
        if should_backup_rel_path(&rel, config.sync_ebook_files) {
            remote_files.insert(rel, obj);
        }
    }

    let mut state = load_s3_sync_state(vault_root);

    // Prune stale baseline entries within this bucket+prefix that exist on neither side
    let stale_keys: Vec<String> = state
        .entries
        .keys()
        .filter_map(|k| {
            let rel = k.strip_prefix(&scope_prefix)?;
            if !local_files.contains_key(rel) && !remote_files.contains_key(rel) {
                Some(k.clone())
            } else {
                None
            }
        })
        .collect();
    for k in stale_keys {
        state.entries.remove(&k);
    }

    // Mass-wipe guard for this exact bucket + endpoint + prefix
    let scoped_prev_rels: Vec<String> = state
        .entries
        .keys()
        .filter_map(|k| k.strip_prefix(&scope_prefix).map(|s| s.to_string()))
        .collect();
    let local_matching_prev = scoped_prev_rels
        .iter()
        .filter(|rel| local_files.contains_key(*rel))
        .count();
    let guard_remote_wipe =
        should_guard_remote_wipe(remote_files.len(), scoped_prev_rels.len(), local_matching_prev);

    let mut all_keys: Vec<String> = local_files
        .keys()
        .chain(remote_files.keys())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    all_keys.sort();

    let mut uploaded = 0usize;
    let mut downloaded = 0usize;
    let mut deleted_local = 0usize;
    let mut deleted_remote = 0usize;
    let mut conflicts = 0usize;
    let mut archived_history = 0usize;
    let mut skipped = 0usize;
    let mut details: Vec<String> = Vec::new();
    let mut any_local_changed = false;
    let mut mutations_since_save = 0usize;
    let mut fatal_err: Option<String> = None;

    if guard_remote_wipe {
        details.push(
            "⚠ 安全保护：云端 S3 前缀为空而本地已有历史基线，已拒绝清空本地并改为重新上传".to_string(),
        );
    }

    for rel in all_keys {
        let local = local_files.get(&rel);
        let remote = remote_files.get(&rel);
        let object_key = if sync_prefix.is_empty() {
            rel.clone()
        } else {
            format!("{sync_prefix}/{rel}")
        };
        let state_key = format!(
            "{}::{}::{object_key}",
            config.bucket.trim(),
            config.endpoint_url.trim()
        );
        let prev = state.entries.get(&state_key).cloned();

        let step_result: Result<(), String> = async {
            let (local_bytes_opt, local_md5_opt, local_changed) = match local {
                Some((local_path, local_size, _)) => {
                    let bytes =
                        fs::read(local_path).map_err(|e| format!("读取本地文件 {rel} 失败: {e}"))?;
                    let md5 = md5_hex(&bytes);
                    let changed = match &prev {
                        Some(p) => p.local_md5 != md5,
                        None => match remote {
                            Some(rem) => {
                                rem.etag.is_empty() || rem.etag != md5 || rem.size != *local_size
                            }
                            None => true,
                        },
                    };
                    (Some(bytes), Some(md5), changed)
                }
                None => (None, None, prev.is_some()),
            };

            let remote_changed = match remote {
                Some(rem) => match &prev {
                    Some(p) => s3_remote_changed(p, rem),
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

            match action {
                ThreeWayAction::Skip => {
                    if prev.is_none() {
                        if let (Some((_, local_size, local_mtime)), Some(rem), Some(local_md5)) =
                            (local, remote, local_md5_opt)
                        {
                            state.entries.insert(
                                state_key.clone(),
                                S3BackupRecord {
                                    local_mtime: *local_mtime,
                                    local_size: *local_size,
                                    local_md5,
                                    remote_etag: rem.etag.clone(),
                                    remote_mtime: rem.last_modified_unix,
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
                    let bytes = local_bytes_opt.unwrap_or_default();
                    let local_md5 = local_md5_opt.unwrap_or_else(|| md5_hex(&bytes));
                    let (etag, server_lm) = upload_s3_object(
                        &client,
                        &endpoint,
                        config,
                        &rel,
                        &object_key,
                        bytes,
                        *local_mtime,
                    )
                    .await?;
                    state.entries.insert(
                        state_key.clone(),
                        S3BackupRecord {
                            local_mtime: *local_mtime,
                            local_size: *local_size,
                            local_md5,
                            remote_etag: etag,
                            remote_mtime: server_lm,
                        },
                    );
                    uploaded += 1;
                    mutations_since_save += 1;
                    if details.len() < 40 {
                        details.push(if remote.is_some() {
                            format!("↑ 更新云端 {rel}")
                        } else {
                            format!("↑ 上传 {rel}")
                        });
                    }
                }
                ThreeWayAction::DownloadRemote => {
                    let Some(rem) = remote else {
                        return Ok(());
                    };
                    if !should_download_book_rel_path(vault_root, &rel, config.sync_ebook_files) {
                        skipped += 1;
                        return Ok(());
                    }
                    let (remote_bytes, remote_mtime, etag) = download_s3_object(
                        &client,
                        &endpoint,
                        config,
                        &object_key,
                        rem.last_modified_unix,
                        &rem.etag,
                    )
                    .await?;
                    let remote_md5 = md5_hex(&remote_bytes);
                    if let (Some((_, local_size, local_mtime)), Some(ref local_md5)) =
                        (local, &local_md5_opt)
                    {
                        if remote_md5 == *local_md5 {
                            state.entries.insert(
                                state_key.clone(),
                                S3BackupRecord {
                                    local_mtime: *local_mtime,
                                    local_size: *local_size,
                                    local_md5: local_md5.clone(),
                                    remote_etag: etag,
                                    remote_mtime: rem.last_modified_unix,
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
                    let mtime = set_file_mtime_unix(&target, remote_mtime);
                    state.entries.insert(
                        state_key.clone(),
                        S3BackupRecord {
                            local_mtime: mtime,
                            local_size: remote_bytes.len() as u64,
                            local_md5: remote_md5,
                            remote_etag: etag,
                            remote_mtime: rem.last_modified_unix,
                        },
                    );
                    downloaded += 1;
                    any_local_changed = true;
                    mutations_since_save += 1;
                    if details.len() < 40 {
                        details.push(if local.is_some() {
                            format!("↓ 更新本地 {rel}")
                        } else {
                            format!("↓ 下载 {rel}")
                        });
                    }
                }
                ThreeWayAction::DeleteLocal => {
                    let removed = safe_delete_local_synced_file(vault_root, &rel)?;
                    state.entries.remove(&state_key);
                    if removed {
                        deleted_local += 1;
                        any_local_changed = true;
                        mutations_since_save += 1;
                        if details.len() < 40 {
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
                }
                ThreeWayAction::DeleteRemote => {
                    delete_s3_object(&client, &endpoint, config, &object_key).await?;
                    state.entries.remove(&state_key);
                    deleted_remote += 1;
                    mutations_since_save += 1;
                    if details.len() < 40 {
                        details.push(format!("🗑 同步删除云端 {rel}"));
                    }
                }
                ThreeWayAction::ResolveDiverged => {
                    let (Some((local_path, local_size, local_mtime)), Some(rem)) = (local, remote)
                    else {
                        return Ok(());
                    };
                    let local_bytes = local_bytes_opt.unwrap_or_default();
                    let local_md5 = local_md5_opt.unwrap_or_else(|| md5_hex(&local_bytes));
                    let (remote_bytes, remote_mtime, etag) = download_s3_object(
                        &client,
                        &endpoint,
                        config,
                        &object_key,
                        rem.last_modified_unix,
                        &rem.etag,
                    )
                    .await?;
                    let remote_md5 = md5_hex(&remote_bytes);
                    if remote_md5 == local_md5 {
                        state.entries.insert(
                            state_key.clone(),
                            S3BackupRecord {
                                local_mtime: *local_mtime,
                                local_size: *local_size,
                                local_md5,
                                remote_etag: etag,
                                remote_mtime: rem.last_modified_unix,
                            },
                        );
                        skipped += 1;
                        return Ok(());
                    }

                    if let Some(merged_bytes) =
                        merge_docrun_metadata_json(&rel, &local_bytes, &remote_bytes)
                    {
                        let merged_md5 = md5_hex(&merged_bytes);
                        let merged_len = merged_bytes.len() as u64;
                        let target_ts = (*local_mtime).max(remote_mtime).max(now_unix());
                        let local_updated = merged_md5 != local_md5;
                        if local_updated {
                            fs::write(local_path, &merged_bytes)
                                .map_err(|e| format!("写入合并后的本地状态失败 ({rel}): {e}"))?;
                            let _ = set_file_mtime_unix(local_path, target_ts);
                            any_local_changed = true;
                        }
                        if merged_md5 != remote_md5 {
                            let (new_etag, server_lm) = upload_s3_object(
                                &client,
                                &endpoint,
                                config,
                                &rel,
                                &object_key,
                                merged_bytes,
                                target_ts,
                            )
                            .await?;
                            state.entries.insert(
                                state_key.clone(),
                                S3BackupRecord {
                                    local_mtime: target_ts,
                                    local_size: merged_len,
                                    local_md5: merged_md5,
                                    remote_etag: new_etag,
                                    remote_mtime: server_lm,
                                },
                            );
                            uploaded += 1;
                            if local_updated {
                                downloaded += 1;
                            }
                        } else {
                            state.entries.insert(
                                state_key.clone(),
                                S3BackupRecord {
                                    local_mtime: target_ts,
                                    local_size: merged_len,
                                    local_md5: merged_md5,
                                    remote_etag: etag,
                                    remote_mtime: rem.last_modified_unix,
                                },
                            );
                            if local_updated {
                                downloaded += 1;
                            }
                        }
                        mutations_since_save += 1;
                        if details.len() < 40 {
                            details.push(format!("⇄ 智能合并双端状态 {rel}"));
                        }
                        return Ok(());
                    }

                    let effective_strategy = if is_auto_merge_metadata_path(&rel) {
                        SyncConflictStrategy::NewestWins
                    } else {
                        config.conflict_strategy
                    };

                    match effective_strategy {
                        SyncConflictStrategy::NewestWins => {
                            match decide_timestamp_winner(*local_mtime, remote_mtime) {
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
                                    let mtime = set_file_mtime_unix(local_path, remote_mtime);
                                    state.entries.insert(
                                        state_key.clone(),
                                        S3BackupRecord {
                                            local_mtime: mtime,
                                            local_size: remote_bytes.len() as u64,
                                            local_md5: remote_md5,
                                            remote_etag: etag,
                                            remote_mtime: rem.last_modified_unix,
                                        },
                                    );
                                    downloaded += 1;
                                    any_local_changed = true;
                                    mutations_since_save += 1;
                                    if details.len() < 40 {
                                        details.push(if archived {
                                            format!("↓ 云端较新，已更新本地 {rel}（本地旧版已存历史）")
                                        } else {
                                            format!("↓ 云端较新，已更新本地 {rel}")
                                        });
                                    }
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
                                    let (new_etag, server_lm) = upload_s3_object(
                                        &client,
                                        &endpoint,
                                        config,
                                        &rel,
                                        &object_key,
                                        local_bytes,
                                        *local_mtime,
                                    )
                                    .await?;
                                    state.entries.insert(
                                        state_key.clone(),
                                        S3BackupRecord {
                                            local_mtime: *local_mtime,
                                            local_size: *local_size,
                                            local_md5,
                                            remote_etag: new_etag,
                                            remote_mtime: server_lm,
                                        },
                                    );
                                    uploaded += 1;
                                    mutations_since_save += 1;
                                    if details.len() < 40 {
                                        details.push(if archived {
                                            format!("↑ 本地较新，已更新云端 {rel}（云端旧版已存历史）")
                                        } else {
                                            format!("↑ 本地较新，已更新云端 {rel}")
                                        });
                                    }
                                }
                            }
                        }
                        SyncConflictStrategy::KeepConflict => {
                            let conflict_rel = make_s3_conflict_rel_path(&rel);
                            let conflict_path = vault_root.join(&conflict_rel);
                            if let Some(parent) = conflict_path.parent() {
                                fs::create_dir_all(parent).ok();
                            }
                            fs::write(&conflict_path, &remote_bytes)
                                .map_err(|e| format!("写入冲突副本失败 ({conflict_rel}): {e}"))?;
                            let (new_etag, server_lm) = upload_s3_object(
                                &client,
                                &endpoint,
                                config,
                                &rel,
                                &object_key,
                                local_bytes,
                                *local_mtime,
                            )
                            .await?;
                            state.entries.insert(
                                state_key.clone(),
                                S3BackupRecord {
                                    local_mtime: *local_mtime,
                                    local_size: *local_size,
                                    local_md5,
                                    remote_etag: new_etag,
                                    remote_mtime: server_lm,
                                },
                            );
                            conflicts += 1;
                            any_local_changed = true;
                            mutations_since_save += 1;
                            if details.len() < 40 {
                                details.push(format!(
                                    "⚠ 双端冲突 {rel} → 已保留云端副本 {conflict_rel}"
                                ));
                            }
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
            let _ = save_s3_sync_state(vault_root, &state);
            mutations_since_save = 0;
        }
    }

    let mut orphan_detected = 0usize;
    let mut orphan_cleaned = 0usize;

    if fatal_err.is_none() && !guard_remote_wipe {
        let orphan_res = evaluate_post_sync_orphans(vault_root, config.auto_clean_orphans, 15);
        if !orphan_res.cleaned_rel_paths.is_empty() {
            orphan_cleaned = orphan_res.cleaned_rel_paths.len();
            deleted_local += orphan_cleaned;
            let mut cloud_deleted_count = 0usize;
            for rel in &orphan_res.cleaned_rel_paths {
                let object_key = if sync_prefix.is_empty() {
                    rel.clone()
                } else {
                    format!("{sync_prefix}/{rel}")
                };
                let state_key = format!(
                    "{}::{}::{object_key}",
                    config.bucket.trim(),
                    config.endpoint_url.trim()
                );
                let on_cloud =
                    remote_files.contains_key(rel) || state.entries.contains_key(&state_key);
                if on_cloud
                    && delete_s3_object(&client, &endpoint, config, &object_key)
                        .await
                        .is_ok()
                {
                    cloud_deleted_count += 1;
                    deleted_remote += 1;
                }
                state.entries.remove(&state_key);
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

    let _ = save_s3_sync_state(vault_root, &state);
    if any_local_changed {
        let _ = rebuild_vault_index(vault_root);
    }

    if let Some(err) = fatal_err {
        return Err(err);
    }

    let total_deleted = deleted_local + deleted_remote;
    let mut summary = format!("S3 同步完成：上传 {uploaded}、下载 {downloaded}");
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

    Ok(S3SyncReport {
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
        details,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sha256_and_hmac_rfc_vectors() {
        // FIPS 180-4 empty & "abc"
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
        assert_eq!(
            hex_lower(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn test_aws_sigv4_official_s3_get_vector() {
        // Official AWS S3 SigV4 GET Object example (20130524T000000Z = 1369353600)
        // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-examples-using-sdks.html
        let signed = sign_s3_v4(
            "GET",
            "/test.txt",
            &[],
            "examplebucket.s3.amazonaws.com",
            &[("range", "bytes=0-9")],
            b"",
            "us-east-1",
            "AKIAIOSFODNN7EXAMPLE",
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            1_369_353_600,
        );
        assert_eq!(signed.amz_date, "20130524T000000Z");
        assert_eq!(
            signed.authorization,
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
        );
    }

    #[test]
    fn test_s3_target_urls_and_list_xml_parsing() {
        let cfg_r2 = S3BackupConfig {
            endpoint_url: "https://acc123.r2.cloudflarestorage.com".to_string(),
            region: "auto".to_string(),
            bucket: "my-vault".to_string(),
            access_key_id: "AK".to_string(),
            secret_access_key: "SK".to_string(),
            prefix: "DocRunBackups".to_string(),
            force_path_style: true,
            sync_ebook_files: false,
            conflict_strategy: SyncConflictStrategy::default(),
            auto_clean_orphans: false,
            e2ee_passphrase: None,
        };
        let ep = validate_s3_config(&cfg_r2).unwrap();
        let t1 = resolve_s3_target(&ep, &cfg_r2, Some("DocRunBackups/中文 笔记.md"), &[]).unwrap();
        assert_eq!(t1.host_header, "acc123.r2.cloudflarestorage.com");
        assert_eq!(
            t1.canonical_uri,
            "/my-vault/DocRunBackups/%E4%B8%AD%E6%96%87%20%E7%AC%94%E8%AE%B0.md"
        );

        let cfg_oss = S3BackupConfig {
            endpoint_url: "https://oss-cn-hangzhou.aliyuncs.com".to_string(),
            region: "cn-hangzhou".to_string(),
            bucket: "docrun-oss".to_string(),
            force_path_style: false,
            ..cfg_r2
        };
        let ep_oss = validate_s3_config(&cfg_oss).unwrap();
        let t2 = resolve_s3_target(&ep_oss, &cfg_oss, Some("a/b.md"), &[]).unwrap();
        assert_eq!(t2.host_header, "docrun-oss.oss-cn-hangzhou.aliyuncs.com");
        assert_eq!(t2.canonical_uri, "/a/b.md");

        let xml = r#"<ListBucketResult>
            <IsTruncated>true</IsTruncated>
            <NextContinuationToken>tok-2</NextContinuationToken>
            <Contents><Key>DocRunBackups/Welcome.md</Key><Size>42</Size><LastModified>2026-12-21T14:30:00.000Z</LastModified><ETag>"900150983cd24fb0d6963f7d28e17f72"</ETag></Contents>
        </ListBucketResult>"#;
        let (objs, next) = parse_list_objects_v2_xml(xml);
        assert_eq!(objs.len(), 1);
        assert_eq!(objs[0].key, "DocRunBackups/Welcome.md");
        assert_eq!(objs[0].size, 42);
        assert_eq!(objs[0].etag, "900150983cd24fb0d6963f7d28e17f72");
        assert!(objs[0].last_modified_unix > 1_790_000_000);
        assert_eq!(next.as_deref(), Some("tok-2"));

        assert!(!should_backup_rel_path(".docrun/s3_sync_state.json", false));
        assert!(!should_backup_rel_path(".docrun/s3_backup_state.json", false));
        assert!(!should_backup_rel_path("notes/a.s3-conflict-1797850000.md", false));
        assert!(!should_backup_rel_path("notes/a.baidu-conflict-1797850000.md", false));
        assert!(should_backup_rel_path("notes/a.md", false));
        assert!(should_backup_rel_path(".docrun/reader/rss_feeds.json", false));
        assert!(should_backup_rel_path(".docrun/books/b1/progress.json", false));
        assert!(should_backup_rel_path(".docrun/books/b1/source.epub", true));

        // ETag match + size match must NOT trigger false `remote_changed` even with 60s clock skew
        let prev = S3BackupRecord {
            local_mtime: 1_700_000_000,
            local_size: 42,
            local_md5: "900150983cd24fb0d6963f7d28e17f72".into(),
            remote_etag: "900150983cd24fb0d6963f7d28e17f72".into(),
            remote_mtime: 1_700_000_000,
        };
        let same_etag_skewed_lm = S3ObjectInfo {
            key: "DocRunVault/Welcome.md".into(),
            size: 42,
            etag: "900150983cd24fb0d6963f7d28e17f72".into(),
            last_modified_unix: 1_700_000_060,
        };
        assert!(!s3_remote_changed(&prev, &same_etag_skewed_lm));
        let diff_etag = S3ObjectInfo {
            etag: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(),
            ..same_etag_skewed_lm
        };
        assert!(s3_remote_changed(&prev, &diff_etag));
    }
}

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use docrun_vault::{normalize_rel_path, rebuild_vault_index};
use reqwest::Method;
use serde::{Deserialize, Serialize};

use crate::baidu_pan::md5_hex;
use crate::sync_common::{
    archive_overwritten_markdown, decide_three_way_action, decide_timestamp_winner,
    evaluate_post_sync_orphans, format_compact_bytes, format_utc_backup_stamp,
    is_auto_merge_metadata_path, merge_docrun_metadata_json, parse_http_date_unix,
    decrypt_from_sync, encrypt_for_sync, safe_delete_local_synced_file, set_file_mtime_unix,
    should_download_book_rel_path, should_guard_remote_wipe, should_sync_rel_path,
    SyncConflictStrategy, ThreeWayAction, TimestampWinner,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebDavConfig {
    pub endpoint_url: String,
    pub username: String,
    pub password: String,
    /// Optional sub-folder under the WebDAV endpoint, e.g. `DocRunVault`
    #[serde(default)]
    pub remote_root: String,
    /// Whether to also sync e-book binaries (`source.epub`, `source.pdf`, etc.)
    #[serde(default)]
    pub sync_ebook_files: bool,
    /// Conflict resolution strategy (`newest_wins` by default; `keep_conflict` preserves conflict files)
    #[serde(default)]
    pub conflict_strategy: SyncConflictStrategy,
    /// When true, automatically removes purely unreferenced orphan images/assets locally & on cloud after sync
    #[serde(default)]
    pub auto_clean_orphans: bool,
    /// Optional passphrase for client-side AES-256-GCM end-to-end encryption (E2EE)
    #[serde(default)]
    pub e2ee_passphrase: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebDavTestResult {
    pub ok: bool,
    pub status_code: u16,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebDavSyncReport {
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
struct SyncStateFile {
    #[serde(default)]
    remote_scope: String,
    #[serde(default)]
    entries: BTreeMap<String, SyncFileRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SyncFileRecord {
    local_mtime: u64,
    local_size: u64,
    #[serde(default)]
    local_md5: String,
    remote_etag: String,
}

#[derive(Debug, Clone)]
struct RemoteFileInfo {
    rel_path: String,
    etag: String,
    last_modified_unix: u64,
    is_collection: bool,
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("DocRun/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("初始化 WebDAV 客户端失败: {e}"))
}

fn validate_endpoint_url(raw: &str) -> Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("WebDAV 服务器地址不能为空".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "WebDAV URL 格式无效".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("WebDAV 仅支持 http:// 或 https:// 协议".to_string());
    }
    Ok(parsed)
}

fn normalize_remote_root(raw: &str) -> String {
    raw.trim()
        .trim_matches('/')
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
        .collect::<Vec<_>>()
        .join("/")
}

fn encode_uri_segment(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    for b in seg.as_bytes() {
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
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn join_dav_url(base_url: &str, remote_root: &str, rel_path: Option<&str>, is_dir: bool) -> String {
    let mut url = base_url.trim().trim_end_matches('/').to_string();
    let root_clean = normalize_remote_root(remote_root);
    if !root_clean.is_empty() {
        for seg in root_clean.split('/') {
            url.push('/');
            url.push_str(&encode_uri_segment(seg));
        }
    }
    if let Some(rel) = rel_path {
        let trimmed = rel.trim_matches('/');
        if !trimmed.is_empty() {
            for seg in trimmed.split('/') {
                if !seg.is_empty() {
                    url.push('/');
                    url.push_str(&encode_uri_segment(seg));
                }
            }
        }
    }
    if is_dir && !url.ends_with('/') {
        url.push('/');
    }
    url
}

fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

/// Extract text inside XML tags matching local name (ignoring namespace prefixes like `D:` or `d:`).
fn extract_xml_tag_text(block: &str, local_name: &str) -> Option<String> {
    let lower = block.to_ascii_lowercase();
    let target = local_name.to_ascii_lowercase();
    let mut search_from = 0;
    while let Some(lt) = lower[search_from..].find('<') {
        let abs_lt = search_from + lt;
        let rest = &lower[abs_lt + 1..];
        let Some(gt) = rest.find('>') else {
            break;
        };
        let tag_header = rest[..gt].trim();
        let is_close = tag_header.starts_with('/');
        let is_self_close = tag_header.ends_with('/');
        if !is_close {
            let tag_name = tag_header
                .trim_end_matches('/')
                .split_whitespace()
                .next()
                .unwrap_or("");
            let local = tag_name.rsplit(':').next().unwrap_or(tag_name);
            if local == target {
                if is_self_close {
                    return Some(String::new());
                }
                let content_start = abs_lt + 1 + gt + 1;
                // Find matching closing tag </...:local_name> or </local_name>
                let mut close_pos = content_start;
                while let Some(c_lt) = lower[close_pos..].find("</") {
                    let abs_c_lt = close_pos + c_lt;
                    let c_rest = &lower[abs_c_lt + 2..];
                    if let Some(c_gt) = c_rest.find('>') {
                        let c_name = c_rest[..c_gt].trim();
                        let c_local = c_name.rsplit(':').next().unwrap_or(c_name);
                        if c_local == target {
                            let raw = &block[content_start..abs_c_lt];
                            return Some(decode_xml_entities(raw.trim()));
                        }
                        close_pos = abs_c_lt + 2 + c_gt + 1;
                    } else {
                        break;
                    }
                }
            }
        }
        search_from = abs_lt + 1 + gt + 1;
    }
    None
}

fn split_dav_responses(xml: &str) -> Vec<&str> {
    let lower = xml.to_ascii_lowercase();
    let mut blocks = Vec::new();
    let mut cursor = 0;

    while let Some(lt) = lower[cursor..].find('<') {
        let abs_lt = cursor + lt;
        let rest = &lower[abs_lt + 1..];
        let Some(gt) = rest.find('>') else {
            break;
        };
        let header = rest[..gt].trim();
        if !header.starts_with('/') && !header.ends_with('/') {
            let name = header.split_whitespace().next().unwrap_or("");
            let local = name.rsplit(':').next().unwrap_or(name);
            if local == "response" {
                let start = abs_lt;
                let mut end_search = abs_lt + 1 + gt + 1;
                let mut found_end = None;
                while let Some(c_lt) = lower[end_search..].find("</") {
                    let abs_c_lt = end_search + c_lt;
                    let c_rest = &lower[abs_c_lt + 2..];
                    if let Some(c_gt) = c_rest.find('>') {
                        let c_name = c_rest[..c_gt].trim();
                        let c_local = c_name.rsplit(':').next().unwrap_or(c_name);
                        if c_local == "response" {
                            found_end = Some(abs_c_lt + 2 + c_gt + 1);
                            break;
                        }
                        end_search = abs_c_lt + 2 + c_gt + 1;
                    } else {
                        break;
                    }
                }
                if let Some(end) = found_end {
                    blocks.push(&xml[start..end]);
                    cursor = end;
                    continue;
                }
            }
        }
        cursor = abs_lt + 1 + gt + 1;
    }
    blocks
}

fn parse_propfind_xml(xml: &str, base_path_prefix: &str) -> Vec<RemoteFileInfo> {
    let norm_prefix = format!(
        "/{}/",
        base_path_prefix.trim_matches('/')
    )
    .replace("//", "/");
    let mut items = Vec::new();

    for block in split_dav_responses(xml) {
        let Some(href_raw) = extract_xml_tag_text(block, "href") else {
            continue;
        };
        let href_path = if let Ok(url) = reqwest::Url::parse(&href_raw) {
            url.path().to_string()
        } else {
            href_raw.clone()
        };
        let decoded = percent_decode(&href_path);
        let decoded_clean = decoded.trim_end_matches('/');

        let is_collection = extract_xml_tag_text(block, "resourcetype")
            .map(|rt| rt.to_ascii_lowercase().contains("collection"))
            .unwrap_or_else(|| href_path.ends_with('/'));

        let prefix_trimmed = norm_prefix.trim_end_matches('/');
        let rel = if prefix_trimmed.is_empty() {
            decoded_clean.trim_start_matches('/').to_string()
        } else if let Some(rest) = decoded_clean.strip_prefix(prefix_trimmed) {
            rest.trim_start_matches('/').to_string()
        } else {
            continue;
        };

        if rel.is_empty() {
            continue;
        }
        let Ok(rel_norm) = normalize_rel_path(Path::new(&rel)) else {
            continue;
        };

        let last_modified_raw = extract_xml_tag_text(block, "getlastmodified");
        let last_modified_unix = last_modified_raw
            .as_deref()
            .and_then(parse_http_date_unix)
            .unwrap_or(0);
        let etag = extract_xml_tag_text(block, "getetag")
            .or(last_modified_raw)
            .unwrap_or_default()
            .trim_matches('"')
            .to_string();

        items.push(RemoteFileInfo {
            rel_path: rel_norm,
            etag,
            last_modified_unix,
            is_collection,
        });
    }
    items
}

fn is_syncable_rel_path(rel_path: &str, sync_ebook_files: bool) -> bool {
    should_sync_rel_path(rel_path, sync_ebook_files)
}

fn collect_local_sync_files(
    vault_root: &Path,
    sync_ebook_files: bool,
) -> BTreeMap<String, (PathBuf, u64, u64)> {
    fn walk(
        base: &Path,
        dir: &Path,
        sync_ebook_files: bool,
        out: &mut BTreeMap<String, (PathBuf, u64, u64)>,
    ) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            if name.starts_with('.') && name != ".docrun" {
                continue;
            }
            if path.is_dir() {
                // Avoid traversing heavy transient/cache folders inside .docrun
                if let Ok(rel) = path.strip_prefix(base) {
                    if let Ok(rel_str) = normalize_rel_path(rel) {
                        if matches!(
                            rel_str.as_str(),
                            ".docrun/backups"
                                | ".docrun/history"
                                | ".docrun/trash"
                                | ".docrun/reader/images"
                        ) {
                            continue;
                        }
                    }
                }
                walk(base, &path, sync_ebook_files, out);
            } else if path.is_file() {
                if let Ok(rel) = path.strip_prefix(base) {
                    if let Ok(norm) = normalize_rel_path(rel) {
                        if is_syncable_rel_path(&norm, sync_ebook_files) {
                            let meta = fs::metadata(&path).ok();
                            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                            let mtime = meta
                                .and_then(|m| m.modified().ok())
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_secs())
                                .unwrap_or(0);
                            out.insert(norm, (path, mtime, size));
                        }
                    }
                }
            }
        }
    }

    let mut map = BTreeMap::new();
    walk(vault_root, vault_root, sync_ebook_files, &mut map);
    map
}

fn load_sync_state(vault_root: &Path) -> SyncStateFile {
    let path = vault_root.join(".docrun").join("webdav_sync_state.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_sync_state(vault_root: &Path, state: &SyncStateFile) -> Result<(), String> {
    let dir = vault_root.join(".docrun");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("webdav_sync_state.json");
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

async fn ensure_remote_dir(
    client: &reqwest::Client,
    config: &WebDavConfig,
    rel_dir: &str,
    created_cache: &mut HashSet<String>,
) -> Result<(), String> {
    let mkcol = Method::from_bytes(b"MKCOL").map_err(|e| e.to_string())?;
    let clean = rel_dir.trim_matches('/');
    let mut accum = String::new();
    let segments: Vec<&str> = if clean.is_empty() {
        Vec::new()
    } else {
        clean.split('/').filter(|s| !s.is_empty()).collect()
    };

    // Always ensure remote_root itself first
    if !created_cache.contains("__root__") {
        let root_url = join_dav_url(&config.endpoint_url, &config.remote_root, None, true);
        let resp = client
            .request(mkcol.clone(), &root_url)
            .basic_auth(&config.username, Some(&config.password))
            .send()
            .await
            .map_err(|e| format!("创建远程根目录失败: {e}"))?;
        let code = resp.status().as_u16();
        // 201 Created, 405 Method Not Allowed (already exists), 301/200/409 OK for root
        if !matches!(code, 200 | 201 | 204 | 301 | 405) {
            return Err(format!("远程根目录创建失败 (HTTP {code})"));
        }
        created_cache.insert("__root__".to_string());
    }

    for seg in segments {
        if !accum.is_empty() {
            accum.push('/');
        }
        accum.push_str(seg);
        if created_cache.contains(&accum) {
            continue;
        }
        let dir_url = join_dav_url(&config.endpoint_url, &config.remote_root, Some(&accum), true);
        let resp = client
            .request(mkcol.clone(), &dir_url)
            .basic_auth(&config.username, Some(&config.password))
            .send()
            .await
            .map_err(|e| format!("创建远程目录 {accum} 失败: {e}"))?;
        let code = resp.status().as_u16();
        if !matches!(code, 200 | 201 | 204 | 301 | 405) {
            return Err(format!("创建远程目录 {accum} 失败 (HTTP {code})"));
        }
        created_cache.insert(accum.clone());
    }
    Ok(())
}

async fn list_remote_tree(
    client: &reqwest::Client,
    config: &WebDavConfig,
    base_path_prefix: &str,
) -> Result<BTreeMap<String, RemoteFileInfo>, String> {
    let propfind = Method::from_bytes(b"PROPFIND").map_err(|e| e.to_string())?;
    let mut files = BTreeMap::new();
    let mut queue: Vec<Option<String>> = vec![None];
    let mut visited: HashSet<String> = HashSet::new();

    let body = r#"<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:resourcetype/>
    <D:getetag/>
    <D:getlastmodified/>
  </D:prop>
</D:propfind>"#;

    while let Some(dir_rel) = queue.pop() {
        let key = dir_rel.clone().unwrap_or_default();
        if !visited.insert(key.clone()) {
            continue;
        }
        let url = join_dav_url(
            &config.endpoint_url,
            &config.remote_root,
            dir_rel.as_deref(),
            true,
        );
        let resp = client
            .request(propfind.clone(), &url)
            .basic_auth(&config.username, Some(&config.password))
            .header("Depth", "1")
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(body)
            .send()
            .await
            .map_err(|e| format!("读取 WebDAV 目录失败: {e}"))?;

        let code = resp.status().as_u16();
        if code == 404 && dir_rel.is_none() {
            // Remote root not yet created — treat as empty remote
            return Ok(files);
        }
        if !matches!(code, 200 | 207) {
            return Err(format!("WebDAV PROPFIND 返回异常状态码 HTTP {code}"));
        }

        let xml = resp.text().await.map_err(|e| format!("读取响应失败: {e}"))?;
        for item in parse_propfind_xml(&xml, base_path_prefix) {
            if item.rel_path == key {
                continue;
            }
            if item.is_collection {
                // Skip irrelevant dot folders except .docrun
                let top = item.rel_path.split('/').next().unwrap_or("");
                if top.starts_with('.') && top != ".docrun" {
                    continue;
                }
                if !visited.contains(&item.rel_path) {
                    queue.push(Some(item.rel_path));
                }
            } else if is_syncable_rel_path(&item.rel_path, config.sync_ebook_files) {
                files.insert(item.rel_path.clone(), item);
            }
        }
    }

    Ok(files)
}

pub async fn test_webdav_connection(config: &WebDavConfig) -> Result<WebDavTestResult, String> {
    validate_endpoint_url(&config.endpoint_url)?;
    let client = build_client()?;
    let propfind = Method::from_bytes(b"PROPFIND").map_err(|e| e.to_string())?;

    let test_url = join_dav_url(&config.endpoint_url, "", None, true);
    let resp = client
        .request(propfind, &test_url)
        .basic_auth(&config.username, Some(&config.password))
        .header("Depth", "0")
        .send()
        .await
        .map_err(|e| format!("无法连接 WebDAV 服务器: {e}"))?;

    let code = resp.status().as_u16();
    let ok = matches!(code, 200 | 204 | 207);
    let message = match code {
        200 | 204 | 207 => "WebDAV 连接成功，账号鉴权有效".to_string(),
        401 | 403 => "鉴权失败（HTTP 401/403）：请检查用户名与应用专用密码".to_string(),
        404 => "服务器地址不存在（HTTP 404）：请检查 WebDAV 路径".to_string(),
        _ => format!("服务器返回状态码 HTTP {code}"),
    };
    Ok(WebDavTestResult {
        ok,
        status_code: code,
        message,
    })
}

fn make_conflict_rel_path(rel_path: &str) -> String {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Some((stem, ext)) = rel_path.rsplit_once('.') {
        format!("{stem}.conflict-{ts}.{ext}")
    } else {
        format!("{rel_path}.conflict-{ts}")
    }
}

async fn delete_dav_file(
    client: &reqwest::Client,
    config: &WebDavConfig,
    rel: &str,
) -> Result<(), String> {
    let del_url = join_dav_url(&config.endpoint_url, &config.remote_root, Some(rel), false);
    let resp = client
        .delete(&del_url)
        .basic_auth(&config.username, Some(&config.password))
        .send()
        .await
        .map_err(|e| format!("删除 WebDAV 远端文件 {rel} 失败: {e}"))?;
    let code = resp.status().as_u16();
    if matches!(code, 200 | 202 | 204 | 404) {
        return Ok(());
    }
    Err(format!("删除 WebDAV 远端文件 {rel} 失败 (HTTP {code})"))
}

pub async fn sync_vault_webdav(
    vault_root: &Path,
    config: &WebDavConfig,
) -> Result<WebDavSyncReport, String> {
    let parsed = validate_endpoint_url(&config.endpoint_url)?;
    let client = build_client()?;

    let root_clean = normalize_remote_root(&config.remote_root);
    let base_path_prefix = {
        let ep = parsed.path().trim_matches('/');
        match (ep.is_empty(), root_clean.is_empty()) {
            (true, true) => String::new(),
            (false, true) => ep.to_string(),
            (true, false) => root_clean.clone(),
            (false, false) => format!("{ep}/{root_clean}"),
        }
    };
    let current_scope = format!(
        "{}::{}",
        config.endpoint_url.trim().trim_end_matches('/').to_ascii_lowercase(),
        root_clean.to_ascii_lowercase()
    );

    let mut created_dirs = HashSet::new();
    ensure_remote_dir(&client, config, "", &mut created_dirs).await?;

    let local_files = collect_local_sync_files(vault_root, config.sync_ebook_files);
    let remote_files = list_remote_tree(&client, config, &base_path_prefix).await?;
    let mut state = load_sync_state(vault_root);

    if !state.remote_scope.is_empty() && state.remote_scope != current_scope {
        state.entries.clear();
    }
    state.remote_scope = current_scope;

    let stale_keys: Vec<String> = state
        .entries
        .keys()
        .filter(|k| !local_files.contains_key(*k) && !remote_files.contains_key(*k))
        .cloned()
        .collect();
    for k in stale_keys {
        state.entries.remove(&k);
    }

    let scoped_prev_count = state.entries.len();
    let local_matching_prev = state
        .entries
        .keys()
        .filter(|k| local_files.contains_key(*k))
        .count();
    let guard_remote_wipe =
        should_guard_remote_wipe(remote_files.len(), scoped_prev_count, local_matching_prev);

    let mut all_paths: HashSet<String> = HashSet::new();
    for k in local_files.keys() {
        all_paths.insert(k.clone());
    }
    for k in remote_files.keys() {
        all_paths.insert(k.clone());
    }
    let mut sorted_paths: Vec<String> = all_paths.into_iter().collect();
    sorted_paths.sort();

    let mut uploaded = 0usize;
    let mut downloaded = 0usize;
    let mut deleted_local = 0usize;
    let mut deleted_remote = 0usize;
    let mut conflicts = 0usize;
    let mut archived_history = 0usize;
    let mut skipped = 0usize;
    let mut details = Vec::new();
    let mut any_local_changed = false;
    let mut mutations_since_save = 0usize;
    let mut fatal_err: Option<String> = None;

    if guard_remote_wipe {
        details.push(
            "⚠ 安全保护：云端 WebDAV 目录为空而本地已有历史基线，已拒绝清空本地并改为重新上传".to_string(),
        );
    }

    for rel in sorted_paths {
        let local = local_files.get(&rel);
        let remote = remote_files.get(&rel);
        let prev = state.entries.get(&rel).cloned();

        let step_result: Result<(), String> = async {
            let (local_bytes_opt, local_md5_opt, local_changed) = match local {
                Some((local_path, mtime, size)) => {
                    let bytes =
                        fs::read(local_path).map_err(|e| format!("读取本地文件 {rel} 失败: {e}"))?;
                    let md5 = md5_hex(&bytes);
                    let changed = match &prev {
                        Some(p) if !p.local_md5.is_empty() => p.local_md5 != md5,
                        Some(p) => p.local_mtime != *mtime || p.local_size != *size,
                        None => true,
                    };
                    (Some(bytes), Some(md5), changed)
                }
                None => (None, None, prev.is_some()),
            };

            let remote_changed = match remote {
                Some(rem) => match &prev {
                    Some(p) => !rem.etag.is_empty() && !p.remote_etag.is_empty() && p.remote_etag != rem.etag,
                    None => true,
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
                    if let (Some((_, mtime, size)), Some(rem), Some(local_md5)) =
                        (local, remote, local_md5_opt)
                    {
                        if prev.as_ref().map(|p| p.local_md5.is_empty()).unwrap_or(true) {
                            state.entries.insert(
                                rel.clone(),
                                SyncFileRecord {
                                    local_mtime: *mtime,
                                    local_size: *size,
                                    local_md5,
                                    remote_etag: rem.etag.clone(),
                                },
                            );
                        }
                    }
                    skipped += 1;
                }
                ThreeWayAction::UploadLocal => {
                    let Some((_, mtime, size)) = local else {
                        return Ok(());
                    };
                    if let Some(parent) = Path::new(&rel).parent().and_then(|p| p.to_str()) {
                        if !parent.is_empty() {
                            ensure_remote_dir(&client, config, parent, &mut created_dirs).await?;
                        }
                    }
                    let bytes = local_bytes_opt.unwrap_or_default();
                    let local_md5 = local_md5_opt.unwrap_or_else(|| md5_hex(&bytes));
                    let wire_bytes = encrypt_for_sync(config.e2ee_passphrase.as_deref(), &bytes)?;
                    let put_url =
                        join_dav_url(&config.endpoint_url, &config.remote_root, Some(&rel), false);
                    let resp = client
                        .put(&put_url)
                        .basic_auth(&config.username, Some(&config.password))
                        .header("X-OC-Mtime", mtime.to_string())
                        .body(wire_bytes)
                        .send()
                        .await
                        .map_err(|e| format!("上传 {rel} 失败: {e}"))?;
                    if !resp.status().is_success() {
                        return Err(format!("上传 {rel} 失败 (HTTP {})", resp.status().as_u16()));
                    }
                    let fallback_etag = remote.map(|r| r.etag.clone()).unwrap_or_default();
                    let new_etag = resp
                        .headers()
                        .get("etag")
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.trim_matches('"').to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or(fallback_etag);
                    state.entries.insert(
                        rel.clone(),
                        SyncFileRecord {
                            local_mtime: *mtime,
                            local_size: *size,
                            local_md5,
                            remote_etag: new_etag,
                        },
                    );
                    uploaded += 1;
                    mutations_since_save += 1;
                    if details.len() < 40 {
                        details.push(if remote.is_some() {
                            format!("↑ 更新 {rel}")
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
                    let get_url =
                        join_dav_url(&config.endpoint_url, &config.remote_root, Some(&rel), false);
                    let resp = client
                        .get(&get_url)
                        .basic_auth(&config.username, Some(&config.password))
                        .send()
                        .await
                        .map_err(|e| format!("下载 {rel} 失败: {e}"))?;
                    if !resp.status().is_success() {
                        return Err(format!("下载 {rel} 失败 (HTTP {})", resp.status().as_u16()));
                    }
                    let etag = resp
                        .headers()
                        .get("etag")
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.trim_matches('"').to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| rem.etag.clone());
                    let header_ts = resp
                        .headers()
                        .get("last-modified")
                        .and_then(|v| v.to_str().ok())
                        .and_then(parse_http_date_unix)
                        .unwrap_or(0);
                    let remote_ts = if rem.last_modified_unix > 0 {
                        rem.last_modified_unix
                    } else {
                        header_ts
                    };
                    let raw_bytes = resp
                        .bytes()
                        .await
                        .map_err(|e| format!("读取下载内容失败: {e}"))?;
                    let bytes = decrypt_from_sync(config.e2ee_passphrase.as_deref(), &raw_bytes)?;
                    let remote_md5 = md5_hex(&bytes);
                    if let (Some((_, mtime, size)), Some(ref local_md5)) = (local, &local_md5_opt) {
                        if remote_md5 == *local_md5 {
                            state.entries.insert(
                                rel.clone(),
                                SyncFileRecord {
                                    local_mtime: *mtime,
                                    local_size: *size,
                                    local_md5: local_md5.clone(),
                                    remote_etag: etag,
                                },
                            );
                            skipped += 1;
                            return Ok(());
                        }
                    }
                    let dest = vault_root.join(&rel);
                    if let Some(parent) = dest.parent() {
                        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                    }
                    fs::write(&dest, &bytes)
                        .map_err(|e| format!("写入本地文件 {rel} 失败: {e}"))?;
                    let new_mtime = set_file_mtime_unix(&dest, remote_ts);
                    state.entries.insert(
                        rel.clone(),
                        SyncFileRecord {
                            local_mtime: new_mtime,
                            local_size: bytes.len() as u64,
                            local_md5: remote_md5,
                            remote_etag: etag,
                        },
                    );
                    downloaded += 1;
                    any_local_changed = true;
                    mutations_since_save += 1;
                    if details.len() < 40 {
                        details.push(if local.is_some() {
                            format!("↓ 拉取 {rel}")
                        } else {
                            format!("↓ 下载 {rel}")
                        });
                    }
                }
                ThreeWayAction::DeleteLocal => {
                    let removed = safe_delete_local_synced_file(vault_root, &rel)?;
                    state.entries.remove(&rel);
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
                    delete_dav_file(&client, config, &rel).await?;
                    state.entries.remove(&rel);
                    deleted_remote += 1;
                    mutations_since_save += 1;
                    if details.len() < 40 {
                        details.push(format!("🗑 同步删除云端 {rel}"));
                    }
                }
                ThreeWayAction::ResolveDiverged => {
                    let (Some((local_path, mtime, size)), Some(rem)) = (local, remote) else {
                        return Ok(());
                    };
                    let local_bytes = local_bytes_opt.unwrap_or_default();
                    let local_md5 = local_md5_opt.unwrap_or_else(|| md5_hex(&local_bytes));
                    let get_url =
                        join_dav_url(&config.endpoint_url, &config.remote_root, Some(&rel), false);
                    let resp = client
                        .get(&get_url)
                        .basic_auth(&config.username, Some(&config.password))
                        .send()
                        .await
                        .map_err(|e| format!("冲突检查下载 {rel} 失败: {e}"))?;
                    if !resp.status().is_success() {
                        return Err(format!(
                            "冲突检查失败 {rel} (HTTP {})",
                            resp.status().as_u16()
                        ));
                    }
                    let header_ts = resp
                        .headers()
                        .get("last-modified")
                        .and_then(|v| v.to_str().ok())
                        .and_then(parse_http_date_unix)
                        .unwrap_or(0);
                    let remote_ts = if rem.last_modified_unix > 0 {
                        rem.last_modified_unix
                    } else {
                        header_ts
                    };
                    let raw_remote_bytes = resp.bytes().await.map_err(|e| e.to_string())?;
                    let remote_bytes =
                        decrypt_from_sync(config.e2ee_passphrase.as_deref(), &raw_remote_bytes)?;
                    let remote_md5 = md5_hex(&remote_bytes);

                    if remote_md5 == local_md5 {
                        state.entries.insert(
                            rel.clone(),
                            SyncFileRecord {
                                local_mtime: *mtime,
                                local_size: *size,
                                local_md5,
                                remote_etag: rem.etag.clone(),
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
                        let now_secs = SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .map(|d| d.as_secs())
                            .unwrap_or(0);
                        let target_ts = (*mtime).max(remote_ts).max(now_secs);
                        let local_updated = merged_md5 != local_md5;
                        if local_updated {
                            fs::write(local_path, &merged_bytes).map_err(|e| e.to_string())?;
                            let _ = set_file_mtime_unix(local_path, target_ts);
                            any_local_changed = true;
                        }
                        if merged_md5 != remote_md5 {
                            let put_url = join_dav_url(
                                &config.endpoint_url,
                                &config.remote_root,
                                Some(&rel),
                                false,
                            );
                            let wire_merged =
                                encrypt_for_sync(config.e2ee_passphrase.as_deref(), &merged_bytes)?;
                            let put_resp = client
                                .put(&put_url)
                                .basic_auth(&config.username, Some(&config.password))
                                .header("X-OC-Mtime", target_ts.to_string())
                                .body(wire_merged)
                                .send()
                                .await
                                .map_err(|e| format!("上传合并状态 {rel} 失败: {e}"))?;
                            if !put_resp.status().is_success() {
                                return Err(format!(
                                    "上传合并状态 {rel} 失败 (HTTP {})",
                                    put_resp.status().as_u16()
                                ));
                            }
                            let new_etag = put_resp
                                .headers()
                                .get("etag")
                                .and_then(|v| v.to_str().ok())
                                .map(|s| s.trim_matches('"').to_string())
                                .filter(|s| !s.is_empty())
                                .unwrap_or_else(|| rem.etag.clone());
                            state.entries.insert(
                                rel.clone(),
                                SyncFileRecord {
                                    local_mtime: target_ts,
                                    local_size: merged_len,
                                    local_md5: merged_md5,
                                    remote_etag: new_etag,
                                },
                            );
                            uploaded += 1;
                            if local_updated {
                                downloaded += 1;
                            }
                        } else {
                            state.entries.insert(
                                rel.clone(),
                                SyncFileRecord {
                                    local_mtime: target_ts,
                                    local_size: merged_len,
                                    local_md5: merged_md5,
                                    remote_etag: rem.etag.clone(),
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
                            match decide_timestamp_winner(*mtime, remote_ts) {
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
                                        .map_err(|e| e.to_string())?;
                                    let new_mtime = set_file_mtime_unix(local_path, remote_ts);
                                    state.entries.insert(
                                        rel.clone(),
                                        SyncFileRecord {
                                            local_mtime: new_mtime,
                                            local_size: remote_bytes.len() as u64,
                                            local_md5: remote_md5,
                                            remote_etag: rem.etag.clone(),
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
                                    let put_url = join_dav_url(
                                        &config.endpoint_url,
                                        &config.remote_root,
                                        Some(&rel),
                                        false,
                                    );
                                    let wire_local = encrypt_for_sync(
                                        config.e2ee_passphrase.as_deref(),
                                        &local_bytes,
                                    )?;
                                    let put_resp = client
                                        .put(&put_url)
                                        .basic_auth(&config.username, Some(&config.password))
                                        .header("X-OC-Mtime", mtime.to_string())
                                        .body(wire_local)
                                        .send()
                                        .await
                                        .map_err(|e| format!("上传较新版本 {rel} 失败: {e}"))?;
                                    if !put_resp.status().is_success() {
                                        return Err(format!(
                                            "上传较新版本 {rel} 失败 (HTTP {})",
                                            put_resp.status().as_u16()
                                        ));
                                    }
                                    let new_etag = put_resp
                                        .headers()
                                        .get("etag")
                                        .and_then(|v| v.to_str().ok())
                                        .map(|s| s.trim_matches('"').to_string())
                                        .filter(|s| !s.is_empty())
                                        .unwrap_or_else(|| rem.etag.clone());
                                    state.entries.insert(
                                        rel.clone(),
                                        SyncFileRecord {
                                            local_mtime: *mtime,
                                            local_size: *size,
                                            local_md5,
                                            remote_etag: new_etag,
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
                            let conflict_rel = make_conflict_rel_path(&rel);
                            let conflict_full = vault_root.join(&conflict_rel);
                            if let Some(parent) = conflict_full.parent() {
                                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                            }
                            fs::write(&conflict_full, &remote_bytes).map_err(|e| e.to_string())?;
                            state.entries.insert(
                                rel.clone(),
                                SyncFileRecord {
                                    local_mtime: *mtime,
                                    local_size: *size,
                                    local_md5,
                                    remote_etag: rem.etag.clone(),
                                },
                            );
                            conflicts += 1;
                            any_local_changed = true;
                            mutations_since_save += 1;
                            if details.len() < 40 {
                                details.push(format!("⚠ 冲突副本 {conflict_rel}"));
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
            let _ = save_sync_state(vault_root, &state);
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
                let on_cloud = remote_files.contains_key(rel) || state.entries.contains_key(rel);
                if on_cloud && delete_dav_file(&client, config, rel).await.is_ok() {
                    cloud_deleted_count += 1;
                    deleted_remote += 1;
                }
                state.entries.remove(rel);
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
    let mut summary = format!("WebDAV 同步完成：上传 {uploaded}，下载 {downloaded}");
    if total_deleted > 0 {
        summary.push_str(&format!("，删除 {total_deleted}"));
    }
    if orphan_cleaned > 0 {
        summary.push_str(&format!("，清理孤儿图 {orphan_cleaned}"));
    }
    if archived_history > 0 {
        summary.push_str(&format!("，旧版入历史 {archived_history}"));
    }
    if conflicts > 0 {
        summary.push_str(&format!("，冲突副本 {conflicts}"));
    }
    summary.push_str(&format!("，跳过 {skipped}"));
    if orphan_detected > 0 {
        summary.push_str(&format!("（发现 {orphan_detected} 个孤儿图可清理）"));
    }
    Ok(WebDavSyncReport {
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

fn load_backup_state(vault_root: &Path) -> SyncStateFile {
    let path = vault_root.join(".docrun").join("webdav_backup_state.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_backup_state(vault_root: &Path, state: &SyncStateFile) -> Result<(), String> {
    let dir = vault_root.join(".docrun");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("webdav_backup_state.json");
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

/// Strictly one-way cloud backup (local Vault -> WebDAV backup folder).
/// Never downloads, never modifies local files, and never interferes with bidirectional sync state.
pub async fn backup_vault_webdav(
    vault_root: &Path,
    config: &WebDavConfig,
    backup_root: &str,
    timestamped_subfolder: bool,
) -> Result<WebDavSyncReport, String> {
    let parsed = validate_endpoint_url(&config.endpoint_url)?;
    let client = build_client()?;

    let raw_root = if backup_root.trim().is_empty() {
        "DocRunBackups"
    } else {
        backup_root.trim()
    };
    let clean_base = normalize_remote_root(raw_root);
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let target_root = if timestamped_subfolder {
        let stamp = format_utc_backup_stamp(now_secs);
        if clean_base.is_empty() {
            stamp
        } else {
            format!("{clean_base}/{stamp}")
        }
    } else {
        clean_base
    };

    let backup_cfg = WebDavConfig {
        endpoint_url: config.endpoint_url.clone(),
        username: config.username.clone(),
        password: config.password.clone(),
        remote_root: target_root.clone(),
        sync_ebook_files: config.sync_ebook_files,
        conflict_strategy: config.conflict_strategy,
        auto_clean_orphans: false,
        e2ee_passphrase: config.e2ee_passphrase.clone(),
    };

    let base_path_prefix = {
        let ep = parsed.path().trim_matches('/');
        match (ep.is_empty(), target_root.is_empty()) {
            (true, true) => String::new(),
            (false, true) => ep.to_string(),
            (true, false) => target_root.clone(),
            (false, false) => format!("{ep}/{target_root}"),
        }
    };

    let mut created_dirs = HashSet::new();
    ensure_remote_dir(&client, &backup_cfg, "", &mut created_dirs).await?;

    let local_files = collect_local_sync_files(vault_root, backup_cfg.sync_ebook_files);
    let mut state = if timestamped_subfolder {
        SyncStateFile::default()
    } else {
        load_backup_state(vault_root)
    };
    let remote_files = if timestamped_subfolder {
        BTreeMap::new()
    } else {
        list_remote_tree(&client, &backup_cfg, &base_path_prefix)
            .await
            .unwrap_or_default()
    };

    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut details = Vec::new();

    for (rel, (local_path, mtime, size)) in local_files {
        let state_key = format!("{target_root}::{rel}");
        if !timestamped_subfolder {
            if let Some(rem) = remote_files.get(&rel) {
                if let Some(prev) = state.entries.get(&state_key) {
                    if prev.local_mtime == mtime
                        && prev.local_size == size
                        && (prev.remote_etag.is_empty()
                            || rem.etag.is_empty()
                            || prev.remote_etag == rem.etag)
                    {
                        skipped += 1;
                        continue;
                    }
                }
            }
        }

        if let Some(parent) = Path::new(&rel).parent().and_then(|p| p.to_str()) {
            if !parent.is_empty() {
                ensure_remote_dir(&client, &backup_cfg, parent, &mut created_dirs).await?;
            }
        }
        let bytes = fs::read(&local_path).map_err(|e| format!("读取本地文件 {rel} 失败: {e}"))?;
        let local_md5 = md5_hex(&bytes);
        let put_url = join_dav_url(
            &backup_cfg.endpoint_url,
            &backup_cfg.remote_root,
            Some(&rel),
            false,
        );
        let resp = client
            .put(&put_url)
            .basic_auth(&backup_cfg.username, Some(&backup_cfg.password))
            .header("X-OC-Mtime", mtime.to_string())
            .body(bytes)
            .send()
            .await
            .map_err(|e| format!("备份上传 {rel} 失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "备份上传 {rel} 失败 (HTTP {})",
                resp.status().as_u16()
            ));
        }
        let new_etag = resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .trim_matches('"')
            .to_string();
        if !timestamped_subfolder {
            state.entries.insert(
                state_key,
                SyncFileRecord {
                    local_mtime: mtime,
                    local_size: size,
                    local_md5,
                    remote_etag: new_etag,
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

    let label = if target_root.is_empty() {
        "/"
    } else {
        target_root.as_str()
    };
    let summary = format!("WebDAV 备份完成（{label}）：上传 {uploaded}，跳过 {skipped}");
    Ok(WebDavSyncReport {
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
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_propfind_xml_and_uri_helpers() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/dav/DocRunVault/</d:href>
    <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/DocRunVault/Welcome.md</d:href>
    <d:propstat><d:prop><d:resourcetype/><d:getetag>"abc-123"</d:getetag><d:getlastmodified>Mon, 21 Dec 2026 14:30:00 GMT</d:getlastmodified></d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/DocRunVault/notes/%E6%B5%8B%E8%AF%95.md</d:href>
    <d:propstat><d:prop><d:resourcetype/><d:getetag>"def-456"</d:getetag></d:prop></d:propstat>
  </d:response>
</d:multistatus>"#;

        let items = parse_propfind_xml(xml, "dav/DocRunVault");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].rel_path, "Welcome.md");
        assert_eq!(items[0].etag, "abc-123");
        assert!(items[0].last_modified_unix > 1_790_000_000);
        assert_eq!(items[1].rel_path, "notes/测试.md");
        assert_eq!(items[1].etag, "def-456");

        assert!(is_syncable_rel_path("notes/测试.md", false));
        assert!(!is_syncable_rel_path("notes/测试.conflict-1797850000.md", false));
        assert!(!is_syncable_rel_path(
            "notes/测试.baidu-conflict-1797850000.md",
            false
        ));
        assert!(is_syncable_rel_path("assets/img.png", false));
        assert!(is_syncable_rel_path(".docrun/reader/rss_feeds.json", false));
        assert!(is_syncable_rel_path(".docrun/books/b1/progress.json", false));
        assert!(is_syncable_rel_path(".docrun/books/b1/source.epub", true));
        assert!(!is_syncable_rel_path(".docrun/index.db", true));
        assert!(!is_syncable_rel_path(".git/config", true));
    }
}

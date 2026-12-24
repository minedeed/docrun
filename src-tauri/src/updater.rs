use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

pub const GITHUB_REPO: &str = "minedeed/docrun";
pub const BUILTIN_GITHUB_MIRROR: &str = "https://github.godloveus.cn.eu.org";
pub const UPDATE_PROGRESS_EVENT: &str = "app://update-progress";

/// Lightweight zero-dependency streaming SHA-256 implementation (FIPS 180-4)
/// used to verify downloaded release artifacts against `SHA256SUMS.txt`.
pub struct Sha256 {
    state: [u32; 8],
    buffer: [u8; 64],
    buf_len: usize,
    total_bits: u64,
}

impl Sha256 {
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

    pub fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
                0x1f83d9ab, 0x5be0cd19,
            ],
            buffer: [0u8; 64],
            buf_len: 0,
            total_bits: 0,
        }
    }

    fn compress(state: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            let j = i * 4;
            w[i] = u32::from_be_bytes([block[j], block[j + 1], block[j + 2], block[j + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_bits = self.total_bits.wrapping_add((data.len() as u64) * 8);
        if self.buf_len > 0 {
            let need = 64 - self.buf_len;
            let take = need.min(data.len());
            self.buffer[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buffer;
                Self::compress(&mut self.state, &block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            Self::compress(&mut self.state, &block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buffer[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize_hex(mut self) -> String {
        self.buffer[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            for b in &mut self.buffer[self.buf_len..64] {
                *b = 0;
            }
            let block = self.buffer;
            Self::compress(&mut self.state, &block);
            self.buf_len = 0;
        }
        for b in &mut self.buffer[self.buf_len..56] {
            *b = 0;
        }
        self.buffer[56..64].copy_from_slice(&self.total_bits.to_be_bytes());
        let block = self.buffer;
        Self::compress(&mut self.state, &block);

        let mut out = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write;
            let _ = write!(&mut out, "{word:08x}");
        }
        out
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: u64,
    #[serde(default)]
    pub expected_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateDownloadResult {
    pub saved_path: String,
    pub file_name: String,
    pub byte_size: u64,
    pub sha256: String,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateInstallResult {
    pub installed: bool,
    pub needs_restart: bool,
    pub message: String,
}

#[derive(Debug, Deserialize)]
struct GithubReleaseAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
}

#[derive(Debug, Deserialize)]
struct GithubReleaseResp {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GithubReleaseAsset>,
}

pub fn parse_semver(raw: &str) -> (u64, u64, u64) {
    let cleaned = raw
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+'])
        .next()
        .unwrap_or("");
    let mut parts = cleaned.split('.');
    let major = parts
        .next()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let minor = parts
        .next()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let patch = parts
        .next()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    (major, minor, patch)
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    parse_semver(latest) > parse_semver(current)
}

/// Only advertise an update once both the version is newer AND a matching installer asset
/// for the current OS/arch/edition has actually been uploaded to the Release.
pub fn should_report_update(current: &str, latest: &str, has_matched_asset: bool) -> bool {
    has_matched_asset && is_newer_version(current, latest)
}

fn prefer_linux_deb() -> bool {
    if std::env::var_os("APPIMAGE").is_some() {
        return false;
    }
    Path::new("/etc/debian_version").exists() || Path::new("/usr/bin/dpkg").exists()
}

fn pick_best_asset<'a>(
    assets: &'a [GithubReleaseAsset],
    os: &str,
    arch: &str,
    edition: &str,
) -> Option<&'a GithubReleaseAsset> {
    pick_best_asset_with_prefs(assets, os, arch, edition, prefer_linux_deb())
}

fn pick_best_asset_with_prefs<'a>(
    assets: &'a [GithubReleaseAsset],
    os: &str,
    arch: &str,
    edition: &str,
    prefer_deb: bool,
) -> Option<&'a GithubReleaseAsset> {
    let is_eink = edition.eq_ignore_ascii_case("eink");
    let mut best: Option<(i32, &GithubReleaseAsset)> = None;

    for asset in assets {
        let lower = asset.name.to_ascii_lowercase();
        let score: i32 = match os {
            "android" => {
                if !lower.ends_with(".apk") {
                    -1
                } else if is_eink {
                    if lower.contains("ink") {
                        300
                    } else {
                        50
                    }
                } else if !lower.contains("ink") {
                    300
                } else {
                    40
                }
            }
            "windows" => {
                if lower.ends_with("-setup.exe") || lower.ends_with(".exe") {
                    300
                } else if lower.ends_with(".msi") {
                    260
                } else {
                    -1
                }
            }
            "macos" => {
                if !lower.ends_with(".dmg") {
                    -1
                } else if arch == "aarch64" {
                    if lower.contains("aarch64") || lower.contains("arm64") {
                        300
                    } else if !lower.contains("x64") && !lower.contains("x86_64") {
                        200
                    } else {
                        100
                    }
                } else if lower.contains("x64") || lower.contains("x86_64") {
                    300
                } else {
                    100
                }
            }
            "linux" => {
                let arch_bonus = if arch == "aarch64" {
                    if lower.contains("arm64") || lower.contains("aarch64") {
                        20
                    } else if lower.contains("amd64") || lower.contains("x86_64") {
                        -200
                    } else {
                        0
                    }
                } else if lower.contains("amd64") || lower.contains("x86_64") {
                    20
                } else if lower.contains("arm64") || lower.contains("aarch64") {
                    -200
                } else {
                    0
                };
                if lower.ends_with(".deb") {
                    (if prefer_deb { 300 } else { 260 }) + arch_bonus
                } else if lower.ends_with(".appimage") {
                    (if prefer_deb { 260 } else { 300 }) + arch_bonus
                } else {
                    -1
                }
            }
            _ => -1,
        };

        if score > 0 {
            if best.map(|(b, _)| score > b).unwrap_or(true) {
                best = Some((score, asset));
            }
        }
    }

    best.map(|(_, a)| a)
}

fn normalize_mirror_prefix(mirror_url: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = mirror_url else {
        return Ok(None);
    };
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Ok(None);
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "更新镜像 URL 格式无效".to_string())?;
    if parsed.scheme() != "https" {
        return Err("更新镜像仅允许使用 HTTPS 协议".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

fn rewrite_with_mirror(original_url: &str, mirror_prefix: Option<&str>) -> String {
    match mirror_prefix {
        Some(prefix) if !prefix.is_empty() => format!("{prefix}/{original_url}"),
        _ => original_url.to_string(),
    }
}

fn validate_download_url(url: &str, allowed_mirror_host: Option<&str>) -> Result<(), String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "无效的下载地址".to_string())?;
    if parsed.scheme() != "https" {
        return Err("仅允许通过 HTTPS 下载更新包".to_string());
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let is_github = host == "github.com"
        || host.ends_with(".github.com")
        || host.ends_with(".githubusercontent.com");
    let is_mirror = allowed_mirror_host
        .map(|m| m.eq_ignore_ascii_case(&host))
        .unwrap_or(false);
    if !is_github && !is_mirror {
        return Err(format!("不支持的更新下载域名: {host}"));
    }
    Ok(())
}

fn parse_sha256sums_for_asset(text: &str, asset_name: &str) -> Option<String> {
    let target_lower = asset_name.to_ascii_lowercase();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let hash = parts.next()?;
        let file = parts.next().unwrap_or("").trim_start_matches('*');
        let file_base = Path::new(file)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(file);
        if hash.len() == 64
            && hash.chars().all(|c| c.is_ascii_hexdigit())
            && (file_base.eq_ignore_ascii_case(&target_lower)
                || (parts.next().is_none() && file.is_empty()))
        {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn sanitize_filename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("docrun-update.bin");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "docrun-update.bin".to_string()
    } else {
        cleaned
    }
}

fn extract_tag_from_release_url(url: &str) -> Option<String> {
    let idx = url.find("/releases/tag/")?;
    let rest = &url[idx + "/releases/tag/".len()..];
    let tag = rest.split(['/', '?', '#', '"', '\'', '<', '>']).next()?.trim();
    if tag.is_empty() {
        None
    } else {
        Some(tag.to_string())
    }
}

fn decode_percent_encoded(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_string())
}

fn parse_expanded_assets_html(html: &str, repo: &str, tag: &str) -> Vec<GithubReleaseAsset> {
    let needle = format!("/{repo}/releases/download/{tag}/");
    let mut assets = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut cursor = 0usize;

    while let Some(rel_idx) = html[cursor..].find(&needle) {
        let start = cursor + rel_idx + needle.len();
        let tail = &html[start..];
        let end_rel = tail
            .find(['"', '\'', '<', '>', ' ', '\n', '\r', '?', '#'])
            .unwrap_or(tail.len());
        let raw_name = tail[..end_rel].trim();
        cursor = start + end_rel;

        if raw_name.is_empty() || raw_name.contains('/') {
            continue;
        }
        let decoded_name = decode_percent_encoded(raw_name);
        if decoded_name.is_empty() || !seen.insert(decoded_name.clone()) {
            continue;
        }
        assets.push(GithubReleaseAsset {
            name: decoded_name,
            browser_download_url: format!(
                "https://github.com/{repo}/releases/download/{tag}/{raw_name}"
            ),
            size: 0,
        });
    }

    assets
}

fn is_html_response(resp: &reqwest::Response) -> bool {
    resp.headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| ct.to_ascii_lowercase().contains("text/html"))
        .unwrap_or(false)
}

/// Build prioritized URL candidates for GitHub `github.com` requests.
/// - When a user mirror is configured (including the built-in default), try the mirror first,
///   then built-in mirror (if different), then direct GitHub as fallback.
/// - When explicitly cleared ("direct mode"), try direct GitHub first, then fall back to the
///   built-in mirror if direct fails.
fn build_github_web_candidates(canonical_url: &str, user_mirror: Option<&str>) -> Vec<String> {
    let mut urls = Vec::with_capacity(3);
    if let Some(m) = user_mirror.map(str::trim).filter(|s| !s.is_empty()) {
        urls.push(rewrite_with_mirror(canonical_url, Some(m)));
        if !m.eq_ignore_ascii_case(BUILTIN_GITHUB_MIRROR) {
            urls.push(rewrite_with_mirror(canonical_url, Some(BUILTIN_GITHUB_MIRROR)));
        }
        urls.push(canonical_url.to_string());
    } else {
        urls.push(canonical_url.to_string());
        urls.push(rewrite_with_mirror(canonical_url, Some(BUILTIN_GITHUB_MIRROR)));
    }
    urls
}

/// Deterministic release bundle names produced by `.github/workflows/release.yml`, used when
/// a GitHub file mirror proxies `/releases/latest` and `/releases/download/` but not `/expanded_assets/`.
fn known_candidate_asset_names(
    os: &str,
    arch: &str,
    edition: &str,
    version: &str,
    prefer_deb: bool,
) -> Vec<String> {
    let is_eink = edition.eq_ignore_ascii_case("eink");
    match os {
        "android" => {
            if is_eink {
                vec!["DocRun-Ink-android-arm64.apk".to_string()]
            } else {
                vec!["DocRun-android-arm64.apk".to_string()]
            }
        }
        "linux" => {
            if arch == "aarch64" {
                if prefer_deb {
                    vec![
                        format!("DocRun_{version}_arm64.deb"),
                        format!("DocRun_{version}_aarch64.AppImage"),
                    ]
                } else {
                    vec![
                        format!("DocRun_{version}_aarch64.AppImage"),
                        format!("DocRun_{version}_arm64.deb"),
                    ]
                }
            } else if prefer_deb {
                vec![
                    format!("DocRun_{version}_amd64.deb"),
                    format!("DocRun_{version}_amd64.AppImage"),
                ]
            } else {
                vec![
                    format!("DocRun_{version}_amd64.AppImage"),
                    format!("DocRun_{version}_amd64.deb"),
                ]
            }
        }
        "windows" => vec![
            format!("DocRun_{version}_x64-setup.exe"),
            format!("DocRun_{version}_x64_en-US.msi"),
        ],
        "macos" => {
            if arch == "aarch64" {
                vec![format!("DocRun_{version}_aarch64.dmg")]
            } else {
                vec![format!("DocRun_{version}_x64.dmg")]
            }
        }
        _ => Vec::new(),
    }
}

async fn fetch_text_with_mirror_fallback(
    client: &reqwest::Client,
    raw_url: &str,
    user_mirror: Option<&str>,
) -> Result<(String, String), String> {
    let candidates = build_github_web_candidates(raw_url, user_mirror);
    let mut last_err = String::from("网络请求失败");
    for url in candidates {
        match client.get(&url).timeout(Duration::from_secs(10)).send().await {
            Ok(resp) if resp.status().is_success() => {
                let final_url = resp.url().to_string();
                let body = resp.text().await.map_err(|e| e.to_string())?;
                return Ok((final_url, body));
            }
            Ok(resp) => {
                last_err = format!("HTTP {}", resp.status().as_u16());
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }
    }
    Err(last_err)
}

async fn probe_known_release_assets(
    client: &reqwest::Client,
    tag: &str,
    os: &str,
    arch: &str,
    edition: &str,
    user_mirror: Option<&str>,
) -> Vec<GithubReleaseAsset> {
    let version = tag.trim_start_matches(['v', 'V']);
    let names = known_candidate_asset_names(os, arch, edition, version, prefer_linux_deb());
    let mut found = Vec::new();

    for name in names {
        let canonical = format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}/{name}");
        let candidates = build_github_web_candidates(&canonical, user_mirror);
        let mut verified = false;
        let mut confirmed_missing = false;
        let mut detected_size = 0u64;

        for url in candidates {
            match client.head(&url).timeout(Duration::from_secs(8)).send().await {
                Ok(resp) if resp.status().is_success() && !is_html_response(&resp) => {
                    detected_size = resp.content_length().unwrap_or(0);
                    verified = true;
                    break;
                }
                Ok(resp) if resp.status().as_u16() == 404 => {
                    confirmed_missing = true;
                    break;
                }
                _ => continue,
            }
        }

        // If HEAD was rate-limited (e.g. 429 on mirror) rather than 404, still trust the
        // deterministic CI artifact name because `/releases/latest` is only published after all
        // bundles finish uploading.
        if verified || !confirmed_missing {
            found.push(GithubReleaseAsset {
                name: name.clone(),
                browser_download_url: canonical.clone(),
                size: detected_size,
            });
            if os == "android" {
                found.push(GithubReleaseAsset {
                    name: format!("{name}.sha256"),
                    browser_download_url: format!("{canonical}.sha256"),
                    size: 0,
                });
            }
            break;
        }
    }

    found
}

/// Rate-limit-free fallback when `api.github.com` returns 403 (60 req/hr IP cap) or is
/// blocked/slow, supporting both direct `github.com` and file mirrors like `github.godloveus.cn.eu.org`.
async fn fetch_latest_release_via_web_fallback(
    client: &reqwest::Client,
    os: &str,
    arch: &str,
    edition: &str,
    user_mirror: Option<&str>,
) -> Result<GithubReleaseResp, String> {
    let latest_url = format!("https://github.com/{GITHUB_REPO}/releases/latest");
    let (final_url, html) =
        fetch_text_with_mirror_fallback(client, &latest_url, user_mirror).await?;

    let tag = extract_tag_from_release_url(&final_url)
        .or_else(|| extract_tag_from_release_url(&html))
        .ok_or_else(|| "无法从 GitHub Releases 页面解析最新版本号".to_string())?;

    let expanded_url = format!("https://github.com/{GITHUB_REPO}/releases/expanded_assets/{tag}");
    let mut assets = match fetch_text_with_mirror_fallback(client, &expanded_url, user_mirror).await
    {
        Ok((_, expanded_html)) => parse_expanded_assets_html(&expanded_html, GITHUB_REPO, &tag),
        Err(_) => Vec::new(),
    };

    if assets.is_empty() {
        assets = probe_known_release_assets(client, &tag, os, arch, edition, user_mirror).await;
    }

    Ok(GithubReleaseResp {
        tag_name: tag.clone(),
        name: Some(format!("DocRun {tag}")),
        body: None,
        html_url: format!("https://github.com/{GITHUB_REPO}/releases/tag/{tag}"),
        published_at: None,
        assets,
    })
}

pub async fn check_github_update(
    edition: Option<String>,
    mirror_url: Option<String>,
) -> Result<AppUpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let edition_str = edition.unwrap_or_else(|| "standard".to_string());
    let mirror_prefix = normalize_mirror_prefix(mirror_url.as_deref())?;
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;

    let client = reqwest::Client::builder()
        .user_agent(format!("DocRun/{current}"))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {e}"))?;

    let raw_api_url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    // Try direct GitHub API with a short timeout first (gives full release notes & exact sizes);
    // if blocked/slow/rate-limited, fall back to mirror-backed Releases web lookup.
    let api_result: Result<GithubReleaseResp, String> = async {
        let resp = match client
            .get(&raw_api_url)
            .header("Accept", "application/vnd.github+json")
            .timeout(Duration::from_secs(7))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            first_res => {
                if let Some(ref prefix) = mirror_prefix {
                    if !prefix.eq_ignore_ascii_case(BUILTIN_GITHUB_MIRROR) {
                        let mirrored = rewrite_with_mirror(&raw_api_url, Some(prefix));
                        client
                            .get(&mirrored)
                            .header("Accept", "application/vnd.github+json")
                            .timeout(Duration::from_secs(7))
                            .send()
                            .await
                            .map_err(|e| format!("通过镜像检查更新失败: {e}"))?
                    } else {
                        return Err("GitHub API 不可达，切换到镜像通道".to_string());
                    }
                } else {
                    match first_res {
                        Ok(r) => {
                            return Err(format!(
                                "检查更新失败：GitHub API 返回状态码 {}",
                                r.status().as_u16()
                            ))
                        }
                        Err(e) => return Err(format!("检查更新失败（无法连接 GitHub）: {e}")),
                    }
                }
            }
        };

        if !resp.status().is_success() {
            return Err(format!(
                "检查更新失败：GitHub API 返回状态码 {}",
                resp.status().as_u16()
            ));
        }

        resp.json::<GithubReleaseResp>()
            .await
            .map_err(|e| format!("解析版本信息失败: {e}"))
    }
    .await;

    let release = match api_result {
        Ok(r) => r,
        Err(api_err) => fetch_latest_release_via_web_fallback(
            &client,
            os,
            arch,
            &edition_str,
            mirror_prefix.as_deref(),
        )
        .await
        .map_err(|web_err| format!("{api_err}（镜像回退亦失败：{web_err}）"))?,
    };

    let latest = release.tag_name.trim_start_matches(['v', 'V']).to_string();

    let matched = pick_best_asset(&release.assets, os, arch, &edition_str);
    let has_update = should_report_update(&current, &latest, matched.is_some());

    // Best-effort lookup of expected SHA-256 from SHA256SUMS.txt or <asset>.sha256
    let mut expected_sha256 = None;
    if let Some(asset) = matched {
        let checksum_asset = release.assets.iter().find(|a| {
            let n = a.name.to_ascii_lowercase();
            n == "sha256sums.txt"
                || n == "sha256sums"
                || n == format!("{}.sha256", asset.name.to_ascii_lowercase())
        });
        if let Some(cs) = checksum_asset {
            for cs_url in
                build_github_web_candidates(&cs.browser_download_url, mirror_prefix.as_deref())
            {
                if let Ok(cs_resp) = client
                    .get(&cs_url)
                    .timeout(Duration::from_secs(6))
                    .send()
                    .await
                {
                    if cs_resp.status().is_success() && !is_html_response(&cs_resp) {
                        if let Ok(text) = cs_resp.text().await {
                            if let Some(parsed) = parse_sha256sums_for_asset(&text, &asset.name) {
                                expected_sha256 = Some(parsed);
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(AppUpdateInfo {
        current_version: current,
        latest_version: latest,
        has_update,
        release_name: release
            .name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| release.tag_name.clone()),
        release_notes: release.body.unwrap_or_default(),
        release_url: if release.html_url.is_empty() {
            format!("https://github.com/{GITHUB_REPO}/releases")
        } else {
            release.html_url
        },
        published_at: release.published_at.unwrap_or_default(),
        asset_name: matched.map(|a| a.name.clone()),
        asset_url: matched.map(|a| a.browser_download_url.clone()),
        asset_size: matched.map(|a| a.size).unwrap_or(0),
        expected_sha256,
    })
}

fn resolve_download_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("docrun"));
    let dir = base.join("updates");
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建更新缓存目录: {e}"))?;
    Ok(dir)
}

fn cleanup_update_dir(dir: &Path, keep_file: Option<&Path>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if let Some(keep) = keep_file {
            if path == keep {
                continue;
            }
        }
        let _ = std::fs::remove_file(path);
    }
}

pub async fn download_update_asset(
    app: &AppHandle,
    download_url: &str,
    file_name: &str,
    expected_sha256: Option<String>,
    mirror_url: Option<String>,
) -> Result<AppUpdateDownloadResult, String> {
    let mirror_prefix = normalize_mirror_prefix(mirror_url.as_deref())?;
    let mirror_host = mirror_prefix
        .as_deref()
        .and_then(|m| reqwest::Url::parse(m).ok())
        .and_then(|u| u.host_str().map(|s| s.to_string()));
    let builtin_host = reqwest::Url::parse(BUILTIN_GITHUB_MIRROR)
        .ok()
        .and_then(|u| u.host_str().map(|s| s.to_string()));
    // Always validate the underlying canonical GitHub URL first
    validate_download_url(download_url, None)?;
    let candidate_urls = build_github_web_candidates(download_url, mirror_prefix.as_deref());
    for candidate in &candidate_urls {
        let valid_user = validate_download_url(candidate, mirror_host.as_deref()).is_ok();
        let valid_builtin = validate_download_url(candidate, builtin_host.as_deref()).is_ok();
        if !valid_user && !valid_builtin {
            return Err(format!("不支持的更新下载地址: {candidate}"));
        }
    }

    let safe_name = sanitize_filename(file_name);
    let dir = resolve_download_dir(app)?;
    cleanup_update_dir(&dir, None);
    let dest_path = dir.join(&safe_name);
    let part_path = dir.join(format!("{safe_name}.part"));

    let client = reqwest::Client::builder()
        .user_agent(format!("DocRun/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("初始化下载客户端失败: {e}"))?;

    let mut resp_opt: Option<reqwest::Response> = None;
    let mut last_err = String::from("下载更新包失败");
    for url in &candidate_urls {
        match client.get(url).send().await {
            Ok(r) if r.status().is_success() && !is_html_response(&r) => {
                resp_opt = Some(r);
                break;
            }
            Ok(r) if r.status().is_success() => {
                last_err = "镜像返回了无效 HTML 页面，尝试切换备用线路".to_string();
            }
            Ok(r) => {
                last_err = format!("服务器返回状态码 {}", r.status().as_u16());
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }
    }

    let mut resp = resp_opt.ok_or_else(|| format!("下载更新包失败：{last_err}"))?;

    let total = resp.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(&part_path)
        .await
        .map_err(|e| format!("无法创建本地文件: {e}"))?;

    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emitted_pct: i16 = -1;

    let _ = app.emit(
        UPDATE_PROGRESS_EVENT,
        AppUpdateProgress {
            downloaded: 0,
            total,
            percent: 0,
        },
    );

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("下载中断: {e}"))?
    {
        hasher.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("写入更新包失败: {e}"))?;
        downloaded = downloaded.saturating_add(chunk.len() as u64);

        let pct = if total > 0 {
            ((downloaded.saturating_mul(100)) / total).min(100) as u8
        } else {
            0
        };
        if i16::from(pct) != last_emitted_pct || downloaded == total {
            last_emitted_pct = i16::from(pct);
            let _ = app.emit(
                UPDATE_PROGRESS_EVENT,
                AppUpdateProgress {
                    downloaded,
                    total,
                    percent: pct,
                },
            );
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("刷新文件缓冲失败: {e}"))?;
    drop(file);

    let actual_sha256 = hasher.finalize_hex();
    let mut verified = false;
    if let Some(expected) = expected_sha256
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
    {
        if actual_sha256 != expected {
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(format!(
                "更新包 SHA-256 校验失败（已自动删除损坏文件）：期望 {expected}，实际 {actual_sha256}"
            ));
        }
        verified = true;
    }

    tokio::fs::rename(&part_path, &dest_path)
        .await
        .map_err(|e| format!("保存更新包失败: {e}"))?;

    let _ = app.emit(
        UPDATE_PROGRESS_EVENT,
        AppUpdateProgress {
            downloaded,
            total: total.max(downloaded),
            percent: 100,
        },
    );

    Ok(AppUpdateDownloadResult {
        saved_path: dest_path.to_string_lossy().to_string(),
        file_name: safe_name,
        byte_size: downloaded,
        sha256: actual_sha256,
        verified,
    })
}

pub fn open_downloaded_file(path: &str) -> Result<AppUpdateInstallResult, String> {
    let p = PathBuf::from(path);
    if !p.is_file() {
        return Err("找不到已下载的更新安装包".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        let lower = path.to_ascii_lowercase();
        if lower.ends_with(".deb") {
            let abs = p.canonicalize().unwrap_or_else(|_| p.clone());
            let abs_str = abs.to_string_lossy().to_string();
            // Prefer PolicyKit graphical elevation (`pkexec apt-get install -y`) so Ubuntu/Debian
            // upgrades in-place with a native password dialog instead of opening Archive Manager.
            if Path::new("/usr/bin/pkexec").exists() && Path::new("/usr/bin/apt-get").exists() {
                // Stage a world-readable copy in /tmp so `_apt` never hits home-dir permission issues.
                let staged_name = format!(
                    "docrun-install-{}-{}",
                    std::process::id(),
                    sanitize_filename(&abs_str)
                );
                let staged_path = std::env::temp_dir().join(staged_name);
                let install_target = if std::fs::copy(&abs, &staged_path).is_ok() {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(
                        &staged_path,
                        std::fs::Permissions::from_mode(0o644),
                    );
                    staged_path.to_string_lossy().to_string()
                } else {
                    abs_str.clone()
                };

                let output = std::process::Command::new("/usr/bin/pkexec")
                    .args([
                        "/usr/bin/env",
                        "DEBIAN_FRONTEND=noninteractive",
                        "/usr/bin/apt-get",
                        "install",
                        "-y",
                        "--allow-downgrades",
                        &install_target,
                    ])
                    .output()
                    .map_err(|e| format!("无法启动系统安装权限弹窗: {e}"))?;

                let _ = std::fs::remove_file(&staged_path);

                if output.status.success() {
                    // Installation succeeded: clean up the cached .deb automatically
                    let _ = std::fs::remove_file(&abs);
                    return Ok(AppUpdateInstallResult {
                        installed: true,
                        needs_restart: true,
                        message: "新版本已安装完成，点击「立即重启 DocRun」即可生效。".to_string(),
                    });
                }
                if matches!(output.status.code(), Some(126) | Some(127)) {
                    return Err(
                        "已取消系统密码授权，可再次点击「立即安装」或复制下方命令在终端安装。"
                            .to_string(),
                    );
                }
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                let detail = stderr
                    .lines()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("apt-get 返回非零状态");
                return Err(format!("自动安装 .deb 失败：{detail}"));
            }
            let target = p.parent().unwrap_or(&p);
            let _ = std::process::Command::new("xdg-open").arg(target).spawn();
            return Ok(AppUpdateInstallResult {
                installed: false,
                needs_restart: false,
                message: "已打开更新包所在目录，请在终端执行 sudo apt install 升级。".to_string(),
            });
        }
        // Make AppImage executable automatically; if currently running as an AppImage,
        // perform an atomic in-place self-replacement!
        if lower.ends_with(".appimage") {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(&p) {
                let mut perms = meta.permissions();
                perms.set_mode(perms.mode() | 0o755);
                let _ = std::fs::set_permissions(&p, perms);
            }
            if let Some(current_appimage) = std::env::var_os("APPIMAGE") {
                let current_path = PathBuf::from(current_appimage);
                if let Some(parent) = current_path.parent() {
                    let staged = parent.join(format!(
                        ".docrun-update-{}.AppImage.tmp",
                        std::process::id()
                    ));
                    if std::fs::copy(&p, &staged).is_ok() {
                        let _ = std::fs::set_permissions(
                            &staged,
                            std::fs::Permissions::from_mode(0o755),
                        );
                        if std::fs::rename(&staged, &current_path).is_ok() {
                            let _ = std::fs::remove_file(&p);
                            return Ok(AppUpdateInstallResult {
                                installed: true,
                                needs_restart: true,
                                message: "AppImage 已就地替换更新，点击「立即重启 DocRun」即可启动新版本。".to_string(),
                            });
                        } else {
                            let _ = std::fs::remove_file(&staged);
                        }
                    }
                }
            }
        }
        let target = p.parent().unwrap_or(&p);
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("无法打开下载目录: {e}"))?;
        Ok(AppUpdateInstallResult {
            installed: false,
            needs_restart: false,
            message: "已打开更新包所在目录。".to_string(),
        })
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&p)
            .spawn()
            .map_err(|e| format!("无法打开安装包: {e}"))?;
        Ok(AppUpdateInstallResult {
            installed: false,
            needs_restart: false,
            message: "已打开 DMG 安装包，请将 DocRun 拖入「应用程序」替换旧版。".to_string(),
        })
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", path])
            .spawn()
            .map_err(|e| format!("无法启动安装程序: {e}"))?;
        Ok(AppUpdateInstallResult {
            installed: false,
            needs_restart: false,
            message: "已启动 Windows 安装向导。".to_string(),
        })
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        Err("移动端请通过原生安装桥接拉起系统安装器".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_comparison_and_platform_asset_matching() {
        assert!(is_newer_version("0.1.0", "0.1.1"));
        assert!(is_newer_version("0.1.0", "v0.2.0"));
        assert!(is_newer_version("0.9.9", "1.0.0"));
        assert!(!is_newer_version("0.1.0", "v0.1.0"));
        assert!(!is_newer_version("0.2.0", "0.1.9"));

        // Never report an update until the matching platform bundle is actually uploaded
        assert!(should_report_update("0.1.13", "0.1.14", true));
        assert!(!should_report_update("0.1.13", "0.1.14", false));
        assert!(!should_report_update("0.1.14", "0.1.14", true));

        let assets = vec![
            GithubReleaseAsset {
                name: "DocRun-android-arm64.apk".into(),
                browser_download_url: "https://github.com/minedeed/docrun/releases/download/v0.2.0/DocRun-android-arm64.apk".into(),
                size: 31_000_000,
            },
            GithubReleaseAsset {
                name: "DocRun-Ink-android-arm64.apk".into(),
                browser_download_url: "https://github.com/minedeed/docrun/releases/download/v0.2.0/DocRun-Ink-android-arm64.apk".into(),
                size: 31_000_000,
            },
            GithubReleaseAsset {
                name: "DocRun_0.2.0_amd64.AppImage".into(),
                browser_download_url: "https://github.com/minedeed/docrun/releases/download/v0.2.0/DocRun_0.2.0_amd64.AppImage".into(),
                size: 88_000_000,
            },
            GithubReleaseAsset {
                name: "DocRun_0.2.0_amd64.deb".into(),
                browser_download_url: "https://github.com/minedeed/docrun/releases/download/v0.2.0/DocRun_0.2.0_amd64.deb".into(),
                size: 15_000_000,
            },
            GithubReleaseAsset {
                name: "DocRun_0.2.0_x64-setup.exe".into(),
                browser_download_url: "https://github.com/minedeed/docrun/releases/download/v0.2.0/DocRun_0.2.0_x64-setup.exe".into(),
                size: 10_000_000,
            },
            GithubReleaseAsset {
                name: "DocRun_0.2.0_aarch64.dmg".into(),
                browser_download_url: "https://github.com/minedeed/docrun/releases/download/v0.2.0/DocRun_0.2.0_aarch64.dmg".into(),
                size: 15_000_000,
            },
        ];

        assert_eq!(
            pick_best_asset(&assets, "android", "aarch64", "standard")
                .unwrap()
                .name,
            "DocRun-android-arm64.apk"
        );
        assert_eq!(
            pick_best_asset(&assets, "android", "aarch64", "eink")
                .unwrap()
                .name,
            "DocRun-Ink-android-arm64.apk"
        );
        assert_eq!(
            pick_best_asset_with_prefs(&assets, "linux", "x86_64", "standard", true)
                .unwrap()
                .name,
            "DocRun_0.2.0_amd64.deb"
        );
        assert_eq!(
            pick_best_asset_with_prefs(&assets, "linux", "x86_64", "standard", false)
                .unwrap()
                .name,
            "DocRun_0.2.0_amd64.AppImage"
        );
        assert_eq!(
            pick_best_asset(&assets, "windows", "x86_64", "standard")
                .unwrap()
                .name,
            "DocRun_0.2.0_x64-setup.exe"
        );
        assert_eq!(
            pick_best_asset(&assets, "macos", "aarch64", "standard")
                .unwrap()
                .name,
            "DocRun_0.2.0_aarch64.dmg"
        );

        assert!(validate_download_url(
            "https://github.com/minedeed/docrun/releases/download/v0.2.0/DocRun.apk",
            None
        )
        .is_ok());
        assert!(validate_download_url("http://github.com/evil.apk", None).is_err());
        assert!(validate_download_url("https://evil.example.com/a.apk", None).is_err());
        assert!(validate_download_url(
            "https://mirror.example.com/https://github.com/minedeed/docrun/releases/download/v0.2.0/DocRun.apk",
            Some("mirror.example.com")
        )
        .is_ok());

        // NIST FIPS 180-4 SHA-256 test vector for "abc"
        let mut hasher = Sha256::new();
        hasher.update(b"abc");
        assert_eq!(
            hasher.finalize_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        let sums = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  DocRun-android-arm64.apk\n";
        assert_eq!(
            parse_sha256sums_for_asset(sums, "DocRun-android-arm64.apk").as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );

        assert_eq!(
            extract_tag_from_release_url(
                "https://github.com/minedeed/docrun/releases/tag/v0.1.20"
            )
            .as_deref(),
            Some("v0.1.20")
        );
        let sample_html = r#"
            <a href="/minedeed/docrun/releases/download/v0.1.20/DocRun_0.1.20_amd64.deb">deb</a>
            <a href="/minedeed/docrun/releases/download/v0.1.20/DocRun-android-arm64.apk">apk</a>
            <a href="/minedeed/docrun/releases/download/v0.1.20/DocRun-Ink-android-arm64.apk">ink</a>
        "#;
        let parsed = parse_expanded_assets_html(sample_html, "minedeed/docrun", "v0.1.20");
        assert_eq!(parsed.len(), 3);
        assert_eq!(
            pick_best_asset(&parsed, "android", "aarch64", "eink")
                .unwrap()
                .name,
            "DocRun-Ink-android-arm64.apk"
        );

        let with_default = build_github_web_candidates(
            "https://github.com/minedeed/docrun/releases/latest",
            Some(BUILTIN_GITHUB_MIRROR),
        );
        assert_eq!(
            with_default,
            vec![
                "https://github.godloveus.cn.eu.org/https://github.com/minedeed/docrun/releases/latest",
                "https://github.com/minedeed/docrun/releases/latest",
            ]
        );
        let direct_first = build_github_web_candidates(
            "https://github.com/minedeed/docrun/releases/latest",
            None,
        );
        assert_eq!(
            direct_first,
            vec![
                "https://github.com/minedeed/docrun/releases/latest",
                "https://github.godloveus.cn.eu.org/https://github.com/minedeed/docrun/releases/latest",
            ]
        );
        assert_eq!(
            known_candidate_asset_names("linux", "x86_64", "standard", "0.1.20", true)[0],
            "DocRun_0.1.20_amd64.deb"
        );
        assert_eq!(
            known_candidate_asset_names("android", "aarch64", "eink", "0.1.20", false)[0],
            "DocRun-Ink-android-arm64.apk"
        );
    }
}

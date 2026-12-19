use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

pub const GITHUB_REPO: &str = "minedeed/docrun";
pub const UPDATE_PROGRESS_EVENT: &str = "app://update-progress";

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

fn validate_download_url(url: &str) -> Result<(), String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "无效的下载地址".to_string())?;
    if parsed.scheme() != "https" {
        return Err("仅允许通过 HTTPS 下载更新包".to_string());
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let allowed = host == "github.com"
        || host.ends_with(".github.com")
        || host.ends_with(".githubusercontent.com");
    if !allowed {
        return Err(format!("不支持的更新下载域名: {host}"));
    }
    Ok(())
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

pub async fn check_github_update(edition: Option<String>) -> Result<AppUpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let edition_str = edition.unwrap_or_else(|| "standard".to_string());

    let client = reqwest::Client::builder()
        .user_agent(format!("DocRun/{current}"))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("初始化网络客户端失败: {e}"))?;

    let api_url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("检查更新失败（无法连接 GitHub）: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "检查更新失败：GitHub API 返回状态码 {}",
            resp.status().as_u16()
        ));
    }

    let release: GithubReleaseResp = resp
        .json()
        .await
        .map_err(|e| format!("解析版本信息失败: {e}"))?;

    let latest = release.tag_name.trim_start_matches(['v', 'V']).to_string();
    let has_update = is_newer_version(&current, &latest);

    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let matched = pick_best_asset(&release.assets, os, arch, &edition_str);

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
) -> Result<AppUpdateDownloadResult, String> {
    validate_download_url(download_url)?;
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

    let mut resp = client
        .get(download_url)
        .send()
        .await
        .map_err(|e| format!("下载更新包失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "下载失败：服务器返回状态码 {}",
            resp.status().as_u16()
        ));
    }

    let total = resp.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(&part_path)
        .await
        .map_err(|e| format!("无法创建本地文件: {e}"))?;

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
        // Make AppImage executable automatically and reveal its folder
        if lower.ends_with(".appimage") {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(&p) {
                let mut perms = meta.permissions();
                perms.set_mode(perms.mode() | 0o755);
                let _ = std::fs::set_permissions(&p, perms);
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
            "https://github.com/minedeed/docrun/releases/download/v0.2.0/DocRun.apk"
        )
        .is_ok());
        assert!(validate_download_url("http://github.com/evil.apk").is_err());
        assert!(validate_download_url("https://evil.example.com/a.apk").is_err());
    }
}

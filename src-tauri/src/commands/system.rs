use std::collections::HashMap;
use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::secure_store;
use crate::state::AppState;
use crate::updater::{
    check_github_update, download_update_asset, open_downloaded_file, AppUpdateDownloadResult,
    AppUpdateInfo, AppUpdateInstallResult,
};

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("仅支持在外部浏览器打开 http/https 链接".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("无法调用 xdg-open 打开浏览器: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("无法调用 open 打开浏览器: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| format!("无法打开默认浏览器: {e}"))?;
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = trimmed;
        Err("移动端请直接在前端浏览器标签页打开外链".to_string())
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        Ok(())
    }
}


#[derive(Debug, Clone, Serialize)]
pub struct SystemFontInfo {
    pub family: String,
    pub monospace: bool,
    pub cjk: bool,
}

fn infer_font_flags(family: &str, spacing: &str, lang: &str) -> (bool, bool) {
    let lower = family.to_ascii_lowercase();
    let is_emoji_or_symbol = lower.contains("emoji")
        || lower.contains("symbol")
        || lower.contains("dingbat")
        || lower.contains("signwriting");
    let monospace = !is_emoji_or_symbol
        && (spacing == "100"
            || spacing == "110"
            || lower.contains("mono")
            || lower.contains("code")
            || lower.contains("consolas")
            || lower.contains("courier")
            || lower.contains("menlo")
            || lower.contains("iosevka")
            || lower.contains("hack")
            || lower.contains("term"));
    let cjk = lang.contains("zh")
        || lower.contains("cjk")
        || lower.contains(" sc")
        || lower.contains(" cn")
        || lower.contains("misans")
        || lower.contains("harmony")
        || lower.contains("wenkai")
        || lower.contains("pingfang")
        || lower.contains("yahei")
        || lower.contains("song")
        || lower.contains("hei")
        || lower.contains("kai")
        || lower.contains("ming")
        || lower.contains("sarasa")
        || family.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c));
    (monospace, cjk)
}

fn scan_system_fonts_blocking() -> Result<Vec<SystemFontInfo>, String> {
    let mut map: std::collections::BTreeMap<String, SystemFontInfo> =
        std::collections::BTreeMap::new();

    #[cfg(target_os = "linux")]
    {
        let out = std::process::Command::new("fc-list")
            .args(["--format=%{family[0]}\t%{spacing}\t%{lang}\n"])
            .output()
            .map_err(|e| format!("无法调用 fc-list 扫描系统字体: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "fc-list 执行失败: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        for line in stdout.lines() {
            let mut parts = line.split('\t');
            let raw_family = parts.next().unwrap_or("").trim();
            if raw_family.is_empty() {
                continue;
            }
            let family = raw_family.split(',').next().unwrap_or(raw_family).trim();
            if family.is_empty() {
                continue;
            }
            let spacing = parts.next().unwrap_or("").trim();
            let lang = parts.next().unwrap_or("").trim();
            let (mono, cjk) = infer_font_flags(family, spacing, lang);
            let key = family.to_ascii_lowercase();
            map.entry(key)
                .and_modify(|existing| {
                    existing.monospace = existing.monospace || mono;
                    existing.cjk = existing.cjk || cjk;
                })
                .or_insert_with(|| SystemFontInfo {
                    family: family.to_string(),
                    monospace: mono,
                    cjk,
                });
        }
    }

    #[cfg(target_os = "windows")]
    {
        let out = std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }",
            ])
            .output()
            .map_err(|e| format!("无法扫描 Windows 系统字体: {e}"))?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        for line in stdout.lines() {
            let family = line.trim();
            if family.is_empty() {
                continue;
            }
            let (mono, cjk) = infer_font_flags(family, "", "");
            let key = family.to_ascii_lowercase();
            map.entry(key).or_insert_with(|| SystemFontInfo {
                family: family.to_string(),
                monospace: mono,
                cjk,
            });
        }
    }

    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("atsutil")
            .args(["fonts", "-list"])
            .output()
            .map_err(|e| format!("无法扫描 macOS 系统字体: {e}"))?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let mut in_families = false;
        for line in stdout.lines() {
            let t = line.trim();
            if t.starts_with("System Families:") {
                in_families = true;
                continue;
            }
            if t.starts_with("System Fonts:") {
                break;
            }
            if !in_families || t.is_empty() {
                continue;
            }
            let (mono, cjk) = infer_font_flags(t, "", "");
            let key = t.to_ascii_lowercase();
            map.entry(key).or_insert_with(|| SystemFontInfo {
                family: t.to_string(),
                monospace: mono,
                cjk,
            });
        }
    }

    #[cfg(target_os = "android")]
    {
        for dir_str in ["/system/fonts", "/product/fonts", "/system_ext/fonts"] {
            if let Ok(entries) = std::fs::read_dir(dir_str) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let ext = path
                        .extension()
                        .and_then(|s| s.to_str())
                        .map(|s| s.to_ascii_lowercase())
                        .unwrap_or_default();
                    if !matches!(ext.as_str(), "ttf" | "otf" | "ttc") {
                        continue;
                    }
                    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    let family = stem
                        .split('-')
                        .next()
                        .unwrap_or(stem)
                        .replace('_', " ")
                        .trim()
                        .to_string();
                    if family.is_empty() {
                        continue;
                    }
                    let (mono, cjk) = infer_font_flags(&family, "", "");
                    let key = family.to_ascii_lowercase();
                    map.entry(key).or_insert_with(|| SystemFontInfo {
                        family,
                        monospace: mono,
                        cjk,
                    });
                }
            }
        }
    }

    let mut list: Vec<SystemFontInfo> = map.into_values().collect();
    list.sort_by(|a, b| a.family.to_lowercase().cmp(&b.family.to_lowercase()));
    Ok(list)
}

#[tauri::command]
pub async fn list_system_fonts() -> Result<Vec<SystemFontInfo>, String> {
    tokio::task::spawn_blocking(scan_system_fonts_blocking)
        .await
        .map_err(|e| format!("扫描系统字体任务失败: {e}"))?
}

#[tauri::command]
pub fn set_ui_zoom(window: WebviewWindow, factor: f64) -> Result<f64, String> {
    let _clamped = factor.clamp(0.75, 2.0);
    #[cfg(not(mobile))]
    {
        window
            .set_zoom(_clamped)
            .map_err(|e| format!("无法设置界面缩放: {e}"))?;
        Ok(_clamped)
    }
    #[cfg(mobile)]
    {
        let _ = window;
        Err("mobile_css_zoom".to_string())
    }
}

pub(crate) fn parse_hex_window_color(raw: &str) -> Option<tauri::window::Color> {
    let hex = raw.trim().trim_start_matches('#');
    if hex.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
    let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
    let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
    Some(tauri::window::Color(r, g, b, 255))
}

#[allow(dead_code)]
pub(crate) fn is_size_near_work_area(
    cur_size: tauri::PhysicalSize<u32>,
    work_size: tauri::PhysicalSize<u32>,
) -> bool {
    cur_size.width.abs_diff(work_size.width) <= 12
        && cur_size.height.abs_diff(work_size.height) <= 12
}

/// On macOS with `decorations: false`, tao's built-in `window.maximize()` calls
/// `NSWindow::setFrame:display:NO animate:YES`, which expands the NSWindow backing store
/// without flushing WKWebView layout/display and leaves a black L-shaped void on the
/// right and bottom edges. Sizing via `set_size` (`setContentSize:`, synchronous display)
/// + `set_position` (`setFrameTopLeftPoint:`) to `monitor.work_area()` avoids that bug
/// cleanly and also supports multi-monitor setups.
#[cfg(desktop)]
#[allow(dead_code)]
fn toggle_workarea_maximize(
    window: &WebviewWindow,
    state: &AppState,
) -> Result<bool, String> {
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "无法获取当前显示器信息".to_string())?;
    let work = *monitor.work_area();
    let cur_size = window.inner_size().map_err(|e| e.to_string())?;
    let cur_pos = window.outer_position().map_err(|e| e.to_string())?;

    let label = window.label().to_string();
    let is_currently_max = is_size_near_work_area(cur_size, work.size);
    if is_currently_max {
        let saved = state
            .saved_window_bounds
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(&label));
        let (restore_pos, restore_size) = saved.unwrap_or_else(|| {
            let scale = monitor.scale_factor().max(1.0);
            let (default_w, default_h) = if label.starts_with("ai-float-") {
                (540.0, 580.0)
            } else {
                (1280.0, 820.0)
            };
            let w = (default_w * scale).round() as u32;
            let h = (default_h * scale).round() as u32;
            let w = w.min(work.size.width.saturating_sub(40).max(360));
            let h = h.min(work.size.height.saturating_sub(40).max(320));
            let x = work.position.x + ((work.size.width.saturating_sub(w)) / 2) as i32;
            let y = work.position.y + ((work.size.height.saturating_sub(h)) / 2) as i32;
            (
                tauri::PhysicalPosition::new(x, y),
                tauri::PhysicalSize::new(w, h),
            )
        });
        window
            .set_size(tauri::Size::Physical(restore_size))
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::Position::Physical(restore_pos))
            .map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        if let Ok(mut guard) = state.saved_window_bounds.lock() {
            guard.insert(label, (cur_pos, cur_size));
        }
        // Anchor to monitor work area, apply synchronous `setContentSize:` (`display: YES`),
        // then re-pin top-left so AppKit's bottom-left origin growth never shifts past the menu bar.
        window
            .set_position(tauri::Position::Physical(work.position))
            .map_err(|e| e.to_string())?;
        window
            .set_size(tauri::Size::Physical(work.size))
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::Position::Physical(work.position))
            .map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
pub fn toggle_window_maximize(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        toggle_workarea_maximize(&window, &state)
    }
    #[cfg(all(desktop, not(target_os = "macos")))]
    {
        let _ = state;
        let is_max = window.is_maximized().unwrap_or(false);
        if is_max {
            window.unmaximize().map_err(|e| e.to_string())?;
            Ok(false)
        } else {
            window.maximize().map_err(|e| e.to_string())?;
            Ok(true)
        }
    }
    #[cfg(mobile)]
    {
        let _ = (window, state);
        Ok(false)
    }
}

#[tauri::command]
pub fn set_window_background_color(window: WebviewWindow, hex: String) -> Result<(), String> {
    let Some(_color) = parse_hex_window_color(&hex) else {
        return Ok(());
    };
    #[cfg(desktop)]
    {
        // Keep frameless desktop windows transparent so CSS `rounded-2xl` outer corners clip cleanly
        let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    }
    #[cfg(mobile)]
    {
        let _ = (window, _color);
    }
    Ok(())
}


#[tauri::command]
pub fn get_launch_open_files(state: State<'_, AppState>) -> Vec<String> {
    state
        .pending_open_files
        .lock()
        .map(|mut pending| std::mem::take(&mut *pending))
        .unwrap_or_default()
}

#[tauri::command]
pub async fn app_check_update(
    edition: Option<String>,
    mirror_url: Option<String>,
) -> Result<AppUpdateInfo, String> {
    check_github_update(edition, mirror_url).await
}

#[tauri::command]
pub async fn app_download_update(
    app: AppHandle,
    download_url: String,
    file_name: String,
    expected_sha256: Option<String>,
    mirror_url: Option<String>,
) -> Result<AppUpdateDownloadResult, String> {
    download_update_asset(&app, &download_url, &file_name, expected_sha256, mirror_url).await
}

#[tauri::command]
pub async fn app_open_downloaded_update(path: String) -> Result<AppUpdateInstallResult, String> {
    tokio::task::spawn_blocking(move || open_downloaded_file(&path))
        .await
        .map_err(|e| format!("安装任务异常中断: {e}"))?
}



fn app_secrets_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用本地数据目录: {e}"))
}

#[tauri::command]
pub fn secure_store_get(app: AppHandle, key: String) -> Result<Option<String>, String> {
    let dir = app_secrets_dir(&app)?;
    secure_store::get_secret(&dir, &key)
}

#[tauri::command]
pub fn secure_store_set(app: AppHandle, key: String, value: Option<String>) -> Result<(), String> {
    let dir = app_secrets_dir(&app)?;
    secure_store::set_secret(&dir, &key, value)
}

#[tauri::command]
pub fn secure_store_get_all(app: AppHandle) -> Result<HashMap<String, String>, String> {
    let dir = app_secrets_dir(&app)?;
    secure_store::load_all_secrets(&dir)
}


#[cfg(desktop)]
pub(crate) fn quit_docrun_cleanly(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.acp.force_kill_on_exit();
        state.ai_workbench.force_kill_all_on_exit();
    }
    for (_, w) in app.webview_windows() {
        let _ = w.destroy();
    }
    app.exit(0);
}

#[tauri::command]
pub fn app_quit(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        quit_docrun_cleanly(&app);
        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(())
    }
}

#[tauri::command]
pub fn app_relaunch(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        app.restart();
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err("当前平台请手动重新打开应用".to_string())
    }
}


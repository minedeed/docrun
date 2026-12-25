#[cfg(not(mobile))]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(not(mobile))]
use std::sync::{Arc, Mutex};
#[cfg(not(mobile))]
use std::time::Duration;

#[cfg(not(mobile))]
use tauri::{Emitter, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri::{AppHandle, State};

use crate::baidu_pan::{
    backup_vault_baidu_pan, build_baidu_auth_url, check_baidu_relay_health,
    exchange_baidu_auth_code, get_baidu_builtin_defaults, parse_baidu_oauth_callback_url,
    parse_baidu_relay_callback_url, poll_baidu_device_token, refresh_baidu_access_token,
    request_baidu_device_code, resolve_effective_app_key, resolve_effective_secret_key,
    sync_vault_baidu_pan, test_baidu_pan_connection, BaiduDeviceCodeResult,
    BaiduDeviceTokenPollResult, BaiduOAuthCallbackParsed, BaiduOAuthSuccessEvent,
    BaiduPanBuiltinDefaults, BaiduPanConfig, BaiduPanSyncReport, BaiduPanTokenResult,
    BaiduPanUserInfo, DEFAULT_BAIDU_OAUTH_RELAY_URL,
};
use crate::s3_backup::{
    backup_vault_s3, sync_vault_s3, test_s3_connection, S3BackupConfig, S3BackupReport,
    S3SyncReport, S3TestResult,
};
use crate::state::{active_vault_root, mark_internal_write, AppState};
use crate::sync_common::SyncConflictStrategy;
#[cfg(not(mobile))]
use docrun_reader::CHROME_USER_AGENT;
use crate::webdav::{
    backup_vault_webdav, sync_vault_webdav, test_webdav_connection, WebDavConfig,
    WebDavSyncReport, WebDavTestResult,
};

#[tauri::command]
pub async fn vault_webdav_test(config: WebDavConfig) -> Result<WebDavTestResult, String> {
    test_webdav_connection(&config).await
}

#[tauri::command]
pub async fn vault_webdav_sync(
    state: State<'_, AppState>,
    config: WebDavConfig,
) -> Result<WebDavSyncReport, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    sync_vault_webdav(&root, &config).await
}

#[tauri::command]
pub async fn vault_webdav_backup(
    state: State<'_, AppState>,
    config: WebDavConfig,
    backup_root: String,
    timestamped_subfolder: Option<bool>,
) -> Result<WebDavSyncReport, String> {
    let root = active_vault_root(&state)?;
    backup_vault_webdav(
        &root,
        &config,
        &backup_root,
        timestamped_subfolder.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub async fn vault_s3_test(config: S3BackupConfig) -> Result<S3TestResult, String> {
    test_s3_connection(&config).await
}

#[tauri::command]
pub async fn vault_s3_sync(
    state: State<'_, AppState>,
    config: S3BackupConfig,
    sync_prefix: Option<String>,
) -> Result<S3SyncReport, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    sync_vault_s3(&root, &config, sync_prefix.as_deref().unwrap_or("DocRunVault")).await
}

#[tauri::command]
pub async fn vault_s3_backup(
    state: State<'_, AppState>,
    config: S3BackupConfig,
    timestamped_subfolder: Option<bool>,
) -> Result<S3BackupReport, String> {
    let root = active_vault_root(&state)?;
    backup_vault_s3(&root, &config, timestamped_subfolder.unwrap_or(false)).await
}

#[cfg(not(mobile))]
const BAIDU_OAUTH_WINDOW_LABEL: &str = "docrun-baidu-oauth";
#[cfg(not(mobile))]
static BAIDU_OAUTH_POLL_GEN: AtomicU64 = AtomicU64::new(0);

#[cfg(not(mobile))]
async fn read_oauth_window_href_and_oob_code(win: &WebviewWindow) -> Option<(String, String)> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx_slot = Arc::new(Mutex::new(Some(tx)));
    let script = r#"(function(){try{var href=location.href||"";var oobCode="";var bodyText=(document.body&&document.body.innerText)?document.body.innerText:"";var isOobPage=bodyText.indexOf("\u590d\u5236\u6388\u6743\u7801")>=0||bodyText.indexOf("\u672c\u6388\u6743\u7801\u4e00\u6b21\u6027\u6709\u6548")>=0||href.indexOf("login_success")>=0;if(isOobPage){var el=document.getElementById("Verifier")||document.querySelector("input[name='code']")||document.querySelector(".oauth-code");if(el){oobCode=(el.value||el.textContent||"").trim();}if(!oobCode){var inputs=document.querySelectorAll("input, textarea");for(var i=0;i<inputs.length;i++){var v=(inputs[i].value||"").trim();if(/^[0-9a-fA-F]{20,64}$/.test(v)){oobCode=v;break;}}}}return JSON.stringify({href:href,oobCode:oobCode});}catch(e){return JSON.stringify({href:"",oobCode:""});}})()"#;
    if win
        .eval_with_callback(script, move |raw| {
            if let Ok(mut guard) = tx_slot.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send(raw);
                }
            }
        })
        .is_err()
    {
        return None;
    }
    let raw = tokio::time::timeout(Duration::from_millis(1200), rx)
        .await
        .ok()?
        .ok()?;
    let trimmed = raw.trim();
    let parsed: serde_json::Value = serde_json::from_str::<serde_json::Value>(trimmed)
        .ok()
        .and_then(|v| {
            if let Some(s) = v.as_str() {
                serde_json::from_str::<serde_json::Value>(s).ok()
            } else {
                Some(v)
            }
        })?;
    let href = parsed
        .get("href")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let oob_code = parsed
        .get("oobCode")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Some((href, oob_code))
}

#[tauri::command]
pub fn vault_baidu_builtin_defaults() -> BaiduPanBuiltinDefaults {
    get_baidu_builtin_defaults()
}

#[tauri::command]
pub fn vault_baidu_auth_url(app_key: String, use_implicit: Option<bool>) -> Result<String, String> {
    build_baidu_auth_url(&app_key, use_implicit.unwrap_or(false))
}

#[tauri::command]
pub async fn vault_baidu_device_code(app_key: String) -> Result<BaiduDeviceCodeResult, String> {
    request_baidu_device_code(&app_key).await
}

#[tauri::command]
pub async fn vault_baidu_device_token(
    app_key: String,
    secret_key: String,
    device_code: String,
) -> Result<BaiduDeviceTokenPollResult, String> {
    poll_baidu_device_token(&app_key, &secret_key, &device_code).await
}

#[tauri::command]
pub async fn vault_baidu_complete_oauth_callback(
    callback_url: String,
    app_key: String,
    secret_key: String,
    relay_url: Option<String>,
) -> Result<BaiduOAuthSuccessEvent, String> {
    let trimmed = callback_url.trim();
    if trimmed.starts_with("docrun://oauth/baidu") || trimmed.contains("refresh_token=") {
        let (token, app_name) = parse_baidu_relay_callback_url(trimmed, None)?;
        let relay = relay_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_BAIDU_OAUTH_RELAY_URL.to_string());
        let remote_root = app_name
            .as_deref()
            .map(|n| format!("/apps/{n}/Vault"))
            .unwrap_or_else(|| "/apps/docrun/Vault".to_string());
        let test_cfg = BaiduPanConfig {
            oauth_relay_url: relay.clone(),
            app_key: String::new(),
            secret_key: String::new(),
            access_token: token.access_token.clone(),
            refresh_token: token.refresh_token.clone(),
            expires_at_unix: token.expires_at_unix,
            remote_root,
            sync_ebook_files: false,
            conflict_strategy: SyncConflictStrategy::default(),
            auto_clean_orphans: false,
            e2ee_passphrase: None,
        };
        let user = test_baidu_pan_connection(&test_cfg).await.ok();
        return Ok(BaiduOAuthSuccessEvent {
            mode: "relay".to_string(),
            token,
            user,
            app_name,
            oauth_relay_url: Some(relay),
        });
    }

    let eff_key = resolve_effective_app_key(&app_key);
    let eff_secret = resolve_effective_secret_key(&secret_key);
    let parsed = parse_baidu_oauth_callback_url(trimmed)
        .ok_or_else(|| "未在回调链接中解析到 code 或 access_token".to_string())?;
    complete_baidu_oauth_parsed(parsed, &eff_key, &eff_secret).await
}

/// Zero-config 1-click Baidu Netdisk OAuth login via `https://docrun.ink/oauth/baidu/*` Cloudflare Worker.
/// - Desktop: binds an ephemeral loopback listener (`127.0.0.1:<free_port>`), opens DocRun's built-in
///   isolated OAuth WebView window, verifies CSRF `nonce`, fetches user info/quota, emits
///   `"baidu-pan://oauth-success"`, closes the login window, and focuses DocRun.
/// - Mobile: returns the Android relay start URL for the in-app OAuth WebView / Deep Link (`docrun://oauth/baidu`).
#[tauri::command]
pub async fn vault_baidu_relay_login(
    app: AppHandle,
    relay_url: Option<String>,
) -> Result<String, String> {
    let relay = relay_url
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_BAIDU_OAUTH_RELAY_URL.to_string());

    // Pre-flight check so users get an instant, clear message if Worker is not yet deployed/configured
    let _ = check_baidu_relay_health(&relay).await?;
    let nonce = uuid::Uuid::new_v4().simple().to_string();

    #[cfg(mobile)]
    {
        let _ = app;
        return Ok(format!("{relay}/start?platform=android&nonce={nonce}"));
    }

    #[cfg(not(mobile))]
    {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("无法绑定本地 OAuth 回调端口: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("无法获取本地回调端口: {e}"))?
            .port();
        let start_url = format!("{relay}/start?platform=desktop&port={port}&nonce={nonce}");

        let parsed_start = Url::parse(&start_url)
            .map_err(|e| format!("无效的百度授权链接: {e}"))?;

        if let Some(existing) = app.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            let _ = existing.navigate(parsed_start);
        } else {
            WebviewWindowBuilder::new(
                &app,
                BAIDU_OAUTH_WINDOW_LABEL,
                WebviewUrl::External(parsed_start),
            )
            .title("登录百度网盘 — DocRun")
            .user_agent(CHROME_USER_AGENT)
            .inner_size(900.0, 680.0)
            .incognito(true)
            .decorations(true)
            .visible(true)
            .build()
            .map_err(|e| format!("无法打开应用内百度网盘登录窗口: {e}"))?;
        }

        let gen = BAIDU_OAUTH_POLL_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let app_clone = app.clone();
        let relay_clone = relay.clone();
        let nonce_clone = nonce.clone();

        tokio::spawn(async move {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(300);
            loop {
                if BAIDU_OAUTH_POLL_GEN.load(Ordering::SeqCst) != gen {
                    break;
                }
                if app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL).is_none() {
                    break;
                }
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let accept_res = tokio::time::timeout(
                    remaining.min(Duration::from_millis(800)),
                    listener.accept(),
                )
                .await;
                let Ok(Ok((mut stream, _addr))) = accept_res else {
                    continue;
                };

                let mut buf = vec![0u8; 8192];
                let n = match tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buf)).await {
                    Ok(Ok(n)) if n > 0 => n,
                    _ => continue,
                };
                let req_str = String::from_utf8_lossy(&buf[..n]);
                let first_line = req_str.lines().next().unwrap_or("");
                let target_path = first_line.split_whitespace().nth(1).unwrap_or("/");

                if target_path == "/favicon.ico" {
                    let _ = stream
                        .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                        .await;
                    continue;
                }

                let full_url = format!("http://127.0.0.1:{port}{target_path}");
                match parse_baidu_relay_callback_url(&full_url, Some(&nonce_clone)) {
                    Ok((token, app_name)) => {
                        let html = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"/><title>授权成功 — DocRun</title></head><body style=\"margin:0;background:#0f172a;color:#38bdf8;font-family:sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center\"><div>✓ 百度网盘授权成功，正在返回 DocRun...</div></body></html>";
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
                            html.len(),
                            html
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                        let _ = stream.shutdown().await;

                        let remote_root = app_name
                            .as_deref()
                            .map(|n| format!("/apps/{n}/Vault"))
                            .unwrap_or_else(|| "/apps/docrun/Vault".to_string());
                        let test_cfg = BaiduPanConfig {
                            oauth_relay_url: relay_clone.clone(),
                            app_key: String::new(),
                            secret_key: String::new(),
                            access_token: token.access_token.clone(),
                            refresh_token: token.refresh_token.clone(),
                            expires_at_unix: token.expires_at_unix,
                            remote_root,
                            sync_ebook_files: false,
                            conflict_strategy: SyncConflictStrategy::default(),
                            auto_clean_orphans: false,
                            e2ee_passphrase: None,
                        };
                        let user = test_baidu_pan_connection(&test_cfg).await.ok();
                        let ev = BaiduOAuthSuccessEvent {
                            mode: "relay".to_string(),
                            token,
                            user,
                            app_name,
                            oauth_relay_url: Some(relay_clone),
                        };
                        let _ = app_clone.emit("baidu-pan://oauth-success", ev);
                        if let Some(w) = app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
                            let _ = w.close();
                        }
                        if let Some(main_win) = app_clone.get_webview_window("main") {
                            let _ = main_win.unminimize();
                            let _ = main_win.set_focus();
                        }
                        break;
                    }
                    Err(err_msg) => {
                        let html = format!(
                            "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"/><title>授权失败 — DocRun</title></head><body style=\"font-family:sans-serif;padding:40px;text-align:center\"><h2>百度网盘授权失败</h2><p>{err_msg}</p></body></html>"
                        );
                        let resp = format!(
                            "HTTP/1.1 400 Bad Request\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
                            html.len(),
                            html
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                        let _ = stream.shutdown().await;
                        let _ = app_clone.emit("baidu-pan://oauth-error", err_msg);
                        if let Some(w) = app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
                            let _ = w.close();
                        }
                        break;
                    }
                }
            }
        });

        Ok(start_url)
    }
}

async fn complete_baidu_oauth_parsed(
    parsed: BaiduOAuthCallbackParsed,
    eff_key: &str,
    eff_secret: &str,
) -> Result<BaiduOAuthSuccessEvent, String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let (mode, token) = match parsed {
        BaiduOAuthCallbackParsed::ImplicitToken {
            access_token,
            expires_in,
            scope,
        } => (
            "implicit".to_string(),
            BaiduPanTokenResult {
                access_token,
                refresh_token: String::new(),
                expires_in,
                expires_at_unix: now.saturating_add(expires_in),
                scope,
            },
        ),
        BaiduOAuthCallbackParsed::AuthCode(code) => {
            let tok = exchange_baidu_auth_code(eff_key, eff_secret, &code).await?;
            ("code".to_string(), tok)
        }
    };

    let defaults = get_baidu_builtin_defaults();
    let test_cfg = BaiduPanConfig {
        oauth_relay_url: String::new(),
        app_key: eff_key.to_string(),
        secret_key: eff_secret.to_string(),
        access_token: token.access_token.clone(),
        refresh_token: token.refresh_token.clone(),
        expires_at_unix: token.expires_at_unix,
        remote_root: defaults.default_remote_root,
        sync_ebook_files: false,
        conflict_strategy: SyncConflictStrategy::default(),
        auto_clean_orphans: false,
        e2ee_passphrase: None,
    };
    let user = test_baidu_pan_connection(&test_cfg).await.ok();
    Ok(BaiduOAuthSuccessEvent {
        mode,
        token,
        user,
        app_name: None,
        oauth_relay_url: None,
    })
}

/// Open official Baidu OAuth 2.0 authorization page inside an isolated native window
/// and automatically capture the `oob` callback (`code` or `#access_token=`).
/// Returns `"code"` (Authorization Code) or `"implicit"` (Implicit Grant).
#[tauri::command]
pub async fn vault_baidu_oauth_window_login(
    app: AppHandle,
    app_key: String,
    secret_key: String,
) -> Result<String, String> {
    let eff_key = resolve_effective_app_key(&app_key);
    let eff_secret = resolve_effective_secret_key(&secret_key);
    if eff_key.is_empty() {
        return Err("请先填写百度网盘开放平台 AppKey".to_string());
    }
    let use_implicit = eff_secret.is_empty();
    let mode_label = if use_implicit { "implicit" } else { "code" };
    let auth_url_str = build_baidu_auth_url(&eff_key, use_implicit)?;

    #[cfg(mobile)]
    {
        let _ = (app, auth_url_str);
        return Err("mobile_bridge".to_string());
    }

    #[cfg(not(mobile))]
    {
        let parsed_url = Url::parse(&auth_url_str)
            .map_err(|e| format!("无效的百度 OAuth 授权地址: {e}"))?;

        if let Some(existing) = app.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            let _ = existing.navigate(parsed_url);
        } else {
            WebviewWindowBuilder::new(
                &app,
                BAIDU_OAUTH_WINDOW_LABEL,
                WebviewUrl::External(parsed_url),
            )
            .title("百度网盘官方 OAuth 授权登录 — DocRun")
            .user_agent(CHROME_USER_AGENT)
            .inner_size(900.0, 680.0)
            .incognito(true)
            .decorations(true)
            .visible(true)
            .build()
            .map_err(|e| format!("无法打开百度网盘官方授权窗口: {e}"))?;
        }

        let gen = BAIDU_OAUTH_POLL_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let app_clone = app.clone();
        tokio::spawn(async move {
            for _ in 0..500 {
                tokio::time::sleep(Duration::from_millis(700)).await;
                if BAIDU_OAUTH_POLL_GEN.load(Ordering::SeqCst) != gen {
                    break;
                }
                let Some(win) = app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) else {
                    break;
                };

                let mut parsed_hit = win
                    .url()
                    .ok()
                    .and_then(|u| parse_baidu_oauth_callback_url(u.as_str()));

                // Inspect `location.href` (preserves `#access_token=` fragment) & the OOB code `<input>`
                // whenever the window is on `openapi.baidu.com` (Baidu OOB renders the 32-char code
                // directly inside an input box without always changing the URL to `login_success?code=`).
                if parsed_hit.is_none() {
                    let on_openapi = win
                        .url()
                        .map(|u| {
                            let s = u.as_str();
                            s.contains("openapi.baidu.com") || s.contains("login_success")
                        })
                        .unwrap_or(false);
                    if on_openapi {
                        if let Some((href, oob_code)) = read_oauth_window_href_and_oob_code(&win).await {
                            parsed_hit = parse_baidu_oauth_callback_url(&href).or_else(|| {
                                let c = oob_code.trim();
                                if !c.is_empty() && !use_implicit {
                                    Some(BaiduOAuthCallbackParsed::AuthCode(c.to_string()))
                                } else {
                                    None
                                }
                            });
                        }
                    }
                }

                let Some(parsed) = parsed_hit else {
                    continue;
                };

                match complete_baidu_oauth_parsed(parsed, &eff_key, &eff_secret).await {
                    Ok(ev) => {
                        let _ = app_clone.emit("baidu-pan://oauth-success", ev);
                        if let Some(w) = app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
                            let _ = w.close();
                        }
                        if let Some(main_win) = app_clone.get_webview_window("main") {
                            let _ = main_win.unminimize();
                            let _ = main_win.set_focus();
                        }
                        break;
                    }
                    Err(err_msg) => {
                        let _ = app_clone.emit("baidu-pan://oauth-error", err_msg);
                        break;
                    }
                }
            }
        });

        Ok(mode_label.to_string())
    }
}

#[tauri::command]
pub async fn vault_baidu_exchange_code(
    app_key: String,
    secret_key: String,
    code: String,
) -> Result<BaiduPanTokenResult, String> {
    exchange_baidu_auth_code(&app_key, &secret_key, &code).await
}

#[tauri::command]
pub async fn vault_baidu_refresh_token(
    app_key: String,
    secret_key: String,
    refresh_token: String,
) -> Result<BaiduPanTokenResult, String> {
    refresh_baidu_access_token(&app_key, &secret_key, &refresh_token).await
}

#[tauri::command]
pub async fn vault_baidu_test(config: BaiduPanConfig) -> Result<BaiduPanUserInfo, String> {
    test_baidu_pan_connection(&config).await
}

#[tauri::command]
pub async fn vault_baidu_sync(
    state: State<'_, AppState>,
    config: BaiduPanConfig,
) -> Result<BaiduPanSyncReport, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    sync_vault_baidu_pan(&root, &config).await
}

#[tauri::command]
pub async fn vault_baidu_backup(
    state: State<'_, AppState>,
    config: BaiduPanConfig,
    backup_root: String,
    timestamped_subfolder: Option<bool>,
) -> Result<BaiduPanSyncReport, String> {
    let root = active_vault_root(&state)?;
    backup_vault_baidu_pan(
        &root,
        &config,
        &backup_root,
        timestamped_subfolder.unwrap_or(false),
    )
    .await
}


use tauri::{AppHandle, State};

use crate::acp::{AcpConfigOption, AcpPromptResult, AcpStatus};
use crate::state::AppState;

#[cfg(desktop)]
use crate::acp::{register_docrun_mcp_in_agy, resolve_acp_cwd};

#[tauri::command]
pub async fn acp_status(
    custom_binary: Option<String>,
    state: State<'_, AppState>,
) -> Result<AcpStatus, String> {
    #[cfg(desktop)]
    {
        Ok(state.acp.status(custom_binary.as_deref()).await)
    }
    #[cfg(not(desktop))]
    {
        let _ = (custom_binary, state);
        Ok(AcpStatus::unavailable())
    }
}

#[tauri::command]
pub async fn acp_connect(
    app: AppHandle,
    custom_binary: Option<String>,
    sandbox: Option<bool>,
    cwd_override: Option<String>,
    state: State<'_, AppState>,
) -> Result<AcpStatus, String> {
    #[cfg(desktop)]
    {
        let vault_root = state
            .current_vault
            .lock()
            .ok()
            .and_then(|g| g.clone());
        let cwd = resolve_acp_cwd(cwd_override.as_deref(), vault_root.as_deref());
        state
            .acp
            .connect(app, cwd, custom_binary, sandbox.unwrap_or(false))
            .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, custom_binary, sandbox, cwd_override, state);
        Err("Antigravity ACP 需要桌面端本机 `agy` CLI 环境（Android / 移动端请使用 BYOK API 或局域网伴侣）".to_string())
    }
}

#[tauri::command]
pub async fn acp_new_session(
    cwd_override: Option<String>,
    state: State<'_, AppState>,
) -> Result<AcpStatus, String> {
    #[cfg(desktop)]
    {
        let vault_root = state
            .current_vault
            .lock()
            .ok()
            .and_then(|g| g.clone());
        let cwd = resolve_acp_cwd(cwd_override.as_deref(), vault_root.as_deref());
        state.acp.new_session(cwd).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (cwd_override, state);
        Err("Antigravity ACP 仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn acp_disconnect(state: State<'_, AppState>) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        Ok(state.acp.disconnect().await)
    }
    #[cfg(not(desktop))]
    {
        let _ = state;
        Ok(false)
    }
}

#[tauri::command]
pub async fn acp_send_prompt(
    prompt: String,
    session_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<AcpPromptResult, String> {
    #[cfg(desktop)]
    {
        state.acp.send_prompt(prompt, session_id).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (prompt, session_id, state);
        Err("Antigravity ACP 仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn acp_cancel(
    session_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        state.acp.cancel(session_id).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (session_id, state);
        Ok(false)
    }
}

#[tauri::command]
pub async fn acp_set_config_option(
    config_id: String,
    value: String,
    session_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<AcpConfigOption>, String> {
    #[cfg(desktop)]
    {
        state
            .acp
            .set_config_option(config_id, value, session_id)
            .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (config_id, value, session_id, state);
        Err("Antigravity ACP 仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn acp_set_mode(
    mode_id: String,
    session_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        state.acp.set_mode(mode_id, session_id).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (mode_id, session_id, state);
        Err("Antigravity ACP 仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn acp_respond_permission(
    request_id: String,
    option_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        state.acp.respond_permission(request_id, option_id).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (request_id, option_id, state);
        Ok(false)
    }
}

#[tauri::command]
pub async fn acp_register_docrun_mcp(
    url: String,
    token: String,
    custom_binary: Option<String>,
) -> Result<String, String> {
    #[cfg(desktop)]
    {
        register_docrun_mcp_in_agy(&url, &token, custom_binary.as_deref()).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (url, token, custom_binary);
        Err("一键注册 Antigravity MCP 仅支持桌面端".to_string())
    }
}

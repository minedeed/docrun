use serde_json::Value;
use tauri::{AppHandle, State};

use crate::remote_link::{
    client as rl_client, host as rl_host, load_prefs, save_prefs, update_device_name,
    ActivePairingSession, PairStartResult, RemoteClientStatus, RemoteHostStatus, RemoteLinkPrefs,
};
use crate::state::AppState;

#[tauri::command]
pub fn remote_link_get_prefs(app: AppHandle) -> RemoteLinkPrefs {
    load_prefs(&app)
}

#[tauri::command]
pub fn remote_link_save_prefs(
    app: AppHandle,
    prefs: RemoteLinkPrefs,
) -> Result<RemoteLinkPrefs, String> {
    save_prefs(&app, prefs)
}

#[tauri::command]
pub fn remote_link_set_device_name(
    app: AppHandle,
    name: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let id = update_device_name(&app, &name)?;
    state.remote_link.emit_host_status(&app);
    state.remote_link.emit_client_status(&app);
    Ok(id.device_name)
}

#[tauri::command]
pub fn remote_link_host_status(
    app: AppHandle,
    state: State<'_, AppState>,
) -> RemoteHostStatus {
    state.remote_link.host_status(&app)
}

#[tauri::command]
pub async fn remote_link_host_start(
    app: AppHandle,
    relay_url: Option<String>,
    lan_port: Option<u16>,
    state: State<'_, AppState>,
) -> Result<RemoteHostStatus, String> {
    rl_host::start_host(&app, &state.remote_link, relay_url, lan_port).await
}

#[tauri::command]
pub async fn remote_link_host_stop(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RemoteHostStatus, String> {
    rl_host::stop_host(&app, &state.remote_link).await
}

#[tauri::command]
pub async fn remote_link_host_create_pairing(
    app: AppHandle,
    ttl_ms: Option<u64>,
    state: State<'_, AppState>,
) -> Result<ActivePairingSession, String> {
    rl_host::create_pairing_session(&app, &state.remote_link, ttl_ms).await
}

#[tauri::command]
pub fn remote_link_host_respond_approval(
    app: AppHandle,
    request_id: String,
    approve: bool,
    state: State<'_, AppState>,
) -> Result<RemoteHostStatus, String> {
    rl_host::respond_pair_approval(&app, &state.remote_link, &request_id, approve)
}

#[tauri::command]
pub fn remote_link_host_disconnect_peer(
    app: AppHandle,
    device_id: String,
    state: State<'_, AppState>,
) -> Result<RemoteHostStatus, String> {
    rl_host::disconnect_peer(&app, &state.remote_link, &device_id)
}

#[tauri::command]
pub fn remote_link_host_revoke_peer(
    app: AppHandle,
    device_id: String,
    state: State<'_, AppState>,
) -> Result<RemoteHostStatus, String> {
    rl_host::revoke_peer(&app, &state.remote_link, &device_id)
}

#[tauri::command]
pub fn remote_link_client_status(
    app: AppHandle,
    state: State<'_, AppState>,
) -> RemoteClientStatus {
    state.remote_link.client_status(&app)
}

#[tauri::command]
pub async fn remote_link_client_pair(
    app: AppHandle,
    input: String,
    relay_url: Option<String>,
    state: State<'_, AppState>,
) -> Result<PairStartResult, String> {
    rl_client::pair_with_input(&app, &state.remote_link, input, relay_url).await
}

#[tauri::command]
pub async fn remote_link_client_connect(
    app: AppHandle,
    host_id: String,
    state: State<'_, AppState>,
) -> Result<RemoteClientStatus, String> {
    rl_client::connect_saved_host(&app, &state.remote_link, &host_id).await
}

#[tauri::command]
pub async fn remote_link_client_disconnect(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RemoteClientStatus, String> {
    rl_client::disconnect_client(&app, &state.remote_link).await
}

#[tauri::command]
pub fn remote_link_client_remove_host(
    app: AppHandle,
    host_id: String,
    state: State<'_, AppState>,
) -> Result<RemoteClientStatus, String> {
    rl_client::remove_saved_host(&app, &state.remote_link, &host_id)
}

#[tauri::command]
pub async fn remote_link_client_refresh_online(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RemoteClientStatus, String> {
    rl_client::refresh_saved_hosts_online(&app, &state.remote_link).await
}

#[tauri::command]
pub async fn remote_link_client_rpc(
    method: String,
    params: Option<Value>,
    timeout_secs: Option<u64>,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    rl_client::send_remote_rpc(
        &state.remote_link,
        &method,
        params.unwrap_or(Value::Null),
        timeout_secs.unwrap_or(45),
    )
    .await
}

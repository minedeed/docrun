use std::sync::Arc;

use docrun_runner::{
    delete_custom_runner_toml, execute_snippet_with_stdin, list_custom_runner_files,
    save_custom_runner_toml, CustomRunnerFile, RunOptions, RunnerInfo, RunnerRegistry,
};
use docrun_sandbox::{default_backend, RunEvent};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::companion::{start_companion_server, CompanionStatus, DEFAULT_COMPANION_PORT};
use crate::state::{
    active_vault_root, load_runner_registry, locate_runners_dir, locate_web_dist_dir,
    mark_internal_write, AppState, AppStatus,
};

#[tauri::command]
pub async fn ping() -> AppStatus {
    let sandbox = tokio::task::spawn_blocking(docrun_sandbox::probe_capability)
        .await
        .unwrap_or_else(|_| docrun_sandbox::probe_capability());
    AppStatus {
        app: "DocRun",
        version: env!("CARGO_PKG_VERSION"),
        homepage: "https://docrun.ink",
        sandbox,
    }
}

#[tauri::command]
pub async fn list_runners(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<RunnerInfo>, String> {
    let runners_dir = locate_runners_dir(&app);
    let vault_root = state
        .current_vault
        .lock()
        .ok()
        .and_then(|g| g.clone());
    tokio::task::spawn_blocking(move || {
        let mut registry =
            RunnerRegistry::load_from_dir(&runners_dir).map_err(|e| e.to_string())?;
        if let Some(root) = vault_root {
            let custom_dir = root.join(".docrun").join("runners");
            let _ = registry.load_overlay_dir(&custom_dir);
        }
        Ok(registry.list_with_status())
    })
    .await
    .map_err(|e| format!("list_runners task failed: {e}"))?
}

#[tauri::command]
pub fn list_custom_runners(state: State<'_, AppState>) -> Result<Vec<CustomRunnerFile>, String> {
    let root = active_vault_root(&state)?;
    Ok(list_custom_runner_files(&root))
}

#[tauri::command]
pub fn save_custom_runner(
    state: State<'_, AppState>,
    toml_content: String,
) -> Result<CustomRunnerFile, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    save_custom_runner_toml(&root, &toml_content)
}

#[tauri::command]
pub fn delete_custom_runner(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    delete_custom_runner_toml(&root, &id)
}

// --- Vault Commands ---

// --- Local Sandbox Runner Commands ---

#[tauri::command]
pub async fn run_code(
    app: AppHandle,
    state: State<'_, AppState>,
    run_id: String,
    language: String,
    code: String,
    options: RunOptions,
    on_event: Channel<RunEvent>,
) -> Result<(), String> {
    let registry = load_runner_registry(&app, &state)?;
    let spec = registry.resolve(&language).map_err(|e| e.to_string())?.clone();
    let backend = default_backend().map_err(|e| e.to_string())?;

    let cancel = CancellationToken::new();
    {
        let mut runs = state.active_runs.lock().map_err(|e| e.to_string())?;
        runs.insert(run_id.clone(), cancel.clone());
    }

    let live_stdin_rx = if options.interactive_stdin {
        let (stdin_tx, stdin_rx) = mpsc::channel::<String>(32);
        let mut stdin_map = state.active_stdin.lock().map_err(|e| e.to_string())?;
        stdin_map.insert(run_id.clone(), stdin_tx);
        Some(stdin_rx)
    } else {
        None
    };

    let (tx, mut rx) = mpsc::channel::<RunEvent>(64);
    let forwarder = tokio::spawn(async move {
        while let Some(ev) = rx.recv().await {
            if on_event.send(ev).is_err() {
                break;
            }
        }
    });

    let exec_result =
        execute_snippet_with_stdin(&spec, &code, options, backend, live_stdin_rx, tx, cancel).await;
    let _ = forwarder.await;

    if let Ok(mut runs) = state.active_runs.lock() {
        runs.remove(&run_id);
    }
    if let Ok(mut stdin_map) = state.active_stdin.lock() {
        stdin_map.remove(&run_id);
    }

    exec_result.map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn send_run_stdin(
    state: State<'_, AppState>,
    run_id: String,
    input: String,
) -> Result<bool, String> {
    let tx_opt = {
        let map = state.active_stdin.lock().map_err(|e| e.to_string())?;
        map.get(&run_id).cloned()
    };
    if let Some(tx) = tx_opt {
        Ok(tx.send(input).await.is_ok())
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub fn close_run_stdin(state: State<'_, AppState>, run_id: String) -> Result<bool, String> {
    let mut map = state.active_stdin.lock().map_err(|e| e.to_string())?;
    Ok(map.remove(&run_id).is_some())
}

#[tauri::command]
pub fn stop_run(state: State<'_, AppState>, run_id: String) -> Result<bool, String> {
    let runs = state.active_runs.lock().map_err(|e| e.to_string())?;
    if let Some(token) = runs.get(&run_id) {
        token.cancel();
        Ok(true)
    } else {
        Ok(false)
    }
}

// --- LAN Desktop Companion Commands ---

#[tauri::command]
pub fn companion_status(state: State<'_, AppState>) -> Result<CompanionStatus, String> {
    let guard = state.companion.lock().map_err(|e| e.to_string())?;
    Ok(guard
        .as_ref()
        .map(|h| h.status.clone())
        .unwrap_or_default())
}

#[tauri::command]
pub async fn companion_start(
    app: AppHandle,
    state: State<'_, AppState>,
    port: Option<u16>,
) -> Result<CompanionStatus, String> {
    {
        let guard = state.companion.lock().map_err(|e| e.to_string())?;
        if let Some(existing) = guard.as_ref() {
            return Ok(existing.status.clone());
        }
    }

    let runners_dir = locate_runners_dir(&app);
    let web_dist_dir = locate_web_dist_dir(&app);
    let handle = start_companion_server(
        port.unwrap_or(DEFAULT_COMPANION_PORT),
        runners_dir,
        web_dist_dir,
        Arc::clone(&state.current_vault),
        Arc::clone(&state.active_runs),
        Arc::clone(&state.active_stdin),
    )
    .await?;

    let status = handle.status.clone();
    let mut guard = state.companion.lock().map_err(|e| e.to_string())?;
    *guard = Some(handle);
    Ok(status)
}

#[tauri::command]
pub fn companion_stop(state: State<'_, AppState>) -> Result<CompanionStatus, String> {
    let mut guard = state.companion.lock().map_err(|e| e.to_string())?;
    if let Some(handle) = guard.take() {
        handle.shutdown.cancel();
    }
    Ok(CompanionStatus::default())
}


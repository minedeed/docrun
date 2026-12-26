use std::path::PathBuf;
#[cfg(desktop)]
use std::sync::{Mutex, OnceLock};
#[cfg(desktop)]
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri::{AppHandle, State, WebviewWindow};

use crate::acp::{AcpConfigOption, AcpPromptResult};
use crate::ai_workbench::{
    list_project_files_sync, read_context_file_sync, AgentProviderInfo, AgentProviderKind,
    AiPromptImage, ClipboardImagePayload, GitChangesSnapshot, ProjectFileEntry,
    WorkbenchThreadStatus, WorkspaceInfo, WorktreeCreateResult, WorktreeMergeResult,
};
use crate::state::AppState;

#[cfg(desktop)]
use crate::ai_workbench::{
    create_git_worktree, get_git_file_diff, inspect_workspace, list_available_providers,
    list_git_changes, load_workbench_state, merge_git_worktree, read_clipboard_images_native,
    remove_git_worktree, revert_git_file, save_workbench_state,
};

#[tauri::command]
pub async fn ai_wb_list_providers(
    custom_binary: Option<String>,
) -> Result<Vec<AgentProviderInfo>, String> {
    #[cfg(desktop)]
    {
        Ok(list_available_providers(custom_binary.as_deref()))
    }
    #[cfg(not(desktop))]
    {
        let _ = custom_binary;
        Ok(Vec::new())
    }
}

#[tauri::command]
pub async fn ai_wb_inspect_workspace(path: String) -> Result<WorkspaceInfo, String> {
    #[cfg(desktop)]
    {
        Ok(inspect_workspace(&PathBuf::from(path)).await)
    }
    #[cfg(not(desktop))]
    {
        Ok(WorkspaceInfo {
            path,
            name: String::new(),
            exists: false,
            is_git_repo: false,
            git_root: None,
            branch: None,
            dirty_count: 0,
        })
    }
}

#[tauri::command]
pub async fn ai_wb_thread_status(
    thread_id: String,
    provider: Option<AgentProviderKind>,
    state: State<'_, AppState>,
) -> Result<WorkbenchThreadStatus, String> {
    let prov = provider.unwrap_or(AgentProviderKind::Antigravity);
    #[cfg(desktop)]
    {
        Ok(state.ai_workbench.thread_status(&thread_id, prov).await)
    }
    #[cfg(not(desktop))]
    {
        let _ = state;
        Ok(WorkbenchThreadStatus::disconnected(thread_id, prov))
    }
}

#[tauri::command]
pub async fn ai_wb_connect_thread(
    app: AppHandle,
    thread_id: String,
    provider: Option<AgentProviderKind>,
    cwd: String,
    custom_binary: Option<String>,
    sandbox: Option<bool>,
    auto_approve: Option<bool>,
    state: State<'_, AppState>,
) -> Result<WorkbenchThreadStatus, String> {
    #[cfg(desktop)]
    {
        state
            .ai_workbench
            .connect_thread(
                app,
                thread_id,
                provider.unwrap_or(AgentProviderKind::Antigravity),
                PathBuf::from(cwd),
                custom_binary,
                sandbox.unwrap_or(false),
                auto_approve.unwrap_or(true),
            )
            .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (
            app,
            thread_id,
            provider,
            cwd,
            custom_binary,
            sandbox,
            auto_approve,
            state,
        );
        Err("AI 工作台模式需要桌面端本机 CLI 环境".to_string())
    }
}

#[tauri::command]
pub async fn ai_wb_disconnect_thread(
    thread_id: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        Ok(state.ai_workbench.disconnect_thread(&thread_id).await)
    }
    #[cfg(not(desktop))]
    {
        let _ = (thread_id, state);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_send_prompt(
    thread_id: String,
    prompt: String,
    images: Option<Vec<AiPromptImage>>,
    turn_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<AcpPromptResult, String> {
    #[cfg(desktop)]
    {
        state
            .ai_workbench
            .send_prompt(&thread_id, prompt, images.unwrap_or_default(), turn_id)
            .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (thread_id, prompt, images, turn_id, state);
        Err("AI 工作台模式仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn ai_wb_cancel_thread(
    thread_id: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        state.ai_workbench.cancel_thread(&thread_id).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (thread_id, state);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_set_config_option(
    thread_id: String,
    config_id: String,
    value: String,
    state: State<'_, AppState>,
) -> Result<Vec<AcpConfigOption>, String> {
    #[cfg(desktop)]
    {
        state
            .ai_workbench
            .set_config_option(&thread_id, config_id, value)
            .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (thread_id, config_id, value, state);
        Err("AI 工作台模式仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn ai_wb_set_mode(
    thread_id: String,
    mode_id: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        state.ai_workbench.set_mode(&thread_id, mode_id).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (thread_id, mode_id, state);
        Err("AI 工作台模式仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn ai_wb_respond_permission(
    thread_id: String,
    request_id: String,
    option_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        state
            .ai_workbench
            .respond_permission(&thread_id, request_id, option_id)
            .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (thread_id, request_id, option_id, state);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_set_auto_approve(
    thread_id: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        state
            .ai_workbench
            .set_auto_approve(&thread_id, enabled)
            .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (thread_id, enabled, state);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_create_worktree(
    app: AppHandle,
    repo_path: String,
    thread_id: String,
    branch_hint: Option<String>,
) -> Result<WorktreeCreateResult, String> {
    #[cfg(desktop)]
    {
        create_git_worktree(
            &app,
            &PathBuf::from(repo_path),
            &thread_id,
            branch_hint.as_deref(),
        )
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, repo_path, thread_id, branch_hint);
        Err("Git Worktree 隔离仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn ai_wb_remove_worktree(
    repo_path: String,
    worktree_path: String,
    delete_branch: Option<bool>,
    branch_name: Option<String>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        remove_git_worktree(
            &PathBuf::from(repo_path),
            &PathBuf::from(worktree_path),
            delete_branch.unwrap_or(false),
            branch_name.as_deref(),
        )
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (repo_path, worktree_path, delete_branch, branch_name);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_merge_worktree(
    repo_path: String,
    worktree_path: String,
    branch_name: String,
    commit_message: Option<String>,
    cleanup_worktree: Option<bool>,
) -> Result<WorktreeMergeResult, String> {
    #[cfg(desktop)]
    {
        merge_git_worktree(
            &PathBuf::from(repo_path),
            &PathBuf::from(worktree_path),
            &branch_name,
            commit_message.as_deref(),
            cleanup_worktree.unwrap_or(true),
        )
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (
            repo_path,
            worktree_path,
            branch_name,
            commit_message,
            cleanup_worktree,
        );
        Err("Git Worktree 合并仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn ai_wb_git_changes(cwd: String) -> Result<GitChangesSnapshot, String> {
    #[cfg(desktop)]
    {
        list_git_changes(&PathBuf::from(cwd)).await
    }
    #[cfg(not(desktop))]
    {
        let _ = cwd;
        Ok(GitChangesSnapshot {
            is_git_repo: false,
            branch: None,
            files: Vec::new(),
            total_additions: 0,
            total_deletions: 0,
        })
    }
}

#[tauri::command]
pub async fn ai_wb_git_file_diff(
    cwd: String,
    rel_path: String,
    untracked: Option<bool>,
) -> Result<String, String> {
    #[cfg(desktop)]
    {
        get_git_file_diff(&PathBuf::from(cwd), &rel_path, untracked.unwrap_or(false)).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (cwd, rel_path, untracked);
        Ok(String::new())
    }
}

#[tauri::command]
pub async fn ai_wb_git_revert_file(
    cwd: String,
    rel_path: String,
    untracked: Option<bool>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        revert_git_file(&PathBuf::from(cwd), &rel_path, untracked.unwrap_or(false)).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (cwd, rel_path, untracked);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_list_project_files(
    cwd: String,
    query: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ProjectFileEntry>, String> {
    let dir = PathBuf::from(cwd);
    let q = query.unwrap_or_default();
    let lim = limit.unwrap_or(40);
    tokio::task::spawn_blocking(move || list_project_files_sync(&dir, &q, lim))
        .await
        .map_err(|e| format!("扫描项目文件失败: {e}"))
}

#[tauri::command]
pub async fn ai_wb_read_context_file(
    cwd: String,
    rel_path: String,
    max_bytes: Option<usize>,
) -> Result<String, String> {
    let dir = PathBuf::from(cwd);
    let max_b = max_bytes.unwrap_or(48 * 1024);
    tokio::task::spawn_blocking(move || read_context_file_sync(&dir, &rel_path, max_b))
        .await
        .map_err(|e| format!("读取上下文文件失败: {e}"))?
}

#[cfg(desktop)]
static STATE_FILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

#[cfg(desktop)]
fn state_file_lock() -> &'static Mutex<()> {
    STATE_FILE_LOCK.get_or_init(|| Mutex::new(()))
}

#[cfg(desktop)]
pub(crate) fn floating_window_label(win_id: &str) -> String {
    let clean: String = win_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    format!("ai-float-{}", if clean.is_empty() { "win" } else { &clean })
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiWorkbenchStatePatch {
    pub upsert_thread: Option<serde_json::Value>,
    pub floating_chats: Option<serde_json::Value>,
    pub active_thread_id: Option<String>,
    pub project_id_for_memories: Option<String>,
    pub memories: Option<serde_json::Value>,
}

#[tauri::command]
pub async fn ai_wb_load_state(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        let _guard = state_file_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        load_workbench_state(&app)
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(None)
    }
}

#[tauri::command]
pub async fn ai_wb_save_state(
    app: AppHandle,
    window: WebviewWindow,
    json_payload: String,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        {
            let _guard = state_file_lock()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            save_workbench_state(&app, &json_payload)?;
        }
        let _ = app.emit(
            "ai-workbench://state-changed",
            serde_json::json!({ "sourceLabel": window.label() }),
        );
        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, window, json_payload);
        Ok(())
    }
}

#[tauri::command]
pub async fn ai_wb_patch_state(
    app: AppHandle,
    window: WebviewWindow,
    patch: AiWorkbenchStatePatch,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        {
            let _guard = state_file_lock()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let raw = load_workbench_state(&app)?.unwrap_or_else(|| "{}".to_string());
            let mut root: serde_json::Value =
                serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}));
            if !root.is_object() {
                root = serde_json::json!({});
            }
            if let Some(obj) = root.as_object_mut() {
                if let Some(thread_val) = patch.upsert_thread {
                    if let Some(tid) = thread_val.get("id").and_then(|v| v.as_str()) {
                        let threads = obj
                            .entry("threads")
                            .or_insert_with(|| serde_json::Value::Array(Vec::new()));
                        if let Some(arr) = threads.as_array_mut() {
                            if let Some(slot) = arr.iter_mut().find(|item| {
                                item.get("id").and_then(|v| v.as_str()) == Some(tid)
                            }) {
                                *slot = thread_val;
                            } else {
                                arr.push(thread_val);
                            }
                        }
                    }
                }
                if let Some(floats) = patch.floating_chats {
                    obj.insert("floatingChats".to_string(), floats);
                }
                if let Some(active_tid) = patch.active_thread_id {
                    obj.insert(
                        "activeThreadId".to_string(),
                        serde_json::Value::String(active_tid),
                    );
                }
                if let (Some(pid), Some(mems)) = (patch.project_id_for_memories, patch.memories) {
                    if let Some(projects) = obj.get_mut("projects").and_then(|v| v.as_array_mut()) {
                        if let Some(proj) = projects.iter_mut().find(|item| {
                            item.get("id").and_then(|v| v.as_str()) == Some(pid.as_str())
                        }) {
                            if let Some(proj_obj) = proj.as_object_mut() {
                                proj_obj.insert("memories".to_string(), mems);
                            }
                        }
                    }
                }
            }
            let serialized = serde_json::to_string(&root)
                .map_err(|e| format!("序列化 AI 工作台状态失败: {e}"))?;
            save_workbench_state(&app, &serialized)?;
        }
        let _ = app.emit(
            "ai-workbench://state-changed",
            serde_json::json!({ "sourceLabel": window.label() }),
        );
        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, window, patch);
        Ok(())
    }
}

#[tauri::command]
pub async fn ai_wb_open_floating_window(
    app: AppHandle,
    win_id: String,
    title: String,
    width: Option<f64>,
    height: Option<f64>,
    always_on_top: Option<bool>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let label = floating_window_label(&win_id);
        if let Some(existing) = app.get_webview_window(&label) {
            let _ = existing.set_title(&title);
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            return Ok(true);
        }

        let w = width.unwrap_or(540.0).clamp(380.0, 1280.0);
        let h = height.unwrap_or(580.0).clamp(340.0, 960.0);
        let win_id_json = serde_json::to_string(&win_id).unwrap_or_else(|_| "\"\"".to_string());
        let init_script = format!("window.__DOCRUN_FLOATING_WIN_ID__ = {win_id_json};");
        let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
            .initialization_script(&init_script)
            .title(&title)
            .inner_size(w, h)
            .min_inner_size(360.0, 320.0)
            .decorations(false)
            .transparent(true)
            .resizable(true)
            .maximizable(true)
            .always_on_top(always_on_top.unwrap_or(false))
            .disable_drag_drop_handler();

        builder
            .build()
            .map_err(|e| format!("创建独立悬浮对话窗口失败: {e}"))?;
        Ok(true)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, win_id, title, width, height, always_on_top);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_close_floating_window(app: AppHandle, win_id: String) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let label = floating_window_label(&win_id);
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut guard) = state.saved_window_bounds.lock() {
                guard.remove(&label);
            }
        }
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.destroy();
            return Ok(true);
        }
        Ok(false)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, win_id);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_focus_floating_window(app: AppHandle, win_id: String) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let label = floating_window_label(&win_id);
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
            return Ok(true);
        }
        Ok(false)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, win_id);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_show_main_window(
    app: AppHandle,
    open_ai_mode: Option<bool>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.unminimize();
            let _ = main.show();
            let _ = main.set_focus();
            if open_ai_mode == Some(true) {
                let _ = app.emit("docrun://tray-open-ai", serde_json::json!({}));
            }
            return Ok(true);
        }
        Ok(false)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, open_ai_mode);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_read_clipboard_images() -> Result<Vec<ClipboardImagePayload>, String> {
    #[cfg(desktop)]
    {
        Ok(read_clipboard_images_native().await)
    }
    #[cfg(not(desktop))]
    {
        Ok(Vec::new())
    }
}

#[tauri::command]
pub async fn ai_wb_dock_thread_to_main(
    app: AppHandle,
    thread_id: String,
    source_win_id: String,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.unminimize();
            let _ = main.show();
            let _ = main.set_focus();
        }
        let _ = app.emit("docrun://tray-open-ai", serde_json::json!({}));
        let _ = app.emit(
            "ai-workbench://dock-thread",
            serde_json::json!({ "threadId": thread_id, "sourceWinId": source_win_id }),
        );
        Ok(true)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, thread_id, source_win_id);
        Ok(false)
    }
}

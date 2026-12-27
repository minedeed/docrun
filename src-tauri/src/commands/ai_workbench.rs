use std::path::PathBuf;
#[cfg(desktop)]
use std::sync::{Mutex, OnceLock};
#[cfg(desktop)]
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri::{AppHandle, State, WebviewWindow};

use crate::acp::{AcpConfigOption, AcpPromptResult};
use crate::ai_workbench::{
    list_project_files_sync, read_context_file_sync, AgentProviderInfo, AgentProviderKind,
    AiPromptImage, CliQuotaSnapshot, ClipboardImagePayload, GitChangesSnapshot, ProjectFileEntry,
    RemoteSshConfig, SshHostEntry, WorkbenchThreadStatus, WorkspaceInfo, WorktreeCreateResult,
    WorktreeMergeResult,
};
use crate::state::AppState;

#[cfg(desktop)]
use crate::ai_workbench::{
    create_git_worktree, create_project_workspace, default_projects_dir, fetch_cli_quota,
    get_git_file_diff, inspect_workspace, list_available_providers, list_git_changes,
    list_project_files_remote, list_ssh_config_hosts, load_workbench_state, merge_git_worktree,
    read_clipboard_images_native, read_context_file_remote, remove_git_worktree, revert_git_file,
    save_workbench_state,
};

#[tauri::command]
pub async fn ai_wb_cli_quota(
    custom_binary: Option<String>,
    remote: Option<RemoteSshConfig>,
) -> Result<CliQuotaSnapshot, String> {
    #[cfg(desktop)]
    {
        Ok(fetch_cli_quota(custom_binary.as_deref(), remote.as_ref()).await)
    }
    #[cfg(not(desktop))]
    {
        let _ = (custom_binary, remote);
        Ok(CliQuotaSnapshot {
            available: false,
            source_label: "桌面端".to_string(),
            fetched_at: 0,
            description: None,
            groups: Vec::new(),
            error: Some("AI 工作台模式仅支持桌面端".to_string()),
        })
    }
}

#[tauri::command]
pub async fn ai_wb_list_ssh_hosts() -> Result<Vec<SshHostEntry>, String> {
    #[cfg(desktop)]
    {
        Ok(list_ssh_config_hosts())
    }
    #[cfg(not(desktop))]
    {
        Ok(Vec::new())
    }
}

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
pub async fn ai_wb_default_projects_dir() -> Result<String, String> {
    #[cfg(desktop)]
    {
        Ok(default_projects_dir())
    }
    #[cfg(not(desktop))]
    {
        Ok(String::new())
    }
}

#[tauri::command]
pub async fn ai_wb_create_project_workspace(
    parent_dir: String,
    project_name: String,
    init_git: Option<bool>,
) -> Result<WorkspaceInfo, String> {
    #[cfg(desktop)]
    {
        create_project_workspace(&parent_dir, &project_name, init_git.unwrap_or(true)).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (parent_dir, project_name, init_git);
        Err("AI 工作台新建本地项目需要在桌面端或已联机主机上执行".to_string())
    }
}

#[tauri::command]
pub async fn ai_wb_inspect_workspace(
    path: String,
    remote: Option<RemoteSshConfig>,
) -> Result<WorkspaceInfo, String> {
    #[cfg(desktop)]
    {
        Ok(inspect_workspace(&PathBuf::from(path), remote.as_ref()).await)
    }
    #[cfg(not(desktop))]
    {
        let _ = remote;
        Ok(WorkspaceInfo {
            path,
            name: String::new(),
            exists: false,
            is_git_repo: false,
            git_root: None,
            branch: None,
            dirty_count: 0,
            remote_agy_path: None,
            error: Some("AI 工作台模式仅支持桌面端".to_string()),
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
    remote: Option<RemoteSshConfig>,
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
                remote,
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
            remote,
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
    remote: Option<RemoteSshConfig>,
) -> Result<WorktreeCreateResult, String> {
    #[cfg(desktop)]
    {
        create_git_worktree(
            &app,
            &PathBuf::from(repo_path),
            &thread_id,
            branch_hint.as_deref(),
            remote.as_ref(),
        )
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, repo_path, thread_id, branch_hint, remote);
        Err("Git Worktree 隔离仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn ai_wb_remove_worktree(
    repo_path: String,
    worktree_path: String,
    delete_branch: Option<bool>,
    branch_name: Option<String>,
    remote: Option<RemoteSshConfig>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        remove_git_worktree(
            &PathBuf::from(repo_path),
            &PathBuf::from(worktree_path),
            delete_branch.unwrap_or(false),
            branch_name.as_deref(),
            remote.as_ref(),
        )
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (repo_path, worktree_path, delete_branch, branch_name, remote);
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
    remote: Option<RemoteSshConfig>,
) -> Result<WorktreeMergeResult, String> {
    #[cfg(desktop)]
    {
        merge_git_worktree(
            &PathBuf::from(repo_path),
            &PathBuf::from(worktree_path),
            &branch_name,
            commit_message.as_deref(),
            cleanup_worktree.unwrap_or(true),
            remote.as_ref(),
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
            remote,
        );
        Err("Git Worktree 合并仅支持桌面端".to_string())
    }
}

#[tauri::command]
pub async fn ai_wb_git_changes(
    cwd: String,
    remote: Option<RemoteSshConfig>,
) -> Result<GitChangesSnapshot, String> {
    #[cfg(desktop)]
    {
        list_git_changes(&PathBuf::from(cwd), remote.as_ref()).await
    }
    #[cfg(not(desktop))]
    {
        let _ = (cwd, remote);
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
    remote: Option<RemoteSshConfig>,
) -> Result<String, String> {
    #[cfg(desktop)]
    {
        get_git_file_diff(
            &PathBuf::from(cwd),
            &rel_path,
            untracked.unwrap_or(false),
            remote.as_ref(),
        )
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (cwd, rel_path, untracked, remote);
        Ok(String::new())
    }
}

#[tauri::command]
pub async fn ai_wb_git_revert_file(
    cwd: String,
    rel_path: String,
    untracked: Option<bool>,
    remote: Option<RemoteSshConfig>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        revert_git_file(
            &PathBuf::from(cwd),
            &rel_path,
            untracked.unwrap_or(false),
            remote.as_ref(),
        )
        .await
    }
    #[cfg(not(desktop))]
    {
        let _ = (cwd, rel_path, untracked, remote);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_list_project_files(
    cwd: String,
    query: Option<String>,
    limit: Option<usize>,
    remote: Option<RemoteSshConfig>,
) -> Result<Vec<ProjectFileEntry>, String> {
    let q = query.unwrap_or_default();
    let lim = limit.unwrap_or(40);
    #[cfg(desktop)]
    if let Some(ssh) = remote {
        return list_project_files_remote(&ssh, &cwd, &q, lim).await;
    }
    #[cfg(not(desktop))]
    let _ = remote;
    let dir = PathBuf::from(cwd);
    tokio::task::spawn_blocking(move || list_project_files_sync(&dir, &q, lim))
        .await
        .map_err(|e| format!("扫描项目文件失败: {e}"))
}

#[tauri::command]
pub async fn ai_wb_read_context_file(
    cwd: String,
    rel_path: String,
    max_bytes: Option<usize>,
    remote: Option<RemoteSshConfig>,
) -> Result<String, String> {
    let max_b = max_bytes.unwrap_or(48 * 1024);
    #[cfg(desktop)]
    if let Some(ssh) = remote {
        return read_context_file_remote(&ssh, &cwd, &rel_path, max_b).await;
    }
    #[cfg(not(desktop))]
    let _ = remote;
    let dir = PathBuf::from(cwd);
    tokio::task::spawn_blocking(move || read_context_file_sync(&dir, &rel_path, max_b))
        .await
        .map_err(|e| format!("读取上下文文件失败: {e}"))?
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct LocalFilePreview {
    pub path: String,
    pub file_name: String,
    pub is_markdown: bool,
    pub content: String,
    pub truncated: bool,
    pub line_start: Option<usize>,
    pub line_end: Option<usize>,
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn parse_local_href_and_lines(raw_href: &str) -> (String, Option<usize>, Option<usize>) {
    let trimmed = raw_href.trim();
    let (without_hash, hash) = match trimmed.split_once('#') {
        Some((before, frag)) => (before, Some(frag)),
        None => (trimmed, None),
    };
    let (without_query, _) = match without_hash.split_once('?') {
        Some((before, q)) => (before, Some(q)),
        None => (without_hash, None),
    };

    let (mut line_start, mut line_end) = (None, None);
    if let Some(frag) = hash {
        let clean = frag.trim().trim_start_matches(['L', 'l']);
        if let Some((a, b)) = clean.split_once('-') {
            line_start = a.trim().trim_start_matches(['L', 'l']).parse::<usize>().ok();
            line_end = b.trim().trim_start_matches(['L', 'l']).parse::<usize>().ok();
        } else if let Ok(n) = clean.parse::<usize>() {
            line_start = Some(n);
            line_end = Some(n);
        }
    }

    let decoded = if let Some(rest) = without_query.strip_prefix("file://") {
        let path_part = if let Some(after_local) = rest.strip_prefix("localhost") {
            after_local
        } else {
            rest
        };
        let dec = percent_decode_path(path_part);
        // Handle Windows file:///C:/foo -> C:/foo
        if cfg!(windows) && dec.starts_with('/') && dec.as_bytes().get(2) == Some(&b':') {
            dec[1..].to_string()
        } else {
            dec
        }
    } else {
        percent_decode_path(without_query)
    };

    (decoded, line_start, line_end)
}

#[tauri::command]
pub async fn ai_wb_read_local_file_preview(
    raw_href: String,
    cwd: Option<String>,
    remote: Option<RemoteSshConfig>,
) -> Result<LocalFilePreview, String> {
    let (decoded_path, line_start, line_end) = parse_local_href_and_lines(&raw_href);
    if decoded_path.trim().is_empty() {
        return Err("无效的文件链接".to_string());
    }

    const MAX_PREVIEW_BYTES: usize = 512 * 1024;
    let candidate = PathBuf::from(&decoded_path);
    let resolved = if candidate.is_absolute() {
        candidate
    } else if let Some(base) = cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        PathBuf::from(base).join(&candidate)
    } else {
        candidate
    };

    let file_name = resolved
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&decoded_path)
        .to_string();
    let ext = resolved
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_markdown = matches!(ext.as_str(), "md" | "markdown" | "mdx" | "mdown");

    #[cfg(desktop)]
    if let Some(ssh) = remote {
        if !resolved.exists() {
            let base = cwd.clone().unwrap_or_default();
            let text = read_context_file_remote(&ssh, &base, &decoded_path, MAX_PREVIEW_BYTES).await?;
            let truncated = text.len() >= MAX_PREVIEW_BYTES;
            return Ok(LocalFilePreview {
                path: decoded_path,
                file_name,
                is_markdown,
                content: text,
                truncated,
                line_start,
                line_end,
            });
        }
    }
    #[cfg(not(desktop))]
    let _ = remote;

    tokio::task::spawn_blocking(move || {
        let canonical = resolved.canonicalize().unwrap_or(resolved);
        let meta = std::fs::metadata(&canonical)
            .map_err(|e| format!("无法访问文件 {}: {e}", canonical.display()))?;
        if !meta.is_file() {
            return Err(format!("目标不是普通文件: {}", canonical.display()));
        }
        let mut f = std::fs::File::open(&canonical)
            .map_err(|e| format!("无法打开文件 {}: {e}", canonical.display()))?;
        use std::io::Read;
        let mut buf = Vec::with_capacity((meta.len() as usize).min(MAX_PREVIEW_BYTES + 1));
        f.by_ref()
            .take((MAX_PREVIEW_BYTES + 1) as u64)
            .read_to_end(&mut buf)
            .map_err(|e| format!("读取文件失败: {e}"))?;
        let truncated = buf.len() > MAX_PREVIEW_BYTES;
        if truncated {
            buf.truncate(MAX_PREVIEW_BYTES);
        }
        // Reject obvious binary files containing NUL bytes
        if buf.iter().take(4096).any(|&b| b == 0) {
            return Err("该文件为二进制文件，暂不支持文本预览".to_string());
        }
        let content = String::from_utf8_lossy(&buf).into_owned();
        Ok(LocalFilePreview {
            path: canonical.to_string_lossy().into_owned(),
            file_name,
            is_markdown,
            content,
            truncated,
            line_start,
            line_end,
        })
    })
    .await
    .map_err(|e| format!("预览文件任务失败: {e}"))?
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
    pub upsert_project: Option<serde_json::Value>,
    pub upsert_thread: Option<serde_json::Value>,
    pub delete_thread_id: Option<String>,
    pub floating_chats: Option<serde_json::Value>,
    pub active_project_id: Option<String>,
    pub active_thread_id: Option<String>,
    pub default_auto_approve: Option<bool>,
    pub default_project_output_dir: Option<String>,
    pub project_id_for_memories: Option<String>,
    pub memories: Option<serde_json::Value>,
}

#[tauri::command]
pub async fn ai_wb_load_state(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        tokio::task::spawn_blocking(move || {
            let _guard = state_file_lock()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            load_workbench_state(&app)
        })
        .await
        .map_err(|e| format!("读取 AI 工作台历史线程异常: {e}"))?
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(None)
    }
}

#[cfg(desktop)]
pub(crate) fn has_active_bound_floating_windows(app: &AppHandle) -> bool {
    let standby: std::collections::HashSet<String> = app
        .try_state::<AppState>()
        .and_then(|st| {
            st.floating_pool
                .lock()
                .ok()
                .map(|p| p.standby_labels.iter().cloned().collect())
        })
        .unwrap_or_default();
    app.webview_windows()
        .keys()
        .any(|k| k.starts_with("ai-float-") && !standby.contains(k))
}

#[cfg(desktop)]
fn resolve_floating_window_label(app: &AppHandle, win_id: &str) -> String {
    if let Some(st) = app.try_state::<AppState>() {
        if let Ok(pool) = st.floating_pool.lock() {
            if let Some(mapped) = pool.resolve_label(win_id) {
                return mapped;
            }
        }
    }
    floating_window_label(win_id)
}

#[cfg(desktop)]
pub(crate) fn prewarm_standby_floating_window_inner(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };
    let label = {
        let Ok(mut pool) = state.floating_pool.lock() else {
            return false;
        };
        // Prune any dead standby labels first
        let pool_ref = &mut *pool;
        pool_ref
            .standby_labels
            .retain(|l| app.get_webview_window(l).is_some());
        pool_ref
            .ready_standby_labels
            .retain(|l| pool_ref.standby_labels.iter().any(|s| s == l));
        // Keep at most 1 prewarmed hidden standby window to balance instant pop-out and RAM
        if !pool.standby_labels.is_empty() {
            return false;
        }
        pool.next_standby_seq += 1;
        let next_label = format!("ai-float-standby-{}", pool.next_standby_seq);
        pool.standby_labels.push(next_label.clone());
        next_label
    };

    let init_script = "window.__DOCRUN_FLOATING_STANDBY__ = true;";
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .initialization_script(init_script)
        .title("DocRun")
        .inner_size(540.0, 580.0)
        .min_inner_size(360.0, 320.0)
        .decorations(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .resizable(true)
        .maximizable(true)
        .visible(false)
        .skip_taskbar(true)
        .disable_drag_drop_handler()
        .build();

    if built.is_err() {
        if let Ok(mut pool) = state.floating_pool.lock() {
            pool.standby_labels.retain(|l| l != &label);
            pool.ready_standby_labels.remove(&label);
        }
        return false;
    }
    true
}

#[cfg(desktop)]
fn schedule_replenish_standby_window(app: &AppHandle, delay_ms: u64) {
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
        // Only replenish if main window is still alive
        if app_clone.get_webview_window("main").is_some() {
            let _ = prewarm_standby_floating_window_inner(&app_clone);
        }
    });
}

pub(crate) async fn ai_wb_save_state_inner(
    app: &AppHandle,
    source_label: &str,
    json_payload: String,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let app_for_io = app.clone();
        tokio::task::spawn_blocking(move || {
            let _guard = state_file_lock()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            save_workbench_state(&app_for_io, &json_payload)
        })
        .await
        .map_err(|e| format!("保存 AI 工作台历史线程异常: {e}"))??;

        let has_remote_peers = app
            .try_state::<AppState>()
            .map(|st| st.remote_link.has_connected_peers())
            .unwrap_or(false);
        if source_label == "remote" || has_remote_peers || has_active_bound_floating_windows(app) {
            let _ = app.emit(
                "ai-workbench://state-changed",
                serde_json::json!({ "sourceLabel": source_label }),
            );
        }
        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, source_label, json_payload);
        Ok(())
    }
}

#[tauri::command]
pub async fn ai_wb_save_state(
    app: AppHandle,
    window: WebviewWindow,
    json_payload: String,
) -> Result<(), String> {
    ai_wb_save_state_inner(&app, window.label(), json_payload).await
}

pub(crate) async fn ai_wb_patch_state_inner(
    app: &AppHandle,
    source_label: &str,
    patch: AiWorkbenchStatePatch,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let app_for_io = app.clone();
        let is_remote_source = source_label == "remote";
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let _guard = state_file_lock()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let raw = load_workbench_state(&app_for_io)?.unwrap_or_else(|| "{}".to_string());
            let mut root: serde_json::Value =
                serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}));
            if !root.is_object() {
                root = serde_json::json!({});
            }
            if let Some(obj) = root.as_object_mut() {
                if let Some(project_val) = patch.upsert_project {
                    if let Some(pid) = project_val.get("id").and_then(|v| v.as_str()) {
                        let projects = obj
                            .entry("projects")
                            .or_insert_with(|| serde_json::Value::Array(Vec::new()));
                        if let Some(arr) = projects.as_array_mut() {
                            if let Some(slot) = arr.iter_mut().find(|item| {
                                item.get("id").and_then(|v| v.as_str()) == Some(pid)
                            }) {
                                *slot = project_val;
                            } else {
                                arr.insert(0, project_val);
                            }
                        }
                    }
                }
                if let Some(thread_val) = patch.upsert_thread {
                    if let Some(tid) = thread_val.get("id").and_then(|v| v.as_str()) {
                        let threads = obj
                            .entry("threads")
                            .or_insert_with(|| serde_json::Value::Array(Vec::new()));
                        if let Some(arr) = threads.as_array_mut() {
                            if let Some(slot) = arr.iter_mut().find(|item| {
                                item.get("id").and_then(|v| v.as_str()) == Some(tid)
                            }) {
                                if is_remote_source {
                                    *slot = merge_remote_thread_preserving_desktop_history(
                                        slot, thread_val,
                                    );
                                } else {
                                    *slot = thread_val;
                                }
                            } else {
                                arr.push(thread_val);
                            }
                        }
                    }
                }
                if let Some(delete_tid) = patch.delete_thread_id {
                    if let Some(threads) = obj.get_mut("threads").and_then(|v| v.as_array_mut()) {
                        threads.retain(|item| {
                            item.get("id").and_then(|v| v.as_str()) != Some(delete_tid.as_str())
                        });
                    }
                    if obj.get("activeThreadId").and_then(|v| v.as_str())
                        == Some(delete_tid.as_str())
                    {
                        obj.insert("activeThreadId".to_string(), serde_json::Value::Null);
                    }
                }
                if let Some(default_auto) = patch.default_auto_approve {
                    let prefs = obj
                        .entry("prefs")
                        .or_insert_with(|| serde_json::json!({}));
                    if let Some(prefs_obj) = prefs.as_object_mut() {
                        prefs_obj.insert(
                            "defaultAutoApprove".to_string(),
                            serde_json::Value::Bool(default_auto),
                        );
                    }
                }
                if let Some(output_dir) = patch.default_project_output_dir {
                    let prefs = obj
                        .entry("prefs")
                        .or_insert_with(|| serde_json::json!({}));
                    if let Some(prefs_obj) = prefs.as_object_mut() {
                        prefs_obj.insert(
                            "defaultProjectOutputDir".to_string(),
                            serde_json::Value::String(output_dir),
                        );
                    }
                }
                if let Some(floats) = patch.floating_chats {
                    obj.insert("floatingChats".to_string(), floats);
                }
                if let Some(active_pid) = patch.active_project_id {
                    obj.insert(
                        "activeProjectId".to_string(),
                        serde_json::Value::String(active_pid),
                    );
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
            save_workbench_state(&app_for_io, &serialized)
        })
        .await
        .map_err(|e| format!("合并保存 AI 工作台状态线程异常: {e}"))??;

        let has_remote_peers = app
            .try_state::<AppState>()
            .map(|st| st.remote_link.has_connected_peers())
            .unwrap_or(false);
        if source_label == "remote" || has_remote_peers || has_active_bound_floating_windows(app) {
            let _ = app.emit(
                "ai-workbench://state-changed",
                serde_json::json!({ "sourceLabel": source_label }),
            );
        }
        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, source_label, patch);
        Ok(())
    }
}

#[tauri::command]
pub async fn ai_wb_patch_state(
    app: AppHandle,
    window: WebviewWindow,
    patch: AiWorkbenchStatePatch,
) -> Result<(), String> {
    ai_wb_patch_state_inner(&app, window.label(), patch).await
}

#[tauri::command]
pub async fn ai_wb_prewarm_floating_window(app: AppHandle) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        Ok(prewarm_standby_floating_window_inner(&app))
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_mark_standby_ready(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let label = window.label().to_string();
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut pool) = state.floating_pool.lock() {
                if pool.is_standby_label(&label) {
                    pool.ready_standby_labels.insert(label);
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, window);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_take_floating_bootstrap(
    app: AppHandle,
    win_id: String,
) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut pool) = state.floating_pool.lock() {
                return Ok(pool.bootstrap_by_win_id.remove(&win_id));
            }
        }
        Ok(None)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, win_id);
        Ok(None)
    }
}

#[tauri::command]
pub async fn ai_wb_reveal_floating_window(window: WebviewWindow) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
        let _ = window.set_skip_taskbar(false);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        Ok(true)
    }
    #[cfg(not(desktop))]
    {
        let _ = window;
        Ok(false)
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
    bootstrap_json: Option<String>,
) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let existing_label = resolve_floating_window_label(&app, &win_id);
        if let Some(existing) = app.get_webview_window(&existing_label) {
            let _ = existing.set_title(&title);
            let _ = existing.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            return Ok(true);
        }

        let w = width.unwrap_or(540.0).clamp(380.0, 1280.0);
        let h = height.unwrap_or(580.0).clamp(340.0, 960.0);

        // Fast path: bind an already-prewarmed hidden standby WebviewWindow (< 50ms pop-out!)
        let claimed_standby = app.try_state::<AppState>().and_then(|state| {
            let mut pool = state.floating_pool.lock().ok()?;
            let idx = pool.standby_labels.iter().position(|l| {
                pool.ready_standby_labels.contains(l) && app.get_webview_window(l).is_some()
            })?;
            let standby_label = pool.standby_labels.remove(idx);
            pool.ready_standby_labels.remove(&standby_label);
            pool.bind_standby(&win_id, &standby_label);
            if let Some(ref payload) = bootstrap_json {
                pool.bootstrap_by_win_id
                    .insert(win_id.clone(), payload.clone());
            }
            Some(standby_label)
        });

        if let Some(standby_label) = claimed_standby {
            if let Some(win) = app.get_webview_window(&standby_label) {
                let _ = win.set_title(&title);
                let _ = win.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                if (w - 540.0).abs() > 1.0 || (h - 580.0).abs() > 1.0 {
                    let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize::new(w, h)));
                }
                let _ = win.set_always_on_top(always_on_top.unwrap_or(false));
                let _ = app.emit_to(
                    &standby_label,
                    "ai-workbench://bind-floating-window",
                    serde_json::json!({
                        "winId": win_id,
                        "bootstrapJson": bootstrap_json,
                    }),
                );
                // Reveal happens from frontend `ai_wb_reveal_floating_window` once bound DOM is flushed,
                // eliminating WebKitGTK's unpainted black frame flash; keep a 180ms safety-net reveal.
                let fallback_app = app.clone();
                let fallback_label = standby_label.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(180)).await;
                    if let Some(w) = fallback_app.get_webview_window(&fallback_label) {
                        if !w.is_visible().unwrap_or(false) {
                            let _ = w.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                            let _ = w.set_skip_taskbar(false);
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });
                schedule_replenish_standby_window(&app, 450);
                return Ok(true);
            }
        }

        // Fallback path: direct creation (hidden until first paint + 600ms safety-net)
        let label = floating_window_label(&win_id);
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut pool) = state.floating_pool.lock() {
                pool.bind_direct(&win_id, &label);
                if let Some(payload) = bootstrap_json {
                    pool.bootstrap_by_win_id.insert(win_id.clone(), payload);
                }
            }
        }
        let win_id_json = serde_json::to_string(&win_id).unwrap_or_else(|_| "\"\"".to_string());
        let init_script = format!("window.__DOCRUN_FLOATING_WIN_ID__ = {win_id_json};");
        let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
            .initialization_script(&init_script)
            .title(&title)
            .inner_size(w, h)
            .min_inner_size(360.0, 320.0)
            .decorations(false)
            .transparent(true)
            .background_color(tauri::window::Color(0, 0, 0, 0))
            .resizable(true)
            .maximizable(true)
            .visible(false)
            .always_on_top(always_on_top.unwrap_or(false))
            .disable_drag_drop_handler();

        builder
            .build()
            .map_err(|e| format!("创建独立悬浮对话窗口失败: {e}"))?;

        let fallback_app = app.clone();
        let fallback_label = label.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(600)).await;
            if let Some(w) = fallback_app.get_webview_window(&fallback_label) {
                if !w.is_visible().unwrap_or(false) {
                    let _ = w.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        });
        schedule_replenish_standby_window(&app, 900);
        Ok(true)
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, win_id, title, width, height, always_on_top, bootstrap_json);
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_wb_close_floating_window(app: AppHandle, win_id: String) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let label = resolve_floating_window_label(&app, &win_id);
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut guard) = state.saved_window_bounds.lock() {
                guard.remove(&label);
            }
            if let Ok(mut pool) = state.floating_pool.lock() {
                pool.unbind_win_id(&win_id);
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
        let label = resolve_floating_window_label(&app, &win_id);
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

#[cfg(any(desktop, test))]
const REMOTE_OMITTED_MARKER: &str = "…[远程预览已省略，桌面端保留完整内容]";

/// Merge an incoming thread patch from a remote mobile client into the existing desktop thread
/// without losing full-resolution images, verbose tool outputs/diffs, or older historical turns
/// that were compacted out of the lightweight mobile snapshot.
#[cfg(any(desktop, test))]
fn merge_remote_thread_preserving_desktop_history(
    existing: &serde_json::Value,
    mut incoming: serde_json::Value,
) -> serde_json::Value {
    let Some(existing_turns) = existing.get("turns").and_then(|v| v.as_array()) else {
        return incoming;
    };
    let Some(incoming_turns) = incoming
        .get_mut("turns")
        .and_then(|v| v.as_array_mut())
    else {
        return incoming;
    };
    if existing_turns.is_empty() || incoming_turns.is_empty() {
        return incoming;
    }

    let existing_by_id: std::collections::HashMap<&str, &serde_json::Value> = existing_turns
        .iter()
        .filter_map(|t| t.get("id").and_then(|v| v.as_str()).map(|id| (id, t)))
        .collect();

    // 1. Restore omitted images & truncated fields on turns present in both desktop & remote
    for inc_turn in incoming_turns.iter_mut() {
        let Some(tid) = inc_turn.get("id").and_then(|v| v.as_str()).map(String::from) else {
            continue;
        };
        let Some(ex_turn) = existing_by_id.get(tid.as_str()) else {
            continue;
        };
        let Some(inc_obj) = inc_turn.as_object_mut() else {
            continue;
        };

        // Restore truncated content / thought
        for field in ["content", "thought"] {
            if inc_obj
                .get(field)
                .and_then(|v| v.as_str())
                .map(|s| s.contains(REMOTE_OMITTED_MARKER))
                .unwrap_or(false)
            {
                if let Some(ex_val) = ex_turn.get(field) {
                    inc_obj.insert(field.to_string(), ex_val.clone());
                }
            }
        }

        // Restore omitted high-res images
        if let (Some(inc_imgs), Some(ex_imgs)) = (
            inc_obj.get_mut("images").and_then(|v| v.as_array_mut()),
            ex_turn.get("images").and_then(|v| v.as_array()),
        ) {
            for (idx, inc_img) in inc_imgs.iter_mut().enumerate() {
                let omitted = inc_img
                    .get("remoteOmitted")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                    || inc_img
                        .get("dataUrl")
                        .and_then(|v| v.as_str())
                        .map(|s| s.is_empty())
                        .unwrap_or(false);
                if !omitted {
                    continue;
                }
                let inc_img_id = inc_img.get("id").and_then(|v| v.as_str());
                let matched = inc_img_id
                    .and_then(|iid| {
                        ex_imgs
                            .iter()
                            .find(|e| e.get("id").and_then(|v| v.as_str()) == Some(iid))
                    })
                    .or_else(|| ex_imgs.get(idx));
                if let Some(orig) = matched {
                    *inc_img = orig.clone();
                }
            }
        }

        // Restore truncated tool call outputs / diffs
        if let (Some(inc_tcs), Some(ex_tcs)) = (
            inc_obj.get_mut("toolCalls").and_then(|v| v.as_array_mut()),
            ex_turn.get("toolCalls").and_then(|v| v.as_array()),
        ) {
            for (idx, inc_tc) in inc_tcs.iter_mut().enumerate() {
                let inc_tc_id = inc_tc.get("id").and_then(|v| v.as_str());
                let matched = inc_tc_id
                    .and_then(|cid| {
                        ex_tcs
                            .iter()
                            .find(|e| e.get("id").and_then(|v| v.as_str()) == Some(cid))
                    })
                    .or_else(|| ex_tcs.get(idx));
                let Some(ex_tc) = matched else {
                    continue;
                };
                let Some(tc_obj) = inc_tc.as_object_mut() else {
                    continue;
                };
                for field in ["rawInput", "outputText"] {
                    if tc_obj
                        .get(field)
                        .and_then(|v| v.as_str())
                        .map(|s| s.contains(REMOTE_OMITTED_MARKER))
                        .unwrap_or(false)
                    {
                        if let Some(ex_val) = ex_tc.get(field) {
                            tc_obj.insert(field.to_string(), ex_val.clone());
                        }
                    }
                }
                if let (Some(inc_diff), Some(ex_diff)) = (
                    tc_obj.get_mut("diff").and_then(|v| v.as_object_mut()),
                    ex_tc.get("diff").and_then(|v| v.as_object()),
                ) {
                    for dfield in ["oldText", "newText"] {
                        if inc_diff
                            .get(dfield)
                            .and_then(|v| v.as_str())
                            .map(|s| s.contains(REMOTE_OMITTED_MARKER))
                            .unwrap_or(false)
                        {
                            if let Some(ex_val) = ex_diff.get(dfield) {
                                inc_diff.insert(dfield.to_string(), ex_val.clone());
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Preserve older desktop turns preceding the remote compacted turn window
    let first_inc_id = incoming_turns
        .first()
        .and_then(|t| t.get("id"))
        .and_then(|v| v.as_str());
    if let Some(first_id) = first_inc_id {
        if let Some(pos) = existing_turns
            .iter()
            .position(|t| t.get("id").and_then(|v| v.as_str()) == Some(first_id))
        {
            if pos > 0 {
                let mut merged = Vec::with_capacity(pos + incoming_turns.len());
                merged.extend_from_slice(&existing_turns[..pos]);
                merged.append(incoming_turns);
                *incoming_turns = merged;
            }
        }
    }

    incoming
}

#[cfg(test)]
mod remote_merge_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_merge_remote_thread_preserves_older_turns_and_full_res_images() {
        let existing = json!({
            "id": "t1",
            "turns": [
                { "id": "turn_0", "role": "user", "content": "oldest turn" },
                {
                    "id": "turn_1",
                    "role": "user",
                    "content": "with image",
                    "images": [{ "id": "img_1", "name": "a.png", "dataUrl": "data:image/png;base64,FULLRES" }],
                    "toolCalls": [{ "id": "tc_1", "outputText": "full verbose output" }]
                }
            ]
        });
        let incoming = json!({
            "id": "t1",
            "turns": [
                {
                    "id": "turn_1",
                    "role": "user",
                    "content": "with image",
                    "images": [{ "id": "img_1", "name": "a.png", "dataUrl": "", "remoteOmitted": true }],
                    "toolCalls": [{ "id": "tc_1", "outputText": format!("full\n{REMOTE_OMITTED_MARKER}") }]
                },
                { "id": "turn_2", "role": "assistant", "content": "new reply from mobile" }
            ]
        });

        let merged = merge_remote_thread_preserving_desktop_history(&existing, incoming);
        let turns = merged["turns"].as_array().unwrap();
        assert_eq!(turns.len(), 3);
        assert_eq!(turns[0]["id"], "turn_0");
        assert_eq!(turns[1]["images"][0]["dataUrl"], "data:image/png;base64,FULLRES");
        assert_eq!(turns[1]["toolCalls"][0]["outputText"], "full verbose output");
        assert_eq!(turns[2]["id"], "turn_2");
    }
}

//! Multi-session Codex-style AI Workbench runtime & Git/Worktree workspace engine.
//!
//! Architecture:
//! - Extensible CLI Provider Registry (`antigravity`, `custom_acp`, plus detection stubs for
//!   `codex` and `claude` so future CLI adapters plug in without reshaping frontend/IPC state).
//! - Concurrent per-thread process isolation: each active `thread_id` runs its own independent
//!   child process (`agy acp --stdio` or custom ACP binary) scoped to its own project directory or
//!   isolated Git Worktree, emitting `AiWorkbenchEvent`s tagged with `thread_id` on
//!   `ai-workbench://event`.
//! - Native Git inspection, Unified Diff review, single-file revert, isolated Git Worktree
//!   lifecycle, fast project file search for `@file` mentions, and atomic disk persistence.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

use crate::acp::{
    discover_acp_binary, AcpConfigOption, AcpEvent, AcpModeInfo, AcpModelInfo,
    AcpPermissionOption, AcpPromptResult, AcpToolDiff,
};

#[cfg(desktop)]
use crate::acp::{
    parse_config_options, parse_models, parse_modes, parse_permission_request,
    parse_session_update, parse_turn_usage,
};
#[cfg(desktop)]
use serde_json::{json, Value};
#[cfg(desktop)]
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
#[cfg(desktop)]
use std::sync::{Arc, Mutex};
#[cfg(desktop)]
use std::time::Duration;
#[cfg(desktop)]
use tauri::{AppHandle, Emitter, Manager};
#[cfg(desktop)]
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
#[cfg(desktop)]
use tokio::process::Command;
#[cfg(desktop)]
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};

pub const AI_WORKBENCH_EVENT_NAME: &str = "ai-workbench://event";

/// Extensible CLI Agent Provider identifiers.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum AgentProviderKind {
    Antigravity,
    CustomAcp,
    Codex,
    Claude,
}

impl Default for AgentProviderKind {
    fn default() -> Self {
        Self::Antigravity
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentProviderInfo {
    pub id: AgentProviderKind,
    pub name: String,
    pub protocol: String,
    pub available: bool,
    pub supported_now: bool,
    pub binary_path: Option<String>,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ActiveToolCallSnapshot {
    pub tool_call_id: String,
    pub name: String,
    pub tool_kind: String,
    pub status: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_input: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<AcpToolDiff>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ActiveTurnSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    pub streaming: bool,
    pub seq: u64,
    pub content: String,
    pub thought: String,
    #[serde(default)]
    pub tool_calls: Vec<ActiveToolCallSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PendingPermissionSnapshot {
    pub request_id: String,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    pub title: String,
    pub tool_kind: String,
    pub tool_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_input: Option<String>,
    pub options: Vec<AcpPermissionOption>,
}

/// Remote Linux SSH connection settings for a project workspace.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSshConfig {
    pub host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_agy_path: Option<String>,
}

impl RemoteSshConfig {
    /// Validate and normalize SSH fields, rejecting empty hosts or argument-injection characters.
    pub fn normalized(&self) -> Result<Self, String> {
        let host = self.host.trim().to_string();
        if host.is_empty() {
            return Err("SSH 主机地址不能为空".to_string());
        }
        if host.starts_with('-')
            || host.chars().any(|c| c.is_whitespace() || c == '\0' || c == '\r' || c == '\n')
        {
            return Err("SSH 主机地址格式无效".to_string());
        }

        let user = self
            .user
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        if let Some(ref u) = user {
            if u.starts_with('-')
                || u.chars().any(|c| c.is_whitespace() || c == '\0' || c == '\r' || c == '\n')
            {
                return Err("SSH 用户名格式无效".to_string());
            }
        }

        let port = self.port.filter(|&p| p > 0);
        let identity_file = self
            .identity_file
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        if let Some(ref key) = identity_file {
            if key.chars().any(|c| c == '\0' || c == '\r' || c == '\n') {
                return Err("SSH 私钥路径格式无效".to_string());
            }
        }

        let remote_agy_path = self
            .remote_agy_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        if let Some(ref agy) = remote_agy_path {
            if agy.chars().any(|c| c == '\0' || c == '\r' || c == '\n') {
                return Err("远程 agy 路径格式无效".to_string());
            }
        }

        Ok(Self {
            host,
            user,
            port,
            identity_file,
            remote_agy_path,
        })
    }

    /// Build the `ssh` destination argument (`user@host` or `host` if user is omitted/embedded).
    pub fn ssh_destination(&self) -> String {
        let host = self.host.trim();
        if host.contains('@') {
            return host.to_string();
        }
        match self.user.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(u) => format!("{u}@{host}"),
            None => host.to_string(),
        }
    }
}

/// Entry parsed from the user's local `~/.ssh/config` for quick remote host selection.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshHostEntry {
    pub alias: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hostname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
}

/// A single quota window (e.g. 5-hour or weekly) reported by `agy usage --json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliQuotaBucket {
    pub id: String,
    pub name: String,
    pub window: String,
    pub remaining_percent: u8,
    pub used_percent: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// Model group quota bucket collection (e.g. Gemini Models / Claude and GPT models).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliQuotaGroup {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub buckets: Vec<CliQuotaBucket>,
}

/// Parsed account quota snapshot returned by `agy usage --json` (local or SSH remote).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliQuotaSnapshot {
    pub available: bool,
    pub source_label: String,
    pub fetched_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub groups: Vec<CliQuotaGroup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkbenchThreadStatus {
    pub thread_id: String,
    pub provider: AgentProviderKind,
    pub connected: bool,
    #[serde(default)]
    pub streaming: bool,
    #[serde(default)]
    pub has_sent_prompt: bool,
    pub session_id: Option<String>,
    pub binary_path: Option<String>,
    pub agent_name: Option<String>,
    pub agent_version: Option<String>,
    pub tier_name: Option<String>,
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<RemoteSshConfig>,
    pub sandbox: bool,
    pub auto_approve: bool,
    pub config_options: Vec<AcpConfigOption>,
    pub modes: Vec<AcpModeInfo>,
    pub current_mode_id: Option<String>,
    pub models: Vec<AcpModelInfo>,
    pub current_model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_turn: Option<ActiveTurnSnapshot>,
    #[serde(default)]
    pub pending_permissions: Vec<PendingPermissionSnapshot>,
}

impl WorkbenchThreadStatus {
    pub fn disconnected(thread_id: String, provider: AgentProviderKind) -> Self {
        Self {
            thread_id,
            provider,
            connected: false,
            streaming: false,
            has_sent_prompt: false,
            session_id: None,
            binary_path: None,
            agent_name: None,
            agent_version: None,
            tier_name: None,
            cwd: None,
            remote: None,
            sandbox: false,
            auto_approve: true,
            config_options: Vec::new(),
            modes: Vec::new(),
            current_mode_id: None,
            models: Vec::new(),
            current_model_id: None,
            active_turn: None,
            pending_permissions: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiWorkbenchEvent {
    pub thread_id: String,
    #[serde(default)]
    pub seq: u64,
    pub event: AcpEvent,
}

/// Apply a streaming `AcpEvent` into a backend-owned `ActiveTurnSnapshot` so newly opened
/// or switched floating/main windows can immediately hydrate in-progress replies without gaps.
pub fn apply_event_to_active_turn(
    active_turn: &mut Option<ActiveTurnSnapshot>,
    ev: &AcpEvent,
    seq: u64,
) {
    match ev {
        AcpEvent::MessageChunk { text, .. } => {
            let turn = active_turn.get_or_insert_with(|| ActiveTurnSnapshot {
                turn_id: None,
                streaming: true,
                seq,
                content: String::new(),
                thought: String::new(),
                tool_calls: Vec::new(),
            });
            turn.content.push_str(text);
            turn.seq = seq;
        }
        AcpEvent::ThoughtChunk { text, .. } => {
            let turn = active_turn.get_or_insert_with(|| ActiveTurnSnapshot {
                turn_id: None,
                streaming: true,
                seq,
                content: String::new(),
                thought: String::new(),
                tool_calls: Vec::new(),
            });
            turn.thought.push_str(text);
            turn.seq = seq;
        }
        AcpEvent::ToolCall {
            tool_call_id,
            name,
            tool_kind,
            status,
            title,
            path,
            raw_input,
            output_text,
            diff,
            ..
        } => {
            let turn = active_turn.get_or_insert_with(|| ActiveTurnSnapshot {
                turn_id: None,
                streaming: true,
                seq,
                content: String::new(),
                thought: String::new(),
                tool_calls: Vec::new(),
            });
            if let Some(existing) = turn
                .tool_calls
                .iter_mut()
                .find(|tc| tc.tool_call_id == *tool_call_id)
            {
                if !name.is_empty() {
                    existing.name = name.clone();
                }
                if !tool_kind.is_empty() {
                    existing.tool_kind = tool_kind.clone();
                }
                if !status.is_empty() {
                    existing.status = status.clone();
                }
                if !title.is_empty() {
                    existing.title = title.clone();
                }
                if path.is_some() {
                    existing.path = path.clone();
                }
                if raw_input.is_some() {
                    existing.raw_input = raw_input.clone();
                }
                if output_text.is_some() {
                    existing.output_text = output_text.clone();
                }
                if diff.is_some() {
                    existing.diff = diff.clone();
                }
            } else {
                turn.tool_calls.push(ActiveToolCallSnapshot {
                    tool_call_id: tool_call_id.clone(),
                    name: if name.is_empty() {
                        "tool".to_string()
                    } else {
                        name.clone()
                    },
                    tool_kind: if tool_kind.is_empty() {
                        "other".to_string()
                    } else {
                        tool_kind.clone()
                    },
                    status: if status.is_empty() {
                        "in_progress".to_string()
                    } else {
                        status.clone()
                    },
                    title: if title.is_empty() {
                        name.clone()
                    } else {
                        title.clone()
                    },
                    path: path.clone(),
                    raw_input: raw_input.clone(),
                    output_text: output_text.clone(),
                    diff: diff.clone(),
                });
            }
            turn.seq = seq;
        }
        _ => {}
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceInfo {
    pub path: String,
    pub name: String,
    pub exists: bool,
    pub is_git_repo: bool,
    pub git_root: Option<String>,
    pub branch: Option<String>,
    pub dirty_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_agy_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeCreateResult {
    pub worktree_path: String,
    pub branch_name: String,
    pub base_branch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeMergeResult {
    pub merged_branch: String,
    pub target_branch: String,
    pub auto_committed: bool,
    pub cleaned_up: bool,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitChangeEntry {
    pub path: String,
    pub status: String, // "M" | "A" | "D" | "R" | "U" | "?"
    pub staged: bool,
    pub untracked: bool,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitChangesSnapshot {
    pub is_git_repo: bool,
    pub branch: Option<String>,
    pub files: Vec<GitChangeEntry>,
    pub total_additions: usize,
    pub total_deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectFileEntry {
    pub rel_path: String,
    pub name: String,
    pub ext: String,
}

/// Image payload sent alongside a workbench prompt via ACP `image` content blocks.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AiPromptImage {
    pub data: String,
    pub mime_type: String,
}

/// Image read directly from the OS native clipboard (used as fallback when WebKitGTK `<textarea>`
/// suppresses or empties `paste` events for image-only Wayland/X11 clipboards).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardImagePayload {
    pub data: String,
    pub mime_type: String,
    pub name: String,
}

const MAX_CLIPBOARD_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_CLIPBOARD_IMAGE_FILES: usize = 8;

/// Pick the best raw clipboard MIME target and its canonical MIME type from a newline-separated list.
pub fn pick_preferred_image_mime(types_output: &str) -> Option<(String, &'static str)> {
    const PRIORITY: &[(&str, &str)] = &[
        ("image/png", "image/png"),
        ("image/webp", "image/webp"),
        ("image/jpeg", "image/jpeg"),
        ("image/jpg", "image/jpeg"),
        ("image/gif", "image/gif"),
        ("image/bmp", "image/bmp"),
    ];
    let entries: Vec<&str> = types_output
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    for (needle, canonical) in PRIORITY {
        for raw in &entries {
            let base = raw.split(';').next().unwrap_or("").trim();
            if base.eq_ignore_ascii_case(needle) {
                return Some(((*raw).to_string(), *canonical));
            }
        }
    }
    None
}

/// Validate image magic bytes and return the canonical MIME type if recognized.
pub fn detect_image_mime_from_bytes(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 2 && &bytes[..2] == b"BM" {
        return Some("image/bmp");
    }
    None
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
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
    String::from_utf8_lossy(&out).into_owned()
}

fn is_supported_image_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            matches!(
                e.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"
            )
        })
        .unwrap_or(false)
}

/// Parse `text/uri-list` (e.g. files copied in Nautilus/Dolphin/Finder) into local image paths.
pub fn parse_file_uri_list(raw: &str) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let path_part = if let Some(rest) = trimmed.strip_prefix("file://localhost") {
            rest
        } else if let Some(rest) = trimmed.strip_prefix("file://") {
            rest
        } else {
            continue;
        };
        let decoded = percent_decode_utf8(path_part);
        if decoded.is_empty() {
            continue;
        }
        #[cfg(windows)]
        let decoded = decoded.strip_prefix('/').unwrap_or(&decoded).to_string();
        let pb = PathBuf::from(decoded);
        if is_supported_image_ext(&pb) {
            paths.push(pb);
        }
    }
    paths
}

#[cfg(desktop)]
fn mime_to_ext(mime: &str) -> &'static str {
    match mime {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        _ => "png",
    }
}

#[cfg(desktop)]
fn encode_clipboard_image(bytes: &[u8], fallback_mime: &str, name: Option<String>) -> Option<ClipboardImagePayload> {
    if bytes.is_empty() || bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return None;
    }
    let detected = detect_image_mime_from_bytes(bytes)?;
    let mime_type = if detected.is_empty() {
        fallback_mime
    } else {
        detected
    };
    let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes);
    let final_name = name
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| format!("clipboard.{}", mime_to_ext(mime_type)));
    Some(ClipboardImagePayload {
        data: b64,
        mime_type: mime_type.to_string(),
        name: final_name,
    })
}

#[cfg(desktop)]
fn load_local_image_files(paths: &[PathBuf]) -> Vec<ClipboardImagePayload> {
    let mut out = Vec::new();
    for path in paths.iter().take(MAX_CLIPBOARD_IMAGE_FILES) {
        if !is_supported_image_ext(path) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(path) else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 || meta.len() as usize > MAX_CLIPBOARD_IMAGE_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(path) else {
            continue;
        };
        let fname = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_string());
        if let Some(payload) = encode_clipboard_image(&bytes, "image/png", fname) {
            out.push(payload);
        }
    }
    out
}

#[cfg(all(desktop, any(target_os = "linux", target_os = "macos", target_os = "windows")))]
async fn run_clipboard_cmd(program: &str, args: &[&str], timeout_ms: u64) -> Option<Vec<u8>> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    match tokio::time::timeout(Duration::from_millis(timeout_ms), cmd.output()).await {
        Ok(Ok(output)) if output.status.success() => Some(output.stdout),
        _ => None,
    }
}

#[cfg(all(desktop, target_os = "linux"))]
async fn read_linux_wayland_clipboard_images() -> Vec<ClipboardImagePayload> {
    if std::env::var_os("WAYLAND_DISPLAY").map_or(true, |v| v.is_empty()) {
        return Vec::new();
    }
    let Some(types_bytes) = run_clipboard_cmd("wl-paste", &["--list-types"], 1500).await else {
        return Vec::new();
    };
    let types_str = String::from_utf8_lossy(&types_bytes);
    if let Some((raw_mime, canonical)) = pick_preferred_image_mime(&types_str) {
        if let Some(bytes) =
            run_clipboard_cmd("wl-paste", &["--no-newline", "--type", &raw_mime], 3000).await
        {
            if let Some(payload) = encode_clipboard_image(&bytes, canonical, None) {
                return vec![payload];
            }
        }
    }
    if types_str
        .lines()
        .any(|l| l.trim().eq_ignore_ascii_case("text/uri-list"))
    {
        if let Some(uri_bytes) =
            run_clipboard_cmd("wl-paste", &["--no-newline", "--type", "text/uri-list"], 1500).await
        {
            let uri_str = String::from_utf8_lossy(&uri_bytes);
            let paths = parse_file_uri_list(&uri_str);
            return load_local_image_files(&paths);
        }
    }
    Vec::new()
}

#[cfg(all(desktop, target_os = "linux"))]
async fn read_linux_x11_clipboard_images() -> Vec<ClipboardImagePayload> {
    if std::env::var_os("DISPLAY").map_or(true, |v| v.is_empty()) {
        return Vec::new();
    }
    let Some(types_bytes) = run_clipboard_cmd(
        "xclip",
        &["-selection", "clipboard", "-t", "TARGETS", "-o"],
        1500,
    )
    .await
    else {
        return Vec::new();
    };
    let types_str = String::from_utf8_lossy(&types_bytes);
    if let Some((raw_mime, canonical)) = pick_preferred_image_mime(&types_str) {
        if let Some(bytes) = run_clipboard_cmd(
            "xclip",
            &["-selection", "clipboard", "-t", &raw_mime, "-o"],
            3000,
        )
        .await
        {
            if let Some(payload) = encode_clipboard_image(&bytes, canonical, None) {
                return vec![payload];
            }
        }
    }
    if types_str
        .lines()
        .any(|l| l.trim().eq_ignore_ascii_case("text/uri-list"))
    {
        if let Some(uri_bytes) = run_clipboard_cmd(
            "xclip",
            &["-selection", "clipboard", "-t", "text/uri-list", "-o"],
            1500,
        )
        .await
        {
            let uri_str = String::from_utf8_lossy(&uri_bytes);
            let paths = parse_file_uri_list(&uri_str);
            return load_local_image_files(&paths);
        }
    }
    Vec::new()
}

/// Read image(s) directly from the OS native clipboard (supports screenshots and copied image files).
#[cfg(desktop)]
pub async fn read_clipboard_images_native() -> Vec<ClipboardImagePayload> {
    #[cfg(target_os = "linux")]
    {
        let wayland = read_linux_wayland_clipboard_images().await;
        if !wayland.is_empty() {
            return wayland;
        }
        read_linux_x11_clipboard_images().await
    }

    #[cfg(target_os = "macos")]
    {
        let script = r#"
ObjC.import('AppKit');
var pb = $.NSPasteboard.generalPasteboard;
var out = [];
var pngData = pb.dataForType('public.png');
if (!pngData.isNil()) {
  out.push({ kind: 'img', mime: 'image/png', data: ObjC.unwrap(pngData.base64EncodedStringWithOptions(0)) });
} else {
  var jpgData = pb.dataForType('public.jpeg');
  if (!jpgData.isNil()) {
    out.push({ kind: 'img', mime: 'image/jpeg', data: ObjC.unwrap(jpgData.base64EncodedStringWithOptions(0)) });
  } else {
    var tiffData = pb.dataForType('public.tiff');
    if (!tiffData.isNil()) {
      var rep = $.NSBitmapImageRep.imageRepWithData(tiffData);
      if (!rep.isNil()) {
        var conv = rep.representationUsingTypeProperties($.NSPNGFileType, $({}));
        if (!conv.isNil()) {
          out.push({ kind: 'img', mime: 'image/png', data: ObjC.unwrap(conv.base64EncodedStringWithOptions(0)) });
        }
      }
    }
  }
}
if (out.length === 0) {
  var files = pb.propertyListForType('NSFilenamesPboardType');
  if (!files.isNil()) {
    var arr = ObjC.unwrap(files);
    if (Array.isArray(arr)) {
      for (var i = 0; i < arr.length; i++) {
        out.push({ kind: 'file', path: ObjC.unwrap(arr[i]) });
      }
    }
  }
}
JSON.stringify(out);
"#;
        let Some(raw) = run_clipboard_cmd("osascript", &["-l", "JavaScript", "-e", script], 3000).await
        else {
            return Vec::new();
        };
        let Ok(items) = serde_json::from_slice::<Vec<serde_json::Value>>(&raw) else {
            return Vec::new();
        };
        let mut results = Vec::new();
        let mut paths = Vec::new();
        for item in items {
            match item.get("kind").and_then(|v| v.as_str()) {
                Some("img") => {
                    if let (Some(mime), Some(data)) = (
                        item.get("mime").and_then(|v| v.as_str()),
                        item.get("data").and_then(|v| v.as_str()),
                    ) {
                        if let Ok(bytes) =
                            base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data.trim())
                        {
                            if let Some(payload) = encode_clipboard_image(&bytes, mime, None) {
                                results.push(payload);
                            }
                        }
                    }
                }
                Some("file") => {
                    if let Some(p) = item.get("path").and_then(|v| v.as_str()) {
                        paths.push(PathBuf::from(p));
                    }
                }
                _ => {}
            }
        }
        if !results.is_empty() {
            return results;
        }
        load_local_image_files(&paths)
    }

    #[cfg(target_os = "windows")]
    {
        let script = r#"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
  $img = [System.Windows.Forms.Clipboard]::GetImage()
  if ($img -ne $null) {
    $ms = New-Object System.IO.MemoryStream
    $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $b64 = [Convert]::ToBase64String($ms.ToArray())
    $ms.Dispose()
    $img.Dispose()
    Write-Output ("IMG:" + $b64)
  }
} elseif ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
  foreach ($f in [System.Windows.Forms.Clipboard]::GetFileDropList()) {
    Write-Output ("FILE:" + $f)
  }
}
"#;
        let Some(raw) = run_clipboard_cmd(
            "powershell.exe",
            &["-NoProfile", "-NonInteractive", "-STA", "-Command", script],
            3500,
        )
        .await
        else {
            return Vec::new();
        };
        let text = String::from_utf8_lossy(&raw);
        let mut paths = Vec::new();
        for line in text.lines() {
            let trimmed = line.trim();
            if let Some(b64) = trimmed.strip_prefix("IMG:") {
                if let Ok(bytes) =
                    base64::Engine::decode(&base64::engine::general_purpose::STANDARD, b64.trim())
                {
                    if let Some(payload) = encode_clipboard_image(&bytes, "image/png", None) {
                        return vec![payload];
                    }
                }
            } else if let Some(p) = trimmed.strip_prefix("FILE:") {
                if !p.is_empty() {
                    paths.push(PathBuf::from(p));
                }
            }
        }
        load_local_image_files(&paths)
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        Vec::new()
    }
}

/// Assemble ACP `session/prompt` content blocks from optional pasted images + user text.
pub fn build_acp_prompt_blocks(prompt: &str, images: &[AiPromptImage]) -> Vec<serde_json::Value> {
    let mut blocks = Vec::new();
    for img in images {
        let raw = img.data.trim();
        let clean_data = raw
            .split_once(";base64,")
            .map(|(_, b64)| b64.trim())
            .unwrap_or(raw);
        if clean_data.is_empty() {
            continue;
        }
        let raw_mime = img.mime_type.trim();
        let safe_mime = if raw_mime.starts_with("image/") {
            raw_mime
        } else {
            "image/png"
        };
        blocks.push(serde_json::json!({
            "type": "image",
            "data": clean_data,
            "mimeType": safe_mime,
        }));
    }
    let trimmed = prompt.trim();
    blocks.push(serde_json::json!({
        "type": "text",
        "text": if trimmed.is_empty() { "请查看并分析附带的图片。" } else { prompt },
    }));
    blocks
}

// ---------------------------------------------------------------------------
// Provider Discovery
// ---------------------------------------------------------------------------

fn find_binary_on_path(bin_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let full = dir.join(bin_name);
        if full.is_file() {
            return Some(full);
        }
        #[cfg(windows)]
        {
            if !bin_name.to_ascii_lowercase().ends_with(".exe") {
                let exe = dir.join(format!("{bin_name}.exe"));
                if exe.is_file() {
                    return Some(exe);
                }
            }
        }
    }
    None
}

fn discover_named_cli(unix_name: &str, win_name: &str) -> Option<PathBuf> {
    let name = if cfg!(windows) { win_name } else { unix_name };
    if let Some(found) = find_binary_on_path(name) {
        return Some(found);
    }
    let mut candidates = Vec::new();
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home = PathBuf::from(home);
        candidates.push(home.join(".local/bin").join(name));
        candidates.push(home.join(".npm-global/bin").join(name));
        candidates.push(home.join(".cargo/bin").join(name));
        candidates.push(home.join("bin").join(name));
    }
    if !cfg!(windows) {
        candidates.push(PathBuf::from("/usr/local/bin").join(name));
        candidates.push(PathBuf::from("/opt/homebrew/bin").join(name));
    }
    candidates.into_iter().find(|p| p.is_file())
}

pub fn list_available_providers(custom_binary: Option<&str>) -> Vec<AgentProviderInfo> {
    let agy_bin = discover_acp_binary(None);
    let custom_bin = custom_binary
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|b| discover_acp_binary(Some(b)));
    let codex_bin = discover_named_cli("codex", "codex.exe");
    let claude_bin = discover_named_cli("claude", "claude.exe");

    vec![
        AgentProviderInfo {
            id: AgentProviderKind::Antigravity,
            name: "Antigravity CLI".to_string(),
            protocol: "ACP stdio".to_string(),
            available: agy_bin.is_some(),
            supported_now: true,
            binary_path: agy_bin.map(|p| p.to_string_lossy().to_string()),
            description: "Google Antigravity CLI (`agy acp`) — 完整支持流式思考、工具调用、Diff 与权限审批".to_string(),
        },
        AgentProviderInfo {
            id: AgentProviderKind::CustomAcp,
            name: "自定义 ACP CLI".to_string(),
            protocol: "ACP stdio".to_string(),
            available: custom_bin.is_some(),
            supported_now: true,
            binary_path: custom_bin.map(|p| p.to_string_lossy().to_string()),
            description: "任意兼容 Agent Client Protocol (ACP) stdio 协议的本地 CLI 可执行文件".to_string(),
        },
        AgentProviderInfo {
            id: AgentProviderKind::Codex,
            name: "Codex CLI".to_string(),
            protocol: "Codex Adapter (预留)".to_string(),
            available: codex_bin.is_some(),
            supported_now: false,
            binary_path: codex_bin.map(|p| p.to_string_lossy().to_string()),
            description: "OpenAI Codex CLI 适配接口已预留，后续版本可直接开启".to_string(),
        },
        AgentProviderInfo {
            id: AgentProviderKind::Claude,
            name: "Claude Code".to_string(),
            protocol: "Claude Adapter (预留)".to_string(),
            available: claude_bin.is_some(),
            supported_now: false,
            binary_path: claude_bin.map(|p| p.to_string_lossy().to_string()),
            description: "Anthropic Claude Code 适配接口已预留，后续版本可直接开启".to_string(),
        },
    ]
}

// ---------------------------------------------------------------------------
// Remote SSH Pure Helpers & Config Discovery
// ---------------------------------------------------------------------------

const REMOTE_PATH_EXPORT: &str =
    r#"export PATH="$HOME/.local/bin:$HOME/.antigravity/bin:$HOME/.cargo/bin:$HOME/.npm-global/bin:$HOME/bin:/usr/local/bin:/opt/homebrew/bin:$PATH""#;

/// Safely single-quote any string for POSIX `sh`.
pub fn shell_escape_posix(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('\'');
    for ch in raw.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

/// Convert a remote POSIX path into a shell expression that safely expands leading `~` via `$HOME`.
pub fn shell_path_expr_posix(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return "\"$HOME\"".to_string();
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if rest.is_empty() {
            return "\"$HOME\"".to_string();
        }
        return format!("\"$HOME\"/{}", shell_escape_posix(rest));
    }
    shell_escape_posix(trimmed)
}

/// Strictly validate a project-relative path (works for both local and remote Linux workspaces).
pub fn validate_relative_path(rel_path: &str) -> Result<String, String> {
    let trimmed = rel_path.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err("路径不能为空".to_string());
    }
    if trimmed.contains('\0') || trimmed.contains('\r') || trimmed.contains('\n') {
        return Err("路径包含非法字符".to_string());
    }
    if trimmed.starts_with('/') || trimmed.starts_with('~') {
        return Err("只允许项目内相对路径".to_string());
    }
    if trimmed.len() >= 2 && trimmed.as_bytes()[0].is_ascii_alphabetic() && trimmed.as_bytes()[1] == b':' {
        return Err("只允许项目内相对路径".to_string());
    }
    let mut parts = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err("路径不允许包含 `..` 或绝对前缀".to_string());
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        return Err("路径不能为空".to_string());
    }
    Ok(parts.join("/"))
}

/// Parse `~/.ssh/config` content into concrete (non-wildcard) SSH host entries.
pub fn parse_ssh_config_hosts(content: &str) -> Vec<SshHostEntry> {
    let mut entries: Vec<SshHostEntry> = Vec::new();
    let mut current_indices: Vec<usize> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let (key, val) = if let Some(idx) = trimmed.find(|c: char| c.is_whitespace() || c == '=') {
            let k = &trimmed[..idx];
            let v = trimmed[idx..]
                .trim_start_matches(|c: char| c.is_whitespace() || c == '=')
                .trim();
            (k, v)
        } else {
            continue;
        };
        let key_lower = key.to_ascii_lowercase();
        let val_unquoted = val.trim_matches('"').trim();
        if val_unquoted.is_empty() {
            continue;
        }

        match key_lower.as_str() {
            "host" => {
                current_indices.clear();
                for token in val.split_whitespace() {
                    let alias = token.trim_matches('"');
                    if alias.is_empty()
                        || alias.starts_with('!')
                        || alias.contains('*')
                        || alias.contains('?')
                    {
                        continue;
                    }
                    if let Some(&idx) = seen.get(alias) {
                        current_indices.push(idx);
                    } else {
                        let idx = entries.len();
                        seen.insert(alias.to_string(), idx);
                        entries.push(SshHostEntry {
                            alias: alias.to_string(),
                            hostname: None,
                            user: None,
                            port: None,
                            identity_file: None,
                        });
                        current_indices.push(idx);
                    }
                }
            }
            "match" => {
                current_indices.clear();
            }
            "hostname" => {
                for &idx in &current_indices {
                    if entries[idx].hostname.is_none() {
                        entries[idx].hostname = Some(val_unquoted.to_string());
                    }
                }
            }
            "user" => {
                for &idx in &current_indices {
                    if entries[idx].user.is_none() {
                        entries[idx].user = Some(val_unquoted.to_string());
                    }
                }
            }
            "port" => {
                if let Ok(p) = val_unquoted.parse::<u16>() {
                    if p > 0 {
                        for &idx in &current_indices {
                            if entries[idx].port.is_none() {
                                entries[idx].port = Some(p);
                            }
                        }
                    }
                }
            }
            "identityfile" => {
                for &idx in &current_indices {
                    if entries[idx].identity_file.is_none() {
                        entries[idx].identity_file = Some(val_unquoted.to_string());
                    }
                }
            }
            _ => {}
        }
    }

    entries
}

/// Read concrete host aliases from the local user's `~/.ssh/config`.
pub fn list_ssh_config_hosts() -> Vec<SshHostEntry> {
    let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) else {
        return Vec::new();
    };
    let config_path = PathBuf::from(home).join(".ssh").join("config");
    let Ok(content) = std::fs::read_to_string(&config_path) else {
        return Vec::new();
    };
    parse_ssh_config_hosts(&content)
}

#[cfg(unix)]
fn ssh_control_path_template() -> String {
    let raw_user = std::env::var("USER")
        .or_else(|_| std::env::var("LOGNAME"))
        .unwrap_or_else(|_| "u".to_string());
    let clean_user: String = raw_user
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(12)
        .collect();
    let dir_name = if clean_user.is_empty() {
        "docrun-ssh".to_string()
    } else {
        format!("drssh-{clean_user}")
    };
    let dir = PathBuf::from("/tmp").join(dir_name);
    if std::fs::create_dir_all(&dir).is_ok() {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    format!("{}/%C", dir.to_string_lossy())
}

/// Build OpenSSH command-line arguments (excluding the remote command string itself).
pub fn build_ssh_base_args(remote: &RemoteSshConfig) -> Result<Vec<String>, String> {
    let norm = remote.normalized()?;
    let mut args = vec![
        "-T".to_string(),
        "-o".to_string(),
        "BatchMode=yes".to_string(),
        "-o".to_string(),
        "ConnectTimeout=12".to_string(),
        "-o".to_string(),
        "ServerAliveInterval=15".to_string(),
        "-o".to_string(),
        "ServerAliveCountMax=3".to_string(),
        "-o".to_string(),
        "StrictHostKeyChecking=accept-new".to_string(),
    ];
    #[cfg(unix)]
    {
        args.push("-o".to_string());
        args.push("ControlMaster=auto".to_string());
        args.push("-o".to_string());
        args.push("ControlPersist=10m".to_string());
        args.push("-o".to_string());
        args.push(format!("ControlPath={}", ssh_control_path_template()));
    }
    if let Some(port) = norm.port {
        args.push("-p".to_string());
        args.push(port.to_string());
    }
    if let Some(ref key) = norm.identity_file {
        args.push("-i".to_string());
        args.push(key.clone());
    }
    args.push(norm.ssh_destination());
    Ok(args)
}

/// Build a remote POSIX shell snippet that discovers `agy` (or uses an explicit override) into `$AGY_BIN`.
pub fn build_remote_agy_discovery_snippet(custom_remote_bin: Option<&str>) -> String {
    if let Some(custom) = custom_remote_bin.map(str::trim).filter(|s| !s.is_empty()) {
        let expr = shell_path_expr_posix(custom);
        return format!(
            r#"{REMOTE_PATH_EXPORT}
AGY_BIN={expr}
if [ ! -x "$AGY_BIN" ]; then
  AGY_BIN="$(command -v {expr} 2>/dev/null || true)"
fi"#
        );
    }
    format!(
        r#"{REMOTE_PATH_EXPORT}
AGY_BIN="$(command -v agy 2>/dev/null || true)"
if [ -z "$AGY_BIN" ]; then
  for c in "$HOME"/.nvm/versions/node/*/bin/agy "$HOME"/.fnm/node-versions/*/installation/bin/agy /usr/bin/agy; do
    if [ -x "$c" ]; then
      AGY_BIN="$c"
      break
    fi
  done
fi"#
    )
}

/// Rank and filter a list of relative POSIX file paths using the same relevance score as local scan.
pub fn rank_project_file_paths(
    paths: impl IntoIterator<Item = String>,
    query: &str,
    limit: usize,
) -> Vec<ProjectFileEntry> {
    let max_results = limit.clamp(1, 200);
    let q = query.trim().to_ascii_lowercase();
    let mut collected: Vec<(u8, ProjectFileEntry)> = Vec::new();

    for raw in paths {
        let rel_path = raw.trim().trim_start_matches("./").replace('\\', "/");
        if rel_path.is_empty() {
            continue;
        }
        let file_name = rel_path
            .rsplit('/')
            .next()
            .unwrap_or(&rel_path)
            .to_string();
        let lower_rel = rel_path.to_ascii_lowercase();
        let lower_name = file_name.to_ascii_lowercase();

        let score = if q.is_empty() {
            2
        } else if lower_name == q {
            0
        } else if lower_name.starts_with(&q) {
            1
        } else if lower_name.contains(&q) {
            2
        } else if lower_rel.contains(&q) {
            3
        } else {
            continue;
        };

        let ext = file_name
            .rsplit_once('.')
            .map(|(_, e)| e.to_ascii_lowercase())
            .unwrap_or_default();

        collected.push((
            score,
            ProjectFileEntry {
                rel_path,
                name: file_name,
                ext,
            },
        ));
    }

    collected.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.rel_path.cmp(&b.1.rel_path)));
    collected.truncate(max_results);
    collected.into_iter().map(|(_, e)| e).collect()
}

/// Parse the single-round-trip remote git changes payload produced by `list_git_changes`.
pub fn parse_remote_git_changes_output(raw: &str) -> GitChangesSnapshot {
    let mut is_git_repo = false;
    let mut branch: Option<String> = None;
    let mut porcelain = String::new();
    let mut unstaged = String::new();
    let mut staged = String::new();
    let mut section = "";

    for line in raw.lines() {
        match line.trim() {
            "__DOCRUN_NOT_GIT__" => {
                return GitChangesSnapshot {
                    is_git_repo: false,
                    branch: None,
                    files: Vec::new(),
                    total_additions: 0,
                    total_deletions: 0,
                };
            }
            "__DOCRUN_SEC_BRANCH__" => {
                is_git_repo = true;
                section = "branch";
                continue;
            }
            "__DOCRUN_SEC_STATUS__" => {
                section = "status";
                continue;
            }
            "__DOCRUN_SEC_UNSTAGED__" => {
                section = "unstaged";
                continue;
            }
            "__DOCRUN_SEC_STAGED__" => {
                section = "staged";
                continue;
            }
            _ => {}
        }
        match section {
            "branch" => {
                let b = line.trim();
                if !b.is_empty() && branch.is_none() {
                    branch = Some(b.to_string());
                }
            }
            "status" => {
                porcelain.push_str(line);
                porcelain.push('\n');
            }
            "unstaged" => {
                unstaged.push_str(line);
                unstaged.push('\n');
            }
            "staged" => {
                staged.push_str(line);
                staged.push('\n');
            }
            _ => {}
        }
    }

    if !is_git_repo {
        return GitChangesSnapshot {
            is_git_repo: false,
            branch: None,
            files: Vec::new(),
            total_additions: 0,
            total_deletions: 0,
        };
    }

    let files = parse_git_porcelain_and_numstat(&porcelain, &unstaged, &staged);
    let total_additions = files.iter().map(|f| f.additions).sum();
    let total_deletions = files.iter().map(|f| f.deletions).sum();

    GitChangesSnapshot {
        is_git_repo: true,
        branch,
        files,
        total_additions,
        total_deletions,
    }
}

#[cfg(desktop)]
async fn run_ssh_command_raw(
    remote: &RemoteSshConfig,
    remote_script: &str,
    timeout_secs: u64,
) -> Result<(bool, Vec<u8>, String), String> {
    let mut args = build_ssh_base_args(remote)?;
    args.push(remote_script.to_string());

    let mut cmd = Command::new("ssh");
    cmd.args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output())
        .await
        .map_err(|_| format!("SSH 连接或命令超时（{timeout_secs}s）"))?
        .map_err(|e| format!("无法执行本机 `ssh` 命令（请确认已安装 OpenSSH 客户端）: {e}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    Ok((output.status.success(), output.stdout, stderr))
}

#[cfg(desktop)]
async fn run_ssh_command(
    remote: &RemoteSshConfig,
    remote_script: &str,
    timeout_secs: u64,
) -> Result<(bool, String, String), String> {
    let (ok, stdout, stderr) = run_ssh_command_raw(remote, remote_script, timeout_secs).await?;
    Ok((ok, String::from_utf8_lossy(&stdout).to_string(), stderr))
}

/// Parse `agy usage --json` output into a structured `CliQuotaSnapshot`.
pub fn parse_agy_usage_json(
    raw: &str,
    source_label: String,
    fetched_at: u64,
) -> Result<CliQuotaSnapshot, String> {
    let trimmed = raw.trim();
    let json_slice = match trimmed.find('{') {
        Some(idx) => &trimmed[idx..],
        None => return Err("CLI 未返回有效的 JSON 配额数据".to_string()),
    };
    let val: serde_json::Value = serde_json::from_str(json_slice)
        .map_err(|e| format!("解析 `agy usage --json` 输出失败: {e}"))?;

    let status_ok = val
        .get("status")
        .and_then(|v| v.as_str())
        .map(|s| s.eq_ignore_ascii_case("SUCCESS") || s.eq_ignore_ascii_case("OK"))
        .unwrap_or(true);
    if !status_ok {
        let err_msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .or_else(|| val.get("message").and_then(|v| v.as_str()))
            .unwrap_or("获取 CLI 配额失败")
            .to_string();
        return Err(err_msg);
    }

    let data = val
        .pointer("/command/data")
        .or_else(|| val.get("data"))
        .unwrap_or(&val);

    let description = data
        .get("description")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut groups = Vec::new();
    if let Some(arr) = data.get("groups").and_then(|v| v.as_array()) {
        for g in arr {
            let name = g
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Default")
                .trim()
                .to_string();
            let g_desc = g
                .get("description")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let mut buckets = Vec::new();
            if let Some(b_arr) = g.get("buckets").and_then(|v| v.as_array()) {
                for b in b_arr {
                    let id = b
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let b_name = b
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Limit")
                        .trim()
                        .to_string();
                    let window = b
                        .get("window")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_ascii_lowercase();
                    let rem_frac = b
                        .get("remaining_fraction")
                        .or_else(|| b.get("remainingFraction"))
                        .and_then(|v| v.as_f64());
                    let Some(frac) = rem_frac else {
                        continue;
                    };
                    let remaining_percent = (frac.clamp(0.0, 1.0) * 100.0).round() as u8;
                    let used_percent = 100u8.saturating_sub(remaining_percent);
                    let reset_time = b
                        .get("reset_time")
                        .or_else(|| b.get("resetTime"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    let b_desc = b
                        .get("description")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());

                    buckets.push(CliQuotaBucket {
                        id: if id.is_empty() {
                            format!("{name}-{window}")
                        } else {
                            id
                        },
                        name: b_name,
                        window,
                        remaining_percent,
                        used_percent,
                        reset_time,
                        description: b_desc,
                    });
                }
            }
            if !buckets.is_empty() {
                groups.push(CliQuotaGroup {
                    name,
                    description: g_desc,
                    buckets,
                });
            }
        }
    }

    if groups.is_empty() {
        return Err("CLI 未返回配额分组信息".to_string());
    }

    Ok(CliQuotaSnapshot {
        available: true,
        source_label,
        fetched_at,
        description,
        groups,
        error: None,
    })
}

#[cfg(desktop)]
fn current_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Query account quota usage percentage from local or SSH remote `agy usage --json`.
#[cfg(desktop)]
pub async fn fetch_cli_quota(
    custom_binary: Option<&str>,
    remote: Option<&RemoteSshConfig>,
) -> CliQuotaSnapshot {
    let fetched_at = current_unix_ms();
    if let Some(ssh) = remote {
        let source_label = format!("SSH · {}", ssh.ssh_destination());
        let discovery = build_remote_agy_discovery_snippet(ssh.remote_agy_path.as_deref());
        let script = format!(
            r#"{discovery}
if [ -z "$AGY_BIN" ]; then
  echo "远程主机未检测到 agy CLI" >&2
  exit 127
fi
"$AGY_BIN" usage --json"#
        );
        match run_ssh_command(ssh, &script, 18).await {
            Ok((ok, stdout, stderr)) => {
                if !stdout.trim().is_empty() {
                    if let Ok(snap) = parse_agy_usage_json(&stdout, source_label.clone(), fetched_at)
                    {
                        return snap;
                    }
                }
                let detail = if !stderr.trim().is_empty() {
                    stderr.trim().to_string()
                } else if !ok {
                    "执行远程 `agy usage --json` 失败".to_string()
                } else {
                    "无法解析远程 CLI 配额输出".to_string()
                };
                CliQuotaSnapshot {
                    available: false,
                    source_label,
                    fetched_at,
                    description: None,
                    groups: Vec::new(),
                    error: Some(detail),
                }
            }
            Err(err) => CliQuotaSnapshot {
                available: false,
                source_label,
                fetched_at,
                description: None,
                groups: Vec::new(),
                error: Some(err),
            },
        }
    } else {
        let source_label = "本机 agy".to_string();
        let Some(bin) = discover_acp_binary(custom_binary) else {
            return CliQuotaSnapshot {
                available: false,
                source_label,
                fetched_at,
                description: None,
                groups: Vec::new(),
                error: Some("未检测到本机 agy CLI".to_string()),
            };
        };

        let mut cmd = Command::new(&bin);
        cmd.args(["usage", "--json"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        match tokio::time::timeout(Duration::from_secs(18), cmd.output()).await {
            Ok(Ok(output)) => {
                let stdout = String::from_utf8_lossy(&output.stdout).to_string();
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                if !stdout.trim().is_empty() {
                    match parse_agy_usage_json(&stdout, source_label.clone(), fetched_at) {
                        Ok(snap) => return snap,
                        Err(err) => {
                            return CliQuotaSnapshot {
                                available: false,
                                source_label,
                                fetched_at,
                                description: None,
                                groups: Vec::new(),
                                error: Some(err),
                            };
                        }
                    }
                }
                let detail = if !stderr.trim().is_empty() {
                    stderr.trim().to_string()
                } else {
                    "执行 `agy usage --json` 未返回配额数据".to_string()
                };
                CliQuotaSnapshot {
                    available: false,
                    source_label,
                    fetched_at,
                    description: None,
                    groups: Vec::new(),
                    error: Some(detail),
                }
            }
            Ok(Err(e)) => CliQuotaSnapshot {
                available: false,
                source_label,
                fetched_at,
                description: None,
                groups: Vec::new(),
                error: Some(format!("执行 `agy usage` 失败: {e}")),
            },
            Err(_) => CliQuotaSnapshot {
                available: false,
                source_label,
                fetched_at,
                description: None,
                groups: Vec::new(),
                error: Some("获取 CLI 配额超时".to_string()),
            },
        }
    }
}

// ---------------------------------------------------------------------------
// Pure Helpers (Git, Diff, Worktree, Path Containment)
// ---------------------------------------------------------------------------

pub fn sanitize_worktree_slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(40));
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch == '/' || ch == ' ') && !prev_dash && !out.is_empty()
        {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 36 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "task".to_string()
    } else {
        trimmed
    }
}

/// Choose the safest non-reject approval option from an ACP `session/request_permission` payload.
/// Prefers `allow_once` over `allow_always` so toggling auto-approve off later takes effect
/// immediately on the next tool call without killing or restarting the live CLI process.
pub fn pick_auto_approve_option_id(params: &serde_json::Value) -> Option<String> {
    let options = params.get("options")?.as_array()?;
    let extract = |o: &serde_json::Value| -> Option<(String, String)> {
        let id = o
            .get("optionId")
            .or_else(|| o.get("id"))?
            .as_str()?
            .to_string();
        let kind = o
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        Some((id, kind))
    };

    let parsed: Vec<(String, String)> = options.iter().filter_map(extract).collect();
    // 1) Prefer allow_once so turning off auto-approve later immediately re-enables prompts
    if let Some((id, _)) = parsed
        .iter()
        .find(|(id, kind)| kind == "allow_once" || id.to_ascii_lowercase().contains("allow_once"))
    {
        return Some(id.clone());
    }
    // 2) Next prefer allow_always / any allow*
    if let Some((id, _)) = parsed.iter().find(|(id, kind)| {
        kind == "allow_always"
            || kind.starts_with("allow")
            || id.to_ascii_lowercase().starts_with("allow")
    }) {
        return Some(id.clone());
    }
    // 3) Fallback: first option that does not look like reject/deny/cancel
    parsed
        .into_iter()
        .find(|(id, kind)| {
            let lid = id.to_ascii_lowercase();
            !kind.contains("reject")
                && !kind.contains("deny")
                && !kind.contains("cancel")
                && !lid.contains("reject")
                && !lid.contains("deny")
                && !lid.contains("cancel")
        })
        .map(|(id, _)| id)
}

/// Strictly verify that `rel_path` resolves inside `base_dir` without path traversal.
pub fn resolve_safe_subpath(base_dir: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let trimmed = rel_path.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".to_string());
    }
    let rel = Path::new(trimmed);
    if rel.is_absolute() {
        return Err("只允许项目内相对路径".to_string());
    }
    for comp in rel.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return Err("路径不允许包含 `..` 或绝对前缀".to_string());
        }
    }
    let base_canon = base_dir
        .canonicalize()
        .map_err(|e| format!("无法解析工作区目录: {e}"))?;
    let joined = base_canon.join(rel);
    if joined.exists() {
        let canon = joined
            .canonicalize()
            .map_err(|e| format!("无法解析目标文件: {e}"))?;
        if !canon.starts_with(&base_canon) {
            return Err("目标路径超出工作区边界".to_string());
        }
        Ok(canon)
    } else {
        // For deleted files or not-yet-created paths, verify nearest existing ancestor
        let mut cursor = joined.parent();
        while let Some(anc) = cursor {
            if anc.exists() {
                let anc_canon = anc
                    .canonicalize()
                    .map_err(|e| format!("无法解析父目录: {e}"))?;
                if !anc_canon.starts_with(&base_canon) {
                    return Err("目标路径超出工作区边界".to_string());
                }
                return Ok(joined);
            }
            cursor = anc.parent();
        }
        Err("目标路径父目录不存在".to_string())
    }
}

/// Parse `git status --porcelain=v1` output and merge with `--numstat` counts.
pub fn parse_git_porcelain_and_numstat(
    porcelain: &str,
    unstaged_numstat: &str,
    staged_numstat: &str,
) -> Vec<GitChangeEntry> {
    let mut stats: HashMap<String, (usize, usize)> = HashMap::new();
    for raw in [unstaged_numstat, staged_numstat] {
        for line in raw.lines() {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() >= 3 {
                let add = parts[0].parse::<usize>().unwrap_or(0);
                let del = parts[1].parse::<usize>().unwrap_or(0);
                let path = parts[2].trim().to_string();
                let entry = stats.entry(path).or_insert((0, 0));
                entry.0 += add;
                entry.1 += del;
            }
        }
    }

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for line in porcelain.lines() {
        if line.len() < 4 {
            continue;
        }
        let bytes = line.as_bytes();
        let x = bytes[0] as char;
        let y = bytes[1] as char;
        let mut path_raw = line[3..].trim().to_string();
        // Handle renames: "old -> new"
        if let Some((_, rhs)) = path_raw.rsplit_once(" -> ") {
            path_raw = rhs.trim().to_string();
        }
        // Unquote git C-escaped quotes if present
        if path_raw.starts_with('"') && path_raw.ends_with('"') && path_raw.len() >= 2 {
            path_raw = path_raw[1..path_raw.len() - 1].to_string();
        }
        if path_raw.is_empty() || !seen.insert(path_raw.clone()) {
            continue;
        }

        let untracked = x == '?' && y == '?';
        let staged = !untracked && x != ' ';
        let status = if untracked {
            "?".to_string()
        } else if x == 'U' || y == 'U' {
            "U".to_string()
        } else if x == 'D' || y == 'D' {
            "D".to_string()
        } else if x == 'R' || y == 'R' {
            "R".to_string()
        } else if x == 'A' || y == 'A' {
            "A".to_string()
        } else {
            "M".to_string()
        };

        let (additions, deletions) = stats.get(&path_raw).copied().unwrap_or((0, 0));
        out.push(GitChangeEntry {
            path: path_raw,
            status,
            staged,
            untracked,
            additions,
            deletions,
        });
    }

    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

/// Synthesize a readable Unified Diff for a newly created untracked file.
pub fn synthesize_untracked_diff(rel_path: &str, content: &str) -> String {
    let lines: Vec<&str> = content.lines().collect();
    let line_count = lines.len();
    let mut buf = String::new();
    buf.push_str(&format!("--- /dev/null\n+++ b/{rel_path}\n"));
    buf.push_str(&format!("@@ -0,0 +1,{line_count} @@\n"));
    for l in lines {
        buf.push('+');
        buf.push_str(l);
        buf.push('\n');
    }
    buf
}

fn should_skip_walk_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | ".next"
            | ".nuxt"
            | ".venv"
            | "venv"
            | "__pycache__"
            | ".turbo"
            | ".cache"
            | ".idea"
            | ".vscode"
            | ".docrun"
    )
}

/// Fast, bounded recursive project file listing for `@file` mentions.
pub fn list_project_files_sync(cwd: &Path, query: &str, limit: usize) -> Vec<ProjectFileEntry> {
    if !cwd.is_dir() {
        return Vec::new();
    }
    let max_results = limit.clamp(1, 200);
    let max_scan = 6000usize;
    let q = query.trim().to_ascii_lowercase();

    let mut collected: Vec<(u8, ProjectFileEntry)> = Vec::new();
    let mut stack: Vec<(PathBuf, usize)> = vec![(cwd.to_path_buf(), 0)];
    let mut scanned = 0usize;

    while let Some((dir, depth)) = stack.pop() {
        if depth > 10 || scanned >= max_scan {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut subdirs = Vec::new();
        for entry in entries.flatten() {
            if scanned >= max_scan {
                break;
            }
            let path = entry.path();
            let file_name = entry.file_name().to_string_lossy().to_string();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                if !should_skip_walk_dir(&file_name) && !file_name.starts_with('.') {
                    subdirs.push(path);
                }
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            scanned += 1;
            let rel_path = path
                .strip_prefix(cwd)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            let lower_rel = rel_path.to_ascii_lowercase();
            let lower_name = file_name.to_ascii_lowercase();

            let score = if q.is_empty() {
                2
            } else if lower_name == q {
                0
            } else if lower_name.starts_with(&q) {
                1
            } else if lower_name.contains(&q) {
                2
            } else if lower_rel.contains(&q) {
                3
            } else {
                continue;
            };

            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            collected.push((
                score,
                ProjectFileEntry {
                    rel_path,
                    name: file_name,
                    ext,
                },
            ));
        }
        subdirs.sort();
        for sd in subdirs.into_iter().rev() {
            stack.push((sd, depth + 1));
        }
    }

    collected.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.rel_path.cmp(&b.1.rel_path)));
    collected.truncate(max_results);
    collected.into_iter().map(|(_, e)| e).collect()
}

pub fn read_context_file_sync(
    cwd: &Path,
    rel_path: &str,
    max_bytes: usize,
) -> Result<String, String> {
    let safe_path = resolve_safe_subpath(cwd, rel_path)?;
    if !safe_path.is_file() {
        return Err(format!("文件不存在: {rel_path}"));
    }
    let cap = max_bytes.clamp(1024, 128 * 1024);
    let raw = std::fs::read(&safe_path).map_err(|e| format!("读取文件失败: {e}"))?;
    let truncated = raw.len() > cap;
    let slice = if truncated { &raw[..cap] } else { &raw[..] };
    // Reject obvious binary files (NUL byte in first 4KB)
    if slice.iter().take(4096).any(|&b| b == 0) {
        return Err(format!("`{rel_path}` 似乎是二进制文件，无法作为文本上下文注入"));
    }
    let mut text = String::from_utf8_lossy(slice).to_string();
    if truncated {
        text.push_str("\n…(文件较长，已截断)");
    }
    Ok(text)
}

#[cfg(desktop)]
pub async fn list_project_files_remote(
    remote: &RemoteSshConfig,
    cwd: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<ProjectFileEntry>, String> {
    let dir_expr = shell_path_expr_posix(cwd);
    let script = format!(
        r#"cd {dir_expr} 2>/dev/null || exit 2
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git ls-files --cached --others --exclude-standard 2>/dev/null | head -n 6000
else
  find . -maxdepth 8 \( -name .git -o -name node_modules -o -name target -o -name dist -o -name build -o -name .next -o -name .nuxt -o -name .venv -o -name venv -o -name __pycache__ -o -name .turbo -o -name .cache -o -name .idea -o -name .vscode -o -name .docrun \) -prune -o -type f -print 2>/dev/null | sed 's|^\./||' | head -n 6000
fi"#
    );
    let (ok, stdout, stderr) = run_ssh_command(remote, &script, 15).await?;
    if !ok {
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            "扫描远程项目文件失败".to_string()
        } else {
            format!("扫描远程项目文件失败: {detail}")
        });
    }
    let paths = stdout.lines().map(|l| l.to_string());
    Ok(rank_project_file_paths(paths, query, limit))
}

#[cfg(desktop)]
pub async fn read_context_file_remote(
    remote: &RemoteSshConfig,
    cwd: &str,
    rel_path: &str,
    max_bytes: usize,
) -> Result<String, String> {
    let clean_rel = validate_relative_path(rel_path)?;
    let cap = max_bytes.clamp(1024, 128 * 1024);
    let read_cap = cap + 1;
    let dir_expr = shell_path_expr_posix(cwd);
    let rel_esc = shell_escape_posix(&clean_rel);
    let script = format!(
        "cd {dir_expr} 2>/dev/null || exit 2; test -f {rel_esc} || exit 3; head -c {read_cap} -- {rel_esc}"
    );
    let (ok, raw, stderr) = run_ssh_command_raw(remote, &script, 15).await?;
    if !ok {
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            format!("远程文件不存在或不可读: {clean_rel}")
        } else {
            format!("读取远程文件失败: {detail}")
        });
    }
    let truncated = raw.len() > cap;
    let slice = if truncated { &raw[..cap] } else { &raw[..] };
    if slice.iter().take(4096).any(|&b| b == 0) {
        return Err(format!(
            "`{clean_rel}` 似乎是二进制文件，无法作为文本上下文注入"
        ));
    }
    let mut text = String::from_utf8_lossy(slice).to_string();
    if truncated {
        text.push_str("\n…(文件较长，已截断)");
    }
    Ok(text)
}

// ---------------------------------------------------------------------------
// Desktop Git & Worktree Async Helpers
// ---------------------------------------------------------------------------

#[cfg(desktop)]
async fn run_git(cwd: &Path, args: &[&str]) -> Result<(bool, String, String), String> {
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(cwd)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = tokio::time::timeout(Duration::from_secs(15), cmd.output())
        .await
        .map_err(|_| "git 命令执行超时".to_string())?
        .map_err(|e| format!("执行 git 失败（请确认已安装 git）: {e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    Ok((output.status.success(), stdout, stderr))
}

#[cfg(desktop)]
pub async fn inspect_workspace(path: &Path, remote: Option<&RemoteSshConfig>) -> WorkspaceInfo {
    if let Some(ssh) = remote {
        return inspect_workspace_remote(&path.to_string_lossy(), ssh).await;
    }
    let path_str = path.to_string_lossy().to_string();
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| path_str.clone());
    if !path.is_dir() {
        return WorkspaceInfo {
            path: path_str,
            name,
            exists: false,
            is_git_repo: false,
            git_root: None,
            branch: None,
            dirty_count: 0,
            remote_agy_path: None,
            error: Some("本地目录不存在".to_string()),
        };
    }

    let (ok_root, root_out, _) = run_git(path, &["rev-parse", "--show-toplevel"])
        .await
        .unwrap_or((false, String::new(), String::new()));
    if !ok_root {
        return WorkspaceInfo {
            path: path_str,
            name,
            exists: true,
            is_git_repo: false,
            git_root: None,
            branch: None,
            dirty_count: 0,
            remote_agy_path: None,
            error: None,
        };
    }

    let git_root = Some(root_out.trim().to_string()).filter(|s| !s.is_empty());
    let (ok_br, br_out, _) = run_git(path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .await
        .unwrap_or((false, String::new(), String::new()));
    let branch = if ok_br {
        let b = br_out.trim().to_string();
        if b.is_empty() { None } else { Some(b) }
    } else {
        let (ok_sym, sym_out, _) = run_git(path, &["symbolic-ref", "--short", "HEAD"])
            .await
            .unwrap_or((false, String::new(), String::new()));
        if ok_sym {
            let b = sym_out.trim().to_string();
            if b.is_empty() { None } else { Some(b) }
        } else {
            None
        }
    };

    let (ok_st, st_out, _) = run_git(path, &["status", "--porcelain=v1", "-uall"])
        .await
        .unwrap_or((false, String::new(), String::new()));
    let dirty_count = if ok_st {
        st_out.lines().filter(|l| !l.trim().is_empty()).count()
    } else {
        0
    };

    WorkspaceInfo {
        path: path_str,
        name,
        exists: true,
        is_git_repo: true,
        git_root,
        branch,
        dirty_count,
        remote_agy_path: None,
        error: None,
    }
}

/// Expand leading `~` or `~/` (or `~\` on Windows) into the current user's home directory.
pub(crate) fn expand_local_tilde_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            return PathBuf::from(home);
        }
    } else if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(trimmed)
}

/// Validate a single directory name for creating a new project folder.
pub(crate) fn validate_project_folder_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err("请输入项目名称".to_string());
    }
    if name == "." || name == ".." {
        return Err("项目名称不能为 . 或 ..".to_string());
    }
    if name.contains('/') || name.contains('\\') {
        return Err("项目名称不能包含路径分隔符 / 或 \\".to_string());
    }
    if name
        .chars()
        .any(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err("项目名称包含非法字符（如 < > : \" | ? *）".to_string());
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err("项目名称末尾不能是点号或空格".to_string());
    }
    Ok(name.to_string())
}

/// Return a sensible default parent directory for newly created local projects.
#[cfg(desktop)]
pub fn default_projects_dir() -> String {
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home_path = PathBuf::from(home);
        for candidate in ["projects", "Projects", "workspace", "Workspace"] {
            let p = home_path.join(candidate);
            if p.is_dir() {
                return p.to_string_lossy().to_string();
            }
        }
        return home_path.join("projects").to_string_lossy().to_string();
    }
    String::new()
}

/// Create a brand-new local project directory under `parent_dir/project_name` and optionally run `git init`.
#[cfg(desktop)]
pub async fn create_project_workspace(
    parent_dir: &str,
    project_name: &str,
    init_git: bool,
) -> Result<WorkspaceInfo, String> {
    let clean_name = validate_project_folder_name(project_name)?;
    let trimmed_parent = parent_dir.trim();
    if trimmed_parent.is_empty() {
        return Err("请先设置或选择项目输出目录".to_string());
    }
    let resolved_parent = expand_local_tilde_path(trimmed_parent);
    if resolved_parent.exists() && !resolved_parent.is_dir() {
        return Err(format!(
            "输出目录路径不是文件夹：{}",
            resolved_parent.display()
        ));
    }
    std::fs::create_dir_all(&resolved_parent).map_err(|e| {
        format!(
            "无法创建输出目录 {}：{e}",
            resolved_parent.display()
        )
    })?;

    let target_dir = resolved_parent.join(&clean_name);
    if target_dir.exists() {
        if !target_dir.is_dir() {
            return Err(format!(
                "目标路径已存在且不是文件夹：{}",
                target_dir.display()
            ));
        }
        let mut entries = std::fs::read_dir(&target_dir)
            .map_err(|e| format!("无法读取目标目录 {}：{e}", target_dir.display()))?;
        if entries.next().is_some() {
            return Err(format!(
                "目标目录已存在且非空：{}。请更换项目名称，或直接“打开已有项目”。",
                target_dir.display()
            ));
        }
    } else {
        std::fs::create_dir_all(&target_dir)
            .map_err(|e| format!("无法创建项目目录 {}：{e}", target_dir.display()))?;
    }

    if init_git && !target_dir.join(".git").exists() {
        let _ = run_git(&target_dir, &["init"]).await;
    }

    let canonical = std::fs::canonicalize(&target_dir).unwrap_or(target_dir);
    Ok(inspect_workspace(&canonical, None).await)
}

#[cfg(desktop)]
async fn inspect_workspace_remote(raw_path: &str, remote: &RemoteSshConfig) -> WorkspaceInfo {
    let trimmed = raw_path.trim();
    let fallback_name = trimmed
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty() && *s != "~")
        .unwrap_or(trimmed)
        .to_string();
    let dir_expr = shell_path_expr_posix(trimmed);
    let agy_probe = build_remote_agy_discovery_snippet(remote.remote_agy_path.as_deref());
    let script = format!(
        r#"{agy_probe}
printf '__DOCRUN_AGY__=%s\n' "$AGY_BIN"
if cd {dir_expr} 2>/dev/null; then
  RESOLVED="$(pwd -P 2>/dev/null || pwd)"
  printf '__DOCRUN_EXISTS__=1\n'
  printf '__DOCRUN_PATH__=%s\n' "$RESOLVED"
  if git rev-parse --show-toplevel >/dev/null 2>&1; then
    printf '__DOCRUN_GIT__=1\n'
    printf '__DOCRUN_GIT_ROOT__=%s\n' "$(git rev-parse --show-toplevel 2>/dev/null || true)"
    printf '__DOCRUN_BRANCH__=%s\n' "$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    printf '__DOCRUN_DIRTY__=%s\n' "$(git status --porcelain=v1 -uall 2>/dev/null | wc -l | tr -d ' ')"
  else
    printf '__DOCRUN_GIT__=0\n'
  fi
else
  printf '__DOCRUN_EXISTS__=0\n'
fi"#
    );

    let res = run_ssh_command(remote, &script, 15).await;
    let (ok, stdout, stderr) = match res {
        Ok(tuple) => tuple,
        Err(err) => {
            return WorkspaceInfo {
                path: trimmed.to_string(),
                name: fallback_name,
                exists: false,
                is_git_repo: false,
                git_root: None,
                branch: None,
                dirty_count: 0,
                remote_agy_path: None,
                error: Some(err),
            };
        }
    };

    if !ok && stdout.trim().is_empty() {
        let detail = stderr.trim();
        let msg = if detail.is_empty() {
            "SSH 连接失败（请检查主机名、网络与免密密钥配置）".to_string()
        } else {
            format!("SSH 连接失败: {detail}")
        };
        return WorkspaceInfo {
            path: trimmed.to_string(),
            name: fallback_name,
            exists: false,
            is_git_repo: false,
            git_root: None,
            branch: None,
            dirty_count: 0,
            remote_agy_path: None,
            error: Some(msg),
        };
    }

    let mut exists = false;
    let mut resolved_path = trimmed.to_string();
    let mut is_git_repo = false;
    let mut git_root: Option<String> = None;
    let mut branch: Option<String> = None;
    let mut dirty_count: usize = 0;
    let mut remote_agy_path: Option<String> = None;

    for line in stdout.lines() {
        if let Some(v) = line.strip_prefix("__DOCRUN_EXISTS__=") {
            exists = v.trim() == "1";
        } else if let Some(v) = line.strip_prefix("__DOCRUN_PATH__=") {
            let p = v.trim();
            if !p.is_empty() {
                resolved_path = p.to_string();
            }
        } else if let Some(v) = line.strip_prefix("__DOCRUN_GIT__=") {
            is_git_repo = v.trim() == "1";
        } else if let Some(v) = line.strip_prefix("__DOCRUN_GIT_ROOT__=") {
            let r = v.trim();
            if !r.is_empty() {
                git_root = Some(r.to_string());
            }
        } else if let Some(v) = line.strip_prefix("__DOCRUN_BRANCH__=") {
            let b = v.trim();
            if !b.is_empty() {
                branch = Some(b.to_string());
            }
        } else if let Some(v) = line.strip_prefix("__DOCRUN_DIRTY__=") {
            dirty_count = v.trim().parse::<usize>().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("__DOCRUN_AGY__=") {
            let a = v.trim();
            if !a.is_empty() {
                remote_agy_path = Some(a.to_string());
            }
        }
    }

    let name = resolved_path
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or(fallback_name);

    let error = if !exists {
        Some(format!("远程目录不存在或无访问权限: {trimmed}"))
    } else {
        None
    };

    WorkspaceInfo {
        path: resolved_path,
        name,
        exists,
        is_git_repo,
        git_root,
        branch,
        dirty_count,
        remote_agy_path,
        error,
    }
}

#[cfg(desktop)]
pub async fn list_git_changes(
    cwd: &Path,
    remote: Option<&RemoteSshConfig>,
) -> Result<GitChangesSnapshot, String> {
    if let Some(ssh) = remote {
        let dir_expr = shell_path_expr_posix(&cwd.to_string_lossy());
        let script = format!(
            r#"cd {dir_expr} 2>/dev/null || {{ printf '__DOCRUN_NOT_GIT__\n'; exit 0; }}
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  printf '__DOCRUN_NOT_GIT__\n'
  exit 0
fi
printf '__DOCRUN_SEC_BRANCH__\n'
git rev-parse --abbrev-ref HEAD 2>/dev/null || true
printf '\n__DOCRUN_SEC_STATUS__\n'
git status --porcelain=v1 -uall 2>/dev/null || true
printf '\n__DOCRUN_SEC_UNSTAGED__\n'
git diff --numstat 2>/dev/null || true
printf '\n__DOCRUN_SEC_STAGED__\n'
git diff --cached --numstat 2>/dev/null || true"#
        );
        let (ok, stdout, stderr) = run_ssh_command(ssh, &script, 15).await?;
        if !ok && stdout.trim().is_empty() {
            return Err(format!("获取远程 Git 状态失败: {}", stderr.trim()));
        }
        return Ok(parse_remote_git_changes_output(&stdout));
    }

    if !cwd.is_dir() {
        return Ok(GitChangesSnapshot {
            is_git_repo: false,
            branch: None,
            files: Vec::new(),
            total_additions: 0,
            total_deletions: 0,
        });
    }
    let (ok_repo, _, _) = run_git(cwd, &["rev-parse", "--is-inside-work-tree"])
        .await
        .unwrap_or((false, String::new(), String::new()));
    if !ok_repo {
        return Ok(GitChangesSnapshot {
            is_git_repo: false,
            branch: None,
            files: Vec::new(),
            total_additions: 0,
            total_deletions: 0,
        });
    }

    let (ok_br, br_out, _) = run_git(cwd, &["rev-parse", "--abbrev-ref", "HEAD"])
        .await
        .unwrap_or((false, String::new(), String::new()));
    let branch = if ok_br {
        let b = br_out.trim().to_string();
        if b.is_empty() { None } else { Some(b) }
    } else {
        None
    };

    let (_, porcelain, _) = run_git(cwd, &["status", "--porcelain=v1", "-uall"]).await?;
    let (_, unstaged_numstat, _) = run_git(cwd, &["diff", "--numstat"]).await?;
    let (_, staged_numstat, _) = run_git(cwd, &["diff", "--cached", "--numstat"]).await?;

    let mut files = parse_git_porcelain_and_numstat(&porcelain, &unstaged_numstat, &staged_numstat);
    for entry in &mut files {
        if entry.untracked && entry.additions == 0 {
            if let Ok(safe) = resolve_safe_subpath(cwd, &entry.path) {
                if let Ok(meta) = std::fs::metadata(&safe) {
                    if meta.len() <= 256 * 1024 {
                        if let Ok(raw) = std::fs::read(&safe) {
                            if !raw.iter().take(2048).any(|&b| b == 0) {
                                entry.additions = String::from_utf8_lossy(&raw).lines().count();
                            }
                        }
                    }
                }
            }
        }
    }

    let total_additions = files.iter().map(|f| f.additions).sum();
    let total_deletions = files.iter().map(|f| f.deletions).sum();

    Ok(GitChangesSnapshot {
        is_git_repo: true,
        branch,
        files,
        total_additions,
        total_deletions,
    })
}

#[cfg(desktop)]
pub async fn get_git_file_diff(
    cwd: &Path,
    rel_path: &str,
    untracked: bool,
    remote: Option<&RemoteSshConfig>,
) -> Result<String, String> {
    if let Some(ssh) = remote {
        let clean_rel = validate_relative_path(rel_path)?;
        let cwd_str = cwd.to_string_lossy();
        if untracked {
            let content = read_context_file_remote(ssh, &cwd_str, &clean_rel, 128 * 1024).await?;
            return Ok(synthesize_untracked_diff(&clean_rel, &content));
        }
        let dir_expr = shell_path_expr_posix(&cwd_str);
        let rel_esc = shell_escape_posix(&clean_rel);
        let script = format!(
            r#"cd {dir_expr} 2>/dev/null || exit 2
DIFF="$(git diff HEAD -- {rel_esc} 2>/dev/null || true)"
if [ -n "$DIFF" ]; then
  printf '%s' "$DIFF"
  exit 0
fi
DIFF="$(git diff -- {rel_esc} 2>/dev/null || true)"
if [ -n "$DIFF" ]; then
  printf '%s' "$DIFF"
  exit 0
fi
git diff --cached -- {rel_esc} 2>/dev/null || true"#
        );
        let (ok, stdout, stderr) = run_ssh_command(ssh, &script, 15).await?;
        if !ok && stdout.trim().is_empty() {
            return Err(format!("获取远程 Diff 失败: {}", stderr.trim()));
        }
        if !stdout.trim().is_empty() {
            return Ok(stdout);
        }
        if let Ok(content) = read_context_file_remote(ssh, &cwd_str, &clean_rel, 64 * 1024).await {
            return Ok(synthesize_untracked_diff(&clean_rel, &content));
        }
        return Ok(String::new());
    }

    let safe = resolve_safe_subpath(cwd, rel_path)?;
    if untracked {
        let content = read_context_file_sync(cwd, rel_path, 128 * 1024)?;
        return Ok(synthesize_untracked_diff(rel_path, &content));
    }

    let (ok_head, head_diff, _) = run_git(cwd, &["diff", "HEAD", "--", rel_path]).await?;
    if ok_head && !head_diff.trim().is_empty() {
        return Ok(head_diff);
    }

    let (_, unstaged, _) = run_git(cwd, &["diff", "--", rel_path]).await?;
    if !unstaged.trim().is_empty() {
        return Ok(unstaged);
    }
    let (_, staged, _) = run_git(cwd, &["diff", "--cached", "--", rel_path]).await?;
    if !staged.trim().is_empty() {
        return Ok(staged);
    }

    if safe.is_file() {
        let content = read_context_file_sync(cwd, rel_path, 64 * 1024)?;
        return Ok(synthesize_untracked_diff(rel_path, &content));
    }
    Ok(String::new())
}

#[cfg(desktop)]
pub async fn revert_git_file(
    cwd: &Path,
    rel_path: &str,
    untracked: bool,
    remote: Option<&RemoteSshConfig>,
) -> Result<bool, String> {
    if let Some(ssh) = remote {
        let clean_rel = validate_relative_path(rel_path)?;
        let dir_expr = shell_path_expr_posix(&cwd.to_string_lossy());
        let rel_esc = shell_escape_posix(&clean_rel);
        let script = if untracked {
            format!("cd {dir_expr} && test -f {rel_esc} && rm -f -- {rel_esc}")
        } else {
            format!(
                "cd {dir_expr} && git reset HEAD -- {rel_esc} >/dev/null 2>&1 || true; cd {dir_expr} && git checkout -- {rel_esc}"
            )
        };
        let (ok, _, stderr) = run_ssh_command(ssh, &script, 15).await?;
        if !ok {
            return Err(format!("还原远程文件失败: {}", stderr.trim()));
        }
        return Ok(true);
    }

    let safe = resolve_safe_subpath(cwd, rel_path)?;
    if untracked {
        if safe.is_file() {
            std::fs::remove_file(&safe).map_err(|e| format!("删除未跟踪文件失败: {e}"))?;
            return Ok(true);
        }
        return Ok(false);
    }
    let _ = run_git(cwd, &["reset", "HEAD", "--", rel_path]).await;
    let (ok, _, stderr) = run_git(cwd, &["checkout", "--", rel_path]).await?;
    if !ok {
        return Err(format!("还原文件失败: {}", stderr.trim()));
    }
    Ok(true)
}

#[cfg(desktop)]
pub async fn create_git_worktree(
    app: &AppHandle,
    repo_path: &Path,
    thread_id: &str,
    branch_hint: Option<&str>,
    remote: Option<&RemoteSshConfig>,
) -> Result<WorktreeCreateResult, String> {
    if let Some(ssh) = remote {
        let dir_expr = shell_path_expr_posix(&repo_path.to_string_lossy());
        let short_id: String = thread_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(8)
            .collect();
        let short_id = if short_id.is_empty() {
            uuid::Uuid::new_v4().to_string().chars().take(8).collect()
        } else {
            short_id
        };
        let hint_slug = branch_hint
            .map(sanitize_worktree_slug)
            .unwrap_or_else(|| "thread".to_string());
        let branch_name = format!("docrun/{hint_slug}-{short_id}");
        let branch_esc = shell_escape_posix(&branch_name);
        let leaf_esc = shell_escape_posix(&format!("{hint_slug}-{short_id}"));

        let script = format!(
            r#"cd {dir_expr} 2>/dev/null || {{ echo "目标远程项目目录不存在" >&2; exit 2; }}
GIT_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || {{ echo "远程目录不是 Git 仓库，无法创建 Worktree" >&2; exit 3; }}
BASE_BRANCH="$(git -C "$GIT_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
REPO_NAME="$(basename "$GIT_ROOT" | tr -cs 'A-Za-z0-9_-' '-' | sed 's/^-*//;s/-*$//')"
[ -n "$REPO_NAME" ] || REPO_NAME="repo"
WT_BASE="$HOME/.docrun-worktrees/$REPO_NAME"
mkdir -p "$WT_BASE"
WT_PATH="$WT_BASE/"{leaf_esc}
git -C "$GIT_ROOT" worktree add -b {branch_esc} "$WT_PATH" >/dev/null || exit 4
RESOLVED_WT="$(cd "$WT_PATH" && pwd -P 2>/dev/null || printf '%s' "$WT_PATH")"
printf '__DOCRUN_WT_PATH__=%s\n' "$RESOLVED_WT"
printf '__DOCRUN_BASE_BR__=%s\n' "$BASE_BRANCH""#
        );

        let (ok, stdout, stderr) = run_ssh_command(ssh, &script, 30).await?;
        if !ok {
            return Err(format!("创建远程 Git Worktree 失败: {}", stderr.trim()));
        }
        let mut wt_path = String::new();
        let mut base_branch: Option<String> = None;
        for line in stdout.lines() {
            if let Some(v) = line.strip_prefix("__DOCRUN_WT_PATH__=") {
                wt_path = v.trim().to_string();
            } else if let Some(v) = line.strip_prefix("__DOCRUN_BASE_BR__=") {
                let b = v.trim();
                if !b.is_empty() {
                    base_branch = Some(b.to_string());
                }
            }
        }
        if wt_path.is_empty() {
            return Err("创建远程 Git Worktree 失败：未返回工作树路径".to_string());
        }
        return Ok(WorktreeCreateResult {
            worktree_path: wt_path,
            branch_name,
            base_branch,
        });
    }

    if !repo_path.is_dir() {
        return Err("目标项目目录不存在".to_string());
    }
    let (ok_root, root_out, stderr) = run_git(repo_path, &["rev-parse", "--show-toplevel"]).await?;
    if !ok_root {
        return Err(format!(
            "当前目录不是 Git 仓库，无法创建 Worktree（{}）",
            stderr.trim()
        ));
    }
    let git_root = PathBuf::from(root_out.trim());

    let (ok_br, br_out, _) = run_git(&git_root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .await
        .unwrap_or((false, String::new(), String::new()));
    let base_branch = if ok_br {
        let b = br_out.trim().to_string();
        if b.is_empty() { None } else { Some(b) }
    } else {
        None
    };

    let repo_name = git_root
        .file_name()
        .map(|s| sanitize_worktree_slug(&s.to_string_lossy()))
        .unwrap_or_else(|| "repo".to_string());
    let short_id: String = thread_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    let short_id = if short_id.is_empty() {
        uuid::Uuid::new_v4().to_string().chars().take(8).collect()
    } else {
        short_id
    };
    let hint_slug = branch_hint
        .map(sanitize_worktree_slug)
        .unwrap_or_else(|| "thread".to_string());
    let branch_name = format!("docrun/{hint_slug}-{short_id}");

    let base_wt_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("docrun"))
        .join("ai-worktrees")
        .join(&repo_name);
    std::fs::create_dir_all(&base_wt_dir)
        .map_err(|e| format!("创建 Worktree 存储目录失败: {e}"))?;

    let wt_path = base_wt_dir.join(format!("{hint_slug}-{short_id}"));
    let wt_path_str = wt_path.to_string_lossy().to_string();

    let (ok, _, err) = run_git(
        &git_root,
        &["worktree", "add", "-b", &branch_name, &wt_path_str],
    )
    .await?;
    if !ok {
        return Err(format!("创建 Git Worktree 失败: {}", err.trim()));
    }

    Ok(WorktreeCreateResult {
        worktree_path: wt_path_str,
        branch_name,
        base_branch,
    })
}

#[cfg(desktop)]
pub async fn remove_git_worktree(
    repo_path: &Path,
    worktree_path: &Path,
    delete_branch: bool,
    branch_name: Option<&str>,
    remote: Option<&RemoteSshConfig>,
) -> Result<bool, String> {
    if let Some(ssh) = remote {
        let repo_expr = shell_path_expr_posix(&repo_path.to_string_lossy());
        let wt_expr = shell_path_expr_posix(&worktree_path.to_string_lossy());
        let br_cleanup = if delete_branch {
            if let Some(br) = branch_name.map(str::trim).filter(|s| s.starts_with("docrun/")) {
                format!("git branch -D {} >/dev/null 2>&1 || true", shell_escape_posix(br))
            } else {
                String::new()
            }
        } else {
            String::new()
        };
        let script = format!(
            r#"cd {repo_expr} 2>/dev/null || exit 2
git worktree remove --force {wt_expr} >/dev/null 2>&1 || [ ! -e {wt_expr} ] || exit 3
git worktree prune >/dev/null 2>&1 || true
{br_cleanup}"#
        );
        let (ok, _, stderr) = run_ssh_command(ssh, &script, 20).await?;
        if !ok {
            return Err(format!("移除远程 Git Worktree 失败: {}", stderr.trim()));
        }
        return Ok(true);
    }

    let wt_str = worktree_path.to_string_lossy().to_string();
    let (ok, _, err) = run_git(repo_path, &["worktree", "remove", "--force", &wt_str]).await?;
    if !ok && worktree_path.exists() {
        return Err(format!("移除 Git Worktree 失败: {}", err.trim()));
    }
    let _ = run_git(repo_path, &["worktree", "prune"]).await;
    if delete_branch {
        if let Some(br) = branch_name.map(str::trim).filter(|s| s.starts_with("docrun/")) {
            let _ = run_git(repo_path, &["branch", "-D", br]).await;
        }
    }
    Ok(true)
}

#[cfg(desktop)]
pub async fn merge_git_worktree(
    repo_path: &Path,
    worktree_path: &Path,
    branch_name: &str,
    commit_message: Option<&str>,
    cleanup_worktree: bool,
    remote: Option<&RemoteSshConfig>,
) -> Result<WorktreeMergeResult, String> {
    let br = branch_name.trim();
    if br.is_empty() {
        return Err("缺少 Worktree 分支名称".to_string());
    }

    if let Some(ssh) = remote {
        let repo_expr = shell_path_expr_posix(&repo_path.to_string_lossy());
        let wt_expr = shell_path_expr_posix(&worktree_path.to_string_lossy());
        let br_esc = shell_escape_posix(br);
        let commit_msg = commit_message
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("chore(ai): changes from {br}"));
        let commit_msg_esc = shell_escape_posix(&commit_msg);
        let cleanup_flag = if cleanup_worktree { "1" } else { "0" };
        let can_del_branch = if br.starts_with("docrun/") { "1" } else { "0" };

        let script = format!(
            r#"cd {repo_expr} 2>/dev/null || {{ echo "远程主仓库目录不存在" >&2; exit 2; }}
TARGET_BR="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo HEAD)"
AUTO_COMMITTED=0
if [ -d {wt_expr} ]; then
  if [ -n "$(git -C {wt_expr} status --porcelain=v1 2>/dev/null)" ]; then
    git -C {wt_expr} add -A || {{ echo "暂存远程 Worktree 变更失败" >&2; exit 3; }}
    git -C {wt_expr} commit -m {commit_msg_esc} >/dev/null || {{ echo "提交远程 Worktree 变更失败" >&2; exit 4; }}
    AUTO_COMMITTED=1
  fi
fi
if [ -n "$(git status --porcelain=v1 2>/dev/null)" ]; then
  echo "远程主工作区存在未提交改动，请先提交或暂存主工作区后再合并 Worktree 分支。" >&2
  exit 5
fi
MERGE_MSG="Merge "{br_esc}" into $TARGET_BR"
if ! git merge --no-ff {br_esc} -m "$MERGE_MSG" >/dev/null 2>&1; then
  git merge --abort >/dev/null 2>&1 || true
  echo "远程合并发生冲突，已自动中止以保护主分支" >&2
  exit 6
fi
CLEANED=0
if [ "{cleanup_flag}" = "1" ]; then
  if git worktree remove --force {wt_expr} >/dev/null 2>&1; then
    git worktree prune >/dev/null 2>&1 || true
    if [ "{can_del_branch}" = "1" ]; then
      git branch -D {br_esc} >/dev/null 2>&1 || true
    fi
    CLEANED=1
  fi
fi
printf '__DOCRUN_TARGET_BR__=%s\n' "$TARGET_BR"
printf '__DOCRUN_AUTO_COMMIT__=%s\n' "$AUTO_COMMITTED"
printf '__DOCRUN_CLEANED__=%s\n' "$CLEANED""#
        );

        let (ok, stdout, stderr) = run_ssh_command(ssh, &script, 30).await?;
        if !ok {
            let detail = stderr.trim();
            return Err(if detail.is_empty() {
                "合并远程 Git Worktree 失败".to_string()
            } else {
                detail.to_string()
            });
        }

        let mut target_branch = "HEAD".to_string();
        let mut auto_committed = false;
        let mut cleaned_up = false;
        for line in stdout.lines() {
            if let Some(v) = line.strip_prefix("__DOCRUN_TARGET_BR__=") {
                if !v.trim().is_empty() {
                    target_branch = v.trim().to_string();
                }
            } else if let Some(v) = line.strip_prefix("__DOCRUN_AUTO_COMMIT__=") {
                auto_committed = v.trim() == "1";
            } else if let Some(v) = line.strip_prefix("__DOCRUN_CLEANED__=") {
                cleaned_up = v.trim() == "1";
            }
        }

        let summary = format!(
            "已将远程分支 {br} 合并到 {target_branch}{}{}",
            if auto_committed { "（已自动提交改动）" } else { "" },
            if cleaned_up { "并清理 Worktree" } else { "" }
        );
        return Ok(WorktreeMergeResult {
            merged_branch: br.to_string(),
            target_branch,
            auto_committed,
            cleaned_up,
            summary,
        });
    }

    if !repo_path.is_dir() {
        return Err("主仓库目录不存在".to_string());
    }

    let (ok_target, target_out, _) = run_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"]).await?;
    let target_branch = if ok_target && !target_out.trim().is_empty() {
        target_out.trim().to_string()
    } else {
        "HEAD".to_string()
    };

    // 1) Auto-commit any uncommitted changes inside the worktree first so nothing is lost
    let mut auto_committed = false;
    if worktree_path.is_dir() {
        let (_, wt_status, _) = run_git(worktree_path, &["status", "--porcelain=v1"]).await?;
        if !wt_status.trim().is_empty() {
            let (ok_add, _, add_err) = run_git(worktree_path, &["add", "-A"]).await?;
            if !ok_add {
                return Err(format!("暂存 Worktree 变更失败: {}", add_err.trim()));
            }
            let msg = commit_message
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| format!("chore(ai): changes from {br}"));
            let (ok_commit, _, commit_err) =
                run_git(worktree_path, &["commit", "-m", &msg]).await?;
            if !ok_commit {
                return Err(format!("提交 Worktree 变更失败: {}", commit_err.trim()));
            }
            auto_committed = true;
        }
    }

    // 2) Ensure main repo has no uncommitted changes before merging
    let (_, main_status, _) = run_git(repo_path, &["status", "--porcelain=v1"]).await?;
    if !main_status.trim().is_empty() {
        return Err("主工作区存在未提交改动，请先提交或暂存主工作区后再合并 Worktree 分支。".to_string());
    }

    // 3) Merge branch into main repo's current branch safely
    let merge_msg = format!("Merge {br} into {target_branch}");
    let (ok_merge, merge_out, merge_err) =
        run_git(repo_path, &["merge", "--no-ff", br, "-m", &merge_msg]).await?;
    if !ok_merge {
        let _ = run_git(repo_path, &["merge", "--abort"]).await;
        let detail = if !merge_err.trim().is_empty() {
            merge_err.trim()
        } else {
            merge_out.trim()
        };
        return Err(format!("合并发生冲突，已自动中止以保护主分支：{detail}"));
    }

    // 4) Optionally clean up worktree directory & temporary docrun/* branch
    let mut cleaned_up = false;
    if cleanup_worktree {
        if remove_git_worktree(repo_path, worktree_path, true, Some(br), None)
            .await
            .is_ok()
        {
            cleaned_up = true;
        }
    }

    let summary = format!(
        "已将 {br} 合并到 {target_branch}{}{}",
        if auto_committed { "（已自动提交改动）" } else { "" },
        if cleaned_up { "并清理 Worktree" } else { "" }
    );

    Ok(WorktreeMergeResult {
        merged_branch: br.to_string(),
        target_branch,
        auto_committed,
        cleaned_up,
        summary,
    })
}

// ---------------------------------------------------------------------------
// Atomic State Persistence (<app_local_data_dir>/ai_workbench_state.json)
// ---------------------------------------------------------------------------

#[cfg(desktop)]
fn workbench_state_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
    Ok(dir.join("ai_workbench_state.json"))
}

#[cfg(desktop)]
pub fn load_workbench_state(app: &AppHandle) -> Result<Option<String>, String> {
    let path = workbench_state_path(app)?;
    if !path.is_file() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&path)
        .map_err(|e| format!("读取 AI 工作台历史失败: {e}"))?;
    Ok(Some(text))
}

#[cfg(desktop)]
pub fn save_workbench_state(app: &AppHandle, json_payload: &str) -> Result<(), String> {
    let path = workbench_state_path(app)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json_payload.as_bytes())
        .map_err(|e| format!("写入 AI 工作台历史失败: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("原子保存 AI 工作台历史失败: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Concurrent Multi-Thread ACP Process Manager
// ---------------------------------------------------------------------------

#[cfg(desktop)]
#[derive(Debug, Clone)]
struct WorkbenchSessionMeta {
    provider: AgentProviderKind,
    binary_path: String,
    agent_name: Option<String>,
    agent_version: Option<String>,
    tier_name: Option<String>,
    cwd: String,
    remote: Option<RemoteSshConfig>,
    sandbox: bool,
    auto_approve: bool,
    spawned_skip_permissions: bool,
    session_id: Option<String>,
    config_options: Vec<AcpConfigOption>,
    modes: Vec<AcpModeInfo>,
    current_mode_id: Option<String>,
    models: Vec<AcpModelInfo>,
    current_model_id: Option<String>,
}

#[cfg(desktop)]
static NEXT_WORKBENCH_EVENT_SEQ: AtomicU64 = AtomicU64::new(1);

#[cfg(desktop)]
fn next_workbench_event_seq() -> u64 {
    NEXT_WORKBENCH_EVENT_SEQ.fetch_add(1, Ordering::SeqCst)
}

#[cfg(desktop)]
#[derive(Debug, Clone)]
struct PendingPermissionEntry {
    rpc_id: Value,
    preferred_opt: Option<String>,
    snapshot: PendingPermissionSnapshot,
}

#[cfg(desktop)]
#[derive(Debug, Default)]
struct LiveTurnState {
    active_turn: Option<ActiveTurnSnapshot>,
}

#[cfg(desktop)]
struct WorkbenchSession {
    thread_id: String,
    app: AppHandle,
    stdin_tx: mpsc::UnboundedSender<String>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>,
    pending_permissions: Arc<Mutex<HashMap<String, PendingPermissionEntry>>>,
    next_id: AtomicU64,
    meta: Arc<Mutex<WorkbenchSessionMeta>>,
    live: Arc<Mutex<LiveTurnState>>,
    stderr_tail: Arc<Mutex<Vec<String>>>,
    child: Arc<AsyncMutex<Option<tokio::process::Child>>>,
    alive: Arc<AtomicBool>,
    auto_approve: Arc<AtomicBool>,
    has_sent_prompt: Arc<AtomicBool>,
}

#[cfg(desktop)]
impl WorkbenchSession {
    async fn send_request(
        &self,
        method: &str,
        params: Value,
        timeout_secs: u64,
    ) -> Result<Value, String> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err("该线程的 CLI 进程已断开，请重新连接".to_string());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self.pending.lock().map_err(|e| e.to_string())?;
            guard.insert(id, tx);
        }

        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let line = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        if self.stdin_tx.send(line).is_err() {
            if let Ok(mut guard) = self.pending.lock() {
                guard.remove(&id);
            }
            return Err("无法写入 CLI stdin（管道已关闭）".to_string());
        }

        if timeout_secs == 0 {
            rx.await
                .map_err(|_| self.format_disconnect_error("CLI 会话连接已中断"))?
        } else {
            tokio::time::timeout(Duration::from_secs(timeout_secs), rx)
                .await
                .map_err(|_| format!("ACP 请求 `{method}` 超时（{timeout_secs}s）"))?
                .map_err(|_| self.format_disconnect_error("CLI 会话连接已中断"))?
        }
    }

    fn send_notification(&self, method: &str, params: Value) -> Result<(), String> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err("CLI 会话未连接".to_string());
        }
        let payload = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        let line = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        self.stdin_tx
            .send(line)
            .map_err(|_| "写入 ACP 通知失败（管道已关闭）".to_string())
    }

    fn respond_permission(&self, request_id: &str, option_id: Option<&str>) -> Result<bool, String> {
        let rpc_entry = {
            let mut guard = self
                .pending_permissions
                .lock()
                .map_err(|e| e.to_string())?;
            guard.remove(request_id)
        };
        let Some(entry) = rpc_entry else {
            return Ok(false);
        };
        let outcome = match option_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(opt) => json!({ "outcome": "selected", "optionId": opt }),
            None => json!({ "outcome": "cancelled" }),
        };
        let payload = json!({
            "jsonrpc": "2.0",
            "id": entry.rpc_id,
            "result": { "outcome": outcome },
        });
        let line = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        self.stdin_tx
            .send(line)
            .map_err(|_| "发送权限审批结果失败（管道已关闭）".to_string())?;
        let seq = next_workbench_event_seq();
        let _ = self.app.emit(
            AI_WORKBENCH_EVENT_NAME,
            &AiWorkbenchEvent {
                thread_id: self.thread_id.clone(),
                seq,
                event: AcpEvent::PermissionResolved {
                    request_id: request_id.to_string(),
                },
            },
        );
        Ok(true)
    }

    fn set_auto_approve(&self, enabled: bool) -> Result<usize, String> {
        self.auto_approve.store(enabled, Ordering::SeqCst);
        if let Ok(mut m) = self.meta.lock() {
            m.auto_approve = enabled;
        }
        if !enabled {
            return Ok(0);
        }
        // Immediately auto-approve any currently waiting permission prompts
        let drained: Vec<(String, PendingPermissionEntry)> = {
            let mut guard = self
                .pending_permissions
                .lock()
                .map_err(|e| e.to_string())?;
            guard.drain().collect()
        };
        let mut approved_count = 0usize;
        for (req_id, entry) in drained {
            let outcome = match entry.preferred_opt {
                Some(opt) => json!({ "outcome": "selected", "optionId": opt }),
                None => json!({ "outcome": "cancelled" }),
            };
            let payload = json!({
                "jsonrpc": "2.0",
                "id": entry.rpc_id,
                "result": { "outcome": outcome },
            });
            if let Ok(line) = serde_json::to_string(&payload) {
                if self.stdin_tx.send(line).is_ok() {
                    approved_count += 1;
                    let seq = next_workbench_event_seq();
                    let _ = self.app.emit(
                        AI_WORKBENCH_EVENT_NAME,
                        &AiWorkbenchEvent {
                            thread_id: self.thread_id.clone(),
                            seq,
                            event: AcpEvent::PermissionResolved { request_id: req_id },
                        },
                    );
                }
            }
        }
        Ok(approved_count)
    }

    fn format_disconnect_error(&self, prefix: &str) -> String {
        if let Ok(lines) = self.stderr_tail.lock() {
            if !lines.is_empty() {
                let tail = lines
                    .iter()
                    .rev()
                    .take(5)
                    .cloned()
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n");
                return format!("{prefix}：{tail}");
            }
        }
        prefix.to_string()
    }

    fn to_status(&self) -> WorkbenchThreadStatus {
        let alive = self.alive.load(Ordering::SeqCst);
        let Ok(m) = self.meta.lock() else {
            return WorkbenchThreadStatus::disconnected(
                self.thread_id.clone(),
                AgentProviderKind::Antigravity,
            );
        };
        let active_turn = self
            .live
            .lock()
            .ok()
            .and_then(|l| l.active_turn.clone());
        let streaming = alive && active_turn.as_ref().map(|t| t.streaming).unwrap_or(false);
        let pending_permissions = if alive {
            self.pending_permissions
                .lock()
                .ok()
                .map(|g| g.values().map(|e| e.snapshot.clone()).collect())
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        WorkbenchThreadStatus {
            thread_id: self.thread_id.clone(),
            provider: m.provider,
            connected: alive,
            streaming,
            has_sent_prompt: self.has_sent_prompt.load(Ordering::SeqCst),
            session_id: m.session_id.clone(),
            binary_path: Some(m.binary_path.clone()),
            agent_name: m.agent_name.clone(),
            agent_version: m.agent_version.clone(),
            tier_name: m.tier_name.clone(),
            cwd: Some(m.cwd.clone()),
            remote: m.remote.clone(),
            sandbox: m.sandbox,
            auto_approve: self.auto_approve.load(Ordering::SeqCst),
            config_options: m.config_options.clone(),
            modes: m.modes.clone(),
            current_mode_id: m.current_mode_id.clone(),
            models: m.models.clone(),
            current_model_id: m.current_model_id.clone(),
            active_turn,
            pending_permissions,
        }
    }

    async fn shutdown(&self) {
        self.alive.store(false, Ordering::SeqCst);
        let mut guard = self.child.lock().await;
        if let Some(mut child) = guard.take() {
            let _ = child.start_kill();
            let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
        }
    }
}

/// Concurrent multi-thread AI Workbench manager stored in `AppState`.
pub struct AiWorkbenchManager {
    #[cfg(desktop)]
    sessions: AsyncMutex<HashMap<String, Arc<WorkbenchSession>>>,
    /// Per-thread connection lock preventing duplicate spawns when startup pre-warm,
    /// main workbench, or floating windows connect the same thread concurrently.
    #[cfg(desktop)]
    connect_locks: AsyncMutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

impl Default for AiWorkbenchManager {
    fn default() -> Self {
        Self {
            #[cfg(desktop)]
            sessions: AsyncMutex::new(HashMap::new()),
            #[cfg(desktop)]
            connect_locks: AsyncMutex::new(HashMap::new()),
        }
    }
}

#[cfg(desktop)]
impl AiWorkbenchManager {
    async fn thread_connect_lock(&self, thread_id: &str) -> Arc<AsyncMutex<()>> {
        let mut locks = self.connect_locks.lock().await;
        Arc::clone(
            locks
                .entry(thread_id.to_string())
                .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
        )
    }

    pub async fn thread_status(
        &self,
        thread_id: &str,
        provider: AgentProviderKind,
    ) -> WorkbenchThreadStatus {
        let guard = self.sessions.lock().await;
        if let Some(sess) = guard.get(thread_id) {
            if sess.alive.load(Ordering::SeqCst) {
                return sess.to_status();
            }
        }
        WorkbenchThreadStatus::disconnected(thread_id.to_string(), provider)
    }

    pub async fn connect_thread(
        &self,
        app: AppHandle,
        thread_id: String,
        provider: AgentProviderKind,
        cwd: PathBuf,
        custom_binary: Option<String>,
        sandbox: bool,
        auto_approve: bool,
        remote: Option<RemoteSshConfig>,
    ) -> Result<WorkbenchThreadStatus, String> {
        let norm_remote = match remote {
            Some(r) => Some(r.normalized()?),
            None => None,
        };

        let mut cwd_str = cwd.to_string_lossy().to_string();
        if let Some(ref ssh) = norm_remote {
            let trimmed_cwd = cwd_str.trim().to_string();
            if trimmed_cwd.is_empty() {
                return Err("远程工作区目录不能为空".to_string());
            }
            if trimmed_cwd == "~" || trimmed_cwd.starts_with("~/") {
                let expr = shell_path_expr_posix(&trimmed_cwd);
                let (ok, out, stderr) = run_ssh_command(
                    ssh,
                    &format!("cd {expr} 2>/dev/null && (pwd -P 2>/dev/null || pwd)"),
                    12,
                )
                .await?;
                let resolved = out.trim();
                if !ok || resolved.is_empty() {
                    return Err(format!(
                        "远程工作区目录不存在或无法访问（{}）: {}",
                        trimmed_cwd,
                        stderr.trim()
                    ));
                }
                cwd_str = resolved.to_string();
            } else {
                cwd_str = trimmed_cwd;
            }
        } else if !cwd.is_dir() {
            return Err(format!("工作区目录不存在: {}", cwd.display()));
        }

        // Serialize concurrent connect calls for the same thread so pre-warm + UI hydration
        // never spawn duplicate CLI processes; the second caller reuses the live session below.
        let connect_lock = self.thread_connect_lock(&thread_id).await;
        let _connect_guard = connect_lock.lock().await;

        // Reuse existing live session for this thread if cwd/remote/provider/sandbox/permission-mode match
        {
            let guard = self.sessions.lock().await;
            if let Some(existing) = guard.get(&thread_id) {
                if existing.alive.load(Ordering::SeqCst) {
                    let same = existing
                        .meta
                        .lock()
                        .map(|m| {
                            m.cwd == cwd_str
                                && m.remote == norm_remote
                                && m.sandbox == sandbox
                                && m.provider == provider
                                && (auto_approve || !m.spawned_skip_permissions)
                        })
                        .unwrap_or(false);
                    if same {
                        let _ = existing.set_auto_approve(auto_approve);
                        return Ok(existing.to_status());
                    }
                }
            }
        }

        // Clean up any stale session for this thread
        self.disconnect_thread(&thread_id).await;

        let spawned_skip_permissions = false;
        let (bin_str, mut cmd): (String, Command) = if let Some(ref ssh) = norm_remote {
            let mut acp_flags = vec!["acp".to_string(), "--stdio".to_string()];
            let remote_override: Option<&str> = match provider {
                AgentProviderKind::Antigravity => {
                    if sandbox {
                        acp_flags.push("--sandbox".to_string());
                    }
                    // Note: Do NOT pass `--dangerously-skip-permissions` at process spawn;
                    // auto-approve is enforced dynamically at the ACP JSON-RPC layer so users
                    // can switch between full-auto and manual/plan modes live without exiting CLI.
                    ssh.remote_agy_path.as_deref()
                }
                AgentProviderKind::CustomAcp => {
                    let raw = ssh
                        .remote_agy_path
                        .as_deref()
                        .or(custom_binary.as_deref())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            "请先在远程连接或提供商设置中填写自定义 ACP CLI 可执行文件路径"
                                .to_string()
                        })?;
                    Some(raw)
                }
                AgentProviderKind::Codex => {
                    return Err("Codex CLI 适配器接口已预留，当前版本请先选择「Antigravity CLI」或「自定义 ACP CLI」。".to_string());
                }
                AgentProviderKind::Claude => {
                    return Err("Claude Code 适配器接口已预留，当前版本请先选择「Antigravity CLI」或「自定义 ACP CLI」。".to_string());
                }
            };

            let discovery = build_remote_agy_discovery_snippet(remote_override);
            let dir_expr = shell_path_expr_posix(&cwd_str);
            let flags_joined = acp_flags
                .iter()
                .map(|f| shell_escape_posix(f))
                .collect::<Vec<_>>()
                .join(" ");
            let remote_cmd = format!(
                r#"{discovery}
if [ -z "$AGY_BIN" ]; then
  echo "远程主机未检测到 agy CLI，请先在远程 Linux 安装 agy 并执行 agy login，或在连接设置中指定远程 agy 路径" >&2
  exit 127
fi
cd {dir_expr} || {{ echo "远程工作区目录不存在: "{dir_expr} >&2; exit 2; }}
exec "$AGY_BIN" {flags_joined}"#
            );

            let mut ssh_args = build_ssh_base_args(ssh)?;
            ssh_args.push(remote_cmd);
            let mut c = Command::new("ssh");
            c.args(&ssh_args);
            let display_bin = format!(
                "ssh://{}:{}",
                ssh.ssh_destination(),
                remote_override.unwrap_or("agy")
            );
            (display_bin, c)
        } else {
            let (bin, args): (PathBuf, Vec<String>) = match provider {
                AgentProviderKind::Antigravity => {
                    let bin = discover_acp_binary(custom_binary.as_deref()).ok_or_else(|| {
                        "未检测到本机 Google Antigravity CLI（`agy`）。请先安装 `agy` 并完成 `agy login`，或在设置中指定二进制路径。".to_string()
                    })?;
                    let mut a = vec!["acp".to_string(), "--stdio".to_string()];
                    if sandbox {
                        a.push("--sandbox".to_string());
                    }
                    // Auto-approve is managed dynamically at the ACP protocol layer so toggling
                    // permission modes never terminates or restarts the live CLI process.
                    (bin, a)
                }
                AgentProviderKind::CustomAcp => {
                    let raw = custom_binary
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            "请先在提供商设置中填写自定义 ACP CLI 可执行文件路径".to_string()
                        })?;
                    let bin = discover_acp_binary(Some(raw))
                        .ok_or_else(|| format!("未找到自定义 ACP 可执行文件: {raw}"))?;
                    (bin, vec!["acp".to_string(), "--stdio".to_string()])
                }
                AgentProviderKind::Codex => {
                    return Err("Codex CLI 适配器接口已预留，当前版本请先选择「Antigravity CLI」或「自定义 ACP CLI」。".to_string());
                }
                AgentProviderKind::Claude => {
                    return Err("Claude Code 适配器接口已预留，当前版本请先选择「Antigravity CLI」或「自定义 ACP CLI」。".to_string());
                }
            };
            let b_str = bin.to_string_lossy().to_string();
            let mut c = Command::new(&bin);
            c.args(&args).current_dir(&cwd);
            (b_str, c)
        };

        cmd.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 `{bin_str}` 失败: {e}"))?;

        let mut child_stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法获取 CLI stdin".to_string())?;
        let child_stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法获取 CLI stdout".to_string())?;
        let child_stderr = child
            .stderr
            .take()
            .ok_or_else(|| "无法获取 CLI stderr".to_string())?;

        let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel::<String>();
        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let pending_permissions: Arc<Mutex<HashMap<String, PendingPermissionEntry>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let live: Arc<Mutex<LiveTurnState>> = Arc::new(Mutex::new(LiveTurnState::default()));
        let stderr_tail: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let alive = Arc::new(AtomicBool::new(true));
        let auto_approve_flag = Arc::new(AtomicBool::new(auto_approve));
        let has_sent_prompt = Arc::new(AtomicBool::new(false));

        let meta = Arc::new(Mutex::new(WorkbenchSessionMeta {
            provider,
            binary_path: bin_str.clone(),
            agent_name: None,
            agent_version: None,
            tier_name: None,
            cwd: cwd_str.clone(),
            remote: norm_remote.clone(),
            sandbox,
            auto_approve,
            spawned_skip_permissions,
            session_id: None,
            config_options: Vec::new(),
            modes: Vec::new(),
            current_mode_id: None,
            models: Vec::new(),
            current_model_id: None,
        }));

        // Dedicated stdin writer
        tokio::spawn(async move {
            while let Some(line) = stdin_rx.recv().await {
                if child_stdin.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
                if child_stdin.write_all(b"\n").await.is_err() {
                    break;
                }
                if child_stdin.flush().await.is_err() {
                    break;
                }
            }
        });

        // Dedicated stderr ring buffer
        let stderr_clone = Arc::clone(&stderr_tail);
        tokio::spawn(async move {
            let mut reader = BufReader::new(child_stderr).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim().to_string();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(mut buf) = stderr_clone.lock() {
                    buf.push(trimmed);
                    if buf.len() > 40 {
                        let excess = buf.len() - 40;
                        buf.drain(0..excess);
                    }
                }
            }
        });

        // Dedicated stdout JSON-RPC dispatcher tagged with thread_id
        let pending_reader = Arc::clone(&pending);
        let perms_reader = Arc::clone(&pending_permissions);
        let meta_reader = Arc::clone(&meta);
        let live_reader = Arc::clone(&live);
        let alive_reader = Arc::clone(&alive);
        let auto_approve_reader = Arc::clone(&auto_approve_flag);
        let stderr_reader = Arc::clone(&stderr_tail);
        let stdin_tx_reader = stdin_tx.clone();
        let app_reader = app.clone();
        let tid_reader = thread_id.clone();

        tokio::spawn(async move {
            let mut reader = BufReader::new(child_stdout).lines();
            let mut perm_seq: u64 = 1;
            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };

                let has_id = msg.get("id").is_some() && !msg.get("id").unwrap().is_null();
                let method = msg.get("method").and_then(|v| v.as_str());

                if let Some(method_name) = method {
                    if has_id {
                        let rpc_id = msg.get("id").cloned().unwrap_or(Value::Null);
                        if method_name == "session/request_permission" {
                            let params = msg.get("params").unwrap_or(&Value::Null);
                            let preferred_opt = pick_auto_approve_option_id(params);
                            if auto_approve_reader.load(Ordering::SeqCst) {
                                if let Some(opt_id) = preferred_opt {
                                    let resp = json!({
                                        "jsonrpc": "2.0",
                                        "id": rpc_id,
                                        "result": {
                                            "outcome": {
                                                "outcome": "selected",
                                                "optionId": opt_id
                                            }
                                        }
                                    });
                                    if let Ok(s) = serde_json::to_string(&resp) {
                                        let _ = stdin_tx_reader.send(s);
                                    }
                                    continue;
                                }
                            }
                            perm_seq += 1;
                            let req_id = format!("wbperm_{perm_seq}_{}", uuid::Uuid::new_v4());
                            let ev = parse_permission_request(req_id.clone(), params);
                            if let AcpEvent::PermissionRequest {
                                ref request_id,
                                ref session_id,
                                ref tool_call_id,
                                ref title,
                                ref tool_kind,
                                ref tool_name,
                                ref raw_input,
                                ref options,
                            } = ev
                            {
                                let snapshot = PendingPermissionSnapshot {
                                    request_id: request_id.clone(),
                                    session_id: session_id.clone(),
                                    tool_call_id: tool_call_id.clone(),
                                    title: title.clone(),
                                    tool_kind: tool_kind.clone(),
                                    tool_name: tool_name.clone(),
                                    raw_input: raw_input.clone(),
                                    options: options.clone(),
                                };
                                if let Ok(mut guard) = perms_reader.lock() {
                                    guard.insert(
                                        req_id,
                                        PendingPermissionEntry {
                                            rpc_id,
                                            preferred_opt,
                                            snapshot,
                                        },
                                    );
                                }
                            }
                            let seq = next_workbench_event_seq();
                            let _ = app_reader.emit(
                                AI_WORKBENCH_EVENT_NAME,
                                &AiWorkbenchEvent {
                                    thread_id: tid_reader.clone(),
                                    seq,
                                    event: ev,
                                },
                            );
                        } else {
                            let err_resp = json!({
                                "jsonrpc": "2.0",
                                "id": rpc_id,
                                "error": {
                                    "code": -32601,
                                    "message": format!("Method not supported by DocRun AI Workbench: {method_name}")
                                }
                            });
                            if let Ok(s) = serde_json::to_string(&err_resp) {
                                let _ = stdin_tx_reader.send(s);
                            }
                        }
                    } else if method_name == "session/update" {
                        let params = msg.get("params").unwrap_or(&Value::Null);
                        let sid = params
                            .get("sessionId")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let update = params.get("update").unwrap_or(&Value::Null);
                        if let Some(ev) = parse_session_update(sid, update) {
                            match &ev {
                                AcpEvent::ConfigOptionsUpdated { config_options, .. } => {
                                    if let Ok(mut m) = meta_reader.lock() {
                                        m.config_options = config_options.clone();
                                    }
                                }
                                AcpEvent::ModeUpdated { mode_id, .. } => {
                                    if let Ok(mut m) = meta_reader.lock() {
                                        m.current_mode_id = Some(mode_id.clone());
                                    }
                                }
                                _ => {}
                            }
                            let seq = if matches!(
                                ev,
                                AcpEvent::MessageChunk { .. }
                                    | AcpEvent::ThoughtChunk { .. }
                                    | AcpEvent::ToolCall { .. }
                            ) {
                                if let Ok(mut l) = live_reader.lock() {
                                    let s = next_workbench_event_seq();
                                    apply_event_to_active_turn(&mut l.active_turn, &ev, s);
                                    s
                                } else {
                                    next_workbench_event_seq()
                                }
                            } else {
                                next_workbench_event_seq()
                            };
                            let _ = app_reader.emit(
                                AI_WORKBENCH_EVENT_NAME,
                                &AiWorkbenchEvent {
                                    thread_id: tid_reader.clone(),
                                    seq,
                                    event: ev,
                                },
                            );
                        }
                    }
                } else if has_id {
                    if let Some(id_num) = msg.get("id").and_then(|v| v.as_u64()) {
                        let tx = pending_reader.lock().ok().and_then(|mut g| g.remove(&id_num));
                        if let Some(tx) = tx {
                            if let Some(err) = msg.get("error") {
                                let err_msg = err
                                    .get("message")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("ACP error")
                                    .to_string();
                                let _ = tx.send(Err(err_msg));
                            } else {
                                let res = msg.get("result").cloned().unwrap_or(Value::Null);
                                let _ = tx.send(Ok(res));
                            }
                        }
                    }
                }
            }

            // EOF reached
            alive_reader.store(false, Ordering::SeqCst);
            let eof_seq = if let Ok(mut l) = live_reader.lock() {
                let s = next_workbench_event_seq();
                if let Some(turn) = l.active_turn.as_mut() {
                    turn.streaming = false;
                    turn.seq = s;
                }
                s
            } else {
                next_workbench_event_seq()
            };
            if let Ok(mut guard) = pending_reader.lock() {
                for (_, tx) in guard.drain() {
                    let _ = tx.send(Err("CLI 会话进程已退出".to_string()));
                }
            }
            if let Ok(mut guard) = perms_reader.lock() {
                guard.clear();
            }
            let reason = stderr_reader.lock().ok().and_then(|buf| {
                if buf.is_empty() {
                    None
                } else {
                    Some(
                        buf.iter()
                            .rev()
                            .take(3)
                            .cloned()
                            .collect::<Vec<_>>()
                            .into_iter()
                            .rev()
                            .collect::<Vec<_>>()
                            .join(" | "),
                    )
                }
            });
            let _ = app_reader.emit(
                AI_WORKBENCH_EVENT_NAME,
                &AiWorkbenchEvent {
                    thread_id: tid_reader,
                    seq: eof_seq,
                    event: AcpEvent::StatusChanged {
                        connected: false,
                        reason,
                    },
                },
            );
        });

        let session = Arc::new(WorkbenchSession {
            thread_id: thread_id.clone(),
            app: app.clone(),
            stdin_tx,
            pending,
            pending_permissions,
            next_id: AtomicU64::new(1),
            meta,
            live,
            stderr_tail,
            child: Arc::new(AsyncMutex::new(Some(child))),
            alive,
            auto_approve: auto_approve_flag,
            has_sent_prompt,
        });

        // 1) ACP initialize (allow extra headroom for remote SSH handshake + cold agy start)
        let init_timeout = if norm_remote.is_some() { 35 } else { 20 };
        let init_val = match session
            .send_request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        "terminal": false
                    },
                    "clientInfo": {
                        "name": "DocRun AI Workbench",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
                init_timeout,
            )
            .await
        {
            Ok(v) => v,
            Err(e) => {
                session.shutdown().await;
                return Err(format!("ACP 握手失败（请确认已执行 `agy login`）: {e}"));
            }
        };

        if let Ok(mut m) = session.meta.lock() {
            m.agent_name = init_val
                .pointer("/agentInfo/name")
                .and_then(|v| v.as_str())
                .map(String::from);
            m.agent_version = init_val
                .pointer("/agentInfo/version")
                .and_then(|v| v.as_str())
                .map(String::from);
        }

        // 2) Create session scoped to thread's cwd / worktree
        let sess_val = match session
            .send_request(
                "session/new",
                json!({
                    "cwd": cwd_str,
                    "mcpServers": []
                }),
                30,
            )
            .await
        {
            Ok(v) => v,
            Err(e) => {
                session.shutdown().await;
                return Err(format!("创建 ACP 会话失败: {e}"));
            }
        };

        let session_id = match sess_val.get("sessionId").and_then(|v| v.as_str()) {
            Some(s) => s.to_string(),
            None => {
                session.shutdown().await;
                return Err("ACP session/new 未返回 sessionId".to_string());
            }
        };

        let config_options = sess_val
            .get("configOptions")
            .map(parse_config_options)
            .unwrap_or_default();
        let (current_mode_id, modes) = sess_val
            .get("modes")
            .map(parse_modes)
            .unwrap_or((None, Vec::new()));
        let (current_model_id, models) = sess_val
            .get("models")
            .map(parse_models)
            .unwrap_or((None, Vec::new()));
        let tier_name = sess_val
            .pointer("/_meta/antigravity/tier/name")
            .and_then(|v| v.as_str())
            .map(String::from);

        if let Ok(mut m) = session.meta.lock() {
            m.session_id = Some(session_id);
            m.config_options = config_options;
            m.modes = modes;
            m.current_mode_id = current_mode_id;
            m.models = models;
            m.current_model_id = current_model_id;
            if tier_name.is_some() {
                m.tier_name = tier_name;
            }
        }

        let status = session.to_status();
        {
            let mut guard = self.sessions.lock().await;
            guard.insert(thread_id.clone(), session);
        }
        let conn_seq = next_workbench_event_seq();
        let _ = app.emit(
            AI_WORKBENCH_EVENT_NAME,
            &AiWorkbenchEvent {
                thread_id,
                seq: conn_seq,
                event: AcpEvent::StatusChanged {
                    connected: true,
                    reason: None,
                },
            },
        );
        Ok(status)
    }

    async fn get_live(&self, thread_id: &str) -> Result<Arc<WorkbenchSession>, String> {
        let guard = self.sessions.lock().await;
        let sess = guard
            .get(thread_id)
            .ok_or_else(|| "当前线程尚未启动 CLI 会话，请先发送消息或点击连接".to_string())?;
        if !sess.alive.load(Ordering::SeqCst) {
            return Err("该线程的 CLI 进程已断开，请重新连接".to_string());
        }
        Ok(Arc::clone(sess))
    }

    pub async fn disconnect_thread(&self, thread_id: &str) -> bool {
        let removed = {
            let mut guard = self.sessions.lock().await;
            guard.remove(thread_id)
        };
        if let Some(sess) = removed {
            sess.shutdown().await;
            true
        } else {
            false
        }
    }

    pub fn force_kill_all_on_exit(&self) {
        if let Ok(mut guard) = self.sessions.try_lock() {
            for (_, sess) in guard.drain() {
                sess.alive.store(false, Ordering::SeqCst);
                if let Ok(mut child_guard) = sess.child.try_lock() {
                    if let Some(mut child) = child_guard.take() {
                        let _ = child.start_kill();
                    }
                }
            }
        }
    }

    pub async fn send_prompt(
        &self,
        thread_id: &str,
        prompt: String,
        images: Vec<AiPromptImage>,
        turn_id: Option<String>,
    ) -> Result<AcpPromptResult, String> {
        let sess = self.get_live(thread_id).await?;
        let sid = sess
            .meta
            .lock()
            .ok()
            .and_then(|m| m.session_id.clone())
            .ok_or_else(|| "当前线程缺少有效 sessionId".to_string())?;

        let clean_turn_id = turn_id.and_then(|t| {
            let trimmed = t.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        });

        let start_seq = if let Ok(mut l) = sess.live.lock() {
            if l.active_turn.as_ref().is_some_and(|t| t.streaming) {
                return Err("当前会话正在执行任务，请等待完成后继续".to_string());
            }
            let s = next_workbench_event_seq();
            l.active_turn = Some(ActiveTurnSnapshot {
                turn_id: clean_turn_id.clone(),
                streaming: true,
                seq: s,
                content: String::new(),
                thought: String::new(),
                tool_calls: Vec::new(),
            });
            s
        } else {
            next_workbench_event_seq()
        };
        sess.has_sent_prompt.store(true, Ordering::SeqCst);
        let _ = sess.app.emit(
            AI_WORKBENCH_EVENT_NAME,
            &AiWorkbenchEvent {
                thread_id: thread_id.to_string(),
                seq: start_seq,
                event: AcpEvent::PromptStarted {
                    session_id: sid.clone(),
                    turn_id: clean_turn_id.clone(),
                },
            },
        );

        let prompt_blocks = build_acp_prompt_blocks(&prompt, &images);
        let rpc_result = sess
            .send_request(
                "session/prompt",
                json!({
                    "sessionId": sid,
                    "prompt": prompt_blocks
                }),
                0,
            )
            .await;

        let end_seq = if let Ok(mut l) = sess.live.lock() {
            let s = next_workbench_event_seq();
            if let Some(turn) = l.active_turn.as_mut() {
                turn.streaming = false;
                turn.seq = s;
            }
            s
        } else {
            next_workbench_event_seq()
        };

        match rpc_result {
            Ok(val) => {
                let stop_reason = val
                    .get("stopReason")
                    .and_then(|v| v.as_str())
                    .unwrap_or("end_turn")
                    .to_string();
                let usage = val.get("usage").and_then(parse_turn_usage);
                let _ = sess.app.emit(
                    AI_WORKBENCH_EVENT_NAME,
                    &AiWorkbenchEvent {
                        thread_id: thread_id.to_string(),
                        seq: end_seq,
                        event: AcpEvent::PromptFinished {
                            session_id: sid.clone(),
                            turn_id: clean_turn_id,
                            stop_reason: stop_reason.clone(),
                            error: None,
                        },
                    },
                );
                Ok(AcpPromptResult {
                    session_id: sid,
                    stop_reason,
                    usage,
                })
            }
            Err(err) => {
                let _ = sess.app.emit(
                    AI_WORKBENCH_EVENT_NAME,
                    &AiWorkbenchEvent {
                        thread_id: thread_id.to_string(),
                        seq: end_seq,
                        event: AcpEvent::PromptFinished {
                            session_id: sid,
                            turn_id: clean_turn_id,
                            stop_reason: "error".to_string(),
                            error: Some(err.clone()),
                        },
                    },
                );
                Err(err)
            }
        }
    }

    pub async fn cancel_thread(&self, thread_id: &str) -> Result<bool, String> {
        let sess = self.get_live(thread_id).await?;
        let sid = sess
            .meta
            .lock()
            .ok()
            .and_then(|m| m.session_id.clone())
            .ok_or_else(|| "当前线程缺少有效 sessionId".to_string())?;
        sess.send_notification("session/cancel", json!({ "sessionId": sid }))?;
        Ok(true)
    }

    pub async fn set_config_option(
        &self,
        thread_id: &str,
        config_id: String,
        value: String,
    ) -> Result<Vec<AcpConfigOption>, String> {
        let sess = self.get_live(thread_id).await?;
        let sid = sess
            .meta
            .lock()
            .ok()
            .and_then(|m| m.session_id.clone())
            .ok_or_else(|| "当前线程缺少有效 sessionId".to_string())?;
        let res = sess
            .send_request(
                "session/set_config_option",
                json!({
                    "sessionId": sid,
                    "configId": config_id,
                    "value": value
                }),
                15,
            )
            .await?;

        let updated = res
            .get("configOptions")
            .map(parse_config_options)
            .unwrap_or_default();
        if !updated.is_empty() {
            if let Ok(mut m) = sess.meta.lock() {
                m.config_options = updated.clone();
                if config_id == "mode" {
                    m.current_mode_id = Some(value.clone());
                }
            }
            let seq = next_workbench_event_seq();
            let _ = sess.app.emit(
                AI_WORKBENCH_EVENT_NAME,
                &AiWorkbenchEvent {
                    thread_id: thread_id.to_string(),
                    seq,
                    event: AcpEvent::ConfigOptionsUpdated {
                        session_id: sid.clone(),
                        config_options: updated.clone(),
                    },
                },
            );
            if config_id == "mode" {
                let mode_seq = next_workbench_event_seq();
                let _ = sess.app.emit(
                    AI_WORKBENCH_EVENT_NAME,
                    &AiWorkbenchEvent {
                        thread_id: thread_id.to_string(),
                        seq: mode_seq,
                        event: AcpEvent::ModeUpdated {
                            session_id: sid,
                            mode_id: value,
                        },
                    },
                );
            }
        }
        Ok(updated)
    }

    pub async fn set_mode(&self, thread_id: &str, mode_id: String) -> Result<bool, String> {
        let sess = self.get_live(thread_id).await?;
        let sid = sess
            .meta
            .lock()
            .ok()
            .and_then(|m| m.session_id.clone())
            .ok_or_else(|| "当前线程缺少有效 sessionId".to_string())?;
        sess.send_request(
            "session/set_mode",
            json!({
                "sessionId": sid,
                "modeId": mode_id
            }),
            15,
        )
        .await?;
        if let Ok(mut m) = sess.meta.lock() {
            m.current_mode_id = Some(mode_id.clone());
            for opt in &mut m.config_options {
                if opt.id == "mode" {
                    opt.current_value = mode_id.clone();
                }
            }
        }
        let seq = next_workbench_event_seq();
        let _ = sess.app.emit(
            AI_WORKBENCH_EVENT_NAME,
            &AiWorkbenchEvent {
                thread_id: thread_id.to_string(),
                seq,
                event: AcpEvent::ModeUpdated {
                    session_id: sid,
                    mode_id,
                },
            },
        );
        Ok(true)
    }

    pub async fn respond_permission(
        &self,
        thread_id: &str,
        request_id: String,
        option_id: Option<String>,
    ) -> Result<bool, String> {
        let sess = self.get_live(thread_id).await?;
        sess.respond_permission(&request_id, option_id.as_deref())
    }

    pub async fn set_auto_approve(
        &self,
        thread_id: &str,
        enabled: bool,
    ) -> Result<bool, String> {
        let guard = self.sessions.lock().await;
        let Some(sess) = guard.get(thread_id) else {
            return Ok(false);
        };
        if !sess.alive.load(Ordering::SeqCst) {
            return Ok(false);
        }
        let needs_reconnect = !enabled
            && sess
                .meta
                .lock()
                .map(|m| m.spawned_skip_permissions)
                .unwrap_or(false);
        let sess = Arc::clone(sess);
        drop(guard);

        if needs_reconnect {
            // Turning off native `--dangerously-skip-permissions` requires a fresh process on next turn
            self.disconnect_thread(thread_id).await;
            return Ok(true);
        }
        sess.set_auto_approve(enabled)?;
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_worktree_slug() {
        assert_eq!(sanitize_worktree_slug("Fix Auth / Bug #42!"), "fix-auth-bug-42");
        assert_eq!(sanitize_worktree_slug("   中文任务   "), "task");
        assert_eq!(sanitize_worktree_slug("feat/ai_workbench"), "feat-ai-workbench");
    }

    #[test]
    fn test_parse_git_porcelain_and_numstat() {
        let porcelain = " M src/main.rs\nA  src/new.rs\n?? notes/todo.md\nR  old.txt -> renamed.txt\n D gone.rs\n";
        let unstaged = "12\t3\tsrc/main.rs\n0\t20\tgone.rs\n";
        let staged = "45\t0\tsrc/new.rs\n";

        let entries = parse_git_porcelain_and_numstat(porcelain, unstaged, staged);
        assert_eq!(entries.len(), 5);

        let main = entries.iter().find(|e| e.path == "src/main.rs").unwrap();
        assert_eq!(main.status, "M");
        assert!(!main.staged);
        assert_eq!((main.additions, main.deletions), (12, 3));

        let added = entries.iter().find(|e| e.path == "src/new.rs").unwrap();
        assert_eq!(added.status, "A");
        assert!(added.staged);
        assert_eq!(added.additions, 45);

        let untracked = entries.iter().find(|e| e.path == "notes/todo.md").unwrap();
        assert_eq!(untracked.status, "?");
        assert!(untracked.untracked);

        let renamed = entries.iter().find(|e| e.path == "renamed.txt").unwrap();
        assert_eq!(renamed.status, "R");
    }

    #[test]
    fn test_synthesize_untracked_diff() {
        let diff = synthesize_untracked_diff("hello.txt", "line 1\nline 2");
        assert!(diff.contains("--- /dev/null"));
        assert!(diff.contains("+++ b/hello.txt"));
        assert!(diff.contains("@@ -0,0 +1,2 @@"));
        assert!(diff.contains("+line 1\n+line 2\n"));
    }

    #[test]
    fn test_resolve_safe_subpath_blocks_traversal() {
        let dir = std::env::temp_dir().join(format!("docrun-wb-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/ok.rs"), "fn main() {}").unwrap();

        assert!(resolve_safe_subpath(&dir, "src/ok.rs").is_ok());
        assert!(resolve_safe_subpath(&dir, "../etc/passwd").is_err());
        assert!(resolve_safe_subpath(&dir, "/etc/passwd").is_err());
        assert!(resolve_safe_subpath(&dir, "").is_err());

        let files = list_project_files_sync(&dir, "ok", 20);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].rel_path, "src/ok.rs");

        let content = read_context_file_sync(&dir, "src/ok.rs", 4096).unwrap();
        assert_eq!(content, "fn main() {}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_pick_auto_approve_option_id() {
        let both = serde_json::json!({
            "options": [
                { "optionId": "allow_once", "name": "Allow once", "kind": "allow_once" },
                { "optionId": "allow_always", "name": "Always allow", "kind": "allow_always" },
                { "optionId": "reject_once", "name": "Reject", "kind": "reject_once" }
            ]
        });
        assert_eq!(
            pick_auto_approve_option_id(&both).as_deref(),
            Some("allow_once")
        );

        let only_always = serde_json::json!({
            "options": [
                { "optionId": "reject_once", "name": "Reject", "kind": "reject_once" },
                { "optionId": "allow_always", "name": "Always allow", "kind": "allow_always" }
            ]
        });
        assert_eq!(
            pick_auto_approve_option_id(&only_always).as_deref(),
            Some("allow_always")
        );

        let only_reject = serde_json::json!({
            "options": [
                { "optionId": "reject_once", "name": "Reject", "kind": "reject_once" }
            ]
        });
        assert_eq!(pick_auto_approve_option_id(&only_reject), None);
    }

    #[test]
    fn test_provider_registry_lists_expected_entries() {
        let list = list_available_providers(None);
        assert_eq!(list.len(), 4);
        assert_eq!(list[0].id, AgentProviderKind::Antigravity);
        assert!(list[0].supported_now);
        assert_eq!(list[1].id, AgentProviderKind::CustomAcp);
        assert!(list[1].supported_now);
        assert_eq!(list[2].id, AgentProviderKind::Codex);
        assert!(!list[2].supported_now);
        assert_eq!(list[3].id, AgentProviderKind::Claude);
        assert!(!list[3].supported_now);
    }

    #[test]
    fn test_build_acp_prompt_blocks_with_images() {
        let imgs = vec![
            AiPromptImage {
                data: "data:image/png;base64,iVBORw0KGgo=".to_string(),
                mime_type: "image/png".to_string(),
            },
            AiPromptImage {
                data: "   ".to_string(),
                mime_type: "image/jpeg".to_string(),
            },
            AiPromptImage {
                data: "R0lGODlh".to_string(),
                mime_type: "invalid".to_string(),
            },
        ];

        let blocks = build_acp_prompt_blocks("分析这两张图", &imgs);
        assert_eq!(blocks.len(), 3);
        assert_eq!(blocks[0]["type"], "image");
        assert_eq!(blocks[0]["data"], "iVBORw0KGgo=");
        assert_eq!(blocks[0]["mimeType"], "image/png");
        assert_eq!(blocks[1]["type"], "image");
        assert_eq!(blocks[1]["data"], "R0lGODlh");
        assert_eq!(blocks[1]["mimeType"], "image/png");
        assert_eq!(blocks[2]["type"], "text");
        assert_eq!(blocks[2]["text"], "分析这两张图");

        let image_only = build_acp_prompt_blocks("   ", &imgs[..1]);
        assert_eq!(image_only.len(), 2);
        assert_eq!(image_only[0]["type"], "image");
        assert_eq!(image_only[1]["type"], "text");
        assert!(image_only[1]["text"].as_str().unwrap().contains("图片"));

        let text_only = build_acp_prompt_blocks("hello", &[]);
        assert_eq!(text_only.len(), 1);
        assert_eq!(text_only[0]["type"], "text");
        assert_eq!(text_only[0]["text"], "hello");
    }

    #[test]
    fn test_clipboard_image_helpers() {
        let qt_wayland_types = "SAVE_TARGETS\nimage/bmp\nimage/jpeg\nimage/png\napplication/x-qt-image\n";
        assert_eq!(
            pick_preferred_image_mime(qt_wayland_types),
            Some(("image/png".to_string(), "image/png"))
        );

        let jpg_only = "text/plain\nimage/jpg;charset=binary\n";
        assert_eq!(
            pick_preferred_image_mime(jpg_only),
            Some(("image/jpg;charset=binary".to_string(), "image/jpeg"))
        );

        let text_only = "text/plain;charset=utf-8\nUTF8_STRING\n";
        assert_eq!(pick_preferred_image_mime(text_only), None);

        assert_eq!(
            detect_image_mime_from_bytes(b"\x89PNG\r\n\x1a\n\x00\x00"),
            Some("image/png")
        );
        assert_eq!(
            detect_image_mime_from_bytes(&[0xFF, 0xD8, 0xFF, 0xE0]),
            Some("image/jpeg")
        );
        assert_eq!(
            detect_image_mime_from_bytes(b"RIFF\x12\x34\x56\x78WEBP"),
            Some("image/webp")
        );
        assert_eq!(detect_image_mime_from_bytes(b"not an image"), None);

        let uris = "# comment\nfile:///home/user/%E6%88%AA%E5%9B%BE%201.png\nfile:///home/user/doc.txt\nfile://localhost/tmp/photo.JPG\n";
        let parsed = parse_file_uri_list(uris);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0], PathBuf::from("/home/user/截图 1.png"));
        assert_eq!(parsed[1], PathBuf::from("/tmp/photo.JPG"));
    }

    #[test]
    fn test_apply_event_to_active_turn_accumulates_and_upserts() {
        let mut active: Option<ActiveTurnSnapshot> = Some(ActiveTurnSnapshot {
            turn_id: Some("a_1".to_string()),
            streaming: true,
            seq: 1,
            content: String::new(),
            thought: String::new(),
            tool_calls: Vec::new(),
        });

        apply_event_to_active_turn(
            &mut active,
            &AcpEvent::ThoughtChunk {
                session_id: "s1".to_string(),
                text: "分析中...".to_string(),
            },
            2,
        );
        apply_event_to_active_turn(
            &mut active,
            &AcpEvent::ToolCall {
                session_id: "s1".to_string(),
                tool_call_id: "tc_1".to_string(),
                name: "read_file".to_string(),
                tool_kind: "read".to_string(),
                status: "in_progress".to_string(),
                title: "Read main.rs".to_string(),
                path: Some("src/main.rs".to_string()),
                raw_input: None,
                output_text: None,
                diff: None,
            },
            3,
        );
        apply_event_to_active_turn(
            &mut active,
            &AcpEvent::ToolCall {
                session_id: "s1".to_string(),
                tool_call_id: "tc_1".to_string(),
                name: String::new(),
                tool_kind: String::new(),
                status: "completed".to_string(),
                title: String::new(),
                path: None,
                raw_input: None,
                output_text: Some("fn main() {}".to_string()),
                diff: None,
            },
            4,
        );
        apply_event_to_active_turn(
            &mut active,
            &AcpEvent::MessageChunk {
                session_id: "s1".to_string(),
                text: "已完成".to_string(),
            },
            5,
        );

        let snap = active.expect("active turn should exist");
        assert_eq!(snap.turn_id.as_deref(), Some("a_1"));
        assert!(snap.streaming);
        assert_eq!(snap.seq, 5);
        assert_eq!(snap.thought, "分析中...");
        assert_eq!(snap.content, "已完成");
        assert_eq!(snap.tool_calls.len(), 1);
        assert_eq!(snap.tool_calls[0].status, "completed");
        assert_eq!(snap.tool_calls[0].path.as_deref(), Some("src/main.rs"));
        assert_eq!(snap.tool_calls[0].output_text.as_deref(), Some("fn main() {}"));
    }

    #[test]
    fn test_ssh_config_parser_and_shell_helpers() {
        let cfg = r#"
# Global defaults
Host *
    ServerAliveInterval 60

Host dev-gpu prod-linux !ignored
    HostName 10.0.0.8
    User ubuntu
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

Host staging?
    HostName 10.0.0.9

Host box
    HostName=192.168.1.20
    User=alice
"#;
        let hosts = parse_ssh_config_hosts(cfg);
        assert_eq!(hosts.len(), 3);
        assert_eq!(hosts[0].alias, "dev-gpu");
        assert_eq!(hosts[0].hostname.as_deref(), Some("10.0.0.8"));
        assert_eq!(hosts[0].user.as_deref(), Some("ubuntu"));
        assert_eq!(hosts[0].port, Some(2222));
        assert_eq!(hosts[0].identity_file.as_deref(), Some("~/.ssh/id_ed25519"));
        assert_eq!(hosts[1].alias, "prod-linux");
        assert_eq!(hosts[2].alias, "box");
        assert_eq!(hosts[2].hostname.as_deref(), Some("192.168.1.20"));
        assert_eq!(hosts[2].user.as_deref(), Some("alice"));

        assert_eq!(shell_escape_posix("a'b c"), "'a'\\''b c'");
        assert_eq!(shell_path_expr_posix("~"), "\"$HOME\"");
        assert_eq!(
            shell_path_expr_posix("~/my proj/app"),
            "\"$HOME\"/'my proj/app'"
        );
        assert_eq!(shell_path_expr_posix("/srv/app"), "'/srv/app'");

        assert_eq!(
            validate_relative_path("src/main.rs").unwrap(),
            "src/main.rs"
        );
        assert!(validate_relative_path("../etc/passwd").is_err());
        assert!(validate_relative_path("/etc/passwd").is_err());
        assert!(validate_relative_path("~/.ssh/id_rsa").is_err());
    }

    #[test]
    fn test_remote_ssh_config_validation_and_git_parser() {
        let valid = RemoteSshConfig {
            host: "dev-box".to_string(),
            user: Some("alice".to_string()),
            port: Some(2200),
            identity_file: None,
            remote_agy_path: None,
        };
        assert_eq!(valid.ssh_destination(), "alice@dev-box");
        let args = build_ssh_base_args(&valid).unwrap();
        assert!(args.contains(&"-T".to_string()));
        assert!(args.contains(&"2200".to_string()));
        assert_eq!(args.last().map(String::as_str), Some("alice@dev-box"));

        let bad_flag = RemoteSshConfig {
            host: "-oProxyCommand=evil".to_string(),
            user: None,
            port: None,
            identity_file: None,
            remote_agy_path: None,
        };
        assert!(bad_flag.normalized().is_err());

        let raw_git = "\
__DOCRUN_SEC_BRANCH__
main
__DOCRUN_SEC_STATUS__
 M src/lib.rs
?? docs/new.md
__DOCRUN_SEC_UNSTAGED__
12\t3\tsrc/lib.rs
__DOCRUN_SEC_STAGED__
";
        let snap = parse_remote_git_changes_output(raw_git);
        assert!(snap.is_git_repo);
        assert_eq!(snap.branch.as_deref(), Some("main"));
        assert_eq!(snap.files.len(), 2);
        assert_eq!(snap.total_additions, 12);
        assert_eq!(snap.total_deletions, 3);

        let ranked = rank_project_file_paths(
            vec![
                "README.md".to_string(),
                "src/main.rs".to_string(),
                "src/lib.rs".to_string(),
            ],
            "main",
            10,
        );
        assert_eq!(ranked.len(), 1);
        assert_eq!(ranked[0].rel_path, "src/main.rs");
    }

    #[test]
    fn test_parse_agy_usage_json_extracts_used_and_remaining_percentages() {
        let raw = r#"{"status":"SUCCESS","command":{"name":"usage","data":{"description":"Quota info","groups":[{"name":"Gemini Models","description":"Models within this group: Gemini Neon","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.62149,"reset_time":"2026-12-27T00:44:56Z"},{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.86825,"reset_time":"2026-12-26T10:39:45Z"}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1}]}]}}}"#;
        let snap = parse_agy_usage_json(raw, "本机 agy".to_string(), 12345).unwrap();
        assert!(snap.available);
        assert_eq!(snap.source_label, "本机 agy");
        assert_eq!(snap.groups.len(), 2);
        let gemini = &snap.groups[0];
        assert_eq!(gemini.buckets[0].window, "weekly");
        assert_eq!(gemini.buckets[0].remaining_percent, 62);
        assert_eq!(gemini.buckets[0].used_percent, 38);
        assert_eq!(gemini.buckets[1].window, "5h");
        assert_eq!(gemini.buckets[1].remaining_percent, 87);
        assert_eq!(gemini.buckets[1].used_percent, 13);
        assert_eq!(snap.groups[1].buckets[0].used_percent, 0);
        assert_eq!(snap.groups[1].buckets[0].remaining_percent, 100);
    }

    #[test]
    fn test_validate_project_folder_name() {
        assert_eq!(validate_project_folder_name("  my-app_01 ").unwrap(), "my-app_01");
        assert!(validate_project_folder_name("").is_err());
        assert!(validate_project_folder_name(".").is_err());
        assert!(validate_project_folder_name("..").is_err());
        assert!(validate_project_folder_name("../escape").is_err());
        assert!(validate_project_folder_name("a/b").is_err());
        assert!(validate_project_folder_name("a\\b").is_err());
        assert!(validate_project_folder_name("bad:name").is_err());
    }

    #[cfg(desktop)]
    #[tokio::test]
    async fn test_create_project_workspace_and_non_empty_guard() {
        let tmp_root = std::env::temp_dir()
            .join(format!("docrun-new-proj-test-{}", uuid::Uuid::new_v4()));
        let output_dir = tmp_root.join("nested-output");

        let info = create_project_workspace(
            output_dir.to_str().unwrap(),
            "demo-project",
            true,
        )
        .await
        .unwrap();
        assert!(info.exists);
        assert_eq!(info.name, "demo-project");
        assert!(PathBuf::from(&info.path).is_dir());

        // Write a file inside the created project and ensure re-creating fails safely
        std::fs::write(PathBuf::from(&info.path).join("README.md"), "# demo\n").unwrap();
        let dup_err = create_project_workspace(
            output_dir.to_str().unwrap(),
            "demo-project",
            false,
        )
        .await
        .unwrap_err();
        assert!(dup_err.contains("非空"));

        let _ = std::fs::remove_dir_all(&tmp_root);
    }
}

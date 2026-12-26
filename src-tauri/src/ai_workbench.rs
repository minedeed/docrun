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
    // 1) Prefer allow_always
    if let Some((id, _)) = parsed
        .iter()
        .find(|(id, kind)| kind == "allow_always" || id.to_ascii_lowercase().contains("allow_always"))
    {
        return Some(id.clone());
    }
    // 2) Next prefer allow_once / any allow*
    if let Some((id, _)) = parsed.iter().find(|(id, kind)| {
        kind == "allow_once"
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
pub async fn inspect_workspace(path: &Path) -> WorkspaceInfo {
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
        None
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
    }
}

#[cfg(desktop)]
pub async fn list_git_changes(cwd: &Path) -> Result<GitChangesSnapshot, String> {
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
    // Estimate line counts for small untracked files so the UI shows `+N`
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
pub async fn get_git_file_diff(cwd: &Path, rel_path: &str, untracked: bool) -> Result<String, String> {
    let safe = resolve_safe_subpath(cwd, rel_path)?;
    if untracked {
        let content = read_context_file_sync(cwd, rel_path, 128 * 1024)?;
        return Ok(synthesize_untracked_diff(rel_path, &content));
    }

    // Prefer diff against HEAD (captures both staged + unstaged edits in one unified view)
    let (ok_head, head_diff, _) = run_git(cwd, &["diff", "HEAD", "--", rel_path]).await?;
    if ok_head && !head_diff.trim().is_empty() {
        return Ok(head_diff);
    }

    // Fallback: unstaged diff + staged diff (e.g. repo with no commits yet)
    let (_, unstaged, _) = run_git(cwd, &["diff", "--", rel_path]).await?;
    if !unstaged.trim().is_empty() {
        return Ok(unstaged);
    }
    let (_, staged, _) = run_git(cwd, &["diff", "--cached", "--", rel_path]).await?;
    if !staged.trim().is_empty() {
        return Ok(staged);
    }

    // If still empty and file exists, synthesize preview
    if safe.is_file() {
        let content = read_context_file_sync(cwd, rel_path, 64 * 1024)?;
        return Ok(synthesize_untracked_diff(rel_path, &content));
    }
    Ok(String::new())
}

#[cfg(desktop)]
pub async fn revert_git_file(cwd: &Path, rel_path: &str, untracked: bool) -> Result<bool, String> {
    let safe = resolve_safe_subpath(cwd, rel_path)?;
    if untracked {
        if safe.is_file() {
            std::fs::remove_file(&safe).map_err(|e| format!("删除未跟踪文件失败: {e}"))?;
            return Ok(true);
        }
        return Ok(false);
    }
    // Unstage first if needed, then restore working copy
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
) -> Result<WorktreeCreateResult, String> {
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
) -> Result<bool, String> {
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
) -> Result<WorktreeMergeResult, String> {
    let br = branch_name.trim();
    if br.is_empty() {
        return Err("缺少 Worktree 分支名称".to_string());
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
        if remove_git_worktree(repo_path, worktree_path, true, Some(br))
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
    ) -> Result<WorkbenchThreadStatus, String> {
        if !cwd.is_dir() {
            return Err(format!("工作区目录不存在: {}", cwd.display()));
        }
        let cwd_str = cwd.to_string_lossy().to_string();

        // Serialize concurrent connect calls for the same thread so pre-warm + UI hydration
        // never spawn duplicate CLI processes; the second caller reuses the live session below.
        let connect_lock = self.thread_connect_lock(&thread_id).await;
        let _connect_guard = connect_lock.lock().await;

        // Reuse existing live session for this thread if cwd/provider/sandbox/permission-mode match
        {
            let guard = self.sessions.lock().await;
            if let Some(existing) = guard.get(&thread_id) {
                if existing.alive.load(Ordering::SeqCst) {
                    let same = existing
                        .meta
                        .lock()
                        .map(|m| {
                            m.cwd == cwd_str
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

        let mut spawned_skip_permissions = false;
        let (bin, args): (PathBuf, Vec<String>) = match provider {
            AgentProviderKind::Antigravity => {
                let bin = discover_acp_binary(custom_binary.as_deref()).ok_or_else(|| {
                    "未检测到本机 Google Antigravity CLI（`agy`）。请先安装 `agy` 并完成 `agy login`，或在设置中指定二进制路径。".to_string()
                })?;
                let mut a = vec!["acp".to_string(), "--stdio".to_string()];
                if sandbox {
                    a.push("--sandbox".to_string());
                }
                if auto_approve {
                    a.push("--dangerously-skip-permissions".to_string());
                    spawned_skip_permissions = true;
                }
                (bin, a)
            }
            AgentProviderKind::CustomAcp => {
                let raw = custom_binary
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "请先在提供商设置中填写自定义 ACP CLI 可执行文件路径".to_string())?;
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

        let bin_str = bin.to_string_lossy().to_string();
        let mut cmd = Command::new(&bin);
        cmd.args(&args)
            .current_dir(&cwd)
            .stdin(std::process::Stdio::piped())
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

        // 1) ACP initialize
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
                20,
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
                    m.current_mode_id = Some(value);
                }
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
            Some("allow_always")
        );

        let only_once = serde_json::json!({
            "options": [
                { "optionId": "reject_once", "name": "Reject", "kind": "reject_once" },
                { "optionId": "allow_once", "name": "Allow once", "kind": "allow_once" }
            ]
        });
        assert_eq!(
            pick_auto_approve_option_id(&only_once).as_deref(),
            Some("allow_once")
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
}

//! Agent Client Protocol (ACP) stdio JSON-RPC 2.0 client for Google Antigravity CLI (`agy acp`).
//!
//! Spawns the user's locally installed `agy acp --stdio` (or compatible ACP binary) as a managed
//! child process, runs the official ACP `initialize` + `session/new` handshake against the active
//! DocRun Vault directory, streams `session/update` events (`agent_thought_chunk`,
//! `agent_message_chunk`, `tool_call`, `tool_call_update`, `usage_update`, `config_option_update`,
//! `current_mode_update`, `session_info_update`) to the frontend, and bridges interactive
//! `session/request_permission` approvals back to the agent.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

#[cfg(desktop)]
use serde_json::json;
#[cfg(desktop)]
use std::collections::HashMap;
#[cfg(desktop)]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(desktop)]
use std::sync::{Arc, Mutex};
#[cfg(desktop)]
use std::time::Duration;
#[cfg(desktop)]
use tauri::{AppHandle, Emitter};
#[cfg(desktop)]
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
#[cfg(desktop)]
use tokio::process::Command;
#[cfg(desktop)]
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};

pub const ACP_EVENT_NAME: &str = "acp://event";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcpConfigSelectOption {
    pub value: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcpConfigOption {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub category: String,
    pub current_value: String,
    #[serde(default)]
    pub options: Vec<AcpConfigSelectOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcpModeInfo {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcpModelInfo {
    pub model_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpStatus {
    pub available: bool,
    pub binary_path: Option<String>,
    pub connected: bool,
    pub session_id: Option<String>,
    pub agent_name: Option<String>,
    pub agent_version: Option<String>,
    pub tier_name: Option<String>,
    pub cwd: Option<String>,
    pub sandbox: bool,
    pub config_options: Vec<AcpConfigOption>,
    pub modes: Vec<AcpModeInfo>,
    pub current_mode_id: Option<String>,
    pub models: Vec<AcpModelInfo>,
    pub current_model_id: Option<String>,
}

impl AcpStatus {
    pub fn unavailable() -> Self {
        Self {
            available: false,
            binary_path: None,
            connected: false,
            session_id: None,
            agent_name: None,
            agent_version: None,
            tier_name: None,
            cwd: None,
            sandbox: false,
            config_options: Vec::new(),
            modes: Vec::new(),
            current_mode_id: None,
            models: Vec::new(),
            current_model_id: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcpPermissionOption {
    pub option_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct AcpTurnUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cached_read_tokens: u64,
    pub thought_tokens: u64,
    pub total_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcpUsage {
    pub used: u64,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_usage: Option<AcpTurnUsage>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcpToolDiff {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AcpEvent {
    MessageChunk {
        session_id: String,
        text: String,
    },
    ThoughtChunk {
        session_id: String,
        text: String,
    },
    ToolCall {
        session_id: String,
        tool_call_id: String,
        name: String,
        tool_kind: String,
        status: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raw_input: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output_text: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        diff: Option<AcpToolDiff>,
    },
    PermissionRequest {
        request_id: String,
        session_id: String,
        tool_call_id: Option<String>,
        title: String,
        tool_kind: String,
        tool_name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raw_input: Option<String>,
        options: Vec<AcpPermissionOption>,
    },
    UsageUpdate {
        session_id: String,
        usage: AcpUsage,
    },
    ConfigOptionsUpdated {
        session_id: String,
        config_options: Vec<AcpConfigOption>,
    },
    ModeUpdated {
        session_id: String,
        mode_id: String,
    },
    SessionInfoUpdated {
        session_id: String,
        title: String,
    },
    PromptStarted {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
    },
    PromptFinished {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        turn_id: Option<String>,
        stop_reason: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    PermissionResolved {
        request_id: String,
    },
    StatusChanged {
        connected: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AcpPromptResult {
    pub session_id: String,
    pub stop_reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<AcpTurnUsage>,
}

/// Discover `agy` (or a user-specified ACP binary) on PATH and common install locations
/// so GUI-launched desktop apps work even when shell rc files are not loaded.
pub fn discover_acp_binary(custom_binary: Option<&str>) -> Option<PathBuf> {
    if let Some(raw) = custom_binary.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_file() {
            return Some(p);
        }
        if let Some(found) = find_on_path(raw) {
            return Some(found);
        }
        return None;
    }

    let bin_name = if cfg!(windows) { "agy.exe" } else { "agy" };
    if let Some(found) = find_on_path(bin_name) {
        return Some(found);
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home = PathBuf::from(home);
        candidates.push(home.join(".local/bin").join(bin_name));
        candidates.push(home.join(".antigravity/bin").join(bin_name));
        candidates.push(home.join(".gemini/bin").join(bin_name));
        candidates.push(home.join("bin").join(bin_name));
        if cfg!(windows) {
            candidates.push(home.join("AppData/Local/Programs/antigravity").join(bin_name));
            candidates.push(home.join("AppData/Local/antigravity/bin").join(bin_name));
        }
    }
    if !cfg!(windows) {
        candidates.push(PathBuf::from("/usr/local/bin/agy"));
        candidates.push(PathBuf::from("/usr/bin/agy"));
        candidates.push(PathBuf::from("/opt/homebrew/bin/agy"));
    }

    candidates.into_iter().find(|p| p.is_file())
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let full = dir.join(name);
        if full.is_file() {
            return Some(full);
        }
        #[cfg(windows)]
        {
            if !name.to_ascii_lowercase().ends_with(".exe") {
                let exe = dir.join(format!("{name}.exe"));
                if exe.is_file() {
                    return Some(exe);
                }
            }
        }
    }
    None
}

pub fn parse_config_options(val: &Value) -> Vec<AcpConfigOption> {
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let id = item.get("id")?.as_str()?.to_string();
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(&id)
                .to_string();
            let category = item
                .get("category")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let current_value = item
                .get("currentValue")
                .or_else(|| item.get("current_value"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let options = item
                .get("options")
                .and_then(|v| v.as_array())
                .map(|opts| {
                    opts.iter()
                        .filter_map(|o| {
                            let value = o.get("value")?.as_str()?.to_string();
                            let opt_name = o
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or(&value)
                                .to_string();
                            let description = o
                                .get("description")
                                .and_then(|v| v.as_str())
                                .map(String::from);
                            Some(AcpConfigSelectOption {
                                value,
                                name: opt_name,
                                description,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some(AcpConfigOption {
                id,
                name,
                category,
                current_value,
                options,
            })
        })
        .collect()
}

pub fn parse_modes(val: &Value) -> (Option<String>, Vec<AcpModeInfo>) {
    let current = val
        .get("currentModeId")
        .or_else(|| val.get("current_mode_id"))
        .and_then(|v| v.as_str())
        .map(String::from);
    let list = val
        .get("availableModes")
        .or_else(|| val.get("available_modes"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let id = m.get("id")?.as_str()?.to_string();
                    let name = m
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&id)
                        .to_string();
                    let description = m
                        .get("description")
                        .and_then(|v| v.as_str())
                        .map(String::from);
                    Some(AcpModeInfo {
                        id,
                        name,
                        description,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    (current, list)
}

pub fn parse_models(val: &Value) -> (Option<String>, Vec<AcpModelInfo>) {
    let current = val
        .get("currentModelId")
        .or_else(|| val.get("current_model_id"))
        .and_then(|v| v.as_str())
        .map(String::from);
    let list = val
        .get("availableModels")
        .or_else(|| val.get("available_models"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let model_id = m
                        .get("modelId")
                        .or_else(|| m.get("model_id"))?
                        .as_str()?
                        .to_string();
                    let name = m
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&model_id)
                        .to_string();
                    Some(AcpModelInfo { model_id, name })
                })
                .collect()
        })
        .unwrap_or_default();
    (current, list)
}

pub fn parse_turn_usage(val: &Value) -> Option<AcpTurnUsage> {
    if !val.is_object() {
        return None;
    }
    Some(AcpTurnUsage {
        input_tokens: val.get("inputTokens").and_then(|v| v.as_u64()).unwrap_or(0),
        output_tokens: val.get("outputTokens").and_then(|v| v.as_u64()).unwrap_or(0),
        cached_read_tokens: val
            .get("cachedReadTokens")
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        thought_tokens: val.get("thoughtTokens").and_then(|v| v.as_u64()).unwrap_or(0),
        total_tokens: val.get("totalTokens").and_then(|v| v.as_u64()).unwrap_or(0),
    })
}

fn truncate_str(s: &str, max_chars: usize) -> String {
    let count = s.chars().count();
    if count <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars).collect();
        out.push_str("\n…(已截断)");
        out
    }
}

fn extract_tool_output_and_diff(update: &Value) -> (Option<String>, Option<AcpToolDiff>) {
    let mut texts: Vec<String> = Vec::new();
    let mut diff: Option<AcpToolDiff> = None;

    if let Some(arr) = update.get("content").and_then(|v| v.as_array()) {
        for item in arr {
            let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if kind == "diff" {
                let path = item
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let old_text = item
                    .get("oldText")
                    .or_else(|| item.get("old_text"))
                    .and_then(|v| v.as_str())
                    .map(|s| truncate_str(s, 6000));
                let new_text = item
                    .get("newText")
                    .or_else(|| item.get("new_text"))
                    .and_then(|v| v.as_str())
                    .map(|s| truncate_str(s, 6000));
                if !path.is_empty() || old_text.is_some() || new_text.is_some() {
                    diff = Some(AcpToolDiff {
                        path,
                        old_text,
                        new_text,
                    });
                }
            } else if kind == "content" {
                if let Some(t) = item.pointer("/content/text").and_then(|v| v.as_str()) {
                    if !t.is_empty() {
                        texts.push(t.to_string());
                    }
                }
            } else if kind == "text" {
                if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                    if !t.is_empty() {
                        texts.push(t.to_string());
                    }
                }
            }
        }
    }

    if texts.is_empty() {
        if let Some(raw_out) = update.get("rawOutput") {
            if let Some(s) = raw_out.as_str() {
                if !s.trim().is_empty() {
                    texts.push(s.to_string());
                }
            } else if let Some(s) = raw_out.get("output").and_then(|v| v.as_str()) {
                if !s.trim().is_empty() {
                    texts.push(s.to_string());
                }
            } else if raw_out.is_object() && !raw_out.as_object().map(|m| m.is_empty()).unwrap_or(true) {
                if let Ok(pretty) = serde_json::to_string_pretty(raw_out) {
                    texts.push(pretty);
                }
            }
        }
    }

    let output_text = if texts.is_empty() {
        None
    } else {
        Some(truncate_str(&texts.join("\n"), 4000))
    };

    (output_text, diff)
}

/// Pure parser for ACP `session/update` notifications so every variant can be unit tested cleanly.
pub fn parse_session_update(session_id: &str, update: &Value) -> Option<AcpEvent> {
    let kind = update
        .get("sessionUpdate")
        .or_else(|| update.get("session_update"))
        .and_then(|v| v.as_str())?;

    match kind {
        "agent_message_chunk" => {
            let text = update
                .pointer("/content/text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if text.is_empty() {
                return None;
            }
            Some(AcpEvent::MessageChunk {
                session_id: session_id.to_string(),
                text,
            })
        }
        "agent_thought_chunk" => {
            let text = update
                .pointer("/content/text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if text.is_empty() {
                return None;
            }
            Some(AcpEvent::ThoughtChunk {
                session_id: session_id.to_string(),
                text,
            })
        }
        "tool_call" | "tool_call_update" => {
            let tool_call_id = update
                .get("toolCallId")
                .or_else(|| update.get("tool_call_id"))
                .and_then(|v| v.as_str())
                .unwrap_or("tool")
                .to_string();
            let name = update
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("tool")
                .to_string();
            let tool_kind = update
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("other")
                .to_string();
            let status = update
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or(if kind == "tool_call" { "in_progress" } else { "completed" })
                .to_string();
            let title = update
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or(&name)
                .to_string();
            let path = update
                .pointer("/locations/0/path")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| {
                    update
                        .pointer("/rawInput/Path")
                        .or_else(|| update.pointer("/rawInput/path"))
                        .and_then(|v| v.as_str())
                        .map(String::from)
                });
            let raw_input = update
                .get("rawInput")
                .or_else(|| update.get("args"))
                .and_then(|v| {
                    if v.is_null() {
                        None
                    } else if let Some(s) = v.as_str() {
                        Some(truncate_str(s, 1200))
                    } else {
                        serde_json::to_string_pretty(v)
                            .ok()
                            .map(|s| truncate_str(&s, 1200))
                    }
                });
            let (output_text, diff) = extract_tool_output_and_diff(update);
            Some(AcpEvent::ToolCall {
                session_id: session_id.to_string(),
                tool_call_id,
                name,
                tool_kind,
                status,
                title,
                path,
                raw_input,
                output_text,
                diff,
            })
        }
        "usage_update" => {
            let used = update.get("used").and_then(|v| v.as_u64()).unwrap_or(0);
            let size = update.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            let turn_usage = update
                .pointer("/_meta/antigravity/turnUsage")
                .and_then(parse_turn_usage);
            Some(AcpEvent::UsageUpdate {
                session_id: session_id.to_string(),
                usage: AcpUsage {
                    used,
                    size,
                    turn_usage,
                },
            })
        }
        "config_option_update" => {
            let config_options = update
                .get("configOptions")
                .map(parse_config_options)
                .unwrap_or_default();
            Some(AcpEvent::ConfigOptionsUpdated {
                session_id: session_id.to_string(),
                config_options,
            })
        }
        "current_mode_update" => {
            let mode_id = update
                .get("currentModeId")
                .or_else(|| update.get("modeId"))
                .and_then(|v| v.as_str())?
                .to_string();
            Some(AcpEvent::ModeUpdated {
                session_id: session_id.to_string(),
                mode_id,
            })
        }
        "session_info_update" => {
            let title = update
                .get("title")
                .and_then(|v| v.as_str())?
                .to_string();
            Some(AcpEvent::SessionInfoUpdated {
                session_id: session_id.to_string(),
                title,
            })
        }
        _ => None,
    }
}

/// Pure parser for server->client `session/request_permission` params.
pub fn parse_permission_request(request_id: String, params: &Value) -> AcpEvent {
    let session_id = params
        .get("sessionId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let tc = params.get("toolCall").unwrap_or(&Value::Null);
    let tool_call_id = tc
        .get("toolCallId")
        .and_then(|v| v.as_str())
        .map(String::from);
    let tool_name = tc
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("tool")
        .to_string();
    let tool_kind = tc
        .get("kind")
        .and_then(|v| v.as_str())
        .unwrap_or("other")
        .to_string();
    let title = tc
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or(&tool_name)
        .to_string();
    let raw_input = tc.get("rawInput").or_else(|| tc.get("args")).and_then(|v| {
        if v.is_null() {
            None
        } else if let Some(s) = v.as_str() {
            Some(truncate_str(s, 1600))
        } else {
            serde_json::to_string_pretty(v)
                .ok()
                .map(|s| truncate_str(&s, 1600))
        }
    });

    let options = params
        .get("options")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|o| {
                    let option_id = o
                        .get("optionId")
                        .or_else(|| o.get("id"))?
                        .as_str()?
                        .to_string();
                    let name = o
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&option_id)
                        .to_string();
                    let kind = o.get("kind").and_then(|v| v.as_str()).map(String::from);
                    Some(AcpPermissionOption {
                        option_id,
                        name,
                        kind,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    AcpEvent::PermissionRequest {
        request_id,
        session_id,
        tool_call_id,
        title,
        tool_kind,
        tool_name,
        raw_input,
        options,
    }
}

#[cfg(desktop)]
#[derive(Debug, Clone)]
struct AcpCachedMeta {
    binary_path: String,
    agent_name: Option<String>,
    agent_version: Option<String>,
    tier_name: Option<String>,
    cwd: String,
    sandbox: bool,
    session_id: Option<String>,
    config_options: Vec<AcpConfigOption>,
    modes: Vec<AcpModeInfo>,
    current_mode_id: Option<String>,
    models: Vec<AcpModelInfo>,
    current_model_id: Option<String>,
}

#[cfg(desktop)]
struct AcpConnection {
    stdin_tx: mpsc::UnboundedSender<String>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>,
    pending_permissions: Arc<Mutex<HashMap<String, Value>>>,
    next_id: AtomicU64,
    meta: Arc<Mutex<AcpCachedMeta>>,
    stderr_tail: Arc<Mutex<Vec<String>>>,
    child: Arc<AsyncMutex<Option<tokio::process::Child>>>,
    alive: Arc<std::sync::atomic::AtomicBool>,
}

#[cfg(desktop)]
impl AcpConnection {
    async fn send_request(&self, method: &str, params: Value, timeout_secs: u64) -> Result<Value, String> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err("Antigravity ACP 进程已断开，请重新连接".to_string());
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
            return Err("无法向 agy acp 写入请求（管道已关闭）".to_string());
        }

        let res = if timeout_secs == 0 {
            rx.await
                .map_err(|_| self.format_disconnect_error("agy acp 连接已中断"))?
        } else {
            tokio::time::timeout(Duration::from_secs(timeout_secs), rx)
                .await
                .map_err(|_| format!("ACP 请求 `{method}` 超时（{timeout_secs}s）"))?
                .map_err(|_| self.format_disconnect_error("agy acp 连接已中断"))?
        };
        res
    }

    fn send_notification(&self, method: &str, params: Value) -> Result<(), String> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err("Antigravity ACP 进程未连接".to_string());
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
        let rpc_id = {
            let mut guard = self
                .pending_permissions
                .lock()
                .map_err(|e| e.to_string())?;
            guard.remove(request_id)
        };
        let Some(id_val) = rpc_id else {
            return Ok(false);
        };
        let outcome = match option_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(opt) => json!({ "outcome": "selected", "optionId": opt }),
            None => json!({ "outcome": "cancelled" }),
        };
        let payload = json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "result": { "outcome": outcome },
        });
        let line = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        self.stdin_tx
            .send(line)
            .map_err(|_| "发送权限审批结果失败（管道已关闭）".to_string())?;
        Ok(true)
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

    fn to_status(&self) -> AcpStatus {
        let alive = self.alive.load(Ordering::SeqCst);
        let Ok(m) = self.meta.lock() else {
            return AcpStatus::unavailable();
        };
        AcpStatus {
            available: true,
            binary_path: Some(m.binary_path.clone()),
            connected: alive,
            session_id: m.session_id.clone(),
            agent_name: m.agent_name.clone(),
            agent_version: m.agent_version.clone(),
            tier_name: m.tier_name.clone(),
            cwd: Some(m.cwd.clone()),
            sandbox: m.sandbox,
            config_options: m.config_options.clone(),
            modes: m.modes.clone(),
            current_mode_id: m.current_mode_id.clone(),
            models: m.models.clone(),
            current_model_id: m.current_model_id.clone(),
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

/// Managed desktop ACP session controller stored inside `AppState`.
pub struct AcpManager {
    #[cfg(desktop)]
    conn: AsyncMutex<Option<Arc<AcpConnection>>>,
}

impl Default for AcpManager {
    fn default() -> Self {
        Self {
            #[cfg(desktop)]
            conn: AsyncMutex::new(None),
        }
    }
}

#[cfg(desktop)]
impl AcpManager {
    pub async fn status(&self, custom_binary: Option<&str>) -> AcpStatus {
        let guard = self.conn.lock().await;
        if let Some(conn) = guard.as_ref() {
            if conn.alive.load(Ordering::SeqCst) {
                return conn.to_status();
            }
        }
        drop(guard);

        let bin = discover_acp_binary(custom_binary);
        AcpStatus {
            available: bin.is_some(),
            binary_path: bin.map(|p| p.to_string_lossy().to_string()),
            connected: false,
            session_id: None,
            agent_name: None,
            agent_version: None,
            tier_name: None,
            cwd: None,
            sandbox: false,
            config_options: Vec::new(),
            modes: Vec::new(),
            current_mode_id: None,
            models: Vec::new(),
            current_model_id: None,
        }
    }

    pub async fn connect(
        &self,
        app: AppHandle,
        cwd: PathBuf,
        custom_binary: Option<String>,
        sandbox: bool,
    ) -> Result<AcpStatus, String> {
        let cwd_str = cwd.to_string_lossy().to_string();

        // Reuse live connection if cwd & sandbox match and binary wasn't overridden
        {
            let guard = self.conn.lock().await;
            if let Some(existing) = guard.as_ref() {
                if existing.alive.load(Ordering::SeqCst) {
                    let same = existing
                        .meta
                        .lock()
                        .map(|m| m.cwd == cwd_str && m.sandbox == sandbox)
                        .unwrap_or(false);
                    if same && custom_binary.as_deref().map(str::trim).unwrap_or("").is_empty() {
                        return Ok(existing.to_status());
                    }
                }
            }
        }

        // Tear down any previous connection cleanly before spawning a fresh one
        self.disconnect().await;

        let bin = discover_acp_binary(custom_binary.as_deref()).ok_or_else(|| {
            "未检测到本机 Google Antigravity CLI（`agy`）。请先安装 `agy` 并执行 `agy login` 登录后再连接，或手动指定 `agy` 可执行文件路径。".to_string()
        })?;
        let bin_str = bin.to_string_lossy().to_string();

        let mut cmd = Command::new(&bin);
        cmd.arg("acp").arg("--stdio");
        if sandbox {
            cmd.arg("--sandbox");
        }
        if cwd.is_dir() {
            cmd.current_dir(&cwd);
        }
        cmd.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        // Hide console window on Windows
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 `{bin_str} acp --stdio` 失败: {e}"))?;

        let mut child_stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法获取 agy acp stdin".to_string())?;
        let child_stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法获取 agy acp stdout".to_string())?;
        let child_stderr = child
            .stderr
            .take()
            .ok_or_else(|| "无法获取 agy acp stderr".to_string())?;

        let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel::<String>();
        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let pending_permissions: Arc<Mutex<HashMap<String, Value>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let stderr_tail: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));

        let meta = Arc::new(Mutex::new(AcpCachedMeta {
            binary_path: bin_str.clone(),
            agent_name: None,
            agent_version: None,
            tier_name: None,
            cwd: cwd_str.clone(),
            sandbox,
            session_id: None,
            config_options: Vec::new(),
            modes: Vec::new(),
            current_mode_id: None,
            models: Vec::new(),
            current_model_id: None,
        }));

        // Dedicated stdin writer task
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

        // Dedicated stderr tail collector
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

        // Dedicated stdout JSON-RPC dispatcher task
        let pending_reader = Arc::clone(&pending);
        let perms_reader = Arc::clone(&pending_permissions);
        let meta_reader = Arc::clone(&meta);
        let alive_reader = Arc::clone(&alive);
        let stderr_reader = Arc::clone(&stderr_tail);
        let stdin_tx_reader = stdin_tx.clone();
        let app_reader = app.clone();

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
                        // Server -> Client JSON-RPC Request
                        let rpc_id = msg.get("id").cloned().unwrap_or(Value::Null);
                        if method_name == "session/request_permission" {
                            perm_seq += 1;
                            let req_id = format!("perm_{perm_seq}_{}", uuid::Uuid::new_v4());
                            if let Ok(mut guard) = perms_reader.lock() {
                                guard.insert(req_id.clone(), rpc_id);
                            }
                            let params = msg.get("params").unwrap_or(&Value::Null);
                            let ev = parse_permission_request(req_id, params);
                            let _ = app_reader.emit(ACP_EVENT_NAME, &ev);
                        } else {
                            // Gracefully reject unsupported client callbacks so the server never stalls
                            let err_resp = json!({
                                "jsonrpc": "2.0",
                                "id": rpc_id,
                                "error": {
                                    "code": -32601,
                                    "message": format!("Method not supported by DocRun ACP client: {method_name}")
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
                            // Keep cached config/mode metadata synchronized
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
                            let _ = app_reader.emit(ACP_EVENT_NAME, &ev);
                        }
                    }
                } else if has_id {
                    // Response to a client->server request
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

            // EOF reached: ACP process exited
            alive_reader.store(false, Ordering::SeqCst);
            if let Ok(mut guard) = pending_reader.lock() {
                for (_, tx) in guard.drain() {
                    let _ = tx.send(Err("Antigravity ACP 进程已退出".to_string()));
                }
            }
            if let Ok(mut guard) = perms_reader.lock() {
                guard.clear();
            }
            let reason = stderr_reader.lock().ok().and_then(|buf| {
                if buf.is_empty() {
                    None
                } else {
                    Some(buf.iter().rev().take(3).cloned().collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | "))
                }
            });
            let _ = app_reader.emit(
                ACP_EVENT_NAME,
                &AcpEvent::StatusChanged {
                    connected: false,
                    reason,
                },
            );
        });

        let conn = Arc::new(AcpConnection {
            stdin_tx,
            pending,
            pending_permissions,
            next_id: AtomicU64::new(1),
            meta,
            stderr_tail,
            child: Arc::new(AsyncMutex::new(Some(child))),
            alive,
        });

        // 1) Official ACP `initialize` handshake
        let init_res = conn
            .send_request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        "terminal": false
                    },
                    "clientInfo": {
                        "name": "DocRun",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
                20,
            )
            .await;

        let init_val = match init_res {
            Ok(v) => v,
            Err(e) => {
                conn.shutdown().await;
                return Err(format!("ACP 握手失败（请确认已执行 `agy login` 完成登录）: {e}"));
            }
        };

        if let Ok(mut m) = conn.meta.lock() {
            m.agent_name = init_val
                .pointer("/agentInfo/name")
                .and_then(|v| v.as_str())
                .map(String::from);
            m.agent_version = init_val
                .pointer("/agentInfo/version")
                .and_then(|v| v.as_str())
                .map(String::from);
        }

        // 2) Create initial session scoped to the active Vault directory
        if let Err(e) = Self::create_session_on(&conn, &cwd_str).await {
            conn.shutdown().await;
            return Err(format!("创建 ACP 会话失败: {e}"));
        }

        let status = conn.to_status();
        {
            let mut guard = self.conn.lock().await;
            *guard = Some(conn);
        }
        let _ = app.emit(
            ACP_EVENT_NAME,
            &AcpEvent::StatusChanged {
                connected: true,
                reason: None,
            },
        );
        Ok(status)
    }

    async fn create_session_on(conn: &AcpConnection, cwd_str: &str) -> Result<(), String> {
        let sess_val = conn
            .send_request(
                "session/new",
                json!({
                    "cwd": cwd_str,
                    "mcpServers": []
                }),
                30,
            )
            .await?;

        let session_id = sess_val
            .get("sessionId")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "ACP session/new 未返回 sessionId".to_string())?
            .to_string();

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

        if let Ok(mut m) = conn.meta.lock() {
            m.cwd = cwd_str.to_string();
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
        Ok(())
    }

    async fn active_conn(&self) -> Result<Arc<AcpConnection>, String> {
        let guard = self.conn.lock().await;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "尚未连接 Antigravity ACP，请先点击「连接」".to_string())?;
        if !conn.alive.load(Ordering::SeqCst) {
            return Err("Antigravity ACP 进程已断开，请重新连接".to_string());
        }
        Ok(Arc::clone(conn))
    }

    pub async fn new_session(&self, cwd: PathBuf) -> Result<AcpStatus, String> {
        let conn = self.active_conn().await?;
        let cwd_str = cwd.to_string_lossy().to_string();
        Self::create_session_on(&conn, &cwd_str).await?;
        Ok(conn.to_status())
    }

    pub async fn disconnect(&self) -> bool {
        let existing = {
            let mut guard = self.conn.lock().await;
            guard.take()
        };
        if let Some(conn) = existing {
            conn.shutdown().await;
            true
        } else {
            false
        }
    }

    /// Best-effort synchronous teardown invoked when the main desktop window is destroyed.
    pub fn force_kill_on_exit(&self) {
        if let Ok(mut guard) = self.conn.try_lock() {
            if let Some(conn) = guard.take() {
                conn.alive.store(false, Ordering::SeqCst);
                if let Ok(mut child_guard) = conn.child.try_lock() {
                    if let Some(mut child) = child_guard.take() {
                        let _ = child.start_kill();
                    }
                }
            }
        }
    }

    pub async fn send_prompt(
        &self,
        prompt: String,
        session_id: Option<String>,
    ) -> Result<AcpPromptResult, String> {
        let conn = self.active_conn().await?;
        let sid = match session_id.filter(|s| !s.trim().is_empty()) {
            Some(s) => s,
            None => conn
                .meta
                .lock()
                .ok()
                .and_then(|m| m.session_id.clone())
                .ok_or_else(|| "当前没有活动会话，请重新连接".to_string())?,
        };

        // timeout_secs = 0: agent turns with tools/thinking can run as long as needed until cancelled
        let val = conn
            .send_request(
                "session/prompt",
                json!({
                    "sessionId": sid,
                    "prompt": [{ "type": "text", "text": prompt }]
                }),
                0,
            )
            .await?;

        let stop_reason = val
            .get("stopReason")
            .and_then(|v| v.as_str())
            .unwrap_or("end_turn")
            .to_string();
        let usage = val.get("usage").and_then(parse_turn_usage);

        Ok(AcpPromptResult {
            session_id: sid,
            stop_reason,
            usage,
        })
    }

    pub async fn cancel(&self, session_id: Option<String>) -> Result<bool, String> {
        let conn = self.active_conn().await?;
        let sid = match session_id.filter(|s| !s.trim().is_empty()) {
            Some(s) => s,
            None => conn
                .meta
                .lock()
                .ok()
                .and_then(|m| m.session_id.clone())
                .ok_or_else(|| "当前没有活动会话".to_string())?,
        };
        conn.send_notification("session/cancel", json!({ "sessionId": sid }))?;
        Ok(true)
    }

    pub async fn set_config_option(
        &self,
        config_id: String,
        value: String,
        session_id: Option<String>,
    ) -> Result<Vec<AcpConfigOption>, String> {
        let conn = self.active_conn().await?;
        let sid = match session_id.filter(|s| !s.trim().is_empty()) {
            Some(s) => s,
            None => conn
                .meta
                .lock()
                .ok()
                .and_then(|m| m.session_id.clone())
                .ok_or_else(|| "当前没有活动会话".to_string())?,
        };
        let res = conn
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
            if let Ok(mut m) = conn.meta.lock() {
                m.config_options = updated.clone();
                if config_id == "mode" {
                    m.current_mode_id = Some(value);
                }
            }
        }
        Ok(updated)
    }

    pub async fn set_mode(
        &self,
        mode_id: String,
        session_id: Option<String>,
    ) -> Result<bool, String> {
        let conn = self.active_conn().await?;
        let sid = match session_id.filter(|s| !s.trim().is_empty()) {
            Some(s) => s,
            None => conn
                .meta
                .lock()
                .ok()
                .and_then(|m| m.session_id.clone())
                .ok_or_else(|| "当前没有活动会话".to_string())?,
        };
        conn.send_request(
            "session/set_mode",
            json!({
                "sessionId": sid,
                "modeId": mode_id
            }),
            15,
        )
        .await?;
        if let Ok(mut m) = conn.meta.lock() {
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
        request_id: String,
        option_id: Option<String>,
    ) -> Result<bool, String> {
        let conn = self.active_conn().await?;
        conn.respond_permission(&request_id, option_id.as_deref())
    }
}

/// Register DocRun's local Streamable HTTP MCP Server into Antigravity CLI via `agy mcp add`.
#[cfg(desktop)]
pub async fn register_docrun_mcp_in_agy(
    url: &str,
    token: &str,
    custom_binary: Option<&str>,
) -> Result<String, String> {
    let url = url.trim();
    let token = token.trim();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("MCP URL 必须以 http:// 或 https:// 开头".to_string());
    }
    if token.is_empty() {
        return Err("请先启动桌面伴侣服务以生成访问令牌".to_string());
    }

    let bin = discover_acp_binary(custom_binary).ok_or_else(|| {
        "未检测到本机 `agy` CLI，请先安装 Google Antigravity CLI 后重试".to_string()
    })?;

    let mut cmd = Command::new(&bin);
    cmd.arg("mcp")
        .arg("add")
        .arg("--type")
        .arg("http")
        .arg("--header")
        .arg(format!("Authorization: Bearer {token}"))
        .arg("docrun")
        .arg(url);

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = tokio::time::timeout(Duration::from_secs(15), cmd.output())
        .await
        .map_err(|_| "执行 `agy mcp add` 超时".to_string())?
        .map_err(|e| format!("执行 `agy mcp add` 失败: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !output.status.success() {
        return Err(format!(
            "`agy mcp add` 返回错误（{}）：{}",
            output.status,
            if !stderr.is_empty() { stderr } else { stdout }
        ));
    }
    Ok(if !stdout.is_empty() {
        stdout
    } else {
        format!("已将 DocRun MCP ({url}) 注册到 Antigravity CLI")
    })
}

/// Normalize a working directory path for ACP sessions.
pub fn resolve_acp_cwd(override_cwd: Option<&str>, vault_root: Option<&Path>) -> PathBuf {
    if let Some(raw) = override_cwd.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_dir() {
            return p;
        }
    }
    if let Some(v) = vault_root {
        if v.is_dir() {
            return v.to_path_buf();
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_parse_message_and_thought_chunks() {
        let msg = json!({
            "sessionUpdate": "agent_message_chunk",
            "content": { "type": "text", "text": "Hello DocRun" }
        });
        match parse_session_update("s1", &msg) {
            Some(AcpEvent::MessageChunk { session_id, text }) => {
                assert_eq!(session_id, "s1");
                assert_eq!(text, "Hello DocRun");
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let thought = json!({
            "sessionUpdate": "agent_thought_chunk",
            "content": { "type": "text", "text": "Analyzing markdown..." }
        });
        match parse_session_update("s1", &thought) {
            Some(AcpEvent::ThoughtChunk { session_id, text }) => {
                assert_eq!(session_id, "s1");
                assert_eq!(text, "Analyzing markdown...");
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }

    #[test]
    fn test_parse_tool_call_with_diff_and_output() {
        let edit_update = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call_123",
            "name": "edit_file",
            "status": "completed",
            "kind": "edit",
            "title": "Edit notes/demo.md",
            "locations": [{ "path": "/vault/notes/demo.md" }],
            "rawInput": { "Path": "/vault/notes/demo.md" },
            "content": [{
                "type": "diff",
                "path": "/vault/notes/demo.md",
                "oldText": "# Old",
                "newText": "# New"
            }]
        });
        match parse_session_update("s2", &edit_update) {
            Some(AcpEvent::ToolCall {
                tool_call_id,
                name,
                status,
                path,
                diff,
                ..
            }) => {
                assert_eq!(tool_call_id, "call_123");
                assert_eq!(name, "edit_file");
                assert_eq!(status, "completed");
                assert_eq!(path.as_deref(), Some("/vault/notes/demo.md"));
                let d = diff.expect("expected diff");
                assert_eq!(d.old_text.as_deref(), Some("# Old"));
                assert_eq!(d.new_text.as_deref(), Some("# New"));
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }

    #[test]
    fn test_parse_usage_config_and_permission_request() {
        let usage = json!({
            "sessionUpdate": "usage_update",
            "used": 12019,
            "size": 1048576,
            "_meta": {
                "antigravity": {
                    "turnUsage": {
                        "inputTokens": 11995,
                        "outputTokens": 24,
                        "cachedReadTokens": 0,
                        "thoughtTokens": 21,
                        "totalTokens": 12019
                    }
                }
            }
        });
        match parse_session_update("s3", &usage) {
            Some(AcpEvent::UsageUpdate { usage, .. }) => {
                assert_eq!(usage.used, 12019);
                assert_eq!(usage.size, 1048576);
                assert_eq!(usage.turn_usage.unwrap().thought_tokens, 21);
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let perm_params = json!({
            "sessionId": "s3",
            "toolCall": {
                "toolCallId": "call_9",
                "name": "run_command",
                "kind": "execute",
                "title": "Run cargo test",
                "rawInput": { "CommandLine": "cargo test" }
            },
            "options": [
                { "optionId": "allow_once", "name": "Allow once", "kind": "allow_once" },
                { "optionId": "reject_once", "name": "Reject", "kind": "reject_once" }
            ]
        });
        match parse_permission_request("perm_1".to_string(), &perm_params) {
            AcpEvent::PermissionRequest {
                request_id,
                tool_name,
                options,
                ..
            } => {
                assert_eq!(request_id, "perm_1");
                assert_eq!(tool_name, "run_command");
                assert_eq!(options.len(), 2);
                assert_eq!(options[0].option_id, "allow_once");
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let cfg_opts = parse_config_options(&json!([
            {
                "id": "model",
                "name": "Model",
                "category": "model",
                "currentValue": "gemini-4-neon",
                "options": [
                    { "value": "gemini-4-neon", "name": "Gemini Neon" },
                    { "value": "gemini-helium", "name": "Gemini Helium" }
                ]
            }
        ]));
        assert_eq!(cfg_opts.len(), 1);
        assert_eq!(cfg_opts[0].current_value, "gemini-4-neon");
        assert_eq!(cfg_opts[0].options.len(), 2);
    }
}

//! Built-in Local Model Context Protocol (MCP) Server (JSON-RPC 2.0 over Streamable HTTP).
//!
//! Mounted at `POST /mcp` on the DocRun Companion server (authenticated via `Authorization: Bearer <token>`
//! or `X-DocRun-Token: <token>`), allowing external AI coding agents (Claude Code, Cursor, Antigravity, etc.)
//! to search/read/write the active Markdown Vault, query reading highlights, and safely run code inside
//! DocRun's local isolated sandbox (`bwrap` / Landlock / Seatbelt / Job Objects).

use std::path::{Path, PathBuf};

use docrun_reader::list_all_highlights;
use docrun_runner::{execute_snippet_with_stdin, RunOptions, RunnerRegistry};
use docrun_sandbox::{default_backend, RunEvent};
use docrun_vault::{
    get_note_backlinks, index_single_note, list_vault_tags, open_vault, read_note,
    record_note_revision, search_vault, write_note, NoteEntry,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

const MCP_PROTOCOL_VERSION: &str = "2025-03-26";

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    #[serde(default)]
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Debug, Serialize)]
struct JsonRpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
struct JsonRpcError {
    code: i64,
    message: String,
}

fn ok_response(id: Value, result: Value) -> String {
    serde_json::to_string(&JsonRpcResponse {
        jsonrpc: "2.0",
        id,
        result: Some(result),
        error: None,
    })
    .unwrap_or_else(|_| "{}".into())
}

fn err_response(id: Value, code: i64, message: impl Into<String>) -> String {
    serde_json::to_string(&JsonRpcResponse {
        jsonrpc: "2.0",
        id,
        result: None,
        error: Some(JsonRpcError {
            code,
            message: message.into(),
        }),
    })
    .unwrap_or_else(|_| "{}".into())
}

fn tool_ok(text: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": text.into() }],
        "isError": false
    })
}

fn tool_err(msg: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": msg.into() }],
        "isError": true
    })
}

fn flatten_note_paths(entries: &[NoteEntry], out: &mut Vec<(String, String)>) {
    for entry in entries {
        if entry.is_dir {
            flatten_note_paths(&entry.children, out);
        } else {
            out.push((entry.rel_path.clone(), entry.title.clone()));
        }
    }
}

fn tool_definitions() -> Value {
    json!({
        "tools": [
            {
                "name": "vault_list_notes",
                "description": "List Markdown notes in the active DocRun Vault, optionally filtered by folder prefix.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "prefix": { "type": "string", "description": "Optional relative folder prefix (e.g. 'daily/' or 'Reading Notes/')." },
                        "limit": { "type": "integer", "description": "Maximum number of notes to return (default 100, max 500)." }
                    }
                }
            },
            {
                "name": "vault_search",
                "description": "Full-text search across all Markdown notes in the active DocRun Vault (SQLite FTS5 + CJK substring matching).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Search query text." },
                        "limit": { "type": "integer", "description": "Maximum number of results (default 20, max 100)." }
                    },
                    "required": ["query"]
                }
            },
            {
                "name": "vault_read_note",
                "description": "Read the full Markdown content of a note in the active DocRun Vault.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "rel_path": { "type": "string", "description": "Vault-relative path of the note (e.g. 'Welcome.md')." }
                    },
                    "required": ["rel_path"]
                }
            },
            {
                "name": "vault_write_note",
                "description": "Create, overwrite, or append to a Markdown note in the active DocRun Vault and update the search index.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "rel_path": { "type": "string", "description": "Vault-relative path of the note (must end with .md)." },
                        "content": { "type": "string", "description": "Markdown content to write or append." },
                        "append": { "type": "boolean", "description": "When true, appends content to existing note instead of overwriting." }
                    },
                    "required": ["rel_path", "content"]
                }
            },
            {
                "name": "vault_list_tags",
                "description": "List all #tags and their note counts in the active DocRun Vault.",
                "inputSchema": {
                    "type": "object",
                    "properties": {}
                }
            },
            {
                "name": "vault_get_backlinks",
                "description": "Find all notes that link to a given note via [[wikilinks]].",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "rel_path": { "type": "string", "description": "Target note's vault-relative path." }
                    },
                    "required": ["rel_path"]
                }
            },
            {
                "name": "reader_list_highlights",
                "description": "Query saved highlights and reading annotations across all e-books (EPUB/AZW3/PDF) and saved web articles.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Optional keyword filter across quote, note, or title." },
                        "limit": { "type": "integer", "description": "Maximum items to return (default 50, max 200)." }
                    }
                }
            },
            {
                "name": "sandbox_run_code",
                "description": "Execute a code snippet safely inside DocRun's offline isolated local sandbox (bwrap / Landlock / Seatbelt / Job Objects).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "language": { "type": "string", "description": "Runner language id or alias (e.g. python, rust, c, cpp, go, js, ts, sql, bash, java, ruby, zig)." },
                        "code": { "type": "string", "description": "Source code to execute." },
                        "stdin": { "type": "string", "description": "Optional standard input." },
                        "timeout_secs": { "type": "integer", "description": "Timeout in seconds (1-30, default 10)." }
                    },
                    "required": ["language", "code"]
                }
            }
        ]
    })
}

fn load_mcp_registry(runners_dir: &Path, vault_root: Option<&Path>) -> Result<RunnerRegistry, String> {
    let mut reg = RunnerRegistry::load_from_dir(runners_dir).map_err(|e| e.to_string())?;
    if let Some(root) = vault_root {
        let custom_dir = root.join(".docrun").join("runners");
        let _ = reg.load_overlay_dir(&custom_dir);
    }
    Ok(reg)
}

async fn execute_tool_call(
    name: &str,
    args: &Value,
    vault_root: Option<PathBuf>,
    runners_dir: PathBuf,
) -> Value {
    match name {
        "vault_list_notes" => {
            let Some(root) = vault_root else {
                return tool_err("No DocRun Vault is currently open.");
            };
            let prefix = args
                .get("prefix")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .trim_start_matches('/')
                .to_string();
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(100)
                .clamp(1, 500) as usize;
            match tokio::task::spawn_blocking(move || {
                let snap = open_vault(&root).map_err(|e| e.to_string())?;
                let mut flat = Vec::new();
                flatten_note_paths(&snap.entries, &mut flat);
                let items: Vec<Value> = flat
                    .into_iter()
                    .filter(|(rel, _)| prefix.is_empty() || rel.starts_with(&prefix))
                    .take(limit)
                    .map(|(rel_path, title)| json!({ "rel_path": rel_path, "title": title }))
                    .collect();
                Ok::<Value, String>(json!({ "vault": snap.name, "count": items.len(), "notes": items }))
            })
            .await
            {
                Ok(Ok(val)) => tool_ok(serde_json::to_string_pretty(&val).unwrap_or_default()),
                Ok(Err(e)) => tool_err(e),
                Err(e) => tool_err(e.to_string()),
            }
        }

        "vault_search" => {
            let Some(root) = vault_root else {
                return tool_err("No DocRun Vault is currently open.");
            };
            let Some(query) = args.get("query").and_then(|v| v.as_str()).map(str::trim) else {
                return tool_err("Missing required parameter: query");
            };
            if query.is_empty() {
                return tool_err("Parameter `query` must not be empty.");
            }
            let q = query.to_string();
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(20)
                .clamp(1, 100) as usize;
            match tokio::task::spawn_blocking(move || {
                search_vault(&root, &q, limit).map_err(|e| e.to_string())
            })
            .await
            {
                Ok(Ok(hits)) => tool_ok(serde_json::to_string_pretty(&hits).unwrap_or_default()),
                Ok(Err(e)) => tool_err(e),
                Err(e) => tool_err(e.to_string()),
            }
        }

        "vault_read_note" => {
            let Some(root) = vault_root else {
                return tool_err("No DocRun Vault is currently open.");
            };
            let Some(rel_path) = args.get("rel_path").and_then(|v| v.as_str()) else {
                return tool_err("Missing required parameter: rel_path");
            };
            let rel = rel_path.to_string();
            match tokio::task::spawn_blocking(move || {
                read_note(&root, &rel).map_err(|e| e.to_string())
            })
            .await
            {
                Ok(Ok(content)) => tool_ok(content),
                Ok(Err(e)) => tool_err(e),
                Err(e) => tool_err(e.to_string()),
            }
        }

        "vault_write_note" => {
            let Some(root) = vault_root else {
                return tool_err("No DocRun Vault is currently open.");
            };
            let Some(raw_rel) = args.get("rel_path").and_then(|v| v.as_str()) else {
                return tool_err("Missing required parameter: rel_path");
            };
            let Some(content) = args.get("content").and_then(|v| v.as_str()) else {
                return tool_err("Missing required parameter: content");
            };
            let rel = if raw_rel.to_ascii_lowercase().ends_with(".md") {
                raw_rel.to_string()
            } else {
                format!("{raw_rel}.md")
            };
            let append = args.get("append").and_then(|v| v.as_bool()).unwrap_or(false);
            let content_owned = content.to_string();
            match tokio::task::spawn_blocking(move || {
                let final_body = if append {
                    let existing = read_note(&root, &rel).unwrap_or_default();
                    if existing.is_empty() {
                        content_owned
                    } else if existing.ends_with('\n') {
                        format!("{existing}\n{content_owned}")
                    } else {
                        format!("{existing}\n\n{content_owned}")
                    }
                } else {
                    content_owned
                };
                write_note(&root, &rel, &final_body).map_err(|e| e.to_string())?;
                let _ = index_single_note(&root, &rel, &final_body);
                let _ = record_note_revision(&root, &rel, &final_body, 0);
                Ok::<Value, String>(json!({
                    "ok": true,
                    "rel_path": rel,
                    "bytes": final_body.len(),
                    "appended": append
                }))
            })
            .await
            {
                Ok(Ok(val)) => tool_ok(serde_json::to_string_pretty(&val).unwrap_or_default()),
                Ok(Err(e)) => tool_err(e),
                Err(e) => tool_err(e.to_string()),
            }
        }

        "vault_list_tags" => {
            let Some(root) = vault_root else {
                return tool_err("No DocRun Vault is currently open.");
            };
            match tokio::task::spawn_blocking(move || {
                list_vault_tags(&root).map_err(|e| e.to_string())
            })
            .await
            {
                Ok(Ok(tags)) => tool_ok(serde_json::to_string_pretty(&tags).unwrap_or_default()),
                Ok(Err(e)) => tool_err(e),
                Err(e) => tool_err(e.to_string()),
            }
        }

        "vault_get_backlinks" => {
            let Some(root) = vault_root else {
                return tool_err("No DocRun Vault is currently open.");
            };
            let Some(rel_path) = args.get("rel_path").and_then(|v| v.as_str()) else {
                return tool_err("Missing required parameter: rel_path");
            };
            let rel = rel_path.to_string();
            match tokio::task::spawn_blocking(move || {
                get_note_backlinks(&root, &rel).map_err(|e| e.to_string())
            })
            .await
            {
                Ok(Ok(links)) => tool_ok(serde_json::to_string_pretty(&links).unwrap_or_default()),
                Ok(Err(e)) => tool_err(e),
                Err(e) => tool_err(e.to_string()),
            }
        }

        "reader_list_highlights" => {
            let Some(root) = vault_root else {
                return tool_err("No DocRun Vault is currently open.");
            };
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase();
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(50)
                .clamp(1, 200) as usize;
            match tokio::task::spawn_blocking(move || {
                let all = list_all_highlights(&root).map_err(|e| e.to_string())?;
                let filtered: Vec<_> = all
                    .into_iter()
                    .filter(|h| {
                        if query.is_empty() {
                            return true;
                        }
                        h.quote.to_lowercase().contains(&query)
                            || h.source_title.to_lowercase().contains(&query)
                            || h.note
                                .as_deref()
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(&query)
                    })
                    .take(limit)
                    .collect();
                Ok::<Value, String>(json!({ "count": filtered.len(), "highlights": filtered }))
            })
            .await
            {
                Ok(Ok(val)) => tool_ok(serde_json::to_string_pretty(&val).unwrap_or_default()),
                Ok(Err(e)) => tool_err(e),
                Err(e) => tool_err(e.to_string()),
            }
        }

        "sandbox_run_code" => {
            let Some(language) = args.get("language").and_then(|v| v.as_str()) else {
                return tool_err("Missing required parameter: language");
            };
            let Some(code) = args.get("code").and_then(|v| v.as_str()) else {
                return tool_err("Missing required parameter: code");
            };
            let stdin = args.get("stdin").and_then(|v| v.as_str()).map(String::from);
            let timeout_secs = args
                .get("timeout_secs")
                .and_then(|v| v.as_u64())
                .unwrap_or(10)
                .clamp(1, 30);

            let registry = match load_mcp_registry(&runners_dir, vault_root.as_deref()) {
                Ok(r) => r,
                Err(e) => return tool_err(format!("Failed to load runners: {e}")),
            };
            let spec = match registry.resolve(language) {
                Ok(s) => s.clone(),
                Err(e) => return tool_err(format!("Unsupported language '{language}': {e}")),
            };
            let backend = match default_backend() {
                Ok(b) => b,
                Err(e) => return tool_err(format!("Sandbox unavailable: {e}")),
            };

            let options = RunOptions {
                stdin,
                // Security invariant: MCP remote tool calls always execute offline inside sandbox
                allow_network: Some(false),
                timeout_secs: Some(timeout_secs),
                interactive_stdin: false,
                ..RunOptions::default()
            };

            let (tx, mut rx) = mpsc::channel::<RunEvent>(64);
            let cancel = CancellationToken::new();
            let code_owned = code.to_string();
            let exec_handle = tokio::spawn(async move {
                execute_snippet_with_stdin(&spec, &code_owned, options, backend, None, tx, cancel)
                    .await
            });

            let mut stdout = String::new();
            let mut stderr = String::new();
            let mut exit_code: Option<i32> = None;
            let mut elapsed_ms: u64 = 0;
            let mut timed_out = false;
            let mut truncated = false;

            while let Some(ev) = rx.recv().await {
                match ev {
                    RunEvent::Stdout { chunk } => stdout.push_str(&chunk),
                    RunEvent::Stderr { chunk } => stderr.push_str(&chunk),
                    RunEvent::Truncated => truncated = true,
                    RunEvent::Finished {
                        exit_code: ec,
                        elapsed_ms: ms,
                        timed_out: to,
                        ..
                    } => {
                        exit_code = ec;
                        elapsed_ms = ms;
                        timed_out = to;
                    }
                    RunEvent::Stage { .. } => {}
                }
            }

            if let Ok(Err(e)) = exec_handle.await {
                return tool_err(format!("Sandbox execution error: {e}"));
            }

            let result = json!({
                "language": language,
                "exit_code": exit_code,
                "timed_out": timed_out,
                "truncated": truncated,
                "elapsed_ms": elapsed_ms,
                "stdout": stdout,
                "stderr": stderr,
            });
            tool_ok(serde_json::to_string_pretty(&result).unwrap_or_default())
        }

        other => tool_err(format!("Unknown MCP tool: {other}")),
    }
}

/// Process a single JSON-RPC 2.0 MCP HTTP payload.
/// Returns `None` for JSON-RPC notifications (HTTP 202 Accepted) and `Some(json)` for requests.
pub async fn handle_mcp_request(
    body: &[u8],
    vault_root: Option<PathBuf>,
    runners_dir: PathBuf,
) -> Option<String> {
    let req: JsonRpcRequest = match serde_json::from_slice(body) {
        Ok(r) => r,
        Err(e) => {
            return Some(err_response(
                Value::Null,
                -32700,
                format!("Parse error: {e}"),
            ));
        }
    };

    // Notifications have no `id` and expect no JSON-RPC response body
    let Some(id) = req.id else {
        return None;
    };

    match req.method.as_str() {
        "initialize" => Some(ok_response(
            id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "docrun-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
        )),
        "ping" => Some(ok_response(id, json!({}))),
        "tools/list" => Some(ok_response(id, tool_definitions())),
        "tools/call" => {
            let Some(name) = req.params.get("name").and_then(|v| v.as_str()) else {
                return Some(err_response(id, -32602, "Missing tool `name` in params"));
            };
            let args = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let res = execute_tool_call(name, &args, vault_root, runners_dir).await;
            Some(ok_response(id, res))
        }
        other => Some(err_response(id, -32601, format!("Method not found: {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runners_path() -> PathBuf {
        let p = PathBuf::from("../runners");
        if p.is_dir() {
            p
        } else {
            PathBuf::from("runners")
        }
    }

    #[tokio::test]
    async fn test_mcp_initialize_tools_list_and_vault_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "docrun-mcp-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        docrun_vault::write_note(&dir, "Hello.md", "# Hello MCP\nSee [[Target]] #mcp-tag").unwrap();
        docrun_vault::write_note(&dir, "Target.md", "# Target Note").unwrap();
        docrun_vault::rebuild_vault_index(&dir).unwrap();

        // 1. initialize
        let init_req = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "test", "version": "1.0" } }
        }))
        .unwrap();
        let init_resp: Value = serde_json::from_str(
            &handle_mcp_request(&init_req, Some(dir.clone()), runners_path())
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(init_resp["result"]["serverInfo"]["name"], "docrun-mcp");

        // 2. notification returns None (202 Accepted)
        let notif = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }))
        .unwrap();
        assert!(
            handle_mcp_request(&notif, Some(dir.clone()), runners_path())
                .await
                .is_none()
        );

        // 3. tools/list lists all 8 tools
        let list_req = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        }))
        .unwrap();
        let list_resp: Value = serde_json::from_str(
            &handle_mcp_request(&list_req, Some(dir.clone()), runners_path())
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(list_resp["result"]["tools"].as_array().unwrap().len(), 8);

        // 4. vault_write_note (append) + vault_read_note + vault_search + backlinks
        let write_req = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "vault_write_note",
                "arguments": { "rel_path": "Hello.md", "content": "Appended MCP line", "append": true }
            }
        }))
        .unwrap();
        let write_resp: Value = serde_json::from_str(
            &handle_mcp_request(&write_req, Some(dir.clone()), runners_path())
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(write_resp["result"]["isError"], false);

        let read_req = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": { "name": "vault_read_note", "arguments": { "rel_path": "Hello.md" } }
        }))
        .unwrap();
        let read_resp: Value = serde_json::from_str(
            &handle_mcp_request(&read_req, Some(dir.clone()), runners_path())
                .await
                .unwrap(),
        )
        .unwrap();
        let read_text = read_resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(read_text.contains("Appended MCP line"));

        let backlinks_req = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": { "name": "vault_get_backlinks", "arguments": { "rel_path": "Target.md" } }
        }))
        .unwrap();
        let backlinks_resp: Value = serde_json::from_str(
            &handle_mcp_request(&backlinks_req, Some(dir.clone()), runners_path())
                .await
                .unwrap(),
        )
        .unwrap();
        assert!(backlinks_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Hello.md"));

        // 5. sandbox_run_code (Python)
        let run_req = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "sandbox_run_code",
                "arguments": { "language": "python", "code": "print(21 * 2)" }
            }
        }))
        .unwrap();
        let run_resp: Value = serde_json::from_str(
            &handle_mcp_request(&run_req, Some(dir.clone()), runners_path())
                .await
                .unwrap(),
        )
        .unwrap();
        let run_payload: Value =
            serde_json::from_str(run_resp["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(run_payload["exit_code"], 0);
        assert_eq!(run_payload["stdout"].as_str().unwrap().trim(), "42");

        let _ = std::fs::remove_dir_all(&dir);
    }
}

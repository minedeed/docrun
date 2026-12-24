//! BYOK Local & Cloud AI Assistant backend (Ollama / OpenAI-compatible SSE streaming).
//!
//! Runs requests through Rust `reqwest` so local Ollama (`http://127.0.0.1:11434/v1`)
//! and third-party OpenAI-compatible providers work on Desktop & Android without WebView CORS limits.

use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatMessage {
    pub role: String, // "system" | "user" | "assistant"
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiChatRequest {
    pub base_url: String,
    pub api_key: Option<String>,
    pub model: String,
    pub messages: Vec<AiChatMessage>,
    #[serde(default)]
    pub temperature: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AiStreamEvent {
    Delta { text: String },
    Done { full_text: String },
    Error { message: String },
}

fn normalize_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("请先配置 AI 接口地址（如 http://127.0.0.1:11434/v1）".to_string());
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("AI 接口地址必须以 http:// 或 https:// 开头".to_string());
    }
    Ok(trimmed.to_string())
}

/// Fetch available models from an OpenAI-compatible `/models` endpoint (or Ollama `/api/tags` fallback).
pub async fn list_ai_models(base_url: &str, api_key: Option<&str>) -> Result<Vec<String>, String> {
    let base = normalize_base_url(base_url)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;

    let mut req = client.get(format!("{base}/models"));
    if let Some(key) = api_key.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.bearer_auth(key);
    }

    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                    let mut models: Vec<String> = arr
                        .iter()
                        .filter_map(|m| m.get("id").and_then(|s| s.as_str()).map(String::from))
                        .collect();
                    models.sort();
                    models.dedup();
                    if !models.is_empty() {
                        return Ok(models);
                    }
                }
            }
        }
    }

    // Ollama native fallback: strip `/v1` and query `/api/tags`
    let ollama_root = base.strip_suffix("/v1").unwrap_or(&base);
    if let Ok(resp) = client.get(format!("{ollama_root}/api/tags")).send().await {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<serde_json::Value>().await {
                if let Some(arr) = v.get("models").and_then(|d| d.as_array()) {
                    let mut models: Vec<String> = arr
                        .iter()
                        .filter_map(|m| m.get("name").and_then(|s| s.as_str()).map(String::from))
                        .collect();
                    models.sort();
                    models.dedup();
                    if !models.is_empty() {
                        return Ok(models);
                    }
                }
            }
        }
    }

    Err("未能拉取模型列表，请检查接口地址、API Key 或本地 Ollama 是否已启动".to_string())
}

fn parse_sse_line_delta(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if !trimmed.starts_with("data:") {
        return None;
    }
    let payload = trimmed.trim_start_matches("data:").trim();
    if payload.is_empty() || payload == "[DONE]" {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(payload).ok()?;
    let delta = v.pointer("/choices/0/delta/content").and_then(|s| s.as_str());
    if let Some(d) = delta {
        if !d.is_empty() {
            return Some(d.to_string());
        }
    }
    // Some reasoning models emit reasoning_content or message.content
    let msg = v
        .pointer("/choices/0/message/content")
        .and_then(|s| s.as_str());
    msg.filter(|s| !s.is_empty()).map(String::from)
}

/// Stream chat completion deltas via callback; supports cooperative cancellation.
pub async fn stream_chat_completion<F>(
    req: AiChatRequest,
    cancel: CancellationToken,
    mut on_event: F,
) -> Result<String, String>
where
    F: FnMut(AiStreamEvent),
{
    let base = normalize_base_url(&req.base_url)?;
    let model = req.model.trim();
    if model.is_empty() {
        return Err("请先指定模型名称（如 qwen2.5:7b / deepseek-chat / gpt-4o-mini）".to_string());
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| e.to_string())?;

    let body = serde_json::json!({
        "model": model,
        "messages": req.messages,
        "temperature": req.temperature.unwrap_or(0.4),
        "stream": true,
    });

    let mut http_req = client
        .post(format!("{base}/chat/completions"))
        .header("Accept", "text/event-stream")
        .json(&body);

    if let Some(key) = req.api_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        http_req = http_req.bearer_auth(key);
    }

    let mut resp = tokio::select! {
        _ = cancel.cancelled() => return Err("已停止生成".to_string()),
        res = http_req.send() => res.map_err(|e| format!("连接 AI 接口失败: {e}"))?,
    };

    if !resp.status().is_success() {
        let status = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        let preview: String = err_body.chars().take(280).collect();
        return Err(format!("AI 接口返回 HTTP {status}: {preview}"));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    // Non-streaming JSON fallback if provider ignores `stream: true`
    if content_type.contains("application/json") {
        let text = resp.text().await.map_err(|e| e.to_string())?;
        let v: serde_json::Value =
            serde_json::from_str(&text).map_err(|e| format!("解析响应 JSON 失败: {e}"))?;
        let full = v
            .pointer("/choices/0/message/content")
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        if !full.is_empty() {
            on_event(AiStreamEvent::Delta { text: full.clone() });
        }
        on_event(AiStreamEvent::Done {
            full_text: full.clone(),
        });
        return Ok(full);
    }

    let mut full_text = String::new();
    let mut line_buf = String::new();

    loop {
        let next_chunk = tokio::select! {
            _ = cancel.cancelled() => {
                on_event(AiStreamEvent::Done { full_text: full_text.clone() });
                return Ok(full_text);
            }
            c = resp.chunk() => c.map_err(|e| format!("读取 AI 流失败: {e}"))?,
        };

        let Some(bytes) = next_chunk else {
            break;
        };
        let chunk_str = String::from_utf8_lossy(&bytes);
        line_buf.push_str(&chunk_str);

        while let Some(nl_pos) = line_buf.find('\n') {
            let line = line_buf[..nl_pos].to_string();
            line_buf.drain(..=nl_pos);
            if let Some(delta) = parse_sse_line_delta(&line) {
                full_text.push_str(&delta);
                on_event(AiStreamEvent::Delta { text: delta });
            }
        }
    }

    if !line_buf.trim().is_empty() {
        if let Some(delta) = parse_sse_line_delta(&line_buf) {
            full_text.push_str(&delta);
            on_event(AiStreamEvent::Delta { text: delta });
        }
    }

    on_event(AiStreamEvent::Done {
        full_text: full_text.clone(),
    });
    Ok(full_text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_sse_line_delta() {
        let line = r#"data: {"id":"1","choices":[{"delta":{"content":"你好"}}]}"#;
        assert_eq!(parse_sse_line_delta(line).as_deref(), Some("你好"));
        assert_eq!(parse_sse_line_delta("data: [DONE]"), None);
        assert_eq!(parse_sse_line_delta(": keep-alive"), None);
    }
}

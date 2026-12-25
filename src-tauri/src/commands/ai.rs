use tauri::ipc::Channel;
use tauri::State;
use tokio_util::sync::CancellationToken;

use crate::ai::{list_ai_models, stream_chat_completion, AiChatRequest, AiStreamEvent};
use crate::state::AppState;

#[tauri::command]
pub async fn ai_list_models(base_url: String, api_key: Option<String>) -> Result<Vec<String>, String> {
    list_ai_models(&base_url, api_key.as_deref()).await
}

#[tauri::command]
pub async fn ai_chat_stream(
    request_id: String,
    request: AiChatRequest,
    on_event: Channel<AiStreamEvent>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let cancel = CancellationToken::new();
    {
        let mut guard = state.active_ai.lock().map_err(|e| e.to_string())?;
        guard.insert(request_id.clone(), cancel.clone());
    }
    let result = stream_chat_completion(request, cancel, |ev| {
        let _ = on_event.send(ev);
    })
    .await;
    if let Ok(mut guard) = state.active_ai.lock() {
        guard.remove(&request_id);
    }
    if let Err(ref msg) = result {
        let _ = on_event.send(AiStreamEvent::Error {
            message: msg.clone(),
        });
    }
    result
}

#[tauri::command]
pub fn ai_stop_chat(request_id: String, state: State<'_, AppState>) -> Result<bool, String> {
    let mut guard = state.active_ai.lock().map_err(|e| e.to_string())?;
    if let Some(tok) = guard.remove(&request_id) {
        tok.cancel();
        return Ok(true);
    }
    Ok(false)
}


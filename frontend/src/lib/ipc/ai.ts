import { Channel, invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./transport";

export interface AiChatMessage {
  role: "system" | "user" | "assistant" | string;
  content: string;
}

export interface AiChatRequest {
  base_url: string;
  api_key?: string;
  model: string;
  messages: AiChatMessage[];
  temperature?: number;
}

export type AiStreamEvent =
  | { kind: "delta"; text: string }
  | { kind: "done"; full_text: string }
  | { kind: "error"; message: string };

export async function aiListModels(
  baseUrl: string,
  apiKey?: string
): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return invoke<string[]>("ai_list_models", {
    baseUrl,
    apiKey: apiKey?.trim() ? apiKey.trim() : null,
  });
}

export async function aiChatStream(
  requestId: string,
  request: AiChatRequest,
  onEvent: (ev: AiStreamEvent) => void
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error("AI 助手需要桌面端或移动端 Tauri 运行时");
  }
  const ch = new Channel<AiStreamEvent>();
  ch.onmessage = (ev) => onEvent(ev);
  return invoke<string>("ai_chat_stream", {
    requestId,
    request,
    onEvent: ch,
  });
}

export async function aiStopChat(requestId: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("ai_stop_chat", { requestId });
}

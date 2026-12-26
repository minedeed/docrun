import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isMobilePlatform, isTauriRuntime } from "./transport";

export const ACP_EVENT_NAME = "acp://event";

export interface AcpConfigSelectOption {
  value: string;
  name: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  category: string;
  current_value: string;
  options: AcpConfigSelectOption[];
}

export interface AcpModeInfo {
  id: string;
  name: string;
  description?: string;
}

export interface AcpModelInfo {
  model_id: string;
  name: string;
}

export interface AcpStatus {
  available: boolean;
  binary_path: string | null;
  connected: boolean;
  session_id: string | null;
  agent_name: string | null;
  agent_version: string | null;
  tier_name: string | null;
  cwd: string | null;
  sandbox: boolean;
  config_options: AcpConfigOption[];
  modes: AcpModeInfo[];
  current_mode_id: string | null;
  models: AcpModelInfo[];
  current_model_id: string | null;
}

export interface AcpPermissionOption {
  option_id: string;
  name: string;
  kind?: string;
}

export interface AcpTurnUsage {
  input_tokens: number;
  output_tokens: number;
  cached_read_tokens: number;
  thought_tokens: number;
  total_tokens: number;
}

export interface AcpUsage {
  used: number;
  size: number;
  turn_usage?: AcpTurnUsage;
}

export interface AcpToolDiff {
  path: string;
  old_text?: string;
  new_text?: string;
}

export type AcpEvent =
  | { kind: "message_chunk"; session_id: string; text: string }
  | { kind: "thought_chunk"; session_id: string; text: string }
  | {
      kind: "tool_call";
      session_id: string;
      tool_call_id: string;
      name: string;
      tool_kind: string;
      status: string;
      title: string;
      path?: string;
      raw_input?: string;
      output_text?: string;
      diff?: AcpToolDiff;
    }
  | {
      kind: "permission_request";
      request_id: string;
      session_id: string;
      tool_call_id?: string | null;
      title: string;
      tool_kind: string;
      tool_name: string;
      raw_input?: string;
      options: AcpPermissionOption[];
    }
  | { kind: "usage_update"; session_id: string; usage: AcpUsage }
  | {
      kind: "config_options_updated";
      session_id: string;
      config_options: AcpConfigOption[];
    }
  | { kind: "mode_updated"; session_id: string; mode_id: string }
  | { kind: "session_info_updated"; session_id: string; title: string }
  | { kind: "prompt_started"; session_id: string; turn_id?: string | null }
  | {
      kind: "prompt_finished";
      session_id: string;
      turn_id?: string | null;
      stop_reason: string;
      error?: string | null;
    }
  | { kind: "permission_resolved"; request_id: string }
  | { kind: "status_changed"; connected: boolean; reason?: string }
  | { kind: "error"; message: string };

export interface AcpPromptResult {
  session_id: string;
  stop_reason: string;
  usage?: AcpTurnUsage;
}

const UNAVAILABLE_STATUS: AcpStatus = {
  available: false,
  binary_path: null,
  connected: false,
  session_id: null,
  agent_name: null,
  agent_version: null,
  tier_name: null,
  cwd: null,
  sandbox: false,
  config_options: [],
  modes: [],
  current_mode_id: null,
  models: [],
  current_model_id: null,
};

export function isDesktopAcpSupported(): boolean {
  return isTauriRuntime() && !isMobilePlatform();
}

export async function acpGetStatus(customBinary?: string): Promise<AcpStatus> {
  if (!isDesktopAcpSupported()) return UNAVAILABLE_STATUS;
  return invoke<AcpStatus>("acp_status", {
    customBinary: customBinary?.trim() ? customBinary.trim() : null,
  });
}

export async function acpConnect(opts?: {
  customBinary?: string;
  sandbox?: boolean;
  cwdOverride?: string;
}): Promise<AcpStatus> {
  if (!isDesktopAcpSupported()) {
    throw new Error("Antigravity ACP 需要桌面端本机 `agy` CLI 环境");
  }
  return invoke<AcpStatus>("acp_connect", {
    customBinary: opts?.customBinary?.trim() ? opts.customBinary.trim() : null,
    sandbox: opts?.sandbox ?? false,
    cwdOverride: opts?.cwdOverride?.trim() ? opts.cwdOverride.trim() : null,
  });
}

export async function acpNewSession(cwdOverride?: string): Promise<AcpStatus> {
  if (!isDesktopAcpSupported()) {
    throw new Error("Antigravity ACP 仅支持桌面端");
  }
  return invoke<AcpStatus>("acp_new_session", {
    cwdOverride: cwdOverride?.trim() ? cwdOverride.trim() : null,
  });
}

export async function acpDisconnect(): Promise<boolean> {
  if (!isDesktopAcpSupported()) return false;
  return invoke<boolean>("acp_disconnect");
}

export async function acpSendPrompt(
  prompt: string,
  sessionId?: string | null
): Promise<AcpPromptResult> {
  if (!isDesktopAcpSupported()) {
    throw new Error("Antigravity ACP 仅支持桌面端");
  }
  return invoke<AcpPromptResult>("acp_send_prompt", {
    prompt,
    sessionId: sessionId ?? null,
  });
}

export async function acpCancel(sessionId?: string | null): Promise<boolean> {
  if (!isDesktopAcpSupported()) return false;
  return invoke<boolean>("acp_cancel", {
    sessionId: sessionId ?? null,
  });
}

export async function acpSetConfigOption(
  configId: string,
  value: string,
  sessionId?: string | null
): Promise<AcpConfigOption[]> {
  if (!isDesktopAcpSupported()) return [];
  return invoke<AcpConfigOption[]>("acp_set_config_option", {
    configId,
    value,
    sessionId: sessionId ?? null,
  });
}

export async function acpSetMode(
  modeId: string,
  sessionId?: string | null
): Promise<boolean> {
  if (!isDesktopAcpSupported()) return false;
  return invoke<boolean>("acp_set_mode", {
    modeId,
    sessionId: sessionId ?? null,
  });
}

export async function acpRespondPermission(
  requestId: string,
  optionId?: string | null
): Promise<boolean> {
  if (!isDesktopAcpSupported()) return false;
  return invoke<boolean>("acp_respond_permission", {
    requestId,
    optionId: optionId ?? null,
  });
}

export async function acpRegisterDocrunMcp(
  url: string,
  token: string,
  customBinary?: string
): Promise<string> {
  if (!isDesktopAcpSupported()) {
    throw new Error("一键注册 Antigravity MCP 仅支持桌面端");
  }
  return invoke<string>("acp_register_docrun_mcp", {
    url,
    token,
    customBinary: customBinary?.trim() ? customBinary.trim() : null,
  });
}

export async function onAcpEvent(
  handler: (ev: AcpEvent) => void
): Promise<UnlistenFn> {
  if (!isDesktopAcpSupported()) {
    return () => {};
  }
  return listen<AcpEvent>(ACP_EVENT_NAME, (event) => {
    handler(event.payload);
  });
}

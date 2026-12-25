import type {
  AcpEvent,
  AcpPermissionOption,
  AcpToolDiff,
  AcpUsage,
} from "./ipc/acp";

export interface AcpToolCallState {
  toolCallId: string;
  name: string;
  toolKind: string;
  status: string;
  title: string;
  path?: string;
  rawInput?: string;
  outputText?: string;
  diff?: AcpToolDiff;
}

export interface AcpPendingPermission {
  requestId: string;
  sessionId: string;
  toolCallId?: string | null;
  title: string;
  toolKind: string;
  toolName: string;
  rawInput?: string;
  options: AcpPermissionOption[];
}

export interface AcpChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  thought?: string;
  toolCalls?: AcpToolCallState[];
  noteAttached?: string | null;
}

export const ACP_PREFS_KEY = "docrun_acp_prefs_v1";

export interface AcpUserPrefs {
  customBinary: string;
  sandbox: boolean;
  attachActiveNote: boolean;
}

export function loadAcpPrefs(): AcpUserPrefs {
  try {
    const raw =
      typeof localStorage !== "undefined"
        ? localStorage.getItem(ACP_PREFS_KEY)
        : null;
    if (raw) {
      const p = JSON.parse(raw) as Partial<AcpUserPrefs>;
      return {
        customBinary: typeof p.customBinary === "string" ? p.customBinary : "",
        sandbox: Boolean(p.sandbox),
        attachActiveNote: p.attachActiveNote !== false,
      };
    }
  } catch {
    // ignore
  }
  return {
    customBinary: "",
    sandbox: false,
    attachActiveNote: true,
  };
}

export function saveAcpPrefs(prefs: AcpUserPrefs): void {
  try {
    localStorage.setItem(ACP_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

/** Build the prompt text sent to ACP, optionally attaching the active note context cleanly. */
export function buildAcpPromptWithNote(
  userPrompt: string,
  attachActiveNote: boolean,
  activeNotePath: string | null,
  activeNoteMarkdown: string
): string {
  const trimmed = userPrompt.trim();
  if (!attachActiveNote || !activeNotePath) {
    return trimmed;
  }
  const snippet = activeNoteMarkdown.slice(0, 12000);
  return [
    `[DocRun 当前打开笔记上下文]`,
    `相对路径：${activeNotePath}`,
    snippet.trim()
      ? `当前编辑器内容（可能含未保存修改）：\n\`\`\`markdown\n${snippet}\n\`\`\``
      : `(当前笔记为空)`,
    "",
    `[用户指令]`,
    trimmed,
  ].join("\n");
}

/** Apply an incoming streaming ACP event to the target assistant turn cleanly. */
export function applyAcpEventToTurns(
  turns: AcpChatTurn[],
  targetTurnId: string | null,
  ev: AcpEvent
): AcpChatTurn[] {
  if (!targetTurnId) return turns;
  if (
    ev.kind !== "message_chunk" &&
    ev.kind !== "thought_chunk" &&
    ev.kind !== "tool_call"
  ) {
    return turns;
  }

  return turns.map((turn) => {
    if (turn.id !== targetTurnId) return turn;
    if (ev.kind === "message_chunk") {
      return { ...turn, content: turn.content + ev.text };
    }
    if (ev.kind === "thought_chunk") {
      return { ...turn, thought: (turn.thought ?? "") + ev.text };
    }
    // tool_call upsert by toolCallId
    const existing = turn.toolCalls ?? [];
    const idx = existing.findIndex((t) => t.toolCallId === ev.tool_call_id);
    const prev = idx >= 0 ? existing[idx] : undefined;
    const nextItem: AcpToolCallState = {
      toolCallId: ev.tool_call_id,
      name: ev.name || prev?.name || "tool",
      toolKind: ev.tool_kind || prev?.toolKind || "other",
      status: ev.status || prev?.status || "in_progress",
      title: ev.title || prev?.title || ev.name,
      path: ev.path ?? prev?.path,
      rawInput: ev.raw_input ?? prev?.rawInput,
      outputText: ev.output_text ?? prev?.outputText,
      diff: ev.diff ?? prev?.diff,
    };
    const nextTools =
      idx >= 0
        ? existing.map((item, i) => (i === idx ? nextItem : item))
        : [...existing, nextItem];
    return { ...turn, toolCalls: nextTools };
  });
}

export function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function formatUsageSummary(usage: AcpUsage | null): string | null {
  if (!usage || usage.size <= 0) return null;
  const pct = Math.min(100, Math.round((usage.used / usage.size) * 100));
  return `${formatTokenCount(usage.used)} / ${formatTokenCount(usage.size)} (${pct}%)`;
}

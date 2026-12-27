import type {
  AcpEvent,
  AcpPermissionOption,
  AcpToolDiff,
  AcpUsage,
} from "./ipc/acp";
import type {
  ActiveTurnSnapshot,
  PendingPermissionSnapshot,
} from "./ipc/aiWorkbench";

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

export interface AcpTurnImage {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  /** Optional persistence-safe high-res fallback used only when full dataUrl exceeds disk budget */
  previewDataUrl?: string;
}

export interface AcpChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  thought?: string;
  toolCalls?: AcpToolCallState[];
  noteAttached?: string | null;
  images?: AcpTurnImage[];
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

/** Resolve the assistant turn ID that should receive live streaming events. */
export function resolveStreamingTargetTurnId(
  turns: AcpChatTurn[],
  explicitTurnId: string | null | undefined
): string | null {
  if (explicitTurnId && explicitTurnId.trim()) {
    return explicitTurnId.trim();
  }
  const last = turns[turns.length - 1];
  if (last && last.role === "assistant") {
    return last.id;
  }
  return null;
}

/** Apply a single incoming streaming ACP event to the target assistant turn cleanly. */
export function applyAcpEventToTurns(
  turns: AcpChatTurn[],
  targetTurnId: string | null,
  ev: AcpEvent
): AcpChatTurn[] {
  return applyAcpEventBatchToTurns(turns, targetTurnId, [ev]);
}

/**
 * Apply a coalesced batch of streaming ACP events (`message_chunk`, `thought_chunk`, `tool_call`)
 * to the target assistant turn in a single pass, minimizing object allocations and React re-renders.
 */
export function applyAcpEventBatchToTurns(
  turns: AcpChatTurn[],
  targetTurnId: string | null,
  events: readonly AcpEvent[]
): AcpChatTurn[] {
  if (!targetTurnId || events.length === 0) return turns;

  let contentDelta = "";
  let thoughtDelta = "";
  let toolEvents: Array<Extract<AcpEvent, { kind: "tool_call" }>> | null = null;

  for (const ev of events) {
    if (ev.kind === "message_chunk") {
      contentDelta += ev.text;
    } else if (ev.kind === "thought_chunk") {
      thoughtDelta += ev.text;
    } else if (ev.kind === "tool_call") {
      if (!toolEvents) toolEvents = [];
      toolEvents.push(ev);
    }
  }

  if (!contentDelta && !thoughtDelta && !toolEvents) {
    return turns;
  }

  const applyToTurn = (turn: AcpChatTurn): AcpChatTurn => {
    let nextTools = turn.toolCalls;
    if (toolEvents && toolEvents.length > 0) {
      const copy = [...(turn.toolCalls ?? [])];
      const idxById = new Map<string, number>();
      for (let i = 0; i < copy.length; i += 1) {
        idxById.set(copy[i].toolCallId, i);
      }
      for (const ev of toolEvents) {
        const idx = idxById.get(ev.tool_call_id);
        const prev = idx !== undefined ? copy[idx] : undefined;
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
        if (idx !== undefined) {
          copy[idx] = nextItem;
        } else {
          idxById.set(ev.tool_call_id, copy.length);
          copy.push(nextItem);
        }
      }
      nextTools = copy;
    }

    return {
      ...turn,
      content: contentDelta ? turn.content + contentDelta : turn.content,
      thought: thoughtDelta ? (turn.thought ?? "") + thoughtDelta : turn.thought,
      toolCalls: nextTools,
    };
  };

  let matched = false;
  const updated = turns.map((turn) => {
    if (turn.id !== targetTurnId) return turn;
    matched = true;
    return applyToTurn(turn);
  });
  if (matched) return updated;

  // Cross-window race fallback: a streaming event arrived slightly before disk state reload
  // added the assistant turn; create the placeholder turn so chunks are never dropped.
  const created = applyToTurn({
    id: targetTurnId,
    role: "assistant",
    content: "",
    thought: "",
    toolCalls: [],
  });
  return [...turns, created];
}

/** Reconcile a thread's turns with the backend's authoritative live `ActiveTurnSnapshot`. */
export function reconcileActiveTurnSnapshot(
  turns: AcpChatTurn[],
  snapshot: ActiveTurnSnapshot
): AcpChatTurn[] {
  const mappedTools: AcpToolCallState[] = (snapshot.tool_calls ?? []).map(
    (tc) => ({
      toolCallId: tc.tool_call_id,
      name: tc.name,
      toolKind: tc.tool_kind,
      status: tc.status,
      title: tc.title,
      path: tc.path,
      rawInput: tc.raw_input,
      outputText: tc.output_text,
      diff: tc.diff,
    })
  );

  const explicitId = snapshot.turn_id?.trim() || null;
  if (explicitId) {
    if (turns.some((t) => t.id === explicitId)) {
      return turns.map((turn) =>
        turn.id === explicitId
          ? {
              ...turn,
              content: snapshot.content,
              thought: snapshot.thought,
              toolCalls: mappedTools,
            }
          : turn
      );
    }
    if (
      snapshot.streaming ||
      snapshot.content.length > 0 ||
      snapshot.thought.length > 0 ||
      mappedTools.length > 0
    ) {
      return [
        ...turns,
        {
          id: explicitId,
          role: "assistant",
          content: snapshot.content,
          thought: snapshot.thought,
          toolCalls: mappedTools,
        },
      ];
    }
    return turns;
  }

  const last = turns[turns.length - 1];
  if (last && last.role === "assistant") {
    return turns.map((turn, idx) =>
      idx === turns.length - 1
        ? {
            ...turn,
            content: snapshot.content,
            thought: snapshot.thought,
            toolCalls: mappedTools,
          }
        : turn
    );
  }
  return turns;
}

/** Convert backend pending permission snapshots to UI `AcpPendingPermission` records. */
export function mapPendingPermissionSnapshots(
  snapshots?: PendingPermissionSnapshot[] | null
): AcpPendingPermission[] {
  if (!snapshots || snapshots.length === 0) return [];
  return snapshots.map((p) => ({
    requestId: p.request_id,
    sessionId: p.session_id,
    toolCallId: p.tool_call_id,
    title: p.title,
    toolKind: p.tool_kind,
    toolName: p.tool_name,
    rawInput: p.raw_input,
    options: p.options,
  }));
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

import { describe, expect, it } from "vitest";
import {
  applyAcpEventBatchToTurns,
  applyAcpEventToTurns,
  buildAcpPromptWithNote,
  formatTokenCount,
  formatUsageSummary,
  mapPendingPermissionSnapshots,
  reconcileActiveTurnSnapshot,
  resolveStreamingTargetTurnId,
  type AcpChatTurn,
} from "./acpHelpers";

describe("acpHelpers", () => {
  it("appends message and thought chunks and upserts tool calls by id", () => {
    let turns: AcpChatTurn[] = [
      { id: "u1", role: "user", content: "hi" },
      { id: "a1", role: "assistant", content: "" },
    ];

    turns = applyAcpEventToTurns(turns, "a1", {
      kind: "thought_chunk",
      session_id: "s1",
      text: "Thinking...",
    });
    turns = applyAcpEventToTurns(turns, "a1", {
      kind: "tool_call",
      session_id: "s1",
      tool_call_id: "tc1",
      name: "read_file",
      tool_kind: "read",
      status: "in_progress",
      title: "Read demo.md",
      path: "/vault/demo.md",
    });
    turns = applyAcpEventToTurns(turns, "a1", {
      kind: "tool_call",
      session_id: "s1",
      tool_call_id: "tc1",
      name: "read_file",
      tool_kind: "read",
      status: "completed",
      title: "Read demo.md",
      output_text: "# Demo",
    });
    turns = applyAcpEventToTurns(turns, "a1", {
      kind: "message_chunk",
      session_id: "s1",
      text: "Done!",
    });

    const assistant = turns[1];
    expect(assistant.thought).toBe("Thinking...");
    expect(assistant.content).toBe("Done!");
    expect(assistant.toolCalls).toHaveLength(1);
    expect(assistant.toolCalls?.[0].status).toBe("completed");
    expect(assistant.toolCalls?.[0].path).toBe("/vault/demo.md");
    expect(assistant.toolCalls?.[0].outputText).toBe("# Demo");
  });

  it("builds prompt with or without active note context", () => {
    expect(buildAcpPromptWithNote("summarize", false, "a.md", "# Title")).toBe(
      "summarize"
    );
    const withNote = buildAcpPromptWithNote("summarize", true, "a.md", "# Title");
    expect(withNote).toContain("a.md");
    expect(withNote).toContain("# Title");
    expect(withNote).toContain("summarize");
  });

  it("formats token usage compactly", () => {
    expect(formatTokenCount(512)).toBe("512");
    expect(formatTokenCount(12400)).toBe("12.4K");
    expect(formatTokenCount(1048576)).toBe("1.0M");
    expect(formatUsageSummary({ used: 50000, size: 1000000 })).toBe(
      "50.0K / 1.0M (5%)"
    );
  });

  it("reconciles backend ActiveTurnSnapshot and resolves cross-window streaming targets", () => {
    const initial: AcpChatTurn[] = [
      { id: "u1", role: "user", content: "切换悬浮窗试试" },
      { id: "a1", role: "assistant", content: "", thought: "", toolCalls: [] },
    ];

    expect(resolveStreamingTargetTurnId(initial, null)).toBe("a1");
    expect(resolveStreamingTargetTurnId(initial, "a_explicit")).toBe("a_explicit");

    const reconciled = reconcileActiveTurnSnapshot(initial, {
      turn_id: "a1",
      streaming: true,
      seq: 12,
      content: "已经收到部分回复",
      thought: "正在检查代码",
      tool_calls: [
        {
          tool_call_id: "tc_1",
          name: "read_file",
          tool_kind: "read",
          status: "in_progress",
          title: "Read FloatingChatApp.tsx",
        },
      ],
    });

    expect(reconciled[1].content).toBe("已经收到部分回复");
    expect(reconciled[1].thought).toBe("正在检查代码");
    expect(reconciled[1].toolCalls).toHaveLength(1);
    expect(reconciled[1].toolCalls?.[0].toolCallId).toBe("tc_1");

    // If an event arrives slightly before disk state adds the assistant turn, it creates a placeholder
    const raced = applyAcpEventToTurns(
      [{ id: "u1", role: "user", content: "hi" }],
      "a_new",
      { kind: "message_chunk", session_id: "s1", text: "Hello" }
    );
    expect(raced).toHaveLength(2);
    expect(raced[1]).toMatchObject({ id: "a_new", role: "assistant", content: "Hello" });

    const perms = mapPendingPermissionSnapshots([
      {
        request_id: "req_1",
        session_id: "s1",
        tool_call_id: "tc_1",
        title: "Run tests",
        tool_kind: "execute",
        tool_name: "run_command",
        options: [{ option_id: "allow", name: "Allow", kind: "allow_once" }],
      },
    ]);
    expect(perms).toHaveLength(1);
    expect(perms[0].requestId).toBe("req_1");
    expect(perms[0].toolName).toBe("run_command");
  });

  it("coalesces a batch of streaming events into a single turn update", () => {
    const initial: AcpChatTurn[] = [
      { id: "u1", role: "user", content: "check" },
      { id: "a1", role: "assistant", content: "", thought: "", toolCalls: [] },
    ];
    const next = applyAcpEventBatchToTurns(initial, "a1", [
      { kind: "thought_chunk", session_id: "s1", text: "Step 1. " },
      { kind: "thought_chunk", session_id: "s1", text: "Step 2." },
      {
        kind: "tool_call",
        session_id: "s1",
        tool_call_id: "tc1",
        name: "run_command",
        tool_kind: "execute",
        status: "in_progress",
        title: "cargo test",
      },
      {
        kind: "tool_call",
        session_id: "s1",
        tool_call_id: "tc1",
        name: "run_command",
        tool_kind: "execute",
        status: "completed",
        title: "cargo test",
        output_text: "ok",
      },
      { kind: "message_chunk", session_id: "s1", text: "All " },
      { kind: "message_chunk", session_id: "s1", text: "passed!" },
    ]);

    // Historical user turn keeps referential identity for React.memo
    expect(next[0]).toBe(initial[0]);
    expect(next[1].thought).toBe("Step 1. Step 2.");
    expect(next[1].content).toBe("All passed!");
    expect(next[1].toolCalls).toHaveLength(1);
    expect(next[1].toolCalls?.[0].status).toBe("completed");
    expect(next[1].toolCalls?.[0].outputText).toBe("ok");
  });
});

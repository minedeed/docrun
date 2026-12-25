import { describe, expect, it } from "vitest";
import {
  applyAcpEventToTurns,
  buildAcpPromptWithNote,
  formatTokenCount,
  formatUsageSummary,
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
});

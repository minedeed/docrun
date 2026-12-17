import { describe, expect, it } from "vitest";
import { computeLineDiff, renderTemplateVariables } from "./templates";
import { matchesShortcut } from "./settings";

describe("Templates, Line Diff, and Keymap matching", () => {
  it("renders {{date}}, {{datetime}}, and {{title}} placeholders cleanly", () => {
    const out = renderTemplateVariables(
      "# {{title}}\nDate: {{date}} / {{datetime}}",
      "系统设计复盘"
    );
    expect(out).toContain("# 系统设计复盘");
    expect(out).toMatch(/Date: \d{4}-\d{2}-\d{2} \/ \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  });

  it("computes line-level diff accurately for note revision comparison", () => {
    const diff = computeLineDiff("line 1\nold line\nline 3", "line 1\nnew line\nline 3");
    expect(diff).toEqual([
      { kind: "same", text: "line 1" },
      { kind: "removed", text: "old line" },
      { kind: "added", text: "new line" },
      { kind: "same", text: "line 3" },
    ]);
  });

  it("matches customizable keyboard shortcuts reliably", () => {
    const makeEvt = (opts: Partial<KeyboardEvent>) =>
      ({
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        key: "",
        ...opts,
      }) as KeyboardEvent;

    expect(
      matchesShortcut(makeEvt({ ctrlKey: true, key: "," }), "Ctrl+,")
    ).toBe(true);
    expect(
      matchesShortcut(
        makeEvt({ ctrlKey: true, shiftKey: true, key: "H" }),
        "Ctrl+Shift+H"
      )
    ).toBe(true);
    expect(
      matchesShortcut(makeEvt({ ctrlKey: true, key: "h" }), "Ctrl+Shift+H")
    ).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  buildSessionContinuityPreamble,
  buildWorkbenchPrompt,
  closePaneInTree,
  countProjectsInFolderSubtree,
  createEmptyWorkbenchState,
  createForkedBranchThread,
  deleteFolderPromotingChildren,
  deriveThreadTitle,
  detachThreadFromFloatingWindow,
  detectComposerTrigger,
  findMergeTargetFloatingWindow,
  getFloatingWindowThreadIds,
  isDescendantFolder,
  listLeafPanes,
  mergeFloatingChatWindows,
  moveThreadBetweenFloatingWindows,
  parsePersistedWorkbenchState,
  parseUnifiedDiff,
  pruneEmptySplitPanes,
  removeThreadFromFloatingWindow,
  removeThreadsFromAllFloatingWindows,
  replaceDeletedThreadInTree,
  serializeWorkbenchStateForDisk,
  setPaneThreadInTree,
  splitPaneInTree,
  updateSplitRatioInTree,
  type PersistedFloatingChat,
  type WorkbenchSplitNode,
} from "./aiWorkbenchHelpers";

describe("aiWorkbenchHelpers", () => {
  it("parses unified diffs with accurate old and new line numbers", () => {
    const raw = [
      "diff --git a/src/foo.ts b/src/foo.ts",
      "--- a/src/foo.ts",
      "+++ b/src/foo.ts",
      "@@ -10,3 +10,4 @@ function demo() {",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      " return a + b;",
    ].join("\n");

    const lines = parseUnifiedDiff(raw);
    const addLines = lines.filter((l) => l.kind === "add");
    const delLines = lines.filter((l) => l.kind === "del");
    const ctxLines = lines.filter((l) => l.kind === "ctx");

    expect(delLines).toHaveLength(1);
    expect(delLines[0]).toMatchObject({ text: "const b = 2;", oldLine: 11 });
    expect(addLines).toHaveLength(2);
    expect(addLines[0]).toMatchObject({ text: "const b = 3;", newLine: 11 });
    expect(addLines[1]).toMatchObject({ text: "const c = 4;", newLine: 12 });
    expect(ctxLines[1]).toMatchObject({
      text: "return a + b;",
      oldLine: 12,
      newLine: 13,
    });
  });

  it("detects @mention and /slash triggers cleanly at caret", () => {
    expect(detectComposerTrigger("/rev", 4)).toEqual({
      type: "slash",
      query: "rev",
      start: 0,
      end: 4,
    });
    expect(detectComposerTrigger("please check @src/App", 21)).toEqual({
      type: "mention",
      query: "src/App",
      start: 13,
      end: 21,
    });
    expect(detectComposerTrigger("email@example.com", 17)).toBeNull();
    expect(detectComposerTrigger("hello /review", 13)).toBeNull();
  });

  it("assembles prompt with file and vault note attachments", () => {
    const out = buildWorkbenchPrompt("帮我优化这段代码", [
      {
        id: "1",
        kind: "vault_note",
        label: "notes/plan.md",
        relPath: "notes/plan.md",
        content: "# Plan\n- step 1",
      },
      {
        id: "2",
        kind: "file",
        label: "src/main.rs",
        relPath: "src/main.rs",
        content: "fn main() {}",
      },
    ]);
    expect(out).toContain("[引用 DocRun 笔记: notes/plan.md]");
    expect(out).toContain("[引用项目文件: src/main.rs]");
    expect(out).toContain("[用户指令]\n帮我优化这段代码");
  });

  it("derives readable thread titles and round-trips persisted state safely", () => {
    expect(deriveThreadTitle("  # 重构 ACP 多会话管理器\n第二行细节")).toBe(
      "重构 ACP 多会话管理器"
    );

    const state = createEmptyWorkbenchState();
    state.projects.push({
      id: "p1",
      name: "note",
      path: "/tmp/note",
      isGitRepo: true,
      addedAt: 1000,
    });
    const raw = serializeWorkbenchStateForDisk(state);
    const restored = parsePersistedWorkbenchState(raw);
    expect(restored.projects).toHaveLength(1);
    expect(restored.projects[0].name).toBe("note");
    expect(parsePersistedWorkbenchState("not valid json").projects).toEqual([]);
  });

  it("supports unlimited nested folder tree operations safely", () => {
    const state = createEmptyWorkbenchState();
    state.folders.push(
      { id: "f1", name: "公司项目", parentId: null, createdAt: 1 },
      { id: "f2", name: "前端", parentId: "f1", createdAt: 2 },
      { id: "f3", name: "Web", parentId: "f2", createdAt: 3 }
    );
    state.projects.push({
      id: "p1",
      name: "portal",
      path: "/code/portal",
      folderId: "f3",
      isGitRepo: true,
      addedAt: 4,
    });

    expect(isDescendantFolder(state.folders, "f3", "f1")).toBe(true);
    expect(isDescendantFolder(state.folders, "f1", "f3")).toBe(false);
    expect(countProjectsInFolderSubtree(state.folders, state.projects, "f1")).toBe(1);

    const afterDelete = deleteFolderPromotingChildren(state, "f2");
    expect(afterDelete.folders.find((f) => f.id === "f2")).toBeUndefined();
    expect(afterDelete.folders.find((f) => f.id === "f3")?.parentId).toBe("f1");
    expect(afterDelete.projects[0].folderId).toBe("f3");
  });

  it("builds project memory and restart-safe session continuity preamble cleanly", () => {
    const preamble = buildSessionContinuityPreamble(
      [
        { id: "m1", content: "本项目使用 pnpm 和 Rust Tauri v2", createdAt: 1 },
        { id: "m2", content: "发版前必须运行 cargo test --workspace", createdAt: 2 },
      ],
      [
        { id: "t1", role: "user", content: "先帮我检查 acp.rs" },
        { id: "t2", role: "assistant", content: "已检查完 acp.rs，结构清晰。" },
      ]
    );
    expect(preamble).toContain("[项目持久记忆");
    expect(preamble).toContain("1. 本项目使用 pnpm 和 Rust Tauri v2");
    expect(preamble).toContain("[历史对话上下文恢复");
    expect(preamble).toContain("用户：先帮我检查 acp.rs");
    expect(preamble).toContain("助手：已检查完 acp.rs");

    const prompt = buildWorkbenchPrompt("继续下一步", [], preamble);
    expect(prompt).toContain("[用户指令]\n继续下一步");
  });

  it("splits, resizes, reassigns, and closes nested workbench panes cleanly", () => {
    let tree: WorkbenchSplitNode = { type: "leaf", id: "p1", threadId: "t1" };
    tree = splitPaneInTree(tree, "p1", "horizontal", "s1", "p2", "t2");
    tree = splitPaneInTree(tree, "p2", "vertical", "s2", "p3", "t3");

    expect(listLeafPanes(tree)).toEqual([
      { id: "p1", threadId: "t1" },
      { id: "p2", threadId: "t2" },
      { id: "p3", threadId: "t3" },
    ]);

    tree = updateSplitRatioInTree(tree, "s1", 0.95);
    expect(tree.type === "split" && tree.ratio).toBe(0.8);

    tree = setPaneThreadInTree(tree, "p3", "t4");
    expect(listLeafPanes(tree)[2].threadId).toBe("t4");

    tree = replaceDeletedThreadInTree(tree, "t2", "t1");
    expect(listLeafPanes(tree)[1].threadId).toBe("t1");

    const afterClose = closePaneInTree(tree, "p2");
    expect(afterClose).not.toBeNull();
    expect(listLeafPanes(afterClose!)).toEqual([
      { id: "p1", threadId: "t1" },
      { id: "p3", threadId: "t4" },
    ]);

    // Pruning empty split leaves collapses dangling empty split panes cleanly
    const withEmptyLeaf = setPaneThreadInTree(afterClose!, "p1", null);
    const pruned = pruneEmptySplitPanes(withEmptyLeaf);
    expect(listLeafPanes(pruned)).toEqual([{ id: "p3", threadId: "t4" }]);
    const allEmpty = pruneEmptySplitPanes(setPaneThreadInTree(withEmptyLeaf, "p3", null));
    expect(listLeafPanes(allEmpty)).toEqual([{ id: "p1", threadId: null }]);

    // Round-trip splitRoot & floatingChats persistence
    const persisted = createEmptyWorkbenchState();
    persisted.projects.push({
      id: "proj1",
      name: "demo",
      path: "/tmp/demo",
      isGitRepo: true,
      addedAt: 1,
    });
    persisted.threads.push(
      {
        id: "t1",
        projectId: "proj1",
        title: "A",
        provider: "antigravity",
        sandbox: false,
        turns: [],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "t4",
        projectId: "proj1",
        title: "B",
        provider: "antigravity",
        sandbox: false,
        turns: [],
        createdAt: 2,
        updatedAt: 2,
      }
    );
    persisted.splitRoot = afterClose;
    persisted.focusedPaneId = "p3";
    persisted.floatingChats = [
      { id: "f1", threadId: "t1", x: 100, y: 100, width: 500, height: 480, zIndex: 70 },
      { id: "f_gone", threadId: "deleted_tid", x: 50, y: 50, width: 500, height: 480, zIndex: 71 },
    ];
    persisted.inspectorFloating = true;

    const restored = parsePersistedWorkbenchState(
      serializeWorkbenchStateForDisk(persisted)
    );
    expect(restored.focusedPaneId).toBe("p3");
    expect(listLeafPanes(restored.splitRoot!)).toHaveLength(2);
    expect(restored.floatingChats).toHaveLength(1);
    expect(restored.floatingChats![0].threadId).toBe("t1");
    expect(restored.inspectorFloating).toBe(true);
  });

  it("merges, detaches, moves, hit-tests, and persists classic QQ multi-tab floating windows", () => {
    const initial: PersistedFloatingChat[] = [
      { id: "w1", threadId: "t1", threadIds: ["t1"], x: 100, y: 100, width: 500, height: 500, zIndex: 61 },
      { id: "w2", threadId: "t2", threadIds: ["t2"], x: 640, y: 100, width: 500, height: 500, zIndex: 62 },
      { id: "w3", threadId: "t3", threadIds: ["t3"], x: 200, y: 150, width: 500, height: 500, zIndex: 65 },
    ];

    // Topmost hit-test excludes self and respects zIndex
    expect(findMergeTargetFloatingWindow(initial, "w2", 250, 200)).toBe("w3");
    expect(findMergeTargetFloatingWindow(initial, "w3", 120, 120)).toBe("w1");
    expect(findMergeTargetFloatingWindow(initial, "w1", 20, 20)).toBeNull();

    // Merge w2 into w1 -> w1 now has [t1, t2], active is t2, width expanded >= 660
    const merged = mergeFloatingChatWindows(initial, "w2", "w1", 70);
    expect(merged).toHaveLength(2);
    const w1 = merged.find((w) => w.id === "w1")!;
    expect(getFloatingWindowThreadIds(w1)).toEqual(["t1", "t2"]);
    expect(w1.threadId).toBe("t2");
    expect(w1.width).toBeGreaterThanOrEqual(660);

    // Move single tab t2 from w1 to w3 -> w1 shrinks to [t1], w3 grows to [t3, t2]
    const moved = moveThreadBetweenFloatingWindows(merged, "w1", "t2", "w3", 72);
    expect(getFloatingWindowThreadIds(moved.find((w) => w.id === "w1")!)).toEqual(["t1"]);
    expect(getFloatingWindowThreadIds(moved.find((w) => w.id === "w3")!)).toEqual(["t3", "t2"]);
    expect(moved.find((w) => w.id === "w3")!.threadId).toBe("t2");

    // Tear off t2 from w3 into standalone floating window w4
    const detached = detachThreadFromFloatingWindow(
      moved,
      "w3",
      "t2",
      "w4",
      { x: 400, y: 220 },
      75
    );
    expect(detached).toHaveLength(3);
    expect(getFloatingWindowThreadIds(detached.find((w) => w.id === "w3")!)).toEqual(["t3"]);
    expect(getFloatingWindowThreadIds(detached.find((w) => w.id === "w4")!)).toEqual(["t2"]);

    // Removing single tab drops empty window
    const afterRemove = removeThreadFromFloatingWindow(detached, "w4", "t2");
    expect(afterRemove.find((w) => w.id === "w4")).toBeUndefined();

    // Deleting a thread cleans it from merged windows cleanly
    const afterDelete = removeThreadsFromAllFloatingWindows(merged, new Set(["t2"]));
    expect(getFloatingWindowThreadIds(afterDelete.find((w) => w.id === "w1")!)).toEqual(["t1"]);
    expect(afterDelete.find((w) => w.id === "w1")!.threadId).toBe("t1");

    // Persistence round-trip preserves multi-tab threadIds and prunes deleted threads
    const persisted = createEmptyWorkbenchState();
    persisted.projects.push({
      id: "p1",
      name: "demo",
      path: "/tmp/demo",
      isGitRepo: true,
      addedAt: 1,
    });
    persisted.threads.push(
      { id: "t1", projectId: "p1", title: "One", provider: "antigravity", sandbox: false, turns: [], createdAt: 1, updatedAt: 1 },
      { id: "t2", projectId: "p1", title: "Two", provider: "antigravity", sandbox: false, turns: [], createdAt: 2, updatedAt: 2 }
    );
    persisted.floatingChats = [
      { id: "w_multi", threadId: "t2", threadIds: ["t1", "t_missing", "t2"], x: 80, y: 80, width: 680, height: 520, zIndex: 80 },
    ];
    const restored = parsePersistedWorkbenchState(serializeWorkbenchStateForDisk(persisted));
    expect(restored.floatingChats).toHaveLength(1);
    expect(restored.floatingChats![0].threadId).toBe("t2");
    expect(restored.floatingChats![0].threadIds).toEqual(["t1", "t2"]);
  });

  it("forks an independent conversation branch with deep-cloned context on split", () => {
    const parent = {
      id: "thr_root",
      projectId: "p1",
      title: "重构架构设计",
      provider: "antigravity" as const,
      sandbox: false,
      autoApprove: true,
      turns: [
        { id: "u1", role: "user" as const, content: "帮我梳理架构" },
        { id: "a1", role: "assistant" as const, content: "核心分为四层" },
      ],
      createdAt: 100,
      updatedAt: 200,
    };

    const branch1 = createForkedBranchThread(parent, [parent], "thr_b1", 300);
    expect(branch1.id).toBe("thr_b1");
    expect(branch1.title).toBe("重构架构设计 · 分支 1");
    expect(branch1.forkedFromThreadId).toBe("thr_root");
    expect(branch1.turns).toHaveLength(2);
    expect(branch1.turns[0].id).not.toBe(parent.turns[0].id);

    // Mutating branch1 turns must never mutate parent turns
    branch1.turns.push({ id: "u2", role: "user", content: "尝试方案 B" });
    expect(parent.turns).toHaveLength(2);

    // Forking again increments branch numbering cleanly
    const branch2 = createForkedBranchThread(
      branch1,
      [parent, branch1],
      "thr_b2",
      400
    );
    expect(branch2.title).toBe("重构架构设计 · 分支 2");
    expect(branch2.turns).toHaveLength(3);

    // Continuity preamble inherits all prior context for the new CLI process
    const preamble = buildSessionContinuityPreamble([], branch1.turns);
    expect(preamble).toContain("帮我梳理架构");
    expect(preamble).toContain("核心分为四层");
  });
});

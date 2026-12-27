import { describe, expect, it } from "vitest";
import {
  areRemoteSshConfigsEqual,
  base64ClipboardImageToFile,
  buildFolderTreeOptions,
  buildSessionContinuityPreamble,
  buildThreadAutoConnectKey,
  buildUnifiedPermissionOptions,
  buildWorkbenchPrompt,
  closePaneInTree,
  collapseSplitTreeIfAllEmpty,
  compactThreadForPersistence,
  countProjectsInFolderSubtree,
  createEmptyWorkbenchState,
  createForkedBranchThread,
  deleteFolderPromotingChildren,
  dequeueTaskForThread,
  deriveThreadTitle,
  detachThreadFromFloatingWindow,
  detectComposerTrigger,
  dockThreadIntoSplitTree,
  enqueueTaskForThread,
  extractBase64FromDataUrl,
  findMergeTargetFloatingWindow,
  formatProjectLocation,
  formatQuotaResetCountdown,
  formatRemoteSshLabel,
  FULL_AUTO_MODE_VALUE,
  getFloatingWindowThreadIds,
  getFolderBreadcrumbPath,
  hasDuplicateSiblingFolder,
  isDescendantFolder,
  isImageFileUriText,
  isLikelyImageFile,
  isProviderAutoConnectable,
  joinProjectOutputPath,
  listLeafPaneLayouts,
  listLeafPanes,
  mergeFloatingChatWindows,
  mergeThreadsPreservingLiveTurns,
  moveQueuedTaskUp,
  moveThreadBetweenFloatingWindows,
  parsePersistedWorkbenchState,
  parseUnifiedDiff,
  pickStartupPrewarmThread,
  pruneEmptySplitPanes,
  removeQueuedTaskById,
  removeThreadFromFloatingWindow,
  removeThreadsFromAllFloatingWindows,
  replaceDeletedThreadInTree,
  sanitizeRemoteSshConfig,
  validateNewProjectName,
  selectPrimaryCliQuota,
  serializeWorkbenchStateForDisk,
  setPaneThreadInTree,
  shouldAutoContinueQueuedTasks,
  splitMarkdownIntoStableBlocks,
  splitPaneInTree,
  updateSplitRatioInTree,
  type PersistedFloatingChat,
  type QueuedWorkbenchTask,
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

  it("merges full-auto with ACP execution modes and handles image attachments cleanly", () => {
    const defaults = buildUnifiedPermissionOptions(null);
    expect(defaults.map((o) => o.value)).toEqual([
      FULL_AUTO_MODE_VALUE,
      "default",
      "accept-edits",
      "auto",
      "plan",
    ]);
    expect(defaults[0].label).toContain("全自动");
    expect(defaults[4].label).toContain("Plan");

    const custom = buildUnifiedPermissionOptions([
      { id: "default", name: "Default" },
      { id: "plan", name: "Plan" },
      { id: "custom-mode", name: "Custom" },
    ]);
    expect(custom.map((o) => o.value)).toEqual([
      FULL_AUTO_MODE_VALUE,
      "default",
      "plan",
      "custom-mode",
    ]);

    const parsed = extractBase64FromDataUrl("data:image/png;base64,iVBORw0KGgo=");
    expect(parsed).toEqual({ mimeType: "image/png", base64Data: "iVBORw0KGgo=" });
    expect(extractBase64FromDataUrl("not-a-data-url")).toBeNull();

    // Image attachments should not be injected as fake text file references
    const withImageAndText = buildWorkbenchPrompt("看看这个报错截图", [
      {
        id: "img1",
        kind: "image",
        label: "shot.png",
        relPath: "shot.png",
        base64Data: "iVBORw0KGgo=",
        mimeType: "image/png",
      },
    ]);
    expect(withImageAndText).toBe("看看这个报错截图");

    // Image-only submission gets a clean fallback instruction
    const imageOnly = buildWorkbenchPrompt("   ", [
      {
        id: "img1",
        kind: "image",
        label: "shot.png",
        relPath: "shot.png",
        base64Data: "iVBORw0KGgo=",
        mimeType: "image/png",
      },
    ]);
    expect(imageOnly).toContain("图片");

    // Native clipboard image helpers
    expect(isLikelyImageFile({ type: "image/png", name: "a" })).toBe(true);
    expect(isLikelyImageFile({ type: "", name: "screenshot.WEBP" })).toBe(true);
    expect(isLikelyImageFile({ type: "text/plain", name: "notes.md" })).toBe(false);

    expect(isImageFileUriText("file:///home/user/shot.png\n")).toBe(true);
    expect(isImageFileUriText("/home/user/a.jpg\n/home/user/b.png")).toBe(true);
    expect(isImageFileUriText("hello world")).toBe(false);
    expect(isImageFileUriText("/home/user/readme.md")).toBe(false);

    const file = base64ClipboardImageToFile({
      data: "iVBORw0KGgo=",
      mimeType: "image/png",
      name: "clip.png",
    });
    expect(file).not.toBeNull();
    expect(file?.name).toBe("clip.png");
    expect(file?.type).toBe("image/png");
    expect(file?.size).toBe(8);
  });

  it("picks auto-connectable startup prewarm threads and tracks config keys cleanly", () => {
    expect(isProviderAutoConnectable("antigravity")).toBe(true);
    expect(isProviderAutoConnectable("custom_acp", "")).toBe(false);
    expect(isProviderAutoConnectable("custom_acp", "/usr/local/bin/my-acp")).toBe(true);
    expect(isProviderAutoConnectable("codex")).toBe(false);
    expect(isProviderAutoConnectable("claude")).toBe(false);

    const state = createEmptyWorkbenchState();
    expect(pickStartupPrewarmThread(state)).toBeNull();

    const proj = {
      id: "p1",
      name: "note",
      path: "/home/user/note",
      isGitRepo: true,
      branch: "main",
      collapsed: false,
      addedAt: 1,
    };
    const thrCodex = {
      id: "t_codex",
      projectId: "p1",
      title: "Codex",
      provider: "codex" as const,
      sandbox: false,
      turns: [],
      createdAt: 1,
      updatedAt: 1,
    };
    const thrAgy = {
      id: "t_agy",
      projectId: "p1",
      title: "Agy",
      provider: "antigravity" as const,
      sandbox: false,
      turns: [],
      createdAt: 2,
      updatedAt: 2,
    };
    state.projects = [proj];
    state.threads = [thrCodex, thrAgy];
    state.activeProjectId = "p1";
    state.activeThreadId = "t_agy";
    state.splitRoot = {
      type: "split",
      id: "s1",
      direction: "horizontal",
      ratio: 0.5,
      first: { type: "leaf", id: "l1", threadId: "t_codex" },
      second: { type: "leaf", id: "l2", threadId: "t_agy" },
    };

    const picked = pickStartupPrewarmThread(state);
    expect(picked?.thread.id).toBe("t_agy");
    expect(picked?.cwd).toBe("/home/user/note");

    const k1 = buildThreadAutoConnectKey(thrAgy, "/home/user/note", true);
    const k2 = buildThreadAutoConnectKey(
      { ...thrAgy, autoApprove: false, preferredModeId: "plan" },
      "/home/user/note",
      true
    );
    expect(k1).not.toBe(k2);
  });

  it("preserves live streaming turn progress when reloading stale threads from disk", () => {
    const prevThreads = [
      {
        id: "t1",
        projectId: "p1",
        title: "测试",
        provider: "antigravity" as const,
        sandbox: false,
        turns: [
          { id: "u1", role: "user" as const, content: "你好" },
          {
            id: "a1",
            role: "assistant" as const,
            content: "已经流式生成了很长一段内容",
            thought: "深入思考中",
            toolCalls: [
              {
                toolCallId: "tc1",
                name: "read_file",
                toolKind: "read",
                status: "completed",
                title: "Read file",
                outputText: "ok",
              },
            ],
          },
        ],
        createdAt: 1,
        updatedAt: 200,
      },
    ];
    const staleDiskThreads = [
      {
        id: "t1",
        projectId: "p1",
        title: "测试",
        provider: "antigravity" as const,
        sandbox: false,
        turns: [
          { id: "u1", role: "user" as const, content: "你好" },
          {
            id: "a1",
            role: "assistant" as const,
            content: "",
            thought: "",
            toolCalls: [],
          },
        ],
        createdAt: 1,
        updatedAt: 100,
      },
    ];

    const merged = mergeThreadsPreservingLiveTurns(
      prevThreads,
      staleDiskThreads,
      { t1: "a1" },
      new Set(["t1"])
    );
    expect(merged[0].turns[1].content).toBe("已经流式生成了很长一段内容");
    expect(merged[0].turns[1].thought).toBe("深入思考中");
    expect(merged[0].turns[1].toolCalls).toHaveLength(1);
    expect(merged[0].updatedAt).toBe(200);

    // When a raced assistant turn arrived before user turn hit disk, disk reload restores user turn order
    // while keeping the live assistant turn progress
    const racedPrev = [
      {
        ...prevThreads[0],
        turns: [
          {
            id: "a1",
            role: "assistant" as const,
            content: "先到的流式内容",
            thought: "",
            toolCalls: [],
          },
        ],
      },
    ];
    const reordered = mergeThreadsPreservingLiveTurns(
      racedPrev,
      staleDiskThreads,
      { t1: "a1" },
      new Set(["t1"])
    );
    expect(reordered[0].turns.map((t) => t.id)).toEqual(["u1", "a1"]);
    expect(reordered[0].turns[1].content).toBe("先到的流式内容");
  });

  it("collapses old split layout when all panes are popped out and docks back full-size", () => {
    const splitTwo: WorkbenchSplitNode = {
      type: "split",
      id: "s1",
      direction: "horizontal",
      ratio: 0.5,
      first: { type: "leaf", id: "p1", threadId: "t1" },
      second: { type: "leaf", id: "p2", threadId: "t2" },
    };

    // Popping out only one pane keeps the split layout because p2 still has t2
    const afterFirstPop = collapseSplitTreeIfAllEmpty(
      setPaneThreadInTree(splitTwo, "p1", null)
    );
    expect(afterFirstPop.type).toBe("split");
    expect(listLeafPanes(afterFirstPop)).toEqual([
      { id: "p1", threadId: null },
      { id: "p2", threadId: "t2" },
    ]);

    // Popping out the last remaining pane discards the old split layout completely
    const afterAllPopped = collapseSplitTreeIfAllEmpty(
      setPaneThreadInTree(afterFirstPop, "p2", null)
    );
    expect(afterAllPopped).toEqual({
      type: "leaf",
      id: "pane_main",
      threadId: null,
    });

    // Docking a floating window back displays it in a single full pane
    const dockedFull = dockThreadIntoSplitTree(
      afterAllPopped,
      "pane_main",
      "t2",
      "s_new",
      "p_new"
    );
    expect(dockedFull).toEqual({
      root: { type: "leaf", id: "pane_main", threadId: "t2" },
      focusedPaneId: "pane_main",
    });

    // Even if a legacy persisted all-empty split tree is passed to dockThreadIntoSplitTree,
    // it still collapses cleanly so the docked chat fills the whole workbench
    const legacyAllEmpty: WorkbenchSplitNode = {
      type: "split",
      id: "s_old",
      direction: "vertical",
      ratio: 0.5,
      first: { type: "leaf", id: "p1", threadId: null },
      second: { type: "leaf", id: "p2", threadId: null },
    };
    const dockedFromLegacy = dockThreadIntoSplitTree(
      legacyAllEmpty,
      "p2",
      "t1",
      "s_new",
      "p_new"
    );
    expect(dockedFromLegacy).toEqual({
      root: { type: "leaf", id: "pane_main", threadId: "t1" },
      focusedPaneId: "pane_main",
    });

    // Repeated docking builds balanced 1x1 -> 2x1 -> 2x2 grids (never 1x4 strips)
    let gridRoot: WorkbenchSplitNode = { type: "leaf", id: "pane_main", threadId: null };
    let gridFocus = "pane_main";
    for (let i = 1; i <= 4; i += 1) {
      const res = dockThreadIntoSplitTree(
        gridRoot,
        gridFocus,
        `t${i}`,
        `s${i}`,
        `p${i}`
      );
      gridRoot = res.root;
      gridFocus = res.focusedPaneId;
      if (i === 1) {
        expect(listLeafPaneLayouts(gridRoot)).toEqual([
          { id: "pane_main", threadId: "t1", width: 1, height: 1 },
        ]);
      } else if (i === 2) {
        expect(listLeafPaneLayouts(gridRoot)).toEqual([
          { id: "pane_main", threadId: "t1", width: 0.5, height: 1 },
          { id: "p2", threadId: "t2", width: 0.5, height: 1 },
        ]);
      } else if (i === 4) {
        const layouts = listLeafPaneLayouts(gridRoot);
        expect(layouts).toHaveLength(4);
        for (const leaf of layouts) {
          expect(leaf.width).toBeCloseTo(0.5, 5);
          expect(leaf.height).toBeCloseTo(0.5, 5);
        }
        expect(layouts.map((l) => l.threadId).sort()).toEqual([
          "t1",
          "t2",
          "t3",
          "t4",
        ]);
      }
    }

    // Starting from a vertical 2-row split also converges cleanly to 2x2
    let vertRoot: WorkbenchSplitNode = {
      type: "split",
      id: "sv",
      direction: "vertical",
      ratio: 0.5,
      first: { type: "leaf", id: "top", threadId: "t1" },
      second: { type: "leaf", id: "bot", threadId: "t2" },
    };
    vertRoot = dockThreadIntoSplitTree(vertRoot, "bot", "t3", "sv3", "p3").root;
    vertRoot = dockThreadIntoSplitTree(vertRoot, "p3", "t4", "sv4", "p4").root;
    for (const leaf of listLeafPaneLayouts(vertRoot)) {
      expect(leaf.width).toBeCloseTo(0.5, 5);
      expect(leaf.height).toBeCloseTo(0.5, 5);
    }
  });

  it("manages continuous follow-up task queue order, continuation rules, and persistence", () => {
    const q1: QueuedWorkbenchTask = {
      id: "q1",
      prompt: "第一步：写接口",
      attachments: [],
      createdAt: 1,
    };
    const q2: QueuedWorkbenchTask = {
      id: "q2",
      prompt: "第二步：补单测",
      attachments: [
        { id: "file:a.ts", kind: "file", label: "a.ts", relPath: "a.ts" },
      ],
      createdAt: 2,
    };
    const q3: QueuedWorkbenchTask = {
      id: "q3",
      prompt: "第三步：跑构建",
      attachments: [],
      createdAt: 3,
    };

    let queue = enqueueTaskForThread(undefined, q1);
    queue = enqueueTaskForThread(queue, q2);
    queue = enqueueTaskForThread(queue, q3);
    expect(queue.map((t) => t.id)).toEqual(["q1", "q2", "q3"]);

    queue = moveQueuedTaskUp(queue, "q3");
    expect(queue.map((t) => t.id)).toEqual(["q1", "q3", "q2"]);

    const popped = dequeueTaskForThread(queue);
    expect(popped.next?.id).toBe("q1");
    expect(popped.rest.map((t) => t.id)).toEqual(["q3", "q2"]);
    expect(removeQueuedTaskById(queue, "q1")?.map((t) => t.id)).toEqual([
      "q3",
      "q2",
    ]);
    expect(removeQueuedTaskById([q1], "q1")).toBeUndefined();

    expect(shouldAutoContinueQueuedTasks("end_turn", null, false)).toBe(true);
    expect(shouldAutoContinueQueuedTasks("cancelled", null, false)).toBe(false);
    expect(shouldAutoContinueQueuedTasks("end_turn", "network error", false)).toBe(false);
    expect(shouldAutoContinueQueuedTasks("end_turn", null, true)).toBe(false);

    // Persisted state round-trip keeps valid queuedTasks and collapses all-empty split trees
    const raw = serializeWorkbenchStateForDisk({
      ...createEmptyWorkbenchState(),
      projects: [
        {
          id: "p1",
          name: "proj",
          path: "/tmp/proj",
          isGitRepo: true,
          addedAt: 1,
        },
      ],
      threads: [
        {
          id: "t1",
          projectId: "p1",
          title: "任务流",
          provider: "antigravity",
          sandbox: false,
          turns: [],
          queuedTasks: [q1, q2],
          createdAt: 1,
          updatedAt: 2,
        },
      ],
      splitRoot: {
        type: "split",
        id: "s1",
        direction: "horizontal",
        ratio: 0.5,
        first: { type: "leaf", id: "p1", threadId: null },
        second: { type: "leaf", id: "p2", threadId: null },
      },
      focusedPaneId: "p2",
    });
    const parsed = parsePersistedWorkbenchState(raw);
    expect(parsed.threads[0].queuedTasks?.map((t) => t.id)).toEqual(["q1", "q2"]);
    expect(parsed.splitRoot).toEqual({
      type: "leaf",
      id: "pane_main",
      threadId: null,
    });
    expect(parsed.focusedPaneId).toBe("pane_main");
  });

  it("sanitizes, formats, and persists SSH remote Linux project settings", () => {
    expect(sanitizeRemoteSshConfig(null)).toBeNull();
    expect(sanitizeRemoteSshConfig({ host: "   " })).toBeNull();

    const cfg = sanitizeRemoteSshConfig({
      host: " dev-gpu ",
      user: " ubuntu ",
      port: 2222,
      identityFile: " ~/.ssh/id_ed25519 ",
      remoteAgyPath: " /usr/local/bin/agy ",
    });
    expect(cfg).toEqual({
      host: "dev-gpu",
      user: "ubuntu",
      port: 2222,
      identityFile: "~/.ssh/id_ed25519",
      remoteAgyPath: "/usr/local/bin/agy",
    });

    expect(formatRemoteSshLabel(cfg)).toBe("ubuntu@dev-gpu:2222");
    expect(
      formatRemoteSshLabel({ host: "alice@box", port: 22 })
    ).toBe("alice@box");
    expect(
      formatProjectLocation({ path: "/home/ubuntu/app", remote: cfg })
    ).toBe("ubuntu@dev-gpu:2222:/home/ubuntu/app");
    expect(
      areRemoteSshConfigsEqual(cfg, { ...cfg! })
    ).toBe(true);
    expect(
      areRemoteSshConfigsEqual(cfg, { ...cfg!, port: 22 })
    ).toBe(false);

    const raw = serializeWorkbenchStateForDisk({
      ...createEmptyWorkbenchState(),
      projects: [
        {
          id: "p_ssh",
          name: "remote-app",
          path: "/home/ubuntu/app",
          remote: cfg,
          isGitRepo: true,
          branch: "main",
          addedAt: 10,
        },
      ],
      threads: [
        {
          id: "t_ssh",
          projectId: "p_ssh",
          title: "远程开发",
          provider: "antigravity",
          sandbox: false,
          turns: [],
          createdAt: 10,
          updatedAt: 20,
        },
      ],
      activeProjectId: "p_ssh",
      activeThreadId: "t_ssh",
    });
    const parsed = parsePersistedWorkbenchState(raw);
    expect(parsed.projects[0].remote).toEqual(cfg);

    const picked = pickStartupPrewarmThread(parsed);
    expect(picked?.project.remote).toEqual(cfg);

    const localKey = buildThreadAutoConnectKey(
      parsed.threads[0],
      "/home/ubuntu/app",
      true,
      "",
      null
    );
    const remoteKey = buildThreadAutoConnectKey(
      parsed.threads[0],
      "/home/ubuntu/app",
      true,
      "",
      cfg
    );
    expect(localKey).not.toBe(remoteKey);
  });

  it("selects primary CLI quota group by active model and formats reset countdown", () => {
    const quota = {
      available: true,
      sourceLabel: "本机 agy",
      fetchedAt: 1000,
      groups: [
        {
          name: "Gemini Models",
          description: "Models within this group: Gemini Neon, Gemini Carbon",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remainingPercent: 62,
              usedPercent: 38,
              resetTime: "2026-12-27T00:44:56Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remainingPercent: 87,
              usedPercent: 13,
              resetTime: "2026-12-26T10:39:45Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remainingPercent: 90,
              usedPercent: 10,
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remainingPercent: 95,
              usedPercent: 5,
            },
          ],
        },
      ],
    };

    const geminiSummary = selectPrimaryCliQuota(quota, "Gemini Neon (High)");
    expect(geminiSummary?.group.name).toBe("Gemini Models");
    expect(geminiSummary?.compactLabel).toBe("5h 13% · 周 38%");
    expect(geminiSummary?.peakUsedPercent).toBe(38);

    const claudeSummary = selectPrimaryCliQuota(quota, "Claude Sonnet 5.5");
    expect(claudeSummary?.group.name).toBe("Claude and GPT models");
    expect(claudeSummary?.compactLabel).toBe("5h 5% · 周 10%");
    expect(claudeSummary?.peakUsedPercent).toBe(10);

    const nowMs = Date.parse("2026-12-26T09:28:00Z");
    expect(formatQuotaResetCountdown("2026-12-26T10:39:45Z", nowMs)).toBe(
      "1小时12分后重置"
    );
    expect(formatQuotaResetCountdown("2026-12-27T00:44:56Z", nowMs)).toBe(
      "15小时17分后重置"
    );
    expect(formatQuotaResetCountdown("2026-12-26T09:28:20Z", nowMs)).toBe(
      "即将重置"
    );
  });

  it("builds folder picker tree options, breadcrumbs, and checks sibling duplicates", () => {
    const folders = [
      { id: "f_b", name: "shuaixi", parentId: null, createdAt: 2 },
      { id: "f_a", name: "note", parentId: null, createdAt: 1 },
      { id: "f_sub", name: "frontend", parentId: "f_b", createdAt: 3 },
      { id: "f_leaf", name: "ui", parentId: "f_sub", createdAt: 4 },
    ];

    const opts = buildFolderTreeOptions(folders);
    expect(opts.map((o) => `${o.depth}:${o.pathLabel}`)).toEqual([
      "0:note",
      "0:shuaixi",
      "1:shuaixi / frontend",
      "2:shuaixi / frontend / ui",
    ]);

    expect(getFolderBreadcrumbPath(folders, null)).toBe("根目录");
    expect(getFolderBreadcrumbPath(folders, "f_missing")).toBe("根目录");
    expect(getFolderBreadcrumbPath(folders, "f_leaf")).toBe(
      "根目录 / shuaixi / frontend / ui"
    );

    expect(hasDuplicateSiblingFolder(folders, null, "  NOTE ")).toBe(true);
    expect(hasDuplicateSiblingFolder(folders, "f_b", "note")).toBe(false);
    expect(hasDuplicateSiblingFolder(folders, "f_b", "Frontend")).toBe(true);
    expect(hasDuplicateSiblingFolder(folders, "f_b", "   ")).toBe(false);
  });

  it("compacts historical tool call payloads on persistence and branch fork while keeping recent details", () => {
    const huge = "x".repeat(5000);
    const makeAssistantTurn = (id: string) => ({
      id,
      role: "assistant" as const,
      content: `reply ${id}`,
      thought: "t".repeat(7000),
      toolCalls: [
        {
          toolCallId: `${id}_tc1`,
          name: "read_file",
          toolKind: "read",
          status: "completed",
          title: `Read ${id}.ts`,
          path: `src/${id}.ts`,
          rawInput: huge,
          outputText: huge,
          diff: { path: `src/${id}.ts`, old_text: huge, new_text: huge },
        },
      ],
    });

    const thread = {
      id: "thr_big",
      projectId: "p1",
      title: "大型对话",
      provider: "antigravity" as const,
      sandbox: false,
      turns: [
        { id: "u1", role: "user" as const, content: "q1" },
        makeAssistantTurn("a1"), // historical (older than last 2 assistant turns)
        { id: "u2", role: "user" as const, content: "q2" },
        makeAssistantTurn("a2"), // recent #2
        { id: "u3", role: "user" as const, content: "q3" },
        makeAssistantTurn("a3"), // recent #1
      ],
      createdAt: 1,
      updatedAt: 2,
    };

    const compacted = compactThreadForPersistence(thread);
    // Older historical assistant turn drops bulky rawInput/outputText/diff while keeping step metadata
    const oldTool = compacted.turns[1].toolCalls?.[0];
    expect(oldTool).toEqual({
      toolCallId: "a1_tc1",
      name: "read_file",
      toolKind: "read",
      status: "completed",
      title: "Read a1.ts",
      path: "src/a1.ts",
    });
    expect(compacted.turns[1].thought?.length).toBe(2500);

    // Last 2 assistant turns preserve bounded tool details
    const recentTool = compacted.turns[5].toolCalls?.[0];
    expect(recentTool?.rawInput?.length).toBe(600);
    expect(recentTool?.outputText?.length).toBe(1000);
    expect(recentTool?.diff?.old_text?.length).toBe(1200);
    expect(recentTool?.diff?.new_text?.length).toBe(1200);
    expect(compacted.turns[5].thought?.length).toBe(6000);

    // Forked branch strips bulky inherited tool outputs/diffs immediately
    const forked = createForkedBranchThread(thread, [thread], "thr_fork", 99);
    expect(forked.turns[5].toolCalls?.[0]).toEqual({
      toolCallId: "a3_tc1",
      name: "read_file",
      toolKind: "read",
      status: "completed",
      title: "Read a3.ts",
      path: "src/a3.ts",
    });
    expect(forked.turns[5].content).toBe("reply a3");
  });

  it("splits streaming Markdown into fence-aware stable blocks without breaking code blocks", () => {
    expect(splitMarkdownIntoStableBlocks("")).toEqual([]);

    const md = [
      "# Title",
      "",
      "First paragraph line 1",
      "First paragraph line 2",
      "",
      "```ts",
      "const a = 1;",
      "",
      "const b = 2;",
      "```",
      "",
      "~~~bash",
      "echo hi",
      "",
      "echo bye",
      "~~~",
      "",
      "Trailing active paragraph",
    ].join("\n");

    const blocks = splitMarkdownIntoStableBlocks(md);
    expect(blocks).toEqual([
      "# Title",
      "First paragraph line 1\nFirst paragraph line 2",
      "```ts\nconst a = 1;\n\nconst b = 2;\n```",
      "~~~bash\necho hi\n\necho bye\n~~~",
      "Trailing active paragraph",
    ]);

    // Unclosed streaming code fence stays intact as a single trailing block
    const unclosed = "Intro\n\n```rust\nfn main() {\n\n  println!(\"hi\");";
    expect(splitMarkdownIntoStableBlocks(unclosed)).toEqual([
      "Intro",
      "```rust\nfn main() {\n\n  println!(\"hi\");",
    ]);
  });

  it("validates new project names, previews output paths, and persists defaultProjectOutputDir", () => {
    expect(validateNewProjectName("my-new-app")).toBeNull();
    expect(validateNewProjectName("  docrun_cli  ")).toBeNull();
    expect(validateNewProjectName("")).toBeTruthy();
    expect(validateNewProjectName("..")).toBeTruthy();
    expect(validateNewProjectName("a/b")).toBeTruthy();
    expect(validateNewProjectName("bad:name")).toBeTruthy();
    expect(validateNewProjectName("trailing.")).toBeTruthy();

    expect(joinProjectOutputPath("/home/deed/projects/", "demo")).toBe(
      "/home/deed/projects/demo"
    );
    expect(joinProjectOutputPath("C:\\Users\\deed\\Projects\\", "demo")).toBe(
      "C:\\Users\\deed\\Projects\\demo"
    );
    expect(joinProjectOutputPath("~/projects", "my-app")).toBe(
      "~/projects/my-app"
    );

    const parsed = parsePersistedWorkbenchState(
      JSON.stringify({
        version: 1,
        folders: [],
        projects: [],
        threads: [],
        prefs: { defaultProjectOutputDir: "/home/deed/projects" },
      })
    );
    expect(parsed.prefs.defaultProjectOutputDir).toBe("/home/deed/projects");
  });
});

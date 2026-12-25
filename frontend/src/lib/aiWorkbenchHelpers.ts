import type { AcpUsage } from "./ipc/acp";
import type { AgentProviderKind } from "./ipc/aiWorkbench";
import type { AcpChatTurn, AcpToolCallState } from "./acpHelpers";

export interface AiFolder {
  id: string;
  name: string;
  /** Parent folder id, or null for root level (supports unlimited nesting). */
  parentId: string | null;
  collapsed?: boolean;
  createdAt: number;
}

export interface AiMemoryItem {
  id: string;
  content: string;
  createdAt: number;
}

export interface AiProject {
  id: string;
  name: string;
  path: string;
  /** Optional containing folder id, or null/undefined for root level. */
  folderId?: string | null;
  /** Persistent per-project memories automatically injected on fresh CLI sessions. */
  memories?: AiMemoryItem[];
  isGitRepo: boolean;
  branch?: string | null;
  collapsed?: boolean;
  addedAt: number;
}

export interface AiThreadWorktree {
  path: string;
  branch: string;
  baseBranch?: string | null;
}

export interface AiThread {
  id: string;
  projectId: string;
  title: string;
  titleCustomized?: boolean;
  /** Original thread ID when forked via Split Right / Split Down to explore an independent branch. */
  forkedFromThreadId?: string | null;
  provider: AgentProviderKind;
  sandbox: boolean;
  /** Full-auto mode: skip/auto-approve all tool permission requests without interrupting. */
  autoApprove?: boolean;
  worktree?: AiThreadWorktree | null;
  turns: AcpChatTurn[];
  usage?: AcpUsage | null;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
}

export interface AiWorkbenchPrefs {
  defaultProvider: AgentProviderKind;
  customAcpBinary: string;
  defaultSandbox: boolean;
  defaultAutoApprove: boolean;
  showInspector: boolean;
  sidebarWidth: number;
  inspectorWidth: number;
}

export interface PersistedFloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  minimized?: boolean;
}

export interface PersistedFloatingChat extends PersistedFloatingRect {
  id: string;
  /** Currently active threadId in this floating window. */
  threadId: string;
  /** Ordered merged tab threadIds (classic QQ multi-chat window when length > 1). */
  threadIds?: string[];
}

export interface AiWorkbenchPersistedState {
  version: 1;
  folders: AiFolder[];
  projects: AiProject[];
  threads: AiThread[];
  activeProjectId: string | null;
  activeThreadId: string | null;
  prefs: AiWorkbenchPrefs;
  splitRoot?: WorkbenchSplitNode | null;
  focusedPaneId?: string | null;
  floatingChats?: PersistedFloatingChat[];
  inspectorFloating?: boolean;
  inspectorFloatRect?: PersistedFloatingRect | null;
}

export interface AiContextAttachment {
  id: string;
  kind: "file" | "vault_note";
  label: string;
  relPath: string;
  content?: string;
}

export interface WorkbenchSlashCommand {
  command: string;
  title: string;
  description: string;
  action: "prompt" | "mode_plan" | "new_thread" | "clear_view";
  promptTemplate?: string;
}

export const WORKBENCH_SLASH_COMMANDS: WorkbenchSlashCommand[] = [
  {
    command: "/review",
    title: "审查当前 Git 变更",
    description: "让 Agent 检查当前工作区未提交的 Diff，指出潜在 Bug 与优化建议",
    action: "prompt",
    promptTemplate:
      "请查看当前工作区的 git status 和 git diff，逐文件做一次严谨的 Code Review，重点指出潜在 Bug、边界条件、安全隐患和可改进点。",
  },
  {
    command: "/explain",
    title: "解释项目架构或选中文件",
    description: "梳理目录结构、关键模块职责与数据流",
    action: "prompt",
    promptTemplate:
      "请结合当前上下文和项目代码，清晰解释整体架构、核心模块职责和关键执行链路。",
  },
  {
    command: "/fix",
    title: "定位并修复问题",
    description: "运行测试或诊断报错，自动给出并应用修复",
    action: "prompt",
    promptTemplate:
      "请运行项目的测试/构建检查，定位报错根因并直接给出干净可靠的修复方案。",
  },
  {
    command: "/tests",
    title: "补充单元测试",
    description: "针对最近改动的核心逻辑编写边界用例并运行验证",
    action: "prompt",
    promptTemplate:
      "请检查当前工作区最近的改动，为核心逻辑补充高价值的单元测试，并运行测试确认全部通过。",
  },
  {
    command: "/plan",
    title: "切换至仅规划模式（Plan）",
    description: "先只读调研和输出设计方案，不直接修改文件",
    action: "mode_plan",
  },
  {
    command: "/new",
    title: "新建对话线程",
    description: "在当前项目下开启一条全新的独立线程",
    action: "new_thread",
  },
  {
    command: "/clear",
    title: "清空当前线程视图",
    description: "清除当前线程的历史消息记录并重置会话",
    action: "clear_view",
  },
];

export const DEFAULT_WORKBENCH_PREFS: AiWorkbenchPrefs = {
  defaultProvider: "antigravity",
  customAcpBinary: "",
  defaultSandbox: false,
  defaultAutoApprove: true,
  showInspector: true,
  sidebarWidth: 264,
  inspectorWidth: 360,
};

export const LOCAL_STORAGE_FALLBACK_KEY = "docrun_ai_workbench_state_v1";

export function createEmptyWorkbenchState(): AiWorkbenchPersistedState {
  return {
    version: 1,
    folders: [],
    projects: [],
    threads: [],
    activeProjectId: null,
    activeThreadId: null,
    prefs: { ...DEFAULT_WORKBENCH_PREFS },
  };
}

function sanitizeSplitNode(
  raw: unknown,
  validThreadIds: Set<string>,
  fallbackThreadId: string | null
): WorkbenchSplitNode | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === "leaf" && typeof obj.id === "string") {
    const tid =
      obj.threadId === null
        ? null
        : typeof obj.threadId === "string" && validThreadIds.has(obj.threadId)
          ? obj.threadId
          : fallbackThreadId;
    return { type: "leaf", id: obj.id, threadId: tid };
  }
  if (
    obj.type === "split" &&
    typeof obj.id === "string" &&
    (obj.direction === "horizontal" || obj.direction === "vertical")
  ) {
    const first = sanitizeSplitNode(obj.first, validThreadIds, fallbackThreadId);
    const second = sanitizeSplitNode(obj.second, validThreadIds, fallbackThreadId);
    if (!first && !second) return null;
    if (!first) return second;
    if (!second) return first;
    const rawRatio = typeof obj.ratio === "number" && Number.isFinite(obj.ratio) ? obj.ratio : 0.5;
    return {
      type: "split",
      id: obj.id,
      direction: obj.direction,
      ratio: Math.max(0.2, Math.min(0.8, rawRatio)),
      first,
      second,
    };
  }
  return null;
}

/** Collapse any empty leaf panes inside a multi-pane split tree so empty placeholder splits never linger. */
export function pruneEmptySplitPanes(node: WorkbenchSplitNode): WorkbenchSplitNode {
  if (node.type === "leaf") return node;
  const first = pruneEmptySplitPanes(node.first);
  const second = pruneEmptySplitPanes(node.second);
  const firstEmpty = first.type === "leaf" && first.threadId === null;
  const secondEmpty = second.type === "leaf" && second.threadId === null;
  if (firstEmpty && secondEmpty) {
    return first;
  }
  if (firstEmpty) return second;
  if (secondEmpty) return first;
  return { ...node, first, second };
}

function sanitizeFloatingRect(raw: unknown): PersistedFloatingRect | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.x !== "number" ||
    typeof r.y !== "number" ||
    typeof r.width !== "number" ||
    typeof r.height !== "number"
  ) {
    return null;
  }
  return {
    x: Math.max(8, Math.round(r.x)),
    y: Math.max(48, Math.round(r.y)),
    width: Math.max(360, Math.round(r.width)),
    height: Math.max(300, Math.round(r.height)),
    zIndex: typeof r.zIndex === "number" && Number.isFinite(r.zIndex) ? r.zIndex : 60,
    minimized: Boolean(r.minimized),
  };
}

export function parsePersistedWorkbenchState(
  raw: string | null | undefined
): AiWorkbenchPersistedState {
  if (!raw || !raw.trim()) return createEmptyWorkbenchState();
  try {
    const parsed = JSON.parse(raw) as Partial<AiWorkbenchPersistedState>;
    const folders = Array.isArray(parsed.folders)
      ? parsed.folders.filter(
          (f): f is AiFolder =>
            Boolean(f && typeof f.id === "string" && typeof f.name === "string")
        )
      : [];
    const folderIds = new Set(folders.map((f) => f.id));
    const sanitizedFolders = folders.map((f) => ({
      ...f,
      parentId: f.parentId && folderIds.has(f.parentId) && f.parentId !== f.id ? f.parentId : null,
    }));
    const projects = Array.isArray(parsed.projects)
      ? parsed.projects
          .filter(
            (p): p is AiProject =>
              Boolean(p && typeof p.id === "string" && typeof p.path === "string")
          )
          .map((p) => ({
            ...p,
            folderId: p.folderId && folderIds.has(p.folderId) ? p.folderId : null,
          }))
      : [];
    const threads = Array.isArray(parsed.threads)
      ? parsed.threads.filter(
          (t): t is AiThread =>
            Boolean(
              t &&
                typeof t.id === "string" &&
                typeof t.projectId === "string" &&
                Array.isArray(t.turns)
            )
        )
      : [];
    const prefs: AiWorkbenchPrefs = {
      ...DEFAULT_WORKBENCH_PREFS,
      ...(parsed.prefs ?? {}),
    };
    const validThreadIds = new Set(threads.map((t) => t.id));
    const activeThreadId =
      typeof parsed.activeThreadId === "string" &&
      validThreadIds.has(parsed.activeThreadId)
        ? parsed.activeThreadId
        : threads[0]?.id ?? null;

    const splitRoot = sanitizeSplitNode(
      parsed.splitRoot,
      validThreadIds,
      activeThreadId
    );
    const leafIds = splitRoot ? new Set(listLeafPanes(splitRoot).map((l) => l.id)) : null;
    const focusedPaneId =
      typeof parsed.focusedPaneId === "string" && leafIds?.has(parsed.focusedPaneId)
        ? parsed.focusedPaneId
        : splitRoot
          ? listLeafPanes(splitRoot)[0]?.id ?? null
          : null;

    const floatingChats: PersistedFloatingChat[] = Array.isArray(parsed.floatingChats)
      ? parsed.floatingChats
          .map((item): PersistedFloatingChat | null => {
            if (!item || typeof item !== "object") return null;
            const rec = item as unknown as Record<string, unknown>;
            if (typeof rec.id !== "string") return null;
            const rawIds: string[] = [];
            if (Array.isArray(rec.threadIds)) {
              for (const tid of rec.threadIds) {
                if (typeof tid === "string" && validThreadIds.has(tid) && !rawIds.includes(tid)) {
                  rawIds.push(tid);
                }
              }
            }
            if (
              typeof rec.threadId === "string" &&
              validThreadIds.has(rec.threadId) &&
              !rawIds.includes(rec.threadId)
            ) {
              rawIds.unshift(rec.threadId);
            }
            if (rawIds.length === 0) return null;
            const activeTid =
              typeof rec.threadId === "string" && rawIds.includes(rec.threadId)
                ? rec.threadId
                : rawIds[0];
            const rect = sanitizeFloatingRect(rec);
            if (!rect) return null;
            return {
              id: rec.id,
              threadId: activeTid,
              threadIds: rawIds,
              ...rect,
            };
          })
          .filter((x): x is PersistedFloatingChat => x !== null)
      : [];

    const inspectorFloatRect = sanitizeFloatingRect(parsed.inspectorFloatRect);

    return {
      version: 1,
      folders: sanitizedFolders,
      projects,
      threads,
      activeProjectId:
        typeof parsed.activeProjectId === "string"
          ? parsed.activeProjectId
          : projects[0]?.id ?? null,
      activeThreadId,
      prefs,
      splitRoot,
      focusedPaneId,
      floatingChats,
      inspectorFloating: Boolean(parsed.inspectorFloating),
      inspectorFloatRect,
    };
  } catch {
    return createEmptyWorkbenchState();
  }
}

/** Check whether `candidateParentId` is equal to `folderId` or nested inside `folderId`'s subtree. */
export function isDescendantFolder(
  folders: AiFolder[],
  candidateParentId: string | null,
  folderId: string
): boolean {
  if (!candidateParentId) return false;
  if (candidateParentId === folderId) return true;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const visited = new Set<string>();
  let cursor: string | null = candidateParentId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    if (cursor === folderId) return true;
    cursor = byId.get(cursor)?.parentId ?? null;
  }
  return false;
}

/** Delete a folder while safely promoting its direct child folders & projects to its parent. */
export function deleteFolderPromotingChildren(
  state: AiWorkbenchPersistedState,
  folderId: string
): AiWorkbenchPersistedState {
  const target = state.folders.find((f) => f.id === folderId);
  if (!target) return state;
  const promotedParent = target.parentId ?? null;
  return {
    ...state,
    folders: state.folders
      .filter((f) => f.id !== folderId)
      .map((f) =>
        f.parentId === folderId ? { ...f, parentId: promotedParent } : f
      ),
    projects: state.projects.map((p) =>
      p.folderId === folderId ? { ...p, folderId: promotedParent } : p
    ),
  };
}

/** Count all projects recursively contained inside a folder subtree. */
export function countProjectsInFolderSubtree(
  folders: AiFolder[],
  projects: AiProject[],
  folderId: string
): number {
  const subtreeIds = new Set<string>([folderId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (f.parentId && subtreeIds.has(f.parentId) && !subtreeIds.has(f.id)) {
        subtreeIds.add(f.id);
        changed = true;
      }
    }
  }
  return projects.filter((p) => p.folderId && subtreeIds.has(p.folderId)).length;
}

/** Trim oversized tool outputs before saving state to disk so load/save stays snappy. */
export function serializeWorkbenchStateForDisk(
  state: AiWorkbenchPersistedState
): string {
  const prunedThreads = state.threads.slice(0, 120).map((t) => ({
    ...t,
    turns: t.turns.slice(-120).map((turn) => ({
      ...turn,
      thought: turn.thought ? turn.thought.slice(0, 8000) : undefined,
      toolCalls: turn.toolCalls?.map((tc) => ({
        ...tc,
        rawInput: tc.rawInput?.slice(0, 1500),
        outputText: tc.outputText?.slice(0, 3000),
        diff: tc.diff
          ? {
              path: tc.diff.path,
              old_text: tc.diff.old_text?.slice(0, 4000),
              new_text: tc.diff.new_text?.slice(0, 4000),
            }
          : undefined,
      })),
    })),
  }));

  return JSON.stringify({
    ...state,
    threads: prunedThreads,
  });
}

export function deriveThreadTitle(prompt: string): string {
  const firstLine =
    prompt
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "新对话";
  const cleaned = firstLine.replace(/^[#>*`\-/\s]+/, "").trim();
  if (!cleaned) return "新对话";
  return cleaned.length > 36 ? `${cleaned.slice(0, 36)}…` : cleaned;
}

/**
 * Build an automatic memory + prior-turn continuity preamble injected ONLY on the
 * first turn of a freshly spawned CLI session (e.g. brand-new thread or after app restart).
 */
export function buildSessionContinuityPreamble(
  projectMemories: AiMemoryItem[] | undefined,
  priorTurns: AcpChatTurn[]
): string {
  const sections: string[] = [];

  const validMemories = (projectMemories ?? []).filter(
    (m) => m.content && m.content.trim().length > 0
  );
  if (validMemories.length > 0) {
    sections.push(
      [
        "[项目持久记忆（请在本次会话中始终遵守）]",
        ...validMemories.map((m, i) => `${i + 1}. ${m.content.trim()}`),
      ].join("\n")
    );
  }

  const nonEmptyPrior = priorTurns.filter((t) => t.content.trim().length > 0);
  if (nonEmptyPrior.length > 0) {
    const recent = nonEmptyPrior.slice(-8);
    const lines: string[] = [
      "[历史对话上下文恢复（软件重启后自动续接，供延续之前的工作）]",
    ];
    let budget = 7500;
    for (const turn of recent) {
      const roleLabel = turn.role === "user" ? "用户" : "助手";
      const snippet =
        turn.content.length > 1400
          ? `${turn.content.slice(0, 1400)}…(已节略)`
          : turn.content;
      if (budget <= 0) break;
      const entry = `- ${roleLabel}：${snippet}`;
      lines.push(entry.slice(0, budget));
      budget -= entry.length;
    }
    sections.push(lines.join("\n"));
  }

  return sections.join("\n\n");
}

/** Assemble user prompt together with explicit `@file` and `@当前笔记` context chips. */
export function buildWorkbenchPrompt(
  userPrompt: string,
  attachments: AiContextAttachment[],
  sessionPreamble?: string
): string {
  const trimmed = userPrompt.trim();
  const blocks: string[] = [];

  if (sessionPreamble && sessionPreamble.trim()) {
    blocks.push(sessionPreamble.trim());
  }

  for (const att of attachments) {
    if (att.kind === "vault_note") {
      blocks.push(
        [
          `[引用 DocRun 笔记: ${att.relPath}]`,
          att.content?.trim()
            ? `\`\`\`markdown\n${att.content.slice(0, 16000)}\n\`\`\``
            : "(笔记内容为空)",
        ].join("\n")
      );
    } else {
      blocks.push(
        [
          `[引用项目文件: ${att.relPath}]`,
          att.content !== undefined
            ? `\`\`\`\n${att.content.slice(0, 24000)}\n\`\`\``
            : "(请直接从工作区读取该文件)",
        ].join("\n")
      );
    }
  }

  if (blocks.length === 0) return trimmed;
  return [...blocks, "", "[用户指令]", trimmed].join("\n");
}

/** Detect an active `@query` or `/command` trigger right before the caret. */
export function detectComposerTrigger(
  text: string,
  caretPos: number
):
  | { type: "mention"; query: string; start: number; end: number }
  | { type: "slash"; query: string; start: number; end: number }
  | null {
  const before = text.slice(0, caretPos);
  // Slash command only at the very start of input (single token)
  const slashMatch = before.match(/^\/([a-zA-Z0-9_-]*)$/);
  if (slashMatch) {
    return {
      type: "slash",
      query: slashMatch[1].toLowerCase(),
      start: 0,
      end: caretPos,
    };
  }
  // @mention preceded by start-of-string or whitespace
  const mentionMatch = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (mentionMatch) {
    const query = mentionMatch[1];
    const start = caretPos - query.length - 1;
    return {
      type: "mention",
      query,
      start,
      end: caretPos,
    };
  }
  return null;
}

export interface UnifiedDiffLine {
  kind: "meta" | "hunk" | "add" | "del" | "ctx";
  text: string;
  oldLine?: number;
  newLine?: number;
}

/** Parse a standard Git Unified Diff into structured line objects with old/new line numbers. */
export function parseUnifiedDiff(raw: string): UnifiedDiffLine[] {
  if (!raw) return [];
  const out: UnifiedDiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;

  for (const line of raw.split(/\r?\n/)) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode") ||
      line.startsWith("deleted file mode")
    ) {
      out.push({ kind: "meta", text: line });
      continue;
    }
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldNum = parseInt(hunk[1], 10);
      newNum = parseInt(hunk[2], 10);
      out.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      out.push({ kind: "add", text: line.slice(1), newLine: newNum });
      newNum += 1;
      continue;
    }
    if (line.startsWith("-")) {
      out.push({ kind: "del", text: line.slice(1), oldLine: oldNum });
      oldNum += 1;
      continue;
    }
    if (line.startsWith(" ")) {
      out.push({
        kind: "ctx",
        text: line.slice(1),
        oldLine: oldNum,
        newLine: newNum,
      });
      oldNum += 1;
      newNum += 1;
      continue;
    }
    if (line.length > 0) {
      out.push({ kind: "meta", text: line });
    }
  }
  return out;
}

export type WorkbenchSplitDirection = "horizontal" | "vertical";

export type WorkbenchSplitNode =
  | {
      type: "leaf";
      id: string;
      threadId: string | null;
    }
  | {
      type: "split";
      id: string;
      direction: WorkbenchSplitDirection;
      /** Fraction [0.2, 0.8] allocated to `first`. */
      ratio: number;
      first: WorkbenchSplitNode;
      second: WorkbenchSplitNode;
    };

export function listLeafPanes(
  node: WorkbenchSplitNode
): Array<{ id: string; threadId: string | null }> {
  if (node.type === "leaf") {
    return [{ id: node.id, threadId: node.threadId }];
  }
  return [...listLeafPanes(node.first), ...listLeafPanes(node.second)];
}

export function splitPaneInTree(
  node: WorkbenchSplitNode,
  targetPaneId: string,
  direction: WorkbenchSplitDirection,
  splitId: string,
  newPaneId: string,
  newThreadId: string | null
): WorkbenchSplitNode {
  if (node.type === "leaf") {
    if (node.id !== targetPaneId) return node;
    return {
      type: "split",
      id: splitId,
      direction,
      ratio: 0.5,
      first: node,
      second: {
        type: "leaf",
        id: newPaneId,
        threadId: newThreadId,
      },
    };
  }
  return {
    ...node,
    first: splitPaneInTree(
      node.first,
      targetPaneId,
      direction,
      splitId,
      newPaneId,
      newThreadId
    ),
    second: splitPaneInTree(
      node.second,
      targetPaneId,
      direction,
      splitId,
      newPaneId,
      newThreadId
    ),
  };
}

export function closePaneInTree(
  node: WorkbenchSplitNode,
  targetPaneId: string
): WorkbenchSplitNode | null {
  if (node.type === "leaf") {
    return node.id === targetPaneId ? null : node;
  }
  const nextFirst = closePaneInTree(node.first, targetPaneId);
  const nextSecond = closePaneInTree(node.second, targetPaneId);
  if (!nextFirst && !nextSecond) return null;
  if (!nextFirst) return nextSecond;
  if (!nextSecond) return nextFirst;
  return { ...node, first: nextFirst, second: nextSecond };
}

export function setPaneThreadInTree(
  node: WorkbenchSplitNode,
  targetPaneId: string,
  threadId: string | null
): WorkbenchSplitNode {
  if (node.type === "leaf") {
    return node.id === targetPaneId ? { ...node, threadId } : node;
  }
  return {
    ...node,
    first: setPaneThreadInTree(node.first, targetPaneId, threadId),
    second: setPaneThreadInTree(node.second, targetPaneId, threadId),
  };
}

export function updateSplitRatioInTree(
  node: WorkbenchSplitNode,
  splitId: string,
  ratio: number
): WorkbenchSplitNode {
  if (node.type === "leaf") return node;
  const clamped = Math.max(0.2, Math.min(0.8, ratio));
  if (node.id === splitId) {
    return { ...node, ratio: clamped };
  }
  return {
    ...node,
    first: updateSplitRatioInTree(node.first, splitId, clamped),
    second: updateSplitRatioInTree(node.second, splitId, clamped),
  };
}

export function replaceDeletedThreadInTree(
  node: WorkbenchSplitNode,
  deletedThreadId: string,
  fallbackThreadId: string | null
): WorkbenchSplitNode {
  if (node.type === "leaf") {
    return node.threadId === deletedThreadId
      ? { ...node, threadId: fallbackThreadId }
      : node;
  }
  return {
    ...node,
    first: replaceDeletedThreadInTree(
      node.first,
      deletedThreadId,
      fallbackThreadId
    ),
    second: replaceDeletedThreadInTree(
      node.second,
      deletedThreadId,
      fallbackThreadId
    ),
  };
}

/**
 * Fork a new independent conversation branch from `source` so splitting right/down
 * inherits full conversation history & context while diverging cleanly on its own CLI session.
 */
export function createForkedBranchThread(
  source: AiThread,
  existingThreads: AiThread[],
  newId: string,
  now = Date.now()
): AiThread {
  const baseTitle = source.title.replace(/\s*·\s*分支\s*\d+\s*$/, "").trim() || source.title;
  const branchPrefix = `${baseTitle} · 分支 `;
  let maxBranchNum = 0;
  for (const t of existingThreads) {
    if (t.projectId !== source.projectId) continue;
    if (t.title.startsWith(branchPrefix)) {
      const n = Number.parseInt(t.title.slice(branchPrefix.length).trim(), 10);
      if (Number.isFinite(n) && n > maxBranchNum) {
        maxBranchNum = n;
      }
    }
  }
  const branchNum = maxBranchNum + 1;

  const clonedTurns: AcpChatTurn[] = source.turns.map((turn, idx) => ({
    ...turn,
    id: `${newId}_t${idx}`,
    toolCalls: turn.toolCalls
      ? turn.toolCalls.map((tc) => ({
          ...tc,
          diff: tc.diff ? { ...tc.diff } : tc.diff,
        }))
      : undefined,
  }));

  return {
    id: newId,
    projectId: source.projectId,
    title: `${baseTitle} · 分支 ${branchNum}`,
    titleCustomized: true,
    forkedFromThreadId: source.id,
    provider: source.provider,
    sandbox: source.sandbox,
    autoApprove: source.autoApprove,
    worktree: null,
    turns: clonedTurns,
    usage: source.usage ? { ...source.usage } : null,
    createdAt: now,
    updatedAt: now,
    pinned: false,
  };
}

/** Collect all tool calls across a thread's assistant turns for the Activity Inspector. */
export function collectThreadToolCalls(turns: AcpChatTurn[]): AcpToolCallState[] {
  const list: AcpToolCallState[] = [];
  for (const turn of turns) {
    if (turn.toolCalls && turn.toolCalls.length > 0) {
      list.push(...turn.toolCalls);
    }
  }
  return list;
}

/** Return the normalized, deduplicated tab list for a floating chat window. */
export function getFloatingWindowThreadIds(win: PersistedFloatingChat): string[] {
  const list: string[] = [];
  if (Array.isArray(win.threadIds)) {
    for (const tid of win.threadIds) {
      if (tid && !list.includes(tid)) list.push(tid);
    }
  }
  if (win.threadId && !list.includes(win.threadId)) {
    list.unshift(win.threadId);
  }
  return list;
}

/** Hit-test the topmost floating chat window (excluding `excludeWinId`) under `(clientX, clientY)`. */
export function findMergeTargetFloatingWindow(
  windows: PersistedFloatingChat[],
  excludeWinId: string,
  clientX: number,
  clientY: number
): string | null {
  let bestId: string | null = null;
  let bestZ = -Infinity;
  for (const w of windows) {
    if (w.id === excludeWinId) continue;
    const width = w.minimized ? 280 : w.width;
    const height = w.minimized ? 44 : w.height;
    if (
      clientX >= w.x &&
      clientX <= w.x + width &&
      clientY >= w.y &&
      clientY <= w.y + height
    ) {
      if (w.zIndex > bestZ) {
        bestZ = w.zIndex;
        bestId = w.id;
      }
    }
  }
  return bestId;
}

/** Merge all tabs from `sourceWinId` into `targetWinId` (classic QQ multi-chat merge). */
export function mergeFloatingChatWindows(
  windows: PersistedFloatingChat[],
  sourceWinId: string,
  targetWinId: string,
  nextZ: number
): PersistedFloatingChat[] {
  if (sourceWinId === targetWinId) return windows;
  const source = windows.find((w) => w.id === sourceWinId);
  const target = windows.find((w) => w.id === targetWinId);
  if (!source || !target) return windows;

  const targetTabs = getFloatingWindowThreadIds(target);
  const sourceTabs = getFloatingWindowThreadIds(source);
  const mergedTabs = [...targetTabs];
  for (const tid of sourceTabs) {
    if (!mergedTabs.includes(tid)) mergedTabs.push(tid);
  }

  // Give merged QQ multi-tab window enough width for the left vertical session bar
  const expandedWidth =
    targetTabs.length === 1 && mergedTabs.length > 1
      ? Math.max(target.width, 660)
      : target.width;

  return windows
    .filter((w) => w.id !== sourceWinId)
    .map((w) =>
      w.id === targetWinId
        ? {
            ...w,
            threadId: source.threadId,
            threadIds: mergedTabs,
            width: expandedWidth,
            minimized: false,
            zIndex: nextZ,
          }
        : w
    );
}

/** Remove one tab from a floating window (closing the window if no tabs remain). */
export function removeThreadFromFloatingWindow(
  windows: PersistedFloatingChat[],
  winId: string,
  threadId: string
): PersistedFloatingChat[] {
  const out: PersistedFloatingChat[] = [];
  for (const w of windows) {
    if (w.id !== winId) {
      out.push(w);
      continue;
    }
    const tabs = getFloatingWindowThreadIds(w);
    const idx = tabs.indexOf(threadId);
    if (idx === -1) {
      out.push(w);
      continue;
    }
    const nextTabs = tabs.filter((t) => t !== threadId);
    if (nextTabs.length === 0) continue;
    const nextActive =
      w.threadId === threadId
        ? nextTabs[Math.min(idx, nextTabs.length - 1)]
        : w.threadId;
    out.push({
      ...w,
      threadId: nextActive,
      threadIds: nextTabs,
    });
  }
  return out;
}

/** Tear a single tab out of a merged floating window into a new independent floating window. */
export function detachThreadFromFloatingWindow(
  windows: PersistedFloatingChat[],
  sourceWinId: string,
  threadId: string,
  newWinId: string,
  pos: { x: number; y: number },
  nextZ: number
): PersistedFloatingChat[] {
  const source = windows.find((w) => w.id === sourceWinId);
  if (!source) return windows;
  const sourceTabs = getFloatingWindowThreadIds(source);
  if (sourceTabs.length <= 1 || !sourceTabs.includes(threadId)) {
    return windows;
  }
  const withoutTab = removeThreadFromFloatingWindow(windows, sourceWinId, threadId);
  const detached: PersistedFloatingChat = {
    id: newWinId,
    threadId,
    threadIds: [threadId],
    x: pos.x,
    y: pos.y,
    width: Math.min(560, Math.max(460, source.width - 140)),
    height: source.height,
    zIndex: nextZ,
    minimized: false,
  };
  return [...withoutTab, detached];
}

/** Move a single tab from `sourceWinId` into another floating window `targetWinId`. */
export function moveThreadBetweenFloatingWindows(
  windows: PersistedFloatingChat[],
  sourceWinId: string,
  threadId: string,
  targetWinId: string,
  nextZ: number
): PersistedFloatingChat[] {
  if (sourceWinId === targetWinId) return windows;
  const source = windows.find((w) => w.id === sourceWinId);
  const target = windows.find((w) => w.id === targetWinId);
  if (!source || !target) return windows;
  const sourceTabs = getFloatingWindowThreadIds(source);
  if (!sourceTabs.includes(threadId)) return windows;

  const afterRemove = removeThreadFromFloatingWindow(windows, sourceWinId, threadId);
  return afterRemove.map((w) => {
    if (w.id !== targetWinId) return w;
    const prevTabs = getFloatingWindowThreadIds(w);
    const nextTabs = prevTabs.includes(threadId)
      ? prevTabs
      : [...prevTabs, threadId];
    const expandedWidth =
      prevTabs.length === 1 && nextTabs.length > 1
        ? Math.max(w.width, 660)
        : w.width;
    return {
      ...w,
      threadId,
      threadIds: nextTabs,
      width: expandedWidth,
      minimized: false,
      zIndex: nextZ,
    };
  });
}

/** Remove deleted threads across all floating windows, dropping empty windows automatically. */
export function removeThreadsFromAllFloatingWindows(
  windows: PersistedFloatingChat[],
  deletedThreadIds: Set<string>
): PersistedFloatingChat[] {
  const out: PersistedFloatingChat[] = [];
  for (const w of windows) {
    const remaining = getFloatingWindowThreadIds(w).filter(
      (tid) => !deletedThreadIds.has(tid)
    );
    if (remaining.length === 0) continue;
    const nextActive = remaining.includes(w.threadId) ? w.threadId : remaining[0];
    out.push({
      ...w,
      threadId: nextActive,
      threadIds: remaining,
    });
  }
  return out;
}

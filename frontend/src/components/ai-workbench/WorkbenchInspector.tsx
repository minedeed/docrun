import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileDiff,
  FilePlus2,
  GitBranch,
  GitMerge,
  Loader2,
  PictureInPicture2,
  Plus,
  RefreshCw,
  RotateCcw,
  Terminal,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import {
  aiWbGitChanges,
  aiWbGitFileDiff,
  aiWbGitRevertFile,
  aiWbMergeWorktree,
  type GitChangeEntry,
  type GitChangesSnapshot,
  type RemoteSshConfig,
} from "../../lib/ipc";
import type { AcpToolCallState } from "../../lib/acpHelpers";
import {
  parseUnifiedDiff,
  type AiMemoryItem,
  type AiThreadWorktree,
} from "../../lib/aiWorkbenchHelpers";

interface WorkbenchInspectorProps {
  repoPath: string | null;
  cwd: string | null;
  remote?: RemoteSshConfig | null;
  worktree?: AiThreadWorktree | null;
  memories: AiMemoryItem[];
  toolCalls: AcpToolCallState[];
  refreshNonce: number;
  onAddMemory: (content: string) => void;
  onDeleteMemory: (id: string) => void;
  onWorktreeMerged?: (cleanedUp: boolean) => void;
  onPopOutFloat?: () => void;
  onSaveDiffAsNote?: (title: string, content: string) => void;
  onNotify: (msg: string) => void;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  M: { label: "M", cls: "bg-amber-500/20 text-amber-300 border-amber-500/35" },
  A: { label: "A", cls: "bg-emerald-500/20 text-emerald-300 border-emerald-500/35" },
  D: { label: "D", cls: "bg-rose-500/20 text-rose-300 border-rose-500/35" },
  R: { label: "R", cls: "bg-sky-500/20 text-sky-300 border-sky-500/35" },
  "?": { label: "U", cls: "bg-emerald-500/15 text-emerald-200 border-emerald-500/30" },
  U: { label: "!", cls: "bg-rose-500/25 text-rose-200 border-rose-500/50" },
};

function WorkbenchInspectorImpl({
  repoPath,
  cwd,
  remote,
  worktree,
  memories,
  toolCalls,
  refreshNonce,
  onAddMemory,
  onDeleteMemory,
  onWorktreeMerged,
  onPopOutFloat,
  onSaveDiffAsNote,
  onNotify,
}: WorkbenchInspectorProps) {
  const [tab, setTab] = useState<"changes" | "activity" | "memory">("changes");
  const [snapshot, setSnapshot] = useState<GitChangesSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<GitChangeEntry | null>(null);
  const [diffText, setDiffText] = useState<string>("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmRevertPath, setConfirmRevertPath] = useState<string | null>(null);
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});
  const [mergeConfirmOpen, setMergeConfirmOpen] = useState(false);
  const [mergeCleanup, setMergeCleanup] = useState(true);
  const [merging, setMerging] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState("");

  const refreshChanges = useCallback(async () => {
    if (!cwd) {
      setSnapshot(null);
      setSelectedFile(null);
      setDiffText("");
      return;
    }
    setLoading(true);
    try {
      const snap = await aiWbGitChanges(cwd, remote);
      setSnapshot(snap);
      setSelectedFile((prev) => {
        if (prev) {
          const match = snap.files.find((f) => f.path === prev.path);
          if (match) return match;
        }
        return snap.files[0] ?? null;
      });
    } catch {
      setSnapshot(null);
    } finally {
      setLoading(false);
    }
  }, [cwd, remote]);

  useEffect(() => {
    void refreshChanges();
  }, [refreshChanges, refreshNonce]);

  useEffect(() => {
    if (!cwd || !selectedFile) {
      setDiffText("");
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    void aiWbGitFileDiff(cwd, selectedFile.path, selectedFile.untracked, remote)
      .then((raw) => {
        if (!cancelled) setDiffText(raw);
      })
      .catch((err) => {
        if (!cancelled) setDiffText(`无法加载 Diff: ${String(err)}`);
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cwd, remote, selectedFile, refreshNonce]);

  const parsedDiffLines = useMemo(() => parseUnifiedDiff(diffText), [diffText]);

  const handleRevert = async (entry: GitChangeEntry) => {
    if (!cwd) return;
    try {
      await aiWbGitRevertFile(cwd, entry.path, entry.untracked, remote);
      setConfirmRevertPath(null);
      onNotify(`已还原 ${entry.path}`);
      await refreshChanges();
    } catch (err) {
      onNotify(`还原失败：${String(err)}`);
    }
  };

  const handleCopyDiff = async () => {
    if (!diffText) return;
    try {
      await navigator.clipboard.writeText(diffText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleMergeWorktree = async () => {
    if (!repoPath || !worktree) return;
    setMerging(true);
    try {
      const res = await aiWbMergeWorktree({
        repoPath,
        worktreePath: worktree.path,
        branchName: worktree.branch,
        cleanupWorktree: mergeCleanup,
        remote,
      });
      setMergeConfirmOpen(false);
      onNotify(res.summary);
      onWorktreeMerged?.(res.cleaned_up);
      await refreshChanges();
    } catch (err) {
      onNotify(`合并失败：${String(err)}`);
    } finally {
      setMerging(false);
    }
  };

  const submitMemory = () => {
    const trimmed = memoryDraft.trim();
    if (!trimmed) return;
    onAddMemory(trimmed);
    setMemoryDraft("");
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-900/70 text-slate-200">
      {/* Tabs Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2">
        <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950/70 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setTab("changes")}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
              tab === "changes"
                ? "bg-sky-500/20 font-medium text-sky-200"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <FileDiff className="h-3 w-3" />
            <span>变更</span>
            {snapshot && snapshot.files.length > 0 && (
              <span className="rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-300">
                {snapshot.files.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab("activity")}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
              tab === "activity"
                ? "bg-sky-500/20 font-medium text-sky-200"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Terminal className="h-3 w-3" />
            <span>工具</span>
            {toolCalls.length > 0 && (
              <span className="rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-300">
                {toolCalls.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab("memory")}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
              tab === "memory"
                ? "bg-sky-500/20 font-medium text-sky-200"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Brain className="h-3 w-3" />
            <span>记忆</span>
            {memories.length > 0 && (
              <span className="rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-300">
                {memories.length}
              </span>
            )}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {onPopOutFloat && (
            <button
              type="button"
              onClick={onPopOutFloat}
              className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300"
              title="将 Diff / 记忆面板弹出为悬浮窗"
            >
              <PictureInPicture2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshChanges()}
            disabled={loading || !cwd}
            className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
            title="刷新 Git 变更"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Worktree / Branch Summary Strip + One-Click Merge */}
      {(worktree || snapshot?.branch) && (
        <div className="shrink-0 border-b border-slate-800/60 bg-slate-950/40 px-3 py-1.5 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <GitBranch
                className={`h-3.5 w-3.5 shrink-0 ${
                  worktree ? "text-emerald-400" : "text-sky-400"
                }`}
              />
              <span className="truncate font-mono text-slate-300">
                {worktree ? worktree.branch : snapshot?.branch}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {snapshot &&
                (snapshot.total_additions > 0 || snapshot.total_deletions > 0) && (
                  <div className="flex items-center gap-1 font-mono text-[10.5px]">
                    <span className="text-emerald-400">
                      +{snapshot.total_additions}
                    </span>
                    <span className="text-rose-400">
                      -{snapshot.total_deletions}
                    </span>
                  </div>
                )}
              {worktree && repoPath && (
                <button
                  type="button"
                  onClick={() => setMergeConfirmOpen((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-200 transition hover:bg-emerald-500/25"
                  title="将当前 Worktree 隔离分支合并回主仓库分支"
                >
                  <GitMerge className="h-3 w-3" />
                  <span>合并回主分支</span>
                </button>
              )}
            </div>
          </div>

          {worktree && mergeConfirmOpen && (
            <div className="mt-2 space-y-2 rounded-lg border border-emerald-500/35 bg-slate-900/90 p-2.5">
              <div className="text-[11px] text-slate-200">
                将 <code className="font-mono text-emerald-300">{worktree.branch}</code>{" "}
                合并回主仓库（若有未提交改动将自动提交；遇冲突自动中止保护主分支）。
              </div>
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
                <input
                  type="checkbox"
                  checked={mergeCleanup}
                  onChange={(e) => setMergeCleanup(e.target.checked)}
                  className="rounded border-slate-700"
                />
                <span>合并成功后自动清理 Worktree 目录与临时分支</span>
              </label>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  disabled={merging}
                  onClick={() => setMergeConfirmOpen(false)}
                  className="rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={merging}
                  onClick={() => void handleMergeWorktree()}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {merging ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <GitMerge className="h-3 w-3" />
                  )}
                  <span>{merging ? "合并中…" : "确认合并"}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Body */}
      {tab === "changes" ? (
        !cwd ? (
          <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-slate-500">
            选择工作区线程后在此审阅文件 Diff
          </div>
        ) : !snapshot?.is_git_repo ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
            <FileDiff className="h-7 w-7 text-slate-600" />
            <div className="text-xs font-medium text-slate-300">
              当前目录不是 Git 仓库
            </div>
            <p className="text-[11px] leading-relaxed text-slate-500">
              你可以切换到「工具」标签页，直接审阅 Agent 在本次对话中产生的所有文件 Diff 与命令输出。
            </p>
          </div>
        ) : snapshot.files.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
            <CheckCircle2 className="h-7 w-7 text-emerald-500/60" />
            <div className="text-xs font-medium text-slate-300">工作区干净</div>
            <p className="text-[11px] text-slate-500">
              Agent 修改代码后，这里会自动列出所有变更文件与红绿 Unified Diff。
            </p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Changed Files List */}
            <div className="max-h-48 shrink-0 overflow-y-auto border-b border-slate-800/80 p-2">
              <div className="space-y-0.5">
                {snapshot.files.map((entry) => {
                  const active = selectedFile?.path === entry.path;
                  const badge = STATUS_BADGE[entry.status] ?? STATUS_BADGE.M;
                  return (
                    <div
                      key={entry.path}
                      onClick={() => {
                        setSelectedFile(entry);
                        setConfirmRevertPath(null);
                      }}
                      className={`group flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11px] transition ${
                        active
                          ? "bg-sky-500/20 text-slate-100"
                          : "text-slate-300 hover:bg-slate-800/60"
                      }`}
                    >
                      <span
                        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[9.5px] font-bold ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate font-mono"
                        title={entry.path}
                      >
                        {entry.path}
                      </span>
                      <span className="shrink-0 font-mono text-[10px]">
                        {entry.additions > 0 && (
                          <span className="text-emerald-400">+{entry.additions}</span>
                        )}
                        {entry.deletions > 0 && (
                          <span className="ml-1 text-rose-400">-{entry.deletions}</span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Selected File Unified Diff */}
            {selectedFile && (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/70 bg-slate-950/60 px-2.5 py-1.5">
                  <span
                    className="truncate font-mono text-[11px] text-slate-200"
                    title={selectedFile.path}
                  >
                    {selectedFile.path}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleCopyDiff()}
                      className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      title="复制 Diff"
                    >
                      {copied ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                    {onSaveDiffAsNote && diffText && (
                      <button
                        type="button"
                        onClick={() =>
                          onSaveDiffAsNote(
                            `Diff - ${selectedFile.path.split("/").pop() ?? "changes"}`,
                            `# ${selectedFile.path} 变更记录\n\n\`\`\`diff\n${diffText}\n\`\`\`\n`
                          )
                        }
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                        title="保存此 Diff 为 DocRun 笔记"
                      >
                        <FilePlus2 className="h-3 w-3" />
                      </button>
                    )}
                    {confirmRevertPath === selectedFile.path ? (
                      <button
                        type="button"
                        onClick={() => void handleRevert(selectedFile)}
                        className="rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-medium text-rose-200 ring-1 ring-rose-500/40 hover:bg-rose-500/35"
                      >
                        确认撤销
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRevertPath(selectedFile.path)}
                        className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                        title={
                          selectedFile.untracked
                            ? "删除此新建文件"
                            : "撤销此文件改动（git checkout）"
                        }
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-auto bg-slate-950/80 font-mono text-[10.5px] leading-5">
                  {diffLoading ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>正在加载 Diff…</span>
                    </div>
                  ) : parsedDiffLines.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-500">
                      无文本差异可展示（可能是二进制文件或仅权限变更）
                    </div>
                  ) : (
                    <div className="min-w-max py-1">
                      {parsedDiffLines.map((line, idx) => {
                        if (line.kind === "meta") {
                          return (
                            <div
                              key={idx}
                              className="px-2.5 text-slate-500"
                            >
                              {line.text}
                            </div>
                          );
                        }
                        if (line.kind === "hunk") {
                          return (
                            <div
                              key={idx}
                              className="bg-sky-500/10 px-2.5 py-0.5 text-sky-300"
                            >
                              {line.text}
                            </div>
                          );
                        }
                        const rowCls =
                          line.kind === "add"
                            ? "bg-emerald-500/12 text-emerald-200"
                            : line.kind === "del"
                              ? "bg-rose-500/12 text-rose-200"
                              : "text-slate-300";
                        const sign =
                          line.kind === "add"
                            ? "+"
                            : line.kind === "del"
                              ? "-"
                              : " ";
                        return (
                          <div key={idx} className={`flex ${rowCls}`}>
                            <span className="w-8 shrink-0 select-none pr-1.5 text-right text-slate-600">
                              {line.oldLine ?? ""}
                            </span>
                            <span className="w-8 shrink-0 select-none pr-1.5 text-right text-slate-600">
                              {line.newLine ?? ""}
                            </span>
                            <span className="w-3 shrink-0 select-none text-center opacity-70">
                              {sign}
                            </span>
                            <span className="whitespace-pre pr-3">
                              {line.text}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      ) : tab === "activity" ? (
        /* Activity / Tool Timeline Tab */
        <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
          {toolCalls.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
              <Wrench className="h-7 w-7 text-slate-600" />
              <div className="text-xs font-medium text-slate-300">
                暂无工具执行记录
              </div>
              <p className="text-[11px] text-slate-500">
                Agent 读取文件、执行终端命令或编辑代码时，所有过程会在此沉淀为可展开的时间线。
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {toolCalls.map((tool, i) => {
                const key = `${tool.toolCallId}-${i}`;
                const expanded = Boolean(expandedToolIds[key]);
                const isDone = tool.status === "completed" || tool.status === "done";
                const isFailed = tool.status === "failed" || tool.status === "error";
                const isRunning = !isDone && !isFailed;
                return (
                  <div
                    key={key}
                    className="rounded-lg border border-slate-800 bg-slate-950/70 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedToolIds((prev) => ({
                          ...prev,
                          [key]: !prev[key],
                        }))
                      }
                      className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-slate-900/70"
                    >
                      {expanded ? (
                        <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
                      ) : (
                        <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
                      )}
                      {tool.diff ? (
                        <FileDiff className="h-3 w-3 shrink-0 text-amber-400" />
                      ) : tool.toolKind === "execute" ? (
                        <Terminal className="h-3 w-3 shrink-0 text-sky-400" />
                      ) : (
                        <Wrench className="h-3 w-3 shrink-0 text-slate-400" />
                      )}
                      <span className="min-w-0 flex-1 truncate font-mono text-slate-200">
                        {tool.title || tool.name}
                      </span>
                      {isRunning ? (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
                      ) : isDone ? (
                        <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle className="h-3 w-3 shrink-0 text-rose-400" />
                      )}
                    </button>

                    {expanded && (
                      <div className="space-y-2 border-t border-slate-800/80 px-2.5 py-2 font-mono text-[10px]">
                        {tool.path && (
                          <div className="truncate text-slate-400">
                            {tool.path}
                          </div>
                        )}
                        {tool.rawInput && (
                          <pre className="max-h-32 overflow-auto rounded bg-slate-900 p-2 whitespace-pre-wrap break-all text-slate-300">
                            {tool.rawInput}
                          </pre>
                        )}
                        {tool.diff && (
                          <div className="space-y-1">
                            {tool.diff.old_text && (
                              <pre className="max-h-32 overflow-auto rounded border border-rose-500/25 bg-rose-950/30 p-2 whitespace-pre-wrap text-rose-200">
                                {tool.diff.old_text}
                              </pre>
                            )}
                            {tool.diff.new_text && (
                              <pre className="max-h-32 overflow-auto rounded border border-emerald-500/25 bg-emerald-950/30 p-2 whitespace-pre-wrap text-emerald-200">
                                {tool.diff.new_text}
                              </pre>
                            )}
                          </div>
                        )}
                        {tool.outputText && (
                          <pre className="max-h-40 overflow-auto rounded bg-slate-900 p-2 whitespace-pre-wrap break-words text-slate-300">
                            {tool.outputText}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Persistent Project Memory Tab */
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="border-b border-slate-800/70 bg-slate-950/40 px-3 py-2 text-[11px] leading-relaxed text-slate-400">
            项目持久记忆仅保存在 DocRun 本地数据目录，不污染代码仓库；每次新建线程或重启续接时自动注入给 Agent。
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
            {memories.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <Brain className="h-7 w-7 text-slate-600" />
                <div className="text-xs font-medium text-slate-300">
                  暂无项目记忆
                </div>
                <p className="text-[11px] leading-relaxed text-slate-500">
                  在这里记下项目架构约定、构建命令或编码偏好，或在任意 AI 回复下方点击「记住」。
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                {memories.map((mem) => (
                  <div
                    key={mem.id}
                    className="group flex items-start gap-2 rounded-lg border border-slate-800/90 bg-slate-950/60 px-2.5 py-2 text-xs leading-relaxed text-slate-200"
                  >
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                      {mem.content}
                    </span>
                    <button
                      type="button"
                      onClick={() => onDeleteMemory(mem.id)}
                      className="shrink-0 rounded p-1 text-slate-500 opacity-0 transition hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100"
                      title="删除此条记忆"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-slate-800/80 bg-slate-950/55 p-2.5">
            <div className="flex items-end gap-1.5">
              <textarea
                rows={2}
                value={memoryDraft}
                onChange={(e) => setMemoryDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    submitMemory();
                  }
                }}
                placeholder="添加项目记忆（如：必须使用 pnpm、发版前跑 cargo test）…"
                className="min-w-0 flex-1 resize-none rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none"
              />
              <button
                type="button"
                disabled={!memoryDraft.trim()}
                onClick={submitMemory}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-sky-500 px-2.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>保存</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const WorkbenchInspector = memo(WorkbenchInspectorImpl, (prev, next) => {
  return (
    prev.repoPath === next.repoPath &&
    prev.cwd === next.cwd &&
    prev.remote === next.remote &&
    prev.worktree === next.worktree &&
    prev.memories === next.memories &&
    prev.toolCalls === next.toolCalls &&
    prev.refreshNonce === next.refreshNonce &&
    Boolean(prev.onPopOutFloat) === Boolean(next.onPopOutFloat)
  );
});

export default WorkbenchInspector;

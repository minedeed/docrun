import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  FolderOpen,
  GitCompare,
  Rows3,
  X,
} from "lucide-react";
import { applyHunkFromRight, computeSideBySideDiff } from "../lib/diffEngine";
import {
  isTauriRuntime,
  pickLocalFile,
  readLocalTextFile,
  readVaultNote,
} from "../lib/ipc";
import type { VaultNoteOption } from "./MarkdownEditor";

interface DiffCompareModalProps {
  open: boolean;
  activeNotePath: string | null;
  initialRightNotePath?: string | null;
  conflictInfo?: {
    conflictRelPath: string;
    originalRelPath: string;
  } | null;
  currentText: string;
  vaultNotes: VaultNoteOption[];
  onClose: () => void;
  onApplyLeftText: (nextText: string) => void;
  onResolveConflict?: (
    resolvedText: string,
    conflictRelPath: string,
    originalRelPath: string
  ) => Promise<void>;
}

export default function DiffCompareModal({
  open,
  activeNotePath,
  initialRightNotePath,
  conflictInfo,
  currentText,
  vaultNotes,
  onClose,
  onApplyLeftText,
  onResolveConflict,
}: DiffCompareModalProps) {
  const [leftText, setLeftText] = useState(currentText);
  const [rightText, setRightText] = useState("");
  const [rightLabel, setRightLabel] = useState("右侧待对比文本（可选择笔记 / 本地文件 / 粘贴）");
  const [rightSource, setRightSource] = useState<"note" | "paste" | "file">("note");
  const [selectedNote, setSelectedNote] = useState<string>("");
  const [viewMode, setViewMode] = useState<"split" | "unified">(() =>
    typeof window !== "undefined" && window.innerWidth < 768 ? "unified" : "split"
  );
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [ignoreCase, setIgnoreCase] = useState(false);
  const [activeHunkIdx, setActiveHunkIdx] = useState(0);
  const [editingRightPaste, setEditingRightPaste] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const syncingRef = useRef<"left" | "right" | null>(null);

  useEffect(() => {
    if (!open) return;
    setLeftText(currentText);
    setStatusMsg(null);
    setActiveHunkIdx(0);
    const targetPath =
      initialRightNotePath ||
      selectedNote ||
      vaultNotes.find((n) => n.relPath !== activeNotePath)?.relPath ||
      "";
    if (targetPath) {
      setSelectedNote(targetPath);
      setRightSource("note");
      setEditingRightPaste(false);
      void readVaultNote(targetPath)
        .then((content) => {
          setRightText(content);
          setRightLabel(targetPath);
        })
        .catch(() => {});
    }
  }, [open, currentText, vaultNotes, activeNotePath, initialRightNotePath, selectedNote]);

  const diff = useMemo(
    () =>
      computeSideBySideDiff(leftText, rightText, {
        ignoreWhitespace,
        ignoreCase,
      }),
    [leftText, rightText, ignoreWhitespace, ignoreCase]
  );

  const handleSelectVaultNote = async (relPath: string) => {
    setSelectedNote(relPath);
    setRightSource("note");
    setEditingRightPaste(false);
    if (!relPath) return;
    try {
      const content = await readVaultNote(relPath);
      setRightText(content);
      setRightLabel(relPath);
      setStatusMsg(`已载入对比笔记：${relPath}`);
    } catch (err) {
      setStatusMsg(`读取失败：${String(err)}`);
    }
  };

  const handleOpenDiskFile = async () => {
    try {
      const picked = await pickLocalFile({ title: "选择用于对比的本地文本文件" });
      if (!picked || picked.length === 0) return;
      const content = await readLocalTextFile(picked[0], 8 * 1024 * 1024);
      setRightSource("file");
      setEditingRightPaste(false);
      setRightText(content);
      setRightLabel(picked[0]);
      setStatusMsg(`已载入本地文件：${picked[0]}`);
    } catch (err) {
      setStatusMsg(`读取失败：${String(err)}`);
    }
  };

  const syncScroll = (source: "left" | "right") => {
    if (syncingRef.current && syncingRef.current !== source) return;
    const from = source === "left" ? leftScrollRef.current : rightScrollRef.current;
    const to = source === "left" ? rightScrollRef.current : leftScrollRef.current;
    if (!from || !to) return;
    syncingRef.current = source;
    to.scrollTop = from.scrollTop;
    to.scrollLeft = from.scrollLeft;
    requestAnimationFrame(() => {
      syncingRef.current = null;
    });
  };

  const jumpToHunk = (nextIdx: number) => {
    if (diff.hunks.length === 0) return;
    const wrapped = (nextIdx + diff.hunks.length) % diff.hunks.length;
    setActiveHunkIdx(wrapped);
    const rowEl = document.querySelector(`[data-diff-hunk="${wrapped}"]`);
    rowEl?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  if (!open) return null;

  const modified = leftText !== currentText;

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-3"
      onClick={onClose}
    >
      <div
        className="flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 bg-slate-900 shadow-2xl sm:h-[88vh] sm:max-w-[92vw] sm:rounded-xl sm:border sm:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <GitCompare className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              {conflictInfo ? "云同步冲突可视化对比与合并" : "文档同步对比与差异合并"}
            </h2>
            <div className="flex items-center gap-1.5 font-mono text-[11px]">
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                +{diff.addedCount}
              </span>
              <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-300">
                -{diff.removedCount}
              </span>
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                ~{diff.changedCount}
              </span>
              <span className="text-slate-400">{diff.hunks.length} 处差异块</span>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setViewMode("split")}
              className={`flex items-center gap-1 rounded px-2 py-1 ${
                viewMode === "split"
                  ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                  : "text-slate-400 hover:bg-slate-800"
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" />
              <span>并排同步</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("unified")}
              className={`flex items-center gap-1 rounded px-2 py-1 ${
                viewMode === "unified"
                  ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                  : "text-slate-400 hover:bg-slate-800"
              }`}
            >
              <Rows3 className="h-3.5 w-3.5" />
              <span>统一视图</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Sync Conflict Resolution Banner */}
        {conflictInfo && onResolveConflict && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-2 text-xs text-amber-100">
            <div className="min-w-0">
              <span className="font-semibold text-amber-300">冲突合并模式：</span>
              <span className="font-mono text-[11px]">
                {conflictInfo.originalRelPath}
              </span>
              <span className="mx-1.5 text-amber-400">⇄</span>
              <span className="font-mono text-[11px]">
                {conflictInfo.conflictRelPath}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  void onResolveConflict(
                    leftText,
                    conflictInfo.conflictRelPath,
                    conflictInfo.originalRelPath
                  )
                }
                className="rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-medium text-slate-950 hover:bg-emerald-400"
              >
                {modified ? "应用合并结果并清理冲突副本" : "保留左侧（当前版）并清理冲突副本"}
              </button>
              <button
                type="button"
                onClick={() =>
                  void onResolveConflict(
                    rightText,
                    conflictInfo.conflictRelPath,
                    conflictInfo.originalRelPath
                  )
                }
                className="rounded-md border border-amber-400/50 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30"
              >
                采用右侧（冲突副本）覆盖
              </button>
            </div>
          </div>
        )}

        {/* Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/50 px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-slate-400">右侧来源:</span>
            <select
              value={rightSource === "note" ? selectedNote : ""}
              onChange={(e) => void handleSelectVaultNote(e.target.value)}
              className="max-w-[240px] rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"
            >
              <option value="">选择笔记库中的笔记...</option>
              {vaultNotes.map((n) => (
                <option key={n.relPath} value={n.relPath}>
                  {n.relPath}
                </option>
              ))}
            </select>
            {isTauriRuntime() && (
              <button
                type="button"
                onClick={() => void handleOpenDiskFile()}
                className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>本地文件</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setRightSource("paste");
                setRightLabel("自定义粘贴文本");
                setEditingRightPaste((v) => !v);
              }}
              className={`rounded border px-2.5 py-1 ${
                editingRightPaste
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                  : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
              }`}
            >
              {editingRightPaste ? "完成粘贴并对比" : "粘贴任意文本对比"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1 text-slate-400">
              <input
                type="checkbox"
                checked={ignoreWhitespace}
                onChange={(e) => setIgnoreWhitespace(e.target.checked)}
              />
              忽略空白差异
            </label>
            <label className="flex items-center gap-1 text-slate-400">
              <input
                type="checkbox"
                checked={ignoreCase}
                onChange={(e) => setIgnoreCase(e.target.checked)}
              />
              忽略大小写
            </label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={diff.hunks.length === 0}
                onClick={() => jumpToHunk(activeHunkIdx - 1)}
                className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                title="上一处差异"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <span className="font-mono text-[11px] text-slate-400">
                {diff.hunks.length > 0 ? `${activeHunkIdx + 1}/${diff.hunks.length}` : "0/0"}
              </span>
              <button
                type="button"
                disabled={diff.hunks.length === 0}
                onClick={() => jumpToHunk(activeHunkIdx + 1)}
                className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                title="下一处差异"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Diff Body */}
        {editingRightPaste ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
            <div className="text-xs text-slate-400">
              粘贴要与当前笔记对比的文本内容，完成后点击「完成粘贴并对比」：
            </div>
            <textarea
              value={rightText}
              onChange={(e) => setRightText(e.target.value)}
              spellCheck={false}
              className="min-h-0 flex-1 resize-none rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200"
            />
          </div>
        ) : viewMode === "split" ? (
          <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-slate-800 overflow-hidden font-mono text-xs">
            {/* Left Pane */}
            <div className="flex min-h-0 flex-col overflow-hidden">
              <div className="border-b border-slate-800 bg-slate-950/60 px-3 py-1 text-[11px] text-slate-400">
                左侧（当前笔记）：<strong className="text-slate-200">{activeNotePath ?? "未命名"}</strong>
              </div>
              <div
                ref={leftScrollRef}
                onScroll={() => syncScroll("left")}
                className="min-h-0 flex-1 overflow-auto"
              >
                {diff.rows.map((row, idx) => {
                  const isFirstOfHunk =
                    row.hunkId !== null &&
                    (idx === 0 || diff.rows[idx - 1].hunkId !== row.hunkId);
                  const bg =
                    row.kind === "del"
                      ? "bg-rose-500/15"
                      : row.kind === "replace"
                        ? "bg-amber-500/12"
                        : row.kind === "add"
                          ? "bg-slate-950/40"
                          : "";
                  return (
                    <div
                      key={idx}
                      data-diff-hunk={isFirstOfHunk ? row.hunkId : undefined}
                      className={`flex min-h-[22px] border-b border-slate-800/35 ${bg}`}
                    >
                      <span className="w-11 shrink-0 select-none border-r border-slate-800/70 px-1.5 py-0.5 text-right text-[10px] text-slate-500">
                        {row.leftLineNo ?? ""}
                      </span>
                      <pre className="m-0 flex-1 whitespace-pre px-2 py-0.5 text-slate-200">
                        {row.leftText}
                      </pre>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Pane with One-Click Hunk Merge */}
            <div className="flex min-h-0 flex-col overflow-hidden">
              <div className="border-b border-slate-800 bg-slate-950/60 px-3 py-1 text-[11px] text-slate-400">
                右侧（对比目标）：<strong className="text-slate-200">{rightLabel}</strong>
              </div>
              <div
                ref={rightScrollRef}
                onScroll={() => syncScroll("right")}
                className="min-h-0 flex-1 overflow-auto"
              >
                {diff.rows.map((row, idx) => {
                  const isFirstOfHunk =
                    row.hunkId !== null &&
                    (idx === 0 || diff.rows[idx - 1].hunkId !== row.hunkId);
                  const bg =
                    row.kind === "add"
                      ? "bg-emerald-500/15"
                      : row.kind === "replace"
                        ? "bg-amber-500/12"
                        : row.kind === "del"
                          ? "bg-slate-950/40"
                          : "";
                  return (
                    <div
                      key={idx}
                      className={`group flex min-h-[22px] items-center border-b border-slate-800/35 ${bg}`}
                    >
                      <span className="w-11 shrink-0 select-none border-r border-slate-800/70 px-1.5 py-0.5 text-right text-[10px] text-slate-500">
                        {row.rightLineNo ?? ""}
                      </span>
                      <pre className="m-0 flex-1 whitespace-pre px-2 py-0.5 text-slate-200">
                        {row.rightText}
                      </pre>
                      {isFirstOfHunk && row.hunkId !== null && (
                        <button
                          type="button"
                          onClick={() => {
                            const hunk = diff.hunks[row.hunkId!];
                            if (!hunk) return;
                            setLeftText((prev) => applyHunkFromRight(prev, hunk));
                            setStatusMsg(`已将差异块 #${row.hunkId! + 1} 从右侧合并到左侧`);
                          }}
                          className="mr-1.5 shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 font-sans text-[10px] text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/35"
                          title="采用右侧此差异块覆盖左侧"
                        >
                          <ArrowLeft className="inline h-3 w-3" /> 采用
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto font-mono text-xs">
            {diff.rows.map((row, idx) => {
              if (row.kind === "equal") {
                return (
                  <div key={idx} className="flex border-b border-slate-800/30">
                    <span className="w-12 shrink-0 px-2 py-0.5 text-right text-[10px] text-slate-500">
                      {row.leftLineNo}
                    </span>
                    <span className="w-12 shrink-0 border-r border-slate-800 px-2 py-0.5 text-right text-[10px] text-slate-500">
                      {row.rightLineNo}
                    </span>
                    <pre className="m-0 flex-1 whitespace-pre px-2.5 py-0.5 text-slate-300">
                      {"  "}
                      {row.leftText}
                    </pre>
                  </div>
                );
              }
              return (
                <div key={idx}>
                  {(row.kind === "del" || row.kind === "replace") && (
                    <div className="flex border-b border-slate-800/30 bg-rose-500/15">
                      <span className="w-12 shrink-0 px-2 py-0.5 text-right text-[10px] text-rose-300">
                        {row.leftLineNo}
                      </span>
                      <span className="w-12 shrink-0 border-r border-slate-800 px-2 py-0.5 text-right text-[10px] text-slate-500" />
                      <pre className="m-0 flex-1 whitespace-pre px-2.5 py-0.5 text-rose-200">
                        - {row.leftText}
                      </pre>
                    </div>
                  )}
                  {(row.kind === "add" || row.kind === "replace") && (
                    <div className="flex border-b border-slate-800/30 bg-emerald-500/15">
                      <span className="w-12 shrink-0 px-2 py-0.5 text-right text-[10px] text-slate-500" />
                      <span className="w-12 shrink-0 border-r border-slate-800 px-2 py-0.5 text-right text-[10px] text-emerald-300">
                        {row.rightLineNo}
                      </span>
                      <pre className="m-0 flex-1 whitespace-pre px-2.5 py-0.5 text-emerald-200">
                        + {row.rightText}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-4 py-2.5 text-xs">
          <span className="text-slate-400">
            {statusMsg ?? "并排视图支持左右同步滚动；点击右侧差异块「← 采用」即可逐块合并。"}
          </span>
          <div className="flex items-center gap-2">
            {modified && (
              <button
                type="button"
                onClick={() => {
                  setLeftText(currentText);
                  setStatusMsg("已撤销本次所有合并改动");
                }}
                className="rounded border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800"
              >
                撤销合并
              </button>
            )}
            <button
              type="button"
              disabled={!modified}
              onClick={() => {
                onApplyLeftText(leftText);
                onClose();
              }}
              className="flex items-center gap-1.5 rounded-md bg-sky-500 px-4 py-1.5 font-medium text-white hover:bg-sky-400 disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" />
              <span>保存合并结果到当前笔记</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

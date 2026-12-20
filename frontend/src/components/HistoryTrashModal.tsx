import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  FileText,
  History,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { BackPriority, useBackHandler } from "../lib/backStack";
import {
  vaultEmptyTrash,
  vaultListHistory,
  vaultListTrash,
  vaultPurgeTrash,
  vaultReadRevision,
  vaultRestoreTrash,
  type NoteRevision,
  type TrashItem,
} from "../lib/ipc";
import { computeLineDiff } from "../lib/templates";

interface HistoryTrashModalProps {
  open: boolean;
  initialTab?: "history" | "trash";
  activeNotePath: string | null;
  currentMarkdown: string;
  onClose: () => void;
  onRestoreNoteContent: (content: string) => void;
  onTrashRestored: (restoredRelPath: string) => Promise<void>;
  onShowToast: (msg: string) => void;
}

function formatUnix(ts: number): string {
  if (!ts) return "";
  try {
    return new Date(ts * 1000).toLocaleString();
  } catch {
    return String(ts);
  }
}

export default function HistoryTrashModal({
  open,
  initialTab = "history",
  activeNotePath,
  currentMarkdown,
  onClose,
  onRestoreNoteContent,
  onTrashRestored,
  onShowToast,
}: HistoryTrashModalProps) {
  const [tab, setTab] = useState<"history" | "trash">(initialTab);
  const [revisions, setRevisions] = useState<NoteRevision[]>([]);
  const [selectedRevId, setSelectedRevId] = useState<string | null>(null);
  const [selectedRevContent, setSelectedRevContent] = useState<string>("");
  const [viewMode, setViewMode] = useState<"diff" | "raw">("diff");
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  useBackHandler(
    open && tab === "history" && mobileShowDetail,
    () => setMobileShowDetail(false),
    BackPriority.Overlay + 1
  );

  const [trashItems, setTrashItems] = useState<TrashItem[]>([]);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const loadHistory = useCallback(async () => {
    if (!activeNotePath) {
      setRevisions([]);
      setSelectedRevId(null);
      setSelectedRevContent("");
      return;
    }
    try {
      const list = await vaultListHistory(activeNotePath);
      setRevisions(list);
      if (list.length > 0) {
        const firstId = list[0].id;
        setSelectedRevId(firstId);
        const content = await vaultReadRevision(activeNotePath, firstId);
        setSelectedRevContent(content);
      } else {
        setSelectedRevId(null);
        setSelectedRevContent("");
      }
    } catch {
      setRevisions([]);
    }
  }, [activeNotePath]);

  const loadTrash = useCallback(async () => {
    try {
      setTrashItems(await vaultListTrash());
    } catch {
      setTrashItems([]);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadHistory();
    void loadTrash();
  }, [open, loadHistory, loadTrash]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const diffLines = useMemo(() => {
    if (!selectedRevId) return [];
    return computeLineDiff(selectedRevContent, currentMarkdown);
  }, [selectedRevId, selectedRevContent, currentMarkdown]);

  if (!open) return null;

  const handleSelectRev = async (revId: string) => {
    if (!activeNotePath) return;
    setSelectedRevId(revId);
    try {
      const content = await vaultReadRevision(activeNotePath, revId);
      setSelectedRevContent(content);
    } catch (err) {
      onShowToast(`读取历史版本失败：${String(err)}`);
    }
  };

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 sm:h-[80vh] sm:max-h-[650px] sm:max-w-4xl sm:rounded-2xl sm:border sm:border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex rounded-lg border border-slate-800 bg-slate-900/70 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => {
                  setTab("history");
                  setMobileShowDetail(false);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 transition sm:px-3 sm:py-1 ${
                  tab === "history"
                    ? "bg-sky-500/20 font-medium text-sky-300"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <History className="h-3.5 w-3.5" />
                <span>版本历史 ({revisions.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setTab("trash")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 transition sm:px-3 sm:py-1 ${
                  tab === "trash"
                    ? "bg-sky-500/20 font-medium text-sky-300"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>回收站 ({trashItems.length})</span>
              </button>
            </div>
            {tab === "history" && activeNotePath && (
              <span className="hidden truncate font-mono text-[11px] text-slate-500 sm:inline">
                {activeNotePath}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        {tab === "history" ? (
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            {/* Revision List */}
            <div
              className={`${
                mobileShowDetail ? "hidden sm:block" : "block"
              } min-h-0 flex-1 space-y-1.5 overflow-y-auto bg-slate-900/40 p-2.5 sm:w-64 sm:flex-none sm:shrink-0 sm:border-r sm:border-slate-800`}
            >
              {revisions.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  {activeNotePath
                    ? "当前笔记暂无历史快照（保存编辑后自动按时间节流记录）"
                    : "请先打开一篇笔记查看其历史版本"}
                </div>
              ) : (
                revisions.map((rev) => {
                  const active = rev.id === selectedRevId;
                  return (
                    <button
                      key={rev.id}
                      type="button"
                      onClick={() => {
                        void handleSelectRev(rev.id);
                        setMobileShowDetail(true);
                      }}
                      className={`block w-full rounded-lg border p-3 text-left transition sm:p-2.5 ${
                        active
                          ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                          : "border-transparent text-slate-300 hover:bg-slate-800/70"
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px] font-medium">
                        <span>{formatUnix(rev.saved_at_unix)}</span>
                        <span className="font-mono text-[10px] text-slate-500">
                          {rev.char_count} 字
                        </span>
                      </div>
                      <div className="mt-1 truncate text-[10px] text-slate-500">
                        {rev.preview || "(空内容)"}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Diff / Content View */}
            <div
              className={`${
                mobileShowDetail ? "flex" : "hidden sm:flex"
              } min-h-0 min-w-0 flex-1 flex-col p-3.5 sm:p-4`}
            >
              <button
                type="button"
                onClick={() => setMobileShowDetail(false)}
                className="mb-2.5 inline-flex items-center gap-1 self-start rounded-md border border-slate-800 bg-slate-900/80 px-2.5 py-1 text-xs text-slate-300 sm:hidden"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>返回版本列表</span>
              </button>
              {selectedRevId ? (
                <>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex rounded-md border border-slate-800 bg-slate-900/70 p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setViewMode("diff")}
                        className={`rounded px-2.5 py-0.5 transition ${
                          viewMode === "diff"
                            ? "bg-sky-500/20 text-sky-300"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        差异对比
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode("raw")}
                        className={`rounded px-2.5 py-0.5 transition ${
                          viewMode === "raw"
                            ? "bg-sky-500/20 text-sky-300"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        历史原文
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onRestoreNoteContent(selectedRevContent);
                        onShowToast("已恢复到所选历史版本");
                        onClose();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-3 py-1 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/35 hover:bg-emerald-500/30"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>恢复此版本</span>
                    </button>
                  </div>

                  {viewMode === "diff" ? (
                    <div className="docrun-code-surface min-h-0 flex-1 overflow-auto rounded-xl border border-slate-800 p-3 font-mono text-xs leading-relaxed">
                      <div className="mb-2 flex items-center gap-3 border-b border-slate-800 pb-1.5 text-[10px] text-slate-500">
                        <span className="text-rose-400">- 历史版本内容</span>
                        <span className="text-emerald-400">+ 当前文档内容</span>
                      </div>
                      {diffLines.map((line, idx) => (
                        <div
                          key={idx}
                          className={`whitespace-pre-wrap px-2 py-0.5 ${
                            line.kind === "added"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : line.kind === "removed"
                                ? "bg-rose-500/15 text-rose-300"
                                : "text-slate-400"
                          }`}
                        >
                          <span className="mr-2 inline-block w-3 select-none opacity-70">
                            {line.kind === "added"
                              ? "+"
                              : line.kind === "removed"
                                ? "-"
                                : " "}
                          </span>
                          {line.text || " "}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <pre className="docrun-code-surface min-h-0 flex-1 overflow-auto rounded-xl border border-slate-800 p-3 font-mono text-xs leading-relaxed text-slate-200">
                      {selectedRevContent}
                    </pre>
                  )}
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-slate-500">
                  <History className="h-8 w-8 opacity-40" />
                  <span>选择左侧任意时间点查看差异与历史原文</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* TRASH TAB */
          <div className="flex min-h-0 flex-1 flex-col p-4">
            <div className="mb-3 flex items-center justify-between text-xs">
              <span className="text-slate-400">
                删除笔记时会自动移入 `.docrun/trash`，随时可一键还原。
              </span>
              {trashItems.length > 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const count = await vaultEmptyTrash();
                    await loadTrash();
                    onShowToast(`已清空回收站（移除 ${count} 项）`);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/15 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/25"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>清空回收站</span>
                </button>
              )}
            </div>

            {trashItems.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-slate-500">
                <Trash2 className="h-8 w-8 opacity-40" />
                <span>回收站为空</span>
              </div>
            ) : (
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
                {trashItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                      <div className="min-w-0">
                        <div className="truncate font-medium text-slate-100">
                          {item.title}
                        </div>
                        <div className="truncate font-mono text-[10px] text-slate-500">
                          原路径：{item.original_rel_path} · 删除于{" "}
                          {formatUnix(item.deleted_at_unix)}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const restored = await vaultRestoreTrash(item.id);
                            await loadTrash();
                            await onTrashRestored(restored);
                            onShowToast(`已还原：${restored}`);
                          } catch (err) {
                            onShowToast(`还原失败：${String(err)}`);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/25"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>还原</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await vaultPurgeTrash(item.id);
                          await loadTrash();
                        }}
                        className="rounded-md p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                        title="彻底删除"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

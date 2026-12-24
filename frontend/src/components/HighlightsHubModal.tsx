import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  FilePlus2,
  Globe,
  Highlighter,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  X,
} from "lucide-react";
import {
  readerListAllHighlights,
  readerSyncReadingNote,
  type UnifiedHighlightItem,
} from "../lib/ipc";

interface HighlightsHubModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToSource: (item: UnifiedHighlightItem) => void;
  onAppendToNote: (markdown: string) => void;
  onNoteSynced: (relPath: string, created: boolean, count: number) => void;
  onShowToast: (msg: string) => void;
}

const COLOR_DOTS: Record<string, { label: string; dot: string; bg: string }> = {
  amber: { label: "琥珀黄", dot: "#f59e0b", bg: "rgba(245, 158, 11, 0.14)" },
  sky: { label: "天空蓝", dot: "#38bdf8", bg: "rgba(56, 189, 248, 0.14)" },
  emerald: { label: "翡翠绿", dot: "#10b981", bg: "rgba(16, 185, 129, 0.14)" },
  rose: { label: "玫瑰红", dot: "#f43f5e", bg: "rgba(244, 63, 94, 0.14)" },
};

function formatTime(unix: number): string {
  if (!unix) return "";
  try {
    const d = new Date(unix * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  } catch {
    return "";
  }
}

export default function HighlightsHubModal({
  open,
  onClose,
  onJumpToSource,
  onAppendToNote,
  onNoteSynced,
  onShowToast,
}: HighlightsHubModalProps) {
  const [items, setItems] = useState<UnifiedHighlightItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "ebook" | "article">("all");
  const [colorFilter, setColorFilter] = useState<string>("all");
  const [onlyWithNotes, setOnlyWithNotes] = useState(false);
  const [selectedSourceKey, setSelectedSourceKey] = useState<string>("all");
  const [syncingKey, setSyncingKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const list = await readerListAllHighlights();
      setItems(list);
    } catch (err) {
      onShowToast(`加载批注汇总失败：${String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [onShowToast]);

  useEffect(() => {
    if (!open) return;
    void loadAll();
  }, [open, loadAll]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const sources = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        source_kind: string;
        source_id: string;
        title: string;
        author?: string | null;
        format?: string | null;
        count: number;
        latest: number;
      }
    >();
    for (const it of items) {
      const key = `${it.source_kind}:${it.source_id}`;
      const cur = map.get(key);
      if (cur) {
        cur.count += 1;
        cur.latest = Math.max(cur.latest, it.created_at_unix);
      } else {
        map.set(key, {
          key,
          source_kind: it.source_kind,
          source_id: it.source_id,
          title: it.source_title,
          author: it.source_author,
          format: it.source_format,
          count: 1,
          latest: it.created_at_unix,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.latest - a.latest);
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (kindFilter !== "all" && it.source_kind !== kindFilter) return false;
      if (colorFilter !== "all" && it.color !== colorFilter) return false;
      if (onlyWithNotes && !it.note?.trim()) return false;
      if (
        selectedSourceKey !== "all" &&
        `${it.source_kind}:${it.source_id}` !== selectedSourceKey
      ) {
        return false;
      }
      if (q) {
        const hay = `${it.quote} ${it.note ?? ""} ${it.source_title} ${it.chapter_title ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, kindFilter, colorFilter, onlyWithNotes, selectedSourceKey, query]);

  const handleSyncSourceNote = async (sourceKind: string, sourceId: string) => {
    const key = `${sourceKind}:${sourceId}`;
    setSyncingKey(key);
    try {
      const res = await readerSyncReadingNote(sourceKind, sourceId);
      onNoteSynced(res.rel_path, res.created, res.count);
      onClose();
    } catch (err) {
      onShowToast(`生成读书笔记失败：${String(err)}`);
    } finally {
      setSyncingKey(null);
    }
  };

  const handleCopyAllFiltered = async () => {
    if (filtered.length === 0) return;
    const md = filtered
      .map((it) => {
        const src =
          it.source_kind === "ebook"
            ? `《${it.source_title}》${it.chapter_title ? ` · ${it.chapter_title}` : ""}`
            : `[${it.source_title}](${it.source_url ?? ""})`;
        const noteLine = it.note?.trim() ? `\n- **想法**：${it.note.trim()}` : "";
        return `> ${it.quote.trim()}\n> — ${src}${noteLine}`;
      })
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(md);
      onShowToast(`已复制 ${filtered.length} 条高亮批注 Markdown`);
    } catch {
      onShowToast("复制失败");
    }
  };

  if (!open) return null;

  const selectedSourceMeta =
    selectedSourceKey === "all"
      ? null
      : sources.find((s) => s.key === selectedSourceKey) ?? null;

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-full w-full max-w-5xl flex-col overflow-hidden border border-slate-700/80 sm:h-[86vh] sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Highlighter className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              全局高亮与批注汇总中心
            </h2>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-400">
              {filtered.length} / {items.length}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopyAllFiltered()}
              disabled={filtered.length === 0}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-300 hover:border-sky-500/40 hover:text-slate-100 disabled:opacity-40"
            >
              <Copy className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">复制筛选结果 MD</span>
            </button>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="rounded-md border border-slate-700 bg-slate-900 p-1.5 text-slate-400 hover:text-slate-100"
              title="刷新"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800/80 bg-slate-900/50 px-4 py-2 text-xs">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索高亮原文、批注想法、书名或文章标题..."
              className="w-full rounded-lg border border-slate-700/80 bg-slate-950 py-1.5 pl-8 pr-3 text-xs text-slate-100 outline-none focus:border-sky-500"
            />
          </div>
          <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
            {(
              [
                ["all", "全部"],
                ["ebook", "电子书 / PDF"],
                ["article", "网页 / RSS"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setKindFilter(id)}
                className={`rounded-md px-2.5 py-1 transition ${
                  kindFilter === id
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setColorFilter("all")}
              className={`rounded-md border px-2 py-1 text-[11px] ${
                colorFilter === "all"
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                  : "border-slate-800 text-slate-400"
              }`}
            >
              全色
            </button>
            {Object.entries(COLOR_DOTS).map(([id, meta]) => (
              <button
                key={id}
                type="button"
                onClick={() => setColorFilter((c) => (c === id ? "all" : id))}
                className={`flex h-6 w-6 items-center justify-center rounded-full border transition ${
                  colorFilter === id
                    ? "border-white scale-110"
                    : "border-slate-700 opacity-75 hover:opacity-100"
                }`}
                title={meta.label}
              >
                <span
                  className="h-3.5 w-3.5 rounded-full"
                  style={{ backgroundColor: meta.dot }}
                />
              </button>
            ))}
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={onlyWithNotes}
              onChange={(e) => setOnlyWithNotes(e.target.checked)}
              className="accent-sky-500"
            />
            <span>仅看含想法</span>
          </label>
        </div>

        {/* Body: Left Sources List + Right Highlight Cards */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* Left Source Sidebar */}
          <aside className="max-h-44 shrink-0 overflow-y-auto border-b border-slate-800 bg-slate-950/60 p-2 sm:max-h-none sm:w-64 sm:border-b-0 sm:border-r">
            <button
              type="button"
              onClick={() => setSelectedSourceKey("all")}
              className={`mb-1 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition ${
                selectedSourceKey === "all"
                  ? "bg-sky-500/15 font-medium text-sky-300"
                  : "text-slate-300 hover:bg-slate-800/70"
              }`}
            >
              <span>全部来源（{sources.length}）</span>
              <span className="font-mono text-[11px] text-slate-500">
                {items.length}
              </span>
            </button>
            <div className="space-y-1">
              {sources.map((src) => {
                const active = selectedSourceKey === src.key;
                const busy = syncingKey === src.key;
                return (
                  <div
                    key={src.key}
                    className={`group rounded-lg border p-2 transition ${
                      active
                        ? "border-sky-500/40 bg-sky-500/10"
                        : "border-transparent hover:bg-slate-900/90"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedSourceKey(src.key)}
                      className="flex w-full items-start gap-2 text-left"
                    >
                      {src.source_kind === "ebook" ? (
                        <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-slate-200">
                          {src.title}
                        </div>
                        <div className="mt-0.5 flex items-center justify-between text-[10px] text-slate-500">
                          <span className="truncate">
                            {src.format ?? src.source_kind}
                            {src.author ? ` · ${src.author}` : ""}
                          </span>
                          <span className="shrink-0 font-mono">{src.count} 条</span>
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void handleSyncSourceNote(src.source_kind, src.source_id)
                      }
                      className="mt-1.5 flex w-full items-center justify-center gap-1 rounded-md border border-slate-700/80 bg-slate-900/80 py-1 text-[10px] text-sky-300 transition hover:border-sky-500/50 hover:bg-sky-500/15 disabled:opacity-50"
                      title="按章节生成或增量同步到 Reading Notes/<标题>.md（自动保留手写总结）"
                    >
                      {busy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <FilePlus2 className="h-3 w-3" />
                      )}
                      <span>生成 / 增量更新读书笔记</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </aside>

          {/* Right Highlight Feed */}
          <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
            {selectedSourceMeta && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs">
                <div className="min-w-0">
                  <div className="truncate font-semibold text-slate-100">
                    {selectedSourceMeta.title}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    共 {selectedSourceMeta.count} 条高亮批注 · 支持一键同步为标准 Markdown 读书笔记并保留你的手写总结
                  </div>
                </div>
                <button
                  type="button"
                  disabled={syncingKey === selectedSourceMeta.key}
                  onClick={() =>
                    void handleSyncSourceNote(
                      selectedSourceMeta.source_kind,
                      selectedSourceMeta.source_id
                    )
                  }
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                  <span>生成 / 更新读书笔记</span>
                </button>
              </div>
            )}

            {loading ? (
              <div className="flex h-48 items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>正在汇总全库高亮与批注...</span>
              </div>
            ) : filtered.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center gap-2 text-center text-xs text-slate-500">
                <Highlighter className="h-7 w-7 opacity-40" />
                <p>
                  {items.length === 0
                    ? "还没有任何高亮批注。在网页阅读器、RSS 或电子书/PDF 中划词即可高亮记录。"
                    : "当前筛选条件下没有匹配的高亮记录。"}
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filtered.map((it) => {
                  const meta = COLOR_DOTS[it.color] ?? COLOR_DOTS.amber;
                  return (
                    <div
                      key={`${it.source_kind}-${it.source_id}-${it.id}`}
                      className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 transition hover:border-slate-700"
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: meta.dot }}
                          />
                          <span className="truncate font-medium text-slate-200">
                            {it.source_title}
                          </span>
                          {it.chapter_title && (
                            <span className="truncate text-slate-500">
                              · {it.chapter_title}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-500">
                          {formatTime(it.created_at_unix)}
                        </span>
                      </div>

                      <blockquote
                        style={{
                          borderLeftColor: meta.dot,
                          backgroundColor: meta.bg,
                        }}
                        className="rounded-r-lg border-l-3 px-3 py-2 text-xs leading-relaxed text-slate-100"
                      >
                        {it.quote}
                      </blockquote>

                      {it.note?.trim() && (
                        <div className="mt-2 flex items-start gap-1.5 rounded-lg bg-slate-950/70 px-2.5 py-1.5 text-xs text-sky-200">
                          <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                          <span className="whitespace-pre-wrap leading-relaxed">
                            {it.note.trim()}
                          </span>
                        </div>
                      )}

                      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            onJumpToSource(it);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 px-2 py-1 text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
                        >
                          <ExternalLink className="h-3 w-3" />
                          <span>跳回原文</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const src =
                              it.source_kind === "ebook"
                                ? `《${it.source_title}》${it.chapter_title ? ` · ${it.chapter_title}` : ""}`
                                : `[${it.source_title}](${it.source_url ?? ""})`;
                            const noteBlock = it.note?.trim()
                              ? `\n- **批注**：${it.note.trim()}\n`
                              : "\n";
                            onAppendToNote(
                              `\n> ${it.quote.trim()}\n> — ${src}${noteBlock}`
                            );
                            onShowToast("已插入到当前笔记");
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 px-2 py-1 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300"
                        >
                          <Send className="h-3 w-3" />
                          <span>插入当前笔记</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(
                              it.note?.trim()
                                ? `${it.quote.trim()}\n批注：${it.note.trim()}`
                                : it.quote.trim()
                            );
                            setCopiedId(it.id);
                            window.setTimeout(() => setCopiedId(null), 1200);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 px-2 py-1 text-slate-400 hover:text-slate-100"
                        >
                          {copiedId === it.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-400" />
                              <span className="text-emerald-300">已复制</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              <span>复制</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

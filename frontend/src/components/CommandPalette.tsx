import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Code2,
  Download,
  FilePlus2,
  FileText,
  Hash,
  Keyboard,
  Maximize2,
  Printer,
  Search,
  Sparkles,
} from "lucide-react";
import {
  vaultSearch,
  type SearchHit,
  type TagSummary,
} from "../lib/ipc";
import type { VaultNoteOption } from "./MarkdownEditor";

export interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  icon: "new" | "mode" | "reader" | "focus" | "html" | "md" | "pdf" | "keys";
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  notes: VaultNoteOption[];
  tags: TagSummary[];
  actions: PaletteAction[];
  onSelectNote: (relPath: string) => void;
  onSelectTag: (tag: string) => void;
}

type PaletteEntry =
  | { kind: "hit"; key: string; hit: SearchHit }
  | { kind: "note"; key: string; note: VaultNoteOption }
  | { kind: "tag"; key: string; tag: TagSummary }
  | { kind: "action"; key: string; action: PaletteAction };

export default function CommandPalette({
  open,
  onClose,
  notes,
  tags,
  actions,
  onSelectNote,
  onSelectTag,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setHits([]);
      setActiveIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  // Debounced full-text SQLite FTS5 search
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q || q.startsWith(">") || q.startsWith("#")) {
      setHits([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void vaultSearch(q, 16)
        .then((res) => {
          if (!cancelled) {
            setHits(res);
            setActiveIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 110);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const entries: PaletteEntry[] = useMemo(() => {
    const q = query.trim();
    const qLower = q.toLowerCase();

    // `>cmd` filters actions only
    if (q.startsWith(">")) {
      const cmdQ = q.slice(1).trim().toLowerCase();
      return actions
        .filter((a) => !cmdQ || a.label.toLowerCase().includes(cmdQ))
        .map((action) => ({ kind: "action", key: `act-${action.id}`, action }));
    }

    // `#tag` filters tags only
    if (q.startsWith("#")) {
      const tagQ = q.slice(1).trim().toLowerCase();
      return tags
        .filter((t) => !tagQ || t.tag.toLowerCase().includes(tagQ))
        .map((tag) => ({ kind: "tag", key: `tag-${tag.tag}`, tag }));
    }

    if (!q) {
      const list: PaletteEntry[] = [];
      for (const note of notes.slice(0, 8)) {
        list.push({ kind: "note", key: `note-${note.relPath}`, note });
      }
      for (const action of actions) {
        list.push({ kind: "action", key: `act-${action.id}`, action });
      }
      return list;
    }

    const list: PaletteEntry[] = [];
    for (const hit of hits) {
      list.push({ kind: "hit", key: `hit-${hit.rel_path}`, hit });
    }
    const matchingTags = tags.filter((t) =>
      t.tag.toLowerCase().includes(qLower)
    );
    for (const tag of matchingTags.slice(0, 5)) {
      list.push({ kind: "tag", key: `tag-${tag.tag}`, tag });
    }
    const matchingActions = actions.filter(
      (a) =>
        a.label.toLowerCase().includes(qLower) ||
        (a.hint?.toLowerCase().includes(qLower) ?? false)
    );
    for (const action of matchingActions) {
      list.push({ kind: "action", key: `act-${action.id}`, action });
    }
    return list;
  }, [actions, hits, notes, query, tags]);

  const executeEntry = (entry: PaletteEntry) => {
    onClose();
    if (entry.kind === "hit") {
      onSelectNote(entry.hit.rel_path);
    } else if (entry.kind === "note") {
      onSelectNote(entry.note.relPath);
    } else if (entry.kind === "tag") {
      onSelectTag(entry.tag.tag);
    } else {
      entry.action.run();
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => (entries.length ? (i + 1) % entries.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) =>
          entries.length ? (i - 1 + entries.length) % entries.length : 0
        );
      } else if (e.key === "Enter" && entries.length > 0) {
        e.preventDefault();
        const chosen = entries[activeIdx % entries.length];
        if (chosen) executeEntry(chosen);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entries, activeIdx]);

  if (!open) return null;

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-start justify-center p-0 backdrop-blur-sm sm:px-4 sm:pt-[12vh]"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 sm:block sm:h-auto sm:max-w-xl sm:rounded-2xl sm:border sm:border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input */}
        <div className="flex items-center gap-2.5 border-b border-slate-800 px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-sky-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            placeholder="全文搜索笔记内容，或输入 > 执行命令、# 筛选标签..."
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
          />
          {searching && (
            <span className="text-[11px] text-sky-400">检索中...</span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700 sm:hidden"
          >
            关闭
          </button>
          <kbd className="hidden rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 sm:inline">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2 sm:max-h-[55vh] sm:flex-none">
          {entries.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              {query.trim()
                ? "未找到匹配的笔记、标签或命令"
                : "暂无笔记，按快捷键 Ctrl+N 新建第一篇笔记"}
            </div>
          ) : (
            <ul className="space-y-0.5">
              {entries.map((entry, idx) => {
                const selected = idx === activeIdx % entries.length;
                return (
                  <li key={entry.key}>
                    <button
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => executeEntry(entry)}
                      className={`flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left transition ${
                        selected
                          ? "bg-sky-500/20 text-sky-100"
                          : "text-slate-300 hover:bg-slate-800/70"
                      }`}
                    >
                      {entry.kind === "hit" && (
                        <>
                          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2 text-xs font-medium">
                              <span className="truncate">{entry.hit.title}</span>
                              <span className="shrink-0 font-mono text-[10px] text-slate-500">
                                {entry.hit.rel_path}
                              </span>
                            </div>
                            {entry.hit.snippet && (
                              <p className="mt-0.5 truncate text-[11px] text-slate-400">
                                {entry.hit.snippet}
                              </p>
                            )}
                          </div>
                        </>
                      )}

                      {entry.kind === "note" && (
                        <>
                          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                          <div className="flex min-w-0 flex-1 items-center justify-between gap-2 text-xs">
                            <span className="truncate font-medium">
                              {entry.note.title}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-slate-500">
                              {entry.note.relPath}
                            </span>
                          </div>
                        </>
                      )}

                      {entry.kind === "tag" && (
                        <>
                          <Hash className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                          <div className="flex min-w-0 flex-1 items-center justify-between gap-2 text-xs">
                            <span className="truncate font-medium">
                              #{entry.tag.tag}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                              {entry.tag.count} 篇笔记
                            </span>
                          </div>
                        </>
                      )}

                      {entry.kind === "action" && (
                        <>
                          <ActionIcon icon={entry.action.icon} />
                          <div className="flex min-w-0 flex-1 items-center justify-between gap-2 text-xs">
                            <span className="truncate font-medium">
                              {entry.action.label}
                            </span>
                            {entry.action.hint && (
                              <kbd className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                                {entry.action.hint}
                              </kbd>
                            )}
                          </div>
                        </>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer hints */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/50 px-4 py-2 text-[11px] text-slate-500">
          <span>SQLite FTS5 本地全文索引 · 毫秒级响应</span>
          <span>↑↓ 选择 · Enter 打开 · &gt; 命令 · # 标签</span>
        </div>
      </div>
    </div>
  );
}

function ActionIcon({ icon }: { icon: PaletteAction["icon"] }) {
  const cls = "mt-0.5 h-4 w-4 shrink-0 text-emerald-400";
  switch (icon) {
    case "new":
      return <FilePlus2 className={cls} />;
    case "mode":
      return <Code2 className={cls} />;
    case "reader":
      return <BookOpen className={cls} />;
    case "focus":
      return <Maximize2 className={cls} />;
    case "html":
    case "md":
      return <Download className={cls} />;
    case "pdf":
      return <Printer className={cls} />;
    case "keys":
      return <Keyboard className={cls} />;
    default:
      return <Sparkles className={cls} />;
  }
}

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Brain,
  CheckCircle2,
  Download,
  FileText,
  Highlighter,
  Layers,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import {
  buildCardFromHighlight,
  createNewSrsCard,
  exportDeckToAnkiTsv,
  mergeImportedCards,
  parseMarkdownQaCards,
  parseSrsDeckState,
  parseVocabularyMarkdown,
  previewRatingIntervals,
  scheduleFsrsCard,
  type CardDeckKind,
  type FsrsRating,
  type SrsCard,
  type SrsDeckState,
} from "../lib/fsrs";
import {
  exportSaveFile,
  onAndroidHardwarePageTurn,
  readerListAllHighlights,
  readVaultNote,
  vaultReadSrsState,
  vaultWriteSrsState,
} from "../lib/ipc";
import { formatTodayDate } from "../lib/vaultHelpers";
import { useDocRunStore } from "../store/docrunStore";

interface FlashcardsModalProps {
  open: boolean;
  activeNotePath: string | null;
  activeNoteMarkdown: string;
  onClose: () => void;
  onShowToast: (msg: string) => void;
}

const DECK_LABELS: Record<"all" | CardDeckKind, string> = {
  all: "全部卡片",
  vocab: "生词本",
  highlight: "阅读高亮",
  note: "笔记问答",
  custom: "自定义",
};

export default function FlashcardsModal({
  open,
  activeNotePath,
  activeNoteMarkdown,
  onClose,
  onShowToast,
}: FlashcardsModalProps) {
  const appTheme = useDocRunStore((s) => s.appTheme);
  const isEink = appTheme === "eink";

  const [deckState, setDeckState] = useState<SrsDeckState>({
    version: 1,
    cards: [],
    dailyReviews: {},
  });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deckFilter, setDeckFilter] = useState<"all" | CardDeckKind>("all");
  const [view, setView] = useState<"review" | "manage" | "add">("review");
  const [revealed, setRevealed] = useState(false);
  const [newFront, setNewFront] = useState("");
  const [newBack, setNewBack] = useState("");
  const [manageQuery, setManageQuery] = useState("");

  const persistState = useCallback(async (next: SrsDeckState) => {
    setDeckState(next);
    try {
      await vaultWriteSrsState(JSON.stringify(next, null, 2));
    } catch (err) {
      onShowToast(`保存闪卡失败：${String(err)}`);
    }
  }, [onShowToast]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setRevealed(false);
    void vaultReadSrsState()
      .then((raw) => setDeckState(parseSrsDeckState(raw)))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [open]);

  const activeCards = useMemo(
    () =>
      deckState.cards.filter(
        (c) => !c.deleted && (deckFilter === "all" || c.deck === deckFilter)
      ),
    [deckState.cards, deckFilter]
  );

  const nowUnix = Math.floor(Date.now() / 1000);
  const dueQueue = useMemo(() => {
    return activeCards
      .filter((c) => c.state === "new" || c.dueUnix <= nowUnix)
      .sort((a, b) => {
        if (a.state === "new" && b.state !== "new") return 1;
        if (a.state !== "new" && b.state === "new") return -1;
        return a.dueUnix - b.dueUnix;
      });
  }, [activeCards, nowUnix]);

  const currentCard: SrsCard | null = dueQueue[0] ?? null;
  const intervalPreview = useMemo(
    () => (currentCard ? previewRatingIntervals(currentCard) : null),
    [currentCard]
  );

  const todayKey = formatTodayDate();
  const todayReviewed = deckState.dailyReviews[todayKey] ?? 0;

  const handleRate = useCallback(
    async (rating: FsrsRating) => {
      if (!currentCard) return;
      const now = Math.floor(Date.now() / 1000);
      const { card: scheduled } = scheduleFsrsCard(currentCard, rating, now);
      const nextCards = deckState.cards.map((c) =>
        c.id === scheduled.id ? scheduled : c
      );
      const nextDaily = {
        ...deckState.dailyReviews,
        [todayKey]: (deckState.dailyReviews[todayKey] ?? 0) + 1,
      };
      setRevealed(false);
      await persistState({
        version: 1,
        cards: nextCards,
        dailyReviews: nextDaily,
      });
    },
    [currentCard, deckState, persistState, todayKey]
  );

  // Desktop keyboard shortcuts: Space to reveal, 1-4 to rate, Esc to close
  useEffect(() => {
    if (!open || view !== "review") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA")
      ) {
        return;
      }
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (!currentCard) return;
      if (e.code === "Space" || e.key === "Enter") {
        e.preventDefault();
        if (!revealed) setRevealed(true);
      } else if (revealed && ["1", "2", "3", "4"].includes(e.key)) {
        e.preventDefault();
        void handleRate(Number(e.key) as FsrsRating);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, view, currentCard, revealed, handleRate, onClose]);

  // Android / DocRun Ink hardware volume keys: Down = flip or Good(3), Up = Hard(2)
  useEffect(() => {
    if (!open || view !== "review") return;
    return onAndroidHardwarePageTurn((delta) => {
      if (!currentCard) return;
      if (!revealed) {
        setRevealed(true);
      } else {
        void handleRate(delta > 0 ? 3 : 2);
      }
    });
  }, [open, view, currentCard, revealed, handleRate]);

  const handleImportHighlights = async () => {
    setBusy(true);
    try {
      const all = await readerListAllHighlights();
      if (all.length === 0) {
        onShowToast("当前没有可导入的阅读高亮与批注");
        return;
      }
      const incoming = all.map((h) => buildCardFromHighlight(h));
      const merged = mergeImportedCards(deckState.cards, incoming);
      await persistState({ ...deckState, cards: merged.cards });
      onShowToast(
        `已从阅读高亮导入 ${merged.added} 张新闪卡（更新 ${merged.updated} 张）`
      );
    } catch (err) {
      onShowToast(`导入高亮失败：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleImportVocab = async () => {
    setBusy(true);
    try {
      let md = "";
      for (const candidate of ["Vocabulary.md", "vocabulary.md", "生词本.md"]) {
        try {
          const text = await readVaultNote(candidate);
          if (text.trim()) {
            md = text;
            break;
          }
        } catch {
          // try next
        }
      }
      if (!md) {
        onShowToast("未找到 Vocabulary.md 生词本（在阅读器划词查词后会自动生成）");
        return;
      }
      const incoming = parseVocabularyMarkdown(md);
      if (incoming.length === 0) {
        onShowToast("未在生词本中识别到有效词条");
        return;
      }
      const merged = mergeImportedCards(deckState.cards, incoming);
      await persistState({ ...deckState, cards: merged.cards });
      onShowToast(
        `已从生词本导入 ${merged.added} 张新单词卡（更新 ${merged.updated} 张）`
      );
    } catch (err) {
      onShowToast(`导入生词本失败：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleImportCurrentNote = async () => {
    if (!activeNotePath || !activeNoteMarkdown.trim()) {
      onShowToast("请先打开一篇包含 Q:/A: 或 词条 :: 释义 的笔记");
      return;
    }
    const incoming = parseMarkdownQaCards(activeNoteMarkdown, activeNotePath);
    if (incoming.length === 0) {
      onShowToast("当前笔记未检测到 `Q: / A:` 或 `问题 :: 答案` 闪卡语法");
      return;
    }
    const merged = mergeImportedCards(deckState.cards, incoming);
    await persistState({ ...deckState, cards: merged.cards });
    onShowToast(
      `已从当前笔记导入 ${merged.added} 张闪卡（更新 ${merged.updated} 张）`
    );
  };

  const handleAddCustomCard = async () => {
    const f = newFront.trim();
    const b = newBack.trim();
    if (!f || !b) return;
    const card = createNewSrsCard({
      id: `custom:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      deck: "custom",
      front: f,
      back: b,
      tags: ["custom"],
    });
    await persistState({
      ...deckState,
      cards: [card, ...deckState.cards],
    });
    setNewFront("");
    setNewBack("");
    setView("review");
    onShowToast("已添加新闪卡到 FSRS 复习队列");
  };

  const handleDeleteCard = async (id: string) => {
    const now = Math.floor(Date.now() / 1000);
    const nextCards = deckState.cards.map((c) =>
      c.id === id ? { ...c, deleted: true, updatedAt: now } : c
    );
    await persistState({ ...deckState, cards: nextCards });
  };

  const handleExportAnki = async () => {
    const tsv = exportDeckToAnkiTsv(activeCards);
    if (!tsv.trim()) {
      onShowToast("当前卡组没有可导出的卡片");
      return;
    }
    const saved = await exportSaveFile({
      defaultFilename: `docrun-flashcards-${todayKey}.txt`,
      filterName: "Anki TSV 闪卡文件",
      extensions: ["txt", "tsv"],
      content: tsv,
      mimeType: "text/tab-separated-values;charset=utf-8",
    });
    if (saved) {
      onShowToast(`已导出 ${activeCards.length} 张闪卡为 Anki 兼容 TSV`);
    }
  };

  const filteredManageCards = useMemo(() => {
    const q = manageQuery.trim().toLowerCase();
    return activeCards.filter(
      (c) =>
        !q ||
        c.front.toLowerCase().includes(q) ||
        c.back.toLowerCase().includes(q) ||
        (c.sourceLabel ?? "").toLowerCase().includes(q)
    );
  }, [activeCards, manageQuery]);

  if (!open) return null;

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 sm:h-[84vh] sm:max-h-[720px] sm:max-w-3xl sm:rounded-2xl sm:border sm:border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              FSRS 间隔重复闪卡
            </h2>
            <span className="rounded-full bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] text-sky-300">
              待复习 {dueQueue.length}
            </span>
            <span className="hidden rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-300 sm:inline">
              今日已复习 {todayReviewed}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {(
              [
                ["review", "复习"],
                ["add", "新建"],
                ["manage", `管理 (${activeCards.length})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setView(id)}
                className={`rounded-md px-2.5 py-1 text-xs ${
                  view === id
                    ? "bg-sky-500/20 font-medium text-sky-300"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Deck filter & 1-click importers bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/40 px-4 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1">
            {(Object.keys(DECK_LABELS) as Array<"all" | CardDeckKind>).map(
              (dk) => (
                <button
                  key={dk}
                  type="button"
                  onClick={() => {
                    setDeckFilter(dk);
                    setRevealed(false);
                  }}
                  className={`rounded-md px-2 py-1 ${
                    deckFilter === dk
                      ? "bg-sky-500/20 font-medium text-sky-300"
                      : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  }`}
                >
                  {DECK_LABELS[dk]}
                </button>
              )
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleImportHighlights()}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-slate-300 hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-40"
            >
              <Highlighter className="h-3 w-3" />
              <span>同步高亮</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleImportVocab()}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-40"
            >
              <BookOpen className="h-3 w-3" />
              <span>同步生词本</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleImportCurrentNote()}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-slate-300 hover:border-sky-500/50 hover:text-sky-300 disabled:opacity-40"
            >
              <FileText className="h-3 w-3" />
              <span>提取当前笔记</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportAnki()}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-slate-300 hover:bg-slate-800"
              title="导出为 Anki 兼容 TSV 文件"
            >
              <Download className="h-3 w-3" />
              <span>Anki</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          {loading ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>正在加载闪卡库...</span>
            </div>
          ) : view === "add" ? (
            <div className="mx-auto max-w-xl space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium text-slate-300">
                  正面（问题 / 单词 / 概念）
                </label>
                <textarea
                  rows={4}
                  value={newFront}
                  onChange={(e) => setNewFront(e.target.value)}
                  placeholder="例如：Rust 的所有权三条核心规则是什么？"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-slate-100 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-300">
                  背面（答案 / 释义 / 示例代码）
                </label>
                <textarea
                  rows={5}
                  value={newBack}
                  onChange={(e) => setNewBack(e.target.value)}
                  placeholder="1. 每个值都有一个所有者；2. 任一时刻只能有一个所有者；3. 所有者离开作用域时值被释放。"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-slate-100 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-between pt-1">
                <span className="text-[11px] text-slate-500">
                  也支持在任意 Markdown 笔记中写 <code>Q: 问题</code> + <code>A: 答案</code> 或 <code>词条 :: 释义</code> 后点击上方「提取当前笔记」。
                </span>
                <button
                  type="button"
                  disabled={!newFront.trim() || !newBack.trim()}
                  onClick={() => void handleAddCustomCard()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>保存闪卡</span>
                </button>
              </div>
            </div>
          ) : view === "manage" ? (
            <div className="space-y-3 text-xs">
              <input
                type="text"
                value={manageQuery}
                onChange={(e) => setManageQuery(e.target.value)}
                placeholder="筛选闪卡正面、背面或来源..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 focus:border-sky-500 focus:outline-none"
              />
              {filteredManageCards.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  暂无匹配的闪卡
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredManageCards.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/50 p-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-sky-300">
                            {DECK_LABELS[c.deck]}
                          </span>
                          <span>复习 {c.reps} 次</span>
                          {c.sourceLabel && (
                            <span className="truncate">· {c.sourceLabel}</span>
                          )}
                        </div>
                        <div className="whitespace-pre-wrap font-medium text-slate-100">
                          {c.front}
                        </div>
                        <div className="whitespace-pre-wrap text-[11px] text-slate-400">
                          {c.back}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteCard(c.id)}
                        className="rounded p-1.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400"
                        title="删除卡片"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : !currentCard ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              <CheckCircle2 className="h-10 w-10 text-emerald-400" />
              <div className="text-base font-semibold text-slate-100">
                {activeCards.length === 0
                  ? "闪卡库还是空的"
                  : "今日待复习队列已全部清空！"}
              </div>
              <p className="max-w-md text-xs leading-relaxed text-slate-400">
                {activeCards.length === 0
                  ? "点击上方「同步高亮」「同步生词本」「提取当前笔记」或「新建」即可一键生成 FSRS 闪卡，并自动随云同步在电脑与墨水屏间保持进度一致。"
                  : `当前卡组共 ${activeCards.length} 张卡片，今日已完成 ${todayReviewed} 次复习。`}
              </p>
              <div className="mt-1 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleImportHighlights()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  <Layers className="h-3.5 w-3.5 text-amber-400" />
                  <span>从阅读高亮导入</span>
                </button>
                <button
                  type="button"
                  onClick={() => setView("add")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>手动新建闪卡</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="mx-auto flex h-full max-w-2xl flex-col justify-between gap-4">
              {/* Card Display */}
              <div
                onClick={() => {
                  if (!revealed) setRevealed(true);
                }}
                className={`flex flex-1 cursor-pointer flex-col justify-between rounded-xl border border-slate-700/80 bg-slate-900/50 p-5 sm:p-7 ${
                  isEink ? "" : "transition-colors"
                }`}
              >
                <div>
                  <div className="mb-4 flex items-center justify-between text-[11px] text-slate-400">
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-sky-300">
                      {DECK_LABELS[currentCard.deck]}
                      {currentCard.sourceLabel ? ` · ${currentCard.sourceLabel}` : ""}
                    </span>
                    <span className="font-mono">
                      {currentCard.state === "new"
                        ? "新卡片"
                        : `已复习 ${currentCard.reps} 次 · 稳定性 ${currentCard.stability.toFixed(1)}d`}
                    </span>
                  </div>

                  <div className="whitespace-pre-wrap text-base font-medium leading-relaxed text-slate-100 sm:text-lg">
                    {currentCard.front}
                  </div>
                </div>

                {revealed ? (
                  <div className="mt-6 border-t border-slate-800 pt-5">
                    <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-emerald-400">
                      答案 / 解析
                    </div>
                    <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-200 sm:text-base">
                      {currentCard.back}
                    </div>
                  </div>
                ) : (
                  <div className="mt-6 text-center text-xs text-slate-500">
                    点击卡片、按 <kbd className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-slate-300">Space</kbd> 或按墨水屏音量下键显示答案
                  </div>
                )}
              </div>

              {/* Action Bar */}
              {!revealed ? (
                <button
                  type="button"
                  onClick={() => setRevealed(true)}
                  className="w-full rounded-xl bg-sky-600 py-3 text-sm font-semibold text-white hover:bg-sky-500"
                >
                  显示答案（Space）
                </button>
              ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      [1, "重来", "bg-rose-500/15 border-rose-500/40 text-rose-200 hover:bg-rose-500/25"],
                      [2, "困难", "bg-amber-500/15 border-amber-500/40 text-amber-200 hover:bg-amber-500/25"],
                      [3, "良好", "bg-emerald-500/15 border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/25"],
                      [4, "简单", "bg-sky-500/15 border-sky-500/40 text-sky-200 hover:bg-sky-500/25"],
                    ] as const
                  ).map(([rating, label, cls]) => (
                    <button
                      key={rating}
                      type="button"
                      onClick={() => void handleRate(rating)}
                      className={`flex flex-col items-center justify-center rounded-xl border py-2.5 ${cls}`}
                    >
                      <span className="text-sm font-semibold">
                        {rating}. {label}
                      </span>
                      <span className="mt-0.5 font-mono text-[11px] opacity-80">
                        {intervalPreview?.[rating] ?? ""}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {currentCard.reps > 0 && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setRevealed(false)}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-300"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>重新遮盖答案</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

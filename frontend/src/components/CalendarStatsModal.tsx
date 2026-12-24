import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Calendar,
  ChevronLeft,
  ChevronRight,
  FileText,
  Flame,
  Loader2,
  Plus,
  X,
} from "lucide-react";
import {
  ebookListBooks,
  vaultActivityStats,
  type DailyActivityPoint,
  type VaultActivityStats,
} from "../lib/ipc";

interface CalendarStatsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenOrCreateDailyNote: (dateYmd: string, existingPath?: string | null) => void;
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

function toYmd(y: number, m0: number, d: number): string {
  return `${y}-${String(m0 + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export default function CalendarStatsModal({
  open,
  onClose,
  onOpenOrCreateDailyNote,
}: CalendarStatsModalProps) {
  const now = useMemo(() => new Date(), []);
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth()); // 0..11
  const [stats, setStats] = useState<VaultActivityStats | null>(null);
  const [totalReadingSecs, setTotalReadingSecs] = useState(0);
  const [loading, setLoading] = useState(false);

  const loadStats = useCallback(async () => {
    setLoading(true);
    try {
      const [s, books] = await Promise.all([
        vaultActivityStats(),
        ebookListBooks().catch(() => []),
      ]);
      setStats(s);
      setTotalReadingSecs(
        books.reduce((acc, b) => acc + (b.reading_secs ?? 0), 0)
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadStats();
  }, [open, loadStats]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const pointMap = useMemo(() => {
    const map = new Map<string, DailyActivityPoint>();
    for (const p of stats?.daily_points ?? []) {
      map.set(p.date, p);
    }
    return map;
  }, [stats]);

  const calendarCells = useMemo(() => {
    const first = new Date(viewYear, viewMonth, 1);
    const startOffset = (first.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{ date: string | null; day: number | null }> = [];
    for (let i = 0; i < startOffset; i++) cells.push({ date: null, day: null });
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ date: toYmd(viewYear, viewMonth, d), day: d });
    }
    return cells;
  }, [viewYear, viewMonth]);

  // Last 26 weeks (182 days) compact GitHub-style heatmap
  const heatmapWeeks = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const totalDays = 26 * 7;
    const start = new Date(today);
    start.setDate(today.getDate() - (totalDays - 1));
    const weeks: Array<Array<{ date: string; count: number; words: number }>> = [];
    let curWeek: Array<{ date: string; count: number; words: number }> = [];
    for (let i = 0; i < totalDays; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const ymd = toYmd(d.getFullYear(), d.getMonth(), d.getDate());
      const pt = pointMap.get(ymd);
      curWeek.push({
        date: ymd,
        count: pt?.note_edits ?? 0,
        words: pt?.words_estimate ?? 0,
      });
      if (curWeek.length === 7) {
        weeks.push(curWeek);
        curWeek = [];
      }
    }
    if (curWeek.length > 0) weeks.push(curWeek);
    return weeks;
  }, [pointMap]);

  if (!open) return null;

  const todayYmd = toYmd(now.getFullYear(), now.getMonth(), now.getDate());
  const readingHours = (totalReadingSecs / 3600).toFixed(1);

  const heatColorClass = (count: number) => {
    if (count <= 0) return "bg-slate-800/80";
    if (count === 1) return "bg-emerald-900/90";
    if (count === 2) return "bg-emerald-700";
    if (count <= 4) return "bg-emerald-500";
    return "bg-emerald-300";
  };

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-2 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              日记月历与写作阅读统计
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const pt = pointMap.get(todayYmd);
                onOpenOrCreateDailyNote(todayYmd, pt?.daily_note_path);
                onClose();
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-sky-500/20 px-2.5 py-1 text-xs font-medium text-sky-300 hover:bg-sky-500/30"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>打开今日日记</span>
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

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          {/* Summary KPI Cards */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Flame className="h-3.5 w-3.5 text-amber-400" />
                <span>连续记录</span>
              </div>
              <div className="mt-1 font-mono text-lg font-bold text-slate-100">
                {stats?.current_streak_days ?? 0}{" "}
                <span className="text-[11px] font-normal text-slate-500">
                  天（最长 {stats?.longest_streak_days ?? 0}）
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <FileText className="h-3.5 w-3.5 text-sky-400" />
                <span>笔记 / 日记</span>
              </div>
              <div className="mt-1 font-mono text-lg font-bold text-slate-100">
                {stats?.total_notes ?? 0}{" "}
                <span className="text-[11px] font-normal text-slate-500">
                  篇（日记 {stats?.total_daily_notes ?? 0}）
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="text-[11px] text-slate-400">累计字数估算</div>
              <div className="mt-1 font-mono text-lg font-bold text-emerald-300">
                {(stats?.total_words ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <BookOpen className="h-3.5 w-3.5 text-violet-400" />
                <span>累计阅读</span>
              </div>
              <div className="mt-1 font-mono text-lg font-bold text-violet-300">
                {readingHours}{" "}
                <span className="text-[11px] font-normal text-slate-500">小时</span>
              </div>
            </div>
          </div>

          {/* Interactive Monthly Daily-Notes Calendar */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
            <div className="mb-3 flex items-center justify-between">
              <div className="text-xs font-semibold text-slate-200">
                {viewYear} 年 {viewMonth + 1} 月
                <span className="ml-2 font-normal text-[11px] text-slate-500">
                  点击任意日期打开或新建对应日记
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    if (viewMonth === 0) {
                      setViewYear((y) => y - 1);
                      setViewMonth(11);
                    } else {
                      setViewMonth((m) => m - 1);
                    }
                  }}
                  className="rounded-md border border-slate-800 p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setViewYear(now.getFullYear());
                    setViewMonth(now.getMonth());
                  }}
                  className="rounded-md border border-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
                >
                  本月
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (viewMonth === 11) {
                      setViewYear((y) => y + 1);
                      setViewMonth(0);
                    } else {
                      setViewMonth((m) => m + 1);
                    }
                  }}
                  className="rounded-md border border-slate-800 p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="mb-1.5 grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-slate-500">
              {WEEKDAYS.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {calendarCells.map((cell, idx) => {
                if (!cell.date || !cell.day) {
                  return <div key={`empty-${idx}`} className="h-10" />;
                }
                const pt = pointMap.get(cell.date);
                const isToday = cell.date === todayYmd;
                return (
                  <button
                    key={cell.date}
                    type="button"
                    onClick={() => {
                      onOpenOrCreateDailyNote(cell.date!, pt?.daily_note_path);
                      onClose();
                    }}
                    title={
                      pt
                        ? `${cell.date} · ${pt.note_edits} 篇活跃 · 约 ${pt.words_estimate} 字${pt.has_daily_note ? "（已有日记）" : ""}`
                        : `${cell.date} · 点击新建日记`
                    }
                    className={`flex h-10 flex-col items-center justify-center rounded-lg border transition ${
                      isToday
                        ? "border-sky-400 bg-sky-500/20 font-semibold text-sky-200"
                        : pt?.has_daily_note
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                          : pt && pt.note_edits > 0
                            ? "border-slate-700 bg-slate-800/70 text-slate-200 hover:border-sky-500/40"
                            : "border-slate-800/60 bg-slate-900/40 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                    }`}
                  >
                    <span className="font-mono text-xs">{cell.day}</span>
                    <div className="mt-0.5 flex items-center gap-0.5">
                      {pt?.has_daily_note && (
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      )}
                      {pt && pt.note_edits > 0 && !pt.has_daily_note && (
                        <span className="h-1 w-1 rounded-full bg-sky-400" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 26-Week Writing Heatmap */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
            <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
              <span className="font-semibold text-slate-200">
                近半年写作活跃热力图
              </span>
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />}
            </div>
            <div className="overflow-x-auto pb-1">
              <div className="inline-flex gap-1">
                {heatmapWeeks.map((week, wIdx) => (
                  <div key={wIdx} className="flex flex-col gap-1">
                    {week.map((day) => (
                      <button
                        key={day.date}
                        type="button"
                        onClick={() => {
                          const pt = pointMap.get(day.date);
                          onOpenOrCreateDailyNote(day.date, pt?.daily_note_path);
                          onClose();
                        }}
                        title={`${day.date}：${day.count} 次笔记活跃（约 ${day.words} 字）`}
                        className={`h-3 w-3 rounded-[2px] transition hover:ring-1 hover:ring-sky-400 ${heatColorClass(
                          day.count
                        )}`}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

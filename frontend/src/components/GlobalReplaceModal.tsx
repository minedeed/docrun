import { useEffect, useState } from "react";
import {
  FileText,
  Loader2,
  Replace,
  Search,
  X,
} from "lucide-react";
import { vaultFindReplaceAll, type VaultReplaceReport } from "../lib/ipc";

interface GlobalReplaceModalProps {
  open: boolean;
  onClose: () => void;
  onOpenNote: (relPath: string) => void;
  onReplaced: (report: VaultReplaceReport) => Promise<void>;
}

export default function GlobalReplaceModal({
  open,
  onClose,
  onOpenNote,
  onReplaced,
}: GlobalReplaceModalProps) {
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<VaultReplaceReport | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    if (!query.trim()) {
      setReport(null);
      setError(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void (async () => {
        setBusy(true);
        setError(null);
        try {
          const res = await vaultFindReplaceAll({
            query,
            replacement,
            useRegex,
            caseSensitive,
            dryRun: true,
          });
          setReport(res);
        } catch (err) {
          setError(String(err));
          setReport(null);
        } finally {
          setBusy(false);
        }
      })();
    }, 220);
    return () => window.clearTimeout(timer);
  }, [open, query, replacement, useRegex, caseSensitive]);

  if (!open) return null;

  const handleApplyReplace = async () => {
    if (!query.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await vaultFindReplaceAll({
        query,
        replacement,
        useRegex,
        caseSensitive,
        dryRun: false,
      });
      setReport(res);
      await onReplaced(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 sm:h-[76vh] sm:max-h-[620px] sm:max-w-2xl sm:rounded-2xl sm:border sm:border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <Replace className="h-4 w-4 shrink-0 text-sky-400" />
            <h2 className="truncate text-sm font-semibold text-slate-100">
              跨文档全局查找与替换
              <span className="hidden font-normal text-slate-400 sm:inline">
                （支持正则 · 替换前自动存历史快照）
              </span>
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Inputs */}
        <div className="space-y-2.5 border-b border-slate-800 bg-slate-900/40 p-4 text-xs">
          <div className="flex items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="输入查找词或正则表达式（如：TODO:\s*(\w+)）..."
                className="min-w-0 flex-1 bg-transparent font-mono text-xs text-slate-100 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setUseRegex((v) => !v)}
              className={`rounded-md border px-2 py-1.5 font-mono text-[11px] transition ${
                useRegex
                  ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                  : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
              }`}
              title="启用正则表达式（替换支持 $1、$2 捕获组）"
            >
              .*
            </button>
            <button
              type="button"
              onClick={() => setCaseSensitive((v) => !v)}
              className={`rounded-md border px-2 py-1.5 font-mono text-[11px] transition ${
                caseSensitive
                  ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                  : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
              }`}
              title="区分大小写"
            >
              Aa
            </button>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5">
              <Replace className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <input
                type="text"
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                placeholder="替换为（留空即删除匹配项）..."
                className="min-w-0 flex-1 bg-transparent font-mono text-xs text-slate-100 focus:outline-none"
              />
            </div>
            <button
              type="button"
              disabled={busy || !report || report.total_matches === 0}
              onClick={() => void handleApplyReplace()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-sky-500/20 px-3.5 py-1.5 font-medium text-sky-300 ring-1 ring-sky-500/35 hover:bg-sky-500/30 disabled:opacity-45"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>
                全部替换
                {report && report.total_matches > 0
                  ? ` (${report.total_matches})`
                  : ""}
              </span>
            </button>
          </div>

          {error && (
            <div className="rounded-md border border-rose-500/30 bg-rose-500/15 px-3 py-1.5 text-[11px] text-rose-200">
              {error}
            </div>
          )}
        </div>

        {/* Results Preview */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs">
          {!query.trim() ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-500">
              <Search className="h-8 w-8 opacity-40" />
              <span>输入关键词即时预览整个 Vault 内所有命中文件</span>
            </div>
          ) : report && report.files.length === 0 ? (
            <div className="py-12 text-center text-slate-500">
              未在当前 Vault 中找到匹配项
            </div>
          ) : report ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  {report.applied
                    ? `已完成替换：共修改 ${report.files_affected} 篇笔记（${report.total_matches} 处）`
                    : `命中预览：${report.files_affected} 篇笔记，共 ${report.total_matches} 处匹配`}
                </span>
              </div>

              {report.files.map((f) => (
                <div
                  key={f.rel_path}
                  className="rounded-xl border border-slate-800 bg-slate-900/50 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onOpenNote(f.rel_path);
                        onClose();
                      }}
                      className="flex min-w-0 items-center gap-1.5 font-medium text-sky-300 hover:underline"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{f.title}</span>
                      <span className="truncate font-mono text-[10px] text-slate-500">
                        ({f.rel_path})
                      </span>
                    </button>
                    <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                      {f.match_count} 处
                    </span>
                  </div>
                  <div className="mt-1.5 space-y-0.5 font-mono text-[11px] text-slate-400">
                    {f.samples.map((s, i) => (
                      <div key={i} className="truncate">
                        {s}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import {
  BookMarked,
  Check,
  Copy,
  Languages,
  Loader2,
  Send,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";
import {
  readerLookupText,
  type TextLookupResult,
} from "../lib/ipc";
import { ttsController } from "../lib/tts";

interface LookupPopoverProps {
  query: string | null;
  onClose: () => void;
  onSaveToVocabulary: (entryMarkdown: string, word: string) => void;
  onInsertToNote: (markdown: string) => void;
  onAskAi?: (query: string) => void;
}

export default function LookupPopover({
  query,
  onClose,
  onSaveToVocabulary,
  onInsertToNote,
  onAskAi,
}: LookupPopoverProps) {
  const [result, setResult] = useState<TextLookupResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savedVocab, setSavedVocab] = useState(false);

  useEffect(() => {
    if (!query?.trim()) {
      setResult(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setResult(null);
    setSavedVocab(false);
    void readerLookupText(query.trim())
      .then((res) => {
        if (!cancelled) setResult(res);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query]);

  if (!query?.trim()) return null;

  return (
    <div className="docrun-no-print docrun-popover docrun-menu-pop fixed bottom-20 right-4 z-50 w-[min(92vw,24rem)] rounded-2xl border border-slate-700/90 p-3.5 text-xs shadow-2xl backdrop-blur">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-slate-400">
            <Languages className="h-3.5 w-3.5 text-emerald-400" />
            <span className="text-[11px] font-medium">
              划词查词与翻译
              {result?.provider ? ` · ${result.provider}` : ""}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="line-clamp-2 font-semibold text-slate-100">
              {query.trim()}
            </span>
            {result?.phonetic && (
              <span className="shrink-0 font-mono text-[11px] text-sky-300">
                {result.phonetic}
              </span>
            )}
            <button
              type="button"
              onClick={() => ttsController.speak(query.trim(), "发音朗读")}
              className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
              title="朗读发音"
            >
              <Volume2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
          <span>正在查词与翻译...</span>
        </div>
      ) : error ? (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] text-rose-200">
          {error}
        </div>
      ) : result ? (
        <div className="space-y-2">
          <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-2.5 text-xs leading-relaxed text-emerald-200">
            {result.translation}
          </div>
          {result.definitions.length > 0 && (
            <ul className="max-h-36 space-y-1 overflow-y-auto text-[11px] leading-relaxed text-slate-300">
              {result.definitions.slice(0, 6).map((d, i) => (
                <li key={i} className="rounded bg-slate-900/70 px-2 py-1">
                  {d}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-800 pt-2.5 text-[11px]">
        <div className="flex items-center gap-1">
          {result && (
            <button
              type="button"
              onClick={() => {
                const today = new Date().toISOString().slice(0, 10);
                const ph = result.phonetic ? ` \`${result.phonetic}\`` : "";
                const entry = `\n- **${result.query}**${ph} — ${result.translation} *(${today})*\n`;
                onSaveToVocabulary(entry, result.query);
                setSavedVocab(true);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-emerald-300 hover:bg-emerald-500/25"
            >
              {savedVocab ? (
                <>
                  <Check className="h-3 w-3" />
                  <span>已入生词本</span>
                </>
              ) : (
                <>
                  <BookMarked className="h-3 w-3" />
                  <span>生词本</span>
                </>
              )}
            </button>
          )}
          {result && (
            <button
              type="button"
              onClick={() => {
                onInsertToNote(
                  `\n> **${result.query}**${result.phonetic ? ` (${result.phonetic})` : ""}：${result.translation}\n`
                );
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
            >
              <Send className="h-3 w-3" />
              <span>插笔记</span>
            </button>
          )}
          {onAskAi && (
            <button
              type="button"
              onClick={() => {
                onAskAi(`请结合技术与语境，用中文详细解释并翻译以下内容，并给出例句或用法：\n\n${query.trim()}`);
                onClose();
              }}
              className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/15 px-2 py-1 text-violet-200 hover:bg-violet-500/25"
            >
              <Sparkles className="h-3 w-3" />
              <span>AI 详解</span>
            </button>
          )}
        </div>
        {result && (
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(result.translation);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            }}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-slate-400 hover:text-slate-100"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          </button>
        )}
      </div>
    </div>
  );
}

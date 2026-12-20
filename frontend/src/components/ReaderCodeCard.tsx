import { memo, useCallback, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CopyPlus,
  Lightbulb,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import { getToolchainGuide, parseDiagnostics } from "../lib/diagnostics";
import { runCodeSnippet, stopCodeRun, type RunEvent } from "../lib/ipc";
import { parseSqlOutput } from "../lib/notebook";
import { useDocRunStore } from "../store/docrunStore";
import CodeMirrorBox from "./CodeMirrorBox";
import SqlResultTables from "./SqlResultTables";

interface ReaderCodeCardProps {
  initialLanguage: string;
  initialCode: string;
  onCloneToNote: (markdownSnippet: string) => void;
}

/**
 * Interactive runnable code card mounted in-place inside SimpRead Reader articles.
 * External webpage code is ALWAYS locked to strict offline sandbox (`allow_network: false`).
 */
const ReaderCodeCard = memo(function ReaderCodeCard({
  initialLanguage,
  initialCode,
  onCloneToNote,
}: ReaderCodeCardProps) {
  const runners = useDocRunStore((s) => s.runners);
  const [language, setLanguage] = useState(
    initialLanguage === "text" ? "python" : initialLanguage
  );
  const [code, setCode] = useState(initialCode);
  const [stdin, setStdin] = useState("");
  const [showStdin, setShowStdin] = useState(false);
  const [cloned, setCloned] = useState(false);

  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [wrapNote, setWrapNote] = useState<string | null>(null);
  const [stdout, setStdout] = useState("");
  const [stderr, setStderr] = useState("");
  const [truncated, setTruncated] = useState(false);
  const [editorMounted, setEditorMounted] = useState(false);
  const [focusLine, setFocusLine] = useState<{
    line: number;
    nonce: number;
  } | null>(null);
  const [copiedInstall, setCopiedInstall] = useState(false);
  const [summary, setSummary] = useState<{
    exitCode: number | null;
    elapsedMs: number;
    timedOut: boolean;
    cancelled: boolean;
  } | null>(null);

  const activeRunIdRef = useRef<string | null>(null);
  const codeRef = useRef(code);
  codeRef.current = code;

  const matchedRunner = runners.find(
    (r) =>
      r.id.toLowerCase() === language.toLowerCase() ||
      r.aliases.some((a) => a.toLowerCase() === language.toLowerCase())
  );

  const handleRun = useCallback(async () => {
    if (running || !matchedRunner) return;
    const runId = crypto.randomUUID();
    activeRunIdRef.current = runId;
    setRunning(true);
    setStage("starting");
    setWrapNote(null);
    setStdout("");
    setStderr("");
    setTruncated(false);
    setSummary(null);

    try {
      await runCodeSnippet({
        runId,
        language: matchedRunner.id,
        code: codeRef.current,
        options: {
          stdin: stdin || undefined,
          // Security invariant: untrusted tutorial code NEVER gets network access.
          allow_network: false,
        },
        onEvent: (ev: RunEvent) => {
          switch (ev.type) {
            case "stage":
              if (ev.name.startsWith("wrapped:")) {
                setWrapNote(ev.name.slice("wrapped:".length) || "片段自动补全");
              } else {
                setStage(ev.name);
              }
              break;
            case "stdout":
              setStdout((prev) => prev + ev.chunk);
              break;
            case "stderr":
              setStderr((prev) => prev + ev.chunk);
              break;
            case "truncated":
              setTruncated(true);
              break;
            case "finished":
              setSummary({
                exitCode: ev.exit_code,
                elapsedMs: ev.elapsed_ms,
                timedOut: ev.timed_out,
                cancelled: ev.cancelled,
              });
              break;
          }
        },
      });
    } catch (err) {
      setStderr((prev) => prev + String(err) + "\n");
    } finally {
      activeRunIdRef.current = null;
      setRunning(false);
      setStage(null);
    }
  }, [matchedRunner, running, stdin]);

  const handleStop = async () => {
    if (activeRunIdRef.current) {
      await stopCodeRun(activeRunIdRef.current);
    }
  };

  const handleClone = () => {
    let fence = "```";
    while (codeRef.current.includes(fence)) {
      fence += "`";
    }
    const langTag = matchedRunner ? matchedRunner.id : language;
    const snippet = `\n${fence}${langTag}\n${codeRef.current.replace(/\n$/, "")}\n${fence}\n`;
    onCloneToNote(snippet);
    setCloned(true);
    window.setTimeout(() => setCloned(false), 1600);
  };

  const modified = code !== initialCode;
  const diagnostics = useMemo(
    () => parseDiagnostics(matchedRunner?.id ?? language, stderr),
    [matchedRunner?.id, language, stderr]
  );
  const errorLines = useMemo(
    () => diagnostics.map((d) => d.line),
    [diagnostics]
  );
  const sqlParsed = useMemo(() => parseSqlOutput(stdout), [stdout]);
  const missingGuide = useMemo(
    () =>
      matchedRunner && !matchedRunner.installed
        ? getToolchainGuide(matchedRunner.id)
        : null,
    [matchedRunner]
  );

  return (
    <div className="docrun-code-surface my-4 overflow-hidden rounded-xl border border-slate-800 text-slate-100 shadow-sm">
      {/* Header */}
      <div className="docrun-code-header flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-800 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-1.5">
          <select
            value={matchedRunner ? matchedRunner.id : language}
            onChange={(e) => setLanguage(e.target.value)}
            className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 focus:border-sky-500 focus:outline-none"
          >
            {runners.map((r) => (
              <option key={r.id} value={r.id}>
                {r.display_name}
              </option>
            ))}
            <option value="text">Plain Text</option>
          </select>

          <span
            className="hidden items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300 sm:inline-flex"
            title="外部网页教程代码强制开启断网只读沙箱"
          >
            <ShieldAlert className="h-3 w-3" />
            <span>断网沙箱</span>
          </span>

          {matchedRunner && (
            <button
              type="button"
              onClick={() => setShowStdin((v) => !v)}
              className={`rounded border px-1.5 py-0.5 text-[11px] transition ${
                showStdin
                  ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                  : "border-slate-700/70 bg-slate-950/60 text-slate-400 hover:text-slate-200"
              }`}
            >
              stdin
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          {modified && (
            <button
              type="button"
              onClick={() => setCode(initialCode)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              title="还原教程原始代码"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={handleClone}
            className="flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/15 px-2 py-0.5 text-[11px] text-sky-300 transition hover:bg-sky-500/25"
            title="把此代码块（含你的修改）摘录到左侧当前笔记"
          >
            {cloned ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span>已加入</span>
              </>
            ) : (
              <>
                <CopyPlus className="h-3 w-3" />
                <span>克隆</span>
              </>
            )}
          </button>

          {(stdout || stderr || summary) && (
            <button
              type="button"
              onClick={() => {
                setStdout("");
                setStderr("");
                setSummary(null);
                setWrapNote(null);
                setTruncated(false);
              }}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              title="清空输出"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}

          {matchedRunner &&
            (running ? (
              <button
                type="button"
                onClick={() => void handleStop()}
                className="flex items-center gap-1 rounded-md bg-rose-500/20 px-2 py-0.5 text-[11px] font-medium text-rose-300 ring-1 ring-rose-500/40"
              >
                <Square className="h-3 w-3" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRun()}
                className="flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/30"
                title="在本地断网沙箱中试运行 (Ctrl+Enter)"
              >
                <Play className="h-3 w-3" />
                <span>试运行</span>
              </button>
            ))}
        </div>
      </div>

      {/* Missing Toolchain Guide */}
      {missingGuide && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
          <span className="flex items-center gap-1.5 truncate">
            <Wrench className="h-3 w-3 shrink-0 text-amber-400" />
            未安装 <code>{missingGuide.program}</code>：
            <code className="rounded bg-slate-950/70 px-1 py-0.5 font-mono text-amber-100">
              {missingGuide.ubuntu}
            </code>
          </span>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(missingGuide.ubuntu)
                .then(() => {
                  setCopiedInstall(true);
                  window.setTimeout(() => setCopiedInstall(false), 1500);
                })
                .catch(() => {});
            }}
            className="shrink-0 rounded border border-amber-400/30 px-1.5 py-0.5 text-[10px] hover:bg-amber-500/20"
          >
            {copiedInstall ? "已复制" : "复制命令"}
          </button>
        </div>
      )}

      {/* Editable CodeMirror (lazy-mounted on click for instant long-article rendering) */}
      {editorMounted || errorLines.length > 0 ? (
        <div className="py-1">
          <CodeMirrorBox
            value={code}
            language={language}
            onChange={setCode}
            onRunShortcut={matchedRunner ? () => void handleRun() : undefined}
            minHeight="48px"
            errorLines={errorLines}
            focusLine={focusLine}
          />
        </div>
      ) : (
        <div
          onClick={() => setEditorMounted(true)}
          className="group relative cursor-text overflow-x-auto px-3 py-2 font-mono text-[12.5px] leading-relaxed text-slate-200 transition hover:bg-slate-900/35"
          title="点击即可自由修改教程代码"
        >
          <span className="pointer-events-none absolute right-2 top-1.5 rounded bg-slate-800/80 px-1.5 py-0.5 font-sans text-[10px] text-slate-400 opacity-0 transition group-hover:opacity-100">
            点击修改代码
          </span>
          <pre className="m-0 whitespace-pre bg-transparent p-0 font-mono text-[12.5px] leading-[1.55] text-slate-200">
            <code>{code}</code>
          </pre>
        </div>
      )}

      {showStdin && (
        <div className="border-t border-slate-800 bg-slate-900/70 px-3 py-2">
          <textarea
            value={stdin}
            onChange={(e) => setStdin(e.target.value)}
            rows={2}
            placeholder="标准输入 (stdin)..."
            className="w-full rounded border border-slate-800 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-200 focus:border-sky-500/60 focus:outline-none"
          />
        </div>
      )}

      {(running || stdout || stderr || summary) && (
        <div className="docrun-code-header border-t border-slate-800 px-3.5 py-2.5 font-mono text-xs">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-400">
            <span className="flex flex-wrap items-center gap-1.5">
              <Terminal className="h-3 w-3 text-sky-400" />
              {running
                ? stage === "compiling"
                  ? "沙箱编译中..."
                  : "沙箱试运行中..."
                : summary?.timedOut
                  ? "已超时强杀"
                  : summary?.cancelled
                    ? "已停止"
                    : summary?.exitCode === 0
                      ? "试运行成功 (exit 0)"
                      : `失败 (exit ${summary?.exitCode ?? "?"})`}
              {wrapNote && (
                <span
                  className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-sans text-[10px] text-sky-300"
                  title={wrapNote}
                >
                  {wrapNote}
                </span>
              )}
            </span>
            {summary && (
              <span className="text-slate-500">{summary.elapsedMs} ms</span>
            )}
          </div>
          {diagnostics.length > 0 && (
            <div className="mb-2 space-y-1 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 font-sans text-[11px]">
              {diagnostics.map((d, idx) => (
                <div key={`${d.line}-${idx}`} className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-rose-200">
                    <AlertCircle className="h-3 w-3 shrink-0 text-rose-400" />
                    <button
                      type="button"
                      onClick={() =>
                        setFocusLine({ line: d.line, nonce: Date.now() })
                      }
                      className="rounded bg-rose-500/25 px-1.5 py-0.5 font-mono text-[10px] text-rose-100 hover:bg-rose-500/40"
                    >
                      第 {d.line} 行
                    </button>
                    <span className="font-mono text-[11px]">{d.message}</span>
                  </div>
                  {d.friendlyHint && (
                    <div className="flex items-start gap-1 pl-4 text-[11px] text-amber-200">
                      <Lightbulb className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" />
                      <span>{d.friendlyHint}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {sqlParsed.tables.length > 0 && (
            <SqlResultTables tables={sqlParsed.tables} />
          )}
          {sqlParsed.plainText && (
            <pre className="m-0 whitespace-pre-wrap break-words text-emerald-200">
              {sqlParsed.plainText}
            </pre>
          )}
          {stderr && (
            <pre className="m-0 mt-1 whitespace-pre-wrap break-words text-rose-300">
              {stderr}
            </pre>
          )}
          {truncated && (
            <p className="mt-1 text-amber-300">[输出超限已截断]</p>
          )}
        </div>
      )}
    </div>
  );
});

export default ReaderCodeCard;

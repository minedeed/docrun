import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeBlock from "@tiptap/extension-code-block";
import { Fragment } from "@tiptap/pm/model";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Ellipsis,
  FileDown,
  FlaskConical,
  Globe,
  GlobeLock,
  Layers,
  Lightbulb,
  Play,
  Plus,
  Square,
  Terminal,
  Trash2,
  Workflow,
  Wrench,
  XCircle,
} from "lucide-react";
import { getToolchainGuide, parseDiagnostics } from "../lib/diagnostics";
import {
  closeCodeStdin,
  runCodeSnippet,
  sendCodeStdin,
  stopCodeRun,
  type RunEvent,
} from "../lib/ipc";
import {
  maybeInjectPythonRichHook,
  normalizeNotebookLang,
  parseRichOutputs,
  parseSqlOutput,
  stitchNotebookContext,
  stripContextOutput,
  supportsNotebookContext,
} from "../lib/notebook";
import { useDocRunStore } from "../store/docrunStore";
import {
  dumpBase64TextToBinaryFile,
  pickBinaryFileAsBase64,
} from "../lib/encodeDecodeActions";
import { decodeBase64Utf8, encodeBase64Utf8 } from "../lib/textTools";
import CodeAiFixPanel from "./CodeAiFixPanel";
import CodeMirrorBox from "./CodeMirrorBox";
import ContextMenu, {
  type ContextMenuItem,
  type ContextMenuState,
} from "./ContextMenu";
import RichOutputPanel from "./RichOutputPanel";
import SqlResultTables from "./SqlResultTables";

const MermaidPreview = lazy(() => import("./MermaidPreview"));

type MermaidViewMode = "preview" | "split" | "code";

interface JudgeCase {
  id: string;
  input: string;
  expected: string;
  actual?: string;
  passed?: boolean;
  elapsedMs?: number;
}

const RunnableCodeBlockView = memo(function RunnableCodeBlockView({
  node,
  updateAttributes,
  editor,
  getPos,
}: NodeViewProps) {
  const runners = useDocRunStore((s) => s.runners);
  const recordCodeOutput = useDocRunStore((s) => s.recordCodeOutput);
  const notebookContextMode = useDocRunStore((s) => s.notebookContextMode);
  const runAllNonce = useDocRunStore((s) => s.runAllNonce);

  const rawLang = (node.attrs.language as string | null) ?? "";
  const language = rawLang.trim() || "python";
  const isMermaid = language.toLowerCase() === "mermaid";

  const [mermaidView, setMermaidView] = useState<MermaidViewMode>(
    node.textContent.trim() ? "preview" : "split"
  );
  // Lazy-mount heavy CodeMirror 6 editor only when clicked/edited or when block is empty/has errors.
  // Makes opening 100KB+ docs with dozens of code blocks instantaneous!
  const [editorMounted, setEditorMounted] = useState<boolean>(
    () => !node.textContent.trim()
  );
  const [stdin, setStdin] = useState("");
  const [interactiveStdin, setInteractiveStdin] = useState(false);
  const [liveInput, setLiveInput] = useState("");
  const [showStdin, setShowStdin] = useState(false);
  const [showJudge, setShowJudge] = useState(false);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [judgeRunning, setJudgeRunning] = useState(false);
  const [judgeCases, setJudgeCases] = useState<JudgeCase[]>([
    { id: "case-1", input: "", expected: "" },
  ]);
  const [allowNetwork, setAllowNetwork] = useState(false);
  const [copied, setCopied] = useState(false);
  const [insertedOutput, setInsertedOutput] = useState(false);
  const [copiedInstall, setCopiedInstall] = useState(false);
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [wrapNote, setWrapNote] = useState<string | null>(null);
  const [contextCount, setContextCount] = useState(0);
  const [stdout, setStdout] = useState("");
  const [stderr, setStderr] = useState("");
  const [truncated, setTruncated] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [focusLine, setFocusLine] = useState<{
    line: number;
    nonce: number;
  } | null>(null);
  const [summary, setSummary] = useState<{
    exitCode: number | null;
    elapsedMs: number;
    timedOut: boolean;
    cancelled: boolean;
  } | null>(null);

  const activeRunIdRef = useRef<string | null>(null);
  const codeRef = useRef(node.textContent);
  const lastRunAllNonceRef = useRef(runAllNonce);
  codeRef.current = node.textContent;

  const matchedRunner = runners.find(
    (r) =>
      r.id.toLowerCase() === language.toLowerCase() ||
      r.aliases.some((a) => a.toLowerCase() === language.toLowerCase())
  );

  const syncCodeToDoc = useCallback(
    (nextCode: string) => {
      codeRef.current = nextCode;
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof pos !== "number") return;
      const currentNode = editor.state.doc.nodeAt(pos);
      if (!currentNode || currentNode.textContent === nextCode) return;

      const from = pos + 1;
      const to = pos + 1 + currentNode.content.size;
      const replacement = nextCode
        ? Fragment.from(editor.state.schema.text(nextCode))
        : Fragment.empty;
      const tr = editor.state.tr.replaceWith(from, to, replacement);
      editor.view.dispatch(tr);
    },
    [editor, getPos]
  );

  const collectPrecedingSameLangBlocks = useCallback((): string[] => {
    if (!notebookContextMode || !supportsNotebookContext(language)) return [];
    const myPos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof myPos !== "number") return [];
    const targetNorm = normalizeNotebookLang(language);
    const prevBlocks: string[] = [];
    editor.state.doc.descendants((desc, pos) => {
      if (pos >= myPos) return false;
      if (desc.type.name === "codeBlock") {
        const blkLang = ((desc.attrs.language as string | null) ?? "python").trim();
        if (normalizeNotebookLang(blkLang) === targetNorm) {
          prevBlocks.push(desc.textContent);
        }
      }
      return true;
    });
    return prevBlocks;
  }, [editor, getPos, language, notebookContextMode]);

  const handleRun = useCallback(async () => {
    if (running || isMermaid || !matchedRunner) return;
    const runId = crypto.randomUUID();
    activeRunIdRef.current = runId;
    setRunning(true);
    setStage("starting");
    setWrapNote(null);
    setStdout("");
    setStderr("");
    setTruncated(false);
    setSummary(null);

    const codeSnapshot = codeRef.current;
    const preceding = collectPrecedingSameLangBlocks();
    const stitched = stitchNotebookContext(language, preceding, codeSnapshot);
    const hooked = maybeInjectPythonRichHook(language, stitched.code);
    setContextCount(stitched.usedCount);

    let rawStdout = "";
    let accStderr = "";

    try {
      await runCodeSnippet({
        runId,
        language: matchedRunner.id,
        code: hooked.code,
        options: {
          stdin: stdin || undefined,
          allow_network: allowNetwork,
          timeout_secs: useDocRunStore.getState().settings.sandboxTimeoutSecs,
          interactive_stdin: interactiveStdin,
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
              rawStdout += ev.chunk;
              setStdout(stripContextOutput(rawStdout, stitched.sentinel));
              break;
            case "stderr":
              accStderr += ev.chunk;
              setStderr((prev) => prev + ev.chunk);
              break;
            case "truncated":
              setTruncated(true);
              break;
            case "finished": {
              const cleanedStdout = stripContextOutput(
                rawStdout,
                stitched.sentinel
              );
              setStdout(cleanedStdout);
              setSummary({
                exitCode: ev.exit_code,
                elapsedMs: ev.elapsed_ms,
                timedOut: ev.timed_out,
                cancelled: ev.cancelled,
              });
              recordCodeOutput(language, codeSnapshot, {
                stdout: cleanedStdout,
                stderr: accStderr,
                exitCode: ev.exit_code,
                elapsedMs: ev.elapsed_ms,
                language,
                updatedAt: Date.now(),
              });
              break;
            }
          }
        },
      });
    } catch (err) {
      const msg = String(err) + "\n";
      accStderr += msg;
      setStderr((prev) => prev + msg);
    } finally {
      activeRunIdRef.current = null;
      setRunning(false);
      setStage(null);
    }
  }, [
    allowNetwork,
    collectPrecedingSameLangBlocks,
    isMermaid,
    language,
    matchedRunner,
    recordCodeOutput,
    running,
    stdin,
  ]);

  // Listen for "Run All Code Blocks" toolbar trigger
  useEffect(() => {
    if (runAllNonce > lastRunAllNonceRef.current) {
      lastRunAllNonceRef.current = runAllNonce;
      if (!isMermaid && matchedRunner && matchedRunner.installed) {
        void handleRun();
      }
    }
  }, [handleRun, isMermaid, matchedRunner, runAllNonce]);

  const handleRunJudge = async () => {
    if (judgeRunning || running || !matchedRunner) return;
    setJudgeRunning(true);
    const updated: JudgeCase[] = [];
    for (const tc of judgeCases) {
      let out = "";
      let errText = "";
      let elapsed = 0;
      let exitCode: number | null = null;
      try {
        await runCodeSnippet({
          runId: crypto.randomUUID(),
          language: matchedRunner.id,
          code: codeRef.current,
          options: {
            stdin: tc.input,
            allow_network: false,
          },
          onEvent: (ev) => {
            if (ev.type === "stdout") out += ev.chunk;
            else if (ev.type === "stderr") errText += ev.chunk;
            else if (ev.type === "finished") {
              elapsed = ev.elapsed_ms;
              exitCode = ev.exit_code;
            }
          },
        });
      } catch (e) {
        errText += String(e);
      }
      const actualNorm = (out || errText).trim().replace(/\r\n/g, "\n");
      const expectedNorm = tc.expected.trim().replace(/\r\n/g, "\n");
      updated.push({
        ...tc,
        actual: actualNorm,
        passed: exitCode === 0 && actualNorm === expectedNorm,
        elapsedMs: elapsed,
      });
    }
    setJudgeCases(updated);
    setJudgeRunning(false);
  };

  const handleInsertOutputToNote = () => {
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos !== "number") return;
    const afterPos = pos + node.nodeSize;
    const parsedSql = parseSqlOutput(stdout);
    const textBody =
      parsedSql.tables.length > 0
        ? parsedSql.tables
            .map((t) => {
              const header = `| ${t.columns.join(" | ")} |`;
              const sep = `| ${t.columns.map(() => "---").join(" | ")} |`;
              const rows = t.rows.map((r) => `| ${r.join(" | ")} |`).join("\n");
              return [header, sep, rows].filter(Boolean).join("\n");
            })
            .join("\n\n")
        : [stdout.trimEnd(), stderr.trimEnd() ? `[stderr]\n${stderr.trimEnd()}` : ""]
            .filter(Boolean)
            .join("\n");
    if (!textBody) return;

    editor
      .chain()
      .focus()
      .insertContentAt(afterPos, {
        type: "blockquote",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", marks: [{ type: "bold" }], text: "运行输出：" },
              {
                type: "text",
                marks: [{ type: "code" }],
                text: textBody.slice(0, 1200),
              },
            ],
          },
        ],
      })
      .run();
    setInsertedOutput(true);
    window.setTimeout(() => setInsertedOutput(false), 1600);
  };

  const handleStop = async () => {
    if (activeRunIdRef.current) {
      await stopCodeRun(activeRunIdRef.current);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(codeRef.current);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // Ignore clipboard failures
    }
  };

  const selectValue = isMermaid
    ? "mermaid"
    : matchedRunner
      ? matchedRunner.id
      : language;

  const diagnostics = useMemo(
    () => parseDiagnostics(matchedRunner?.id ?? language, stderr),
    [matchedRunner?.id, language, stderr]
  );
  const errorLines = useMemo(
    () => diagnostics.map((d) => d.line),
    [diagnostics]
  );

  // Auto-mount CodeMirror if compiler/runtime diagnostics highlight an error line
  useEffect(() => {
    if (errorLines.length > 0 && !editorMounted) {
      setEditorMounted(true);
    }
  }, [editorMounted, errorLines.length]);
  const sqlParsed = useMemo(() => parseSqlOutput(stdout), [stdout]);
  const richParsed = useMemo(
    () => parseRichOutputs(sqlParsed.plainText),
    [sqlParsed.plainText]
  );
  const missingGuide = useMemo(
    () =>
      matchedRunner && !matchedRunner.installed
        ? getToolchainGuide(matchedRunner.id)
        : null,
    [matchedRunner]
  );

  const handleCopyInstallCmd = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedInstall(true);
      window.setTimeout(() => setCopiedInstall(false), 1500);
    } catch {
      // ignore
    }
  };

  const judgePassCount = judgeCases.filter((c) => c.passed === true).length;
  const judgeEvaluated = judgeCases.some((c) => c.passed !== undefined);

  const handleCodeContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const sel = window.getSelection()?.toString() ?? "";
    const items: ContextMenuItem[] = [
      ...(!isMermaid && matchedRunner
        ? [
            running
              ? {
                  id: "cb-stop",
                  label: "停止运行",
                  icon: <Square className="h-3.5 w-3.5" />,
                  danger: true,
                  dividerAfter: true,
                  onClick: () => void handleStop(),
                }
              : {
                  id: "cb-run",
                  label: "运行当前代码",
                  shortcut: "Ctrl+Enter",
                  icon: <Play className="h-3.5 w-3.5" />,
                  dividerAfter: true,
                  onClick: () => void handleRun(),
                },
          ]
        : []),
      ...(sel
        ? [
            {
              id: "cb-copy-sel",
              label: "复制选中代码",
              shortcut: "Ctrl+C",
              icon: <Copy className="h-3.5 w-3.5" />,
              onClick: () => void navigator.clipboard.writeText(sel),
            },
          ]
        : []),
      {
        id: "cb-copy-all",
        label: "复制全部代码",
        icon: <Copy className="h-3.5 w-3.5" />,
        onClick: () => void handleCopy(),
      },
      {
        id: "cb-paste",
        label: "粘贴并追加代码",
        onClick: () => {
          void navigator.clipboard
            .readText()
            .then((clip) => {
              if (!clip) return;
              const next = codeRef.current
                ? `${codeRef.current}\n${clip}`
                : clip;
              syncCodeToDoc(next);
            })
            .catch(() => {});
        },
      },
      {
        id: "cb-codec",
        label: "编码与解码",
        dividerAfter: true,
        children: [
          {
            id: "cb-enc-b64",
            label: "代码块内容转 Base64",
            onClick: () => {
              try {
                syncCodeToDoc(encodeBase64Utf8(codeRef.current));
              } catch {
                // ignore
              }
            },
          },
          {
            id: "cb-dec-b64",
            label: "Base64 解码为纯文本",
            dividerAfter: true,
            onClick: () => {
              try {
                syncCodeToDoc(decodeBase64Utf8(codeRef.current));
              } catch (err) {
                setStderr(`Base64 解码失败：${String(err)}\n`);
              }
            },
          },
          {
            id: "cb-bin-to-b64",
            label: "二进制文件转 Base64（填入代码块）",
            onClick: () => {
              void pickBinaryFileAsBase64()
                .then((res) => {
                  if (!res.cancelled && res.base64 !== undefined) {
                    syncCodeToDoc(res.base64);
                  }
                })
                .catch((err) => setStderr(`编码失败：${String(err)}\n`));
            },
          },
          {
            id: "cb-b64-to-bin",
            label: sel ? "选中 Base64 转二进制文件..." : "代码块 Base64 转二进制文件...",
            onClick: () => {
              void dumpBase64TextToBinaryFile(sel || codeRef.current)
                .then((res) => {
                  if (!res.cancelled) {
                    setStdout(`${res.summary}\n`);
                  }
                })
                .catch((err) => setStderr(`转储失败：${String(err)}\n`));
            },
          },
        ],
      },
      ...(!isMermaid && (stdout || stderr)
        ? [
            {
              id: "cb-copy-out",
              label: "复制运行输出",
              icon: <Terminal className="h-3.5 w-3.5" />,
              onClick: () =>
                void navigator.clipboard.writeText(
                  [stdout, stderr].filter(Boolean).join("\n")
                ),
            },
            {
              id: "cb-insert-out",
              label: "将输出写入笔记",
              icon: <FileDown className="h-3.5 w-3.5" />,
              onClick: handleInsertOutputToNote,
            },
            {
              id: "cb-clear-out",
              label: "清空运行输出",
              icon: <Trash2 className="h-3.5 w-3.5" />,
              dividerAfter: true,
              onClick: () => {
                setStdout("");
                setStderr("");
                setSummary(null);
                setWrapNote(null);
                setContextCount(0);
                setTruncated(false);
              },
            },
          ]
        : []),
      ...(!isMermaid && matchedRunner && matchedRunner.id !== "sql"
        ? [
            {
              id: "cb-stdin",
              label: showStdin ? "隐藏标准输入面板" : "显示标准输入面板",
              icon: <Terminal className="h-3.5 w-3.5" />,
              onClick: () => setShowStdin((v) => !v),
            },
            {
              id: "cb-judge",
              label: showJudge ? "隐藏批量判题面板" : "打开批量判题面板",
              icon: <FlaskConical className="h-3.5 w-3.5" />,
              onClick: () => setShowJudge((v) => !v),
            },
            {
              id: "cb-net",
              label: allowNetwork ? "切换为断网沙箱" : "允许沙箱联网",
              icon: allowNetwork ? (
                <GlobeLock className="h-3.5 w-3.5" />
              ) : (
                <Globe className="h-3.5 w-3.5" />
              ),
              dividerAfter: true,
              onClick: () => setAllowNetwork((v) => !v),
            },
          ]
        : []),
      {
        id: "cb-delete",
        label: "删除此代码块",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        onClick: () => {
          const pos = typeof getPos === "function" ? getPos() : undefined;
          if (typeof pos !== "number") return;
          const tr = editor.state.tr.delete(pos, pos + node.nodeSize);
          editor.view.dispatch(tr);
        },
      },
    ];
    setCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  return (
    <NodeViewWrapper
      className="docrun-code-surface my-4 overflow-hidden rounded-xl border border-slate-800 shadow-sm"
      contentEditable={false}
      onContextMenu={handleCodeContextMenu}
    >
      {/* Code block toolbar (Single uncluttered row on phone with collapsible ⋯ tray, full inline on desktop) */}
      <div className="docrun-code-header flex items-center justify-between gap-1.5 border-b border-slate-800/90 px-2.5 py-1.5 text-xs sm:flex-wrap sm:gap-2 sm:px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <select
            value={selectValue}
            onChange={(e) => updateAttributes({ language: e.target.value })}
            className="max-w-[140px] truncate rounded-md border border-slate-700/80 bg-slate-950 px-2 py-0.5 font-mono text-xs text-slate-200 focus:border-sky-500 focus:outline-none sm:max-w-none"
          >
            {!matchedRunner && !isMermaid && (
              <option value={language}>{language || "text"}</option>
            )}
            {runners.map((r) => (
              <option key={r.id} value={r.id}>
                {r.display_name}
                {r.installed ? "" : " (未安装)"}
              </option>
            ))}
            <option value="mermaid">Mermaid 图表</option>
            <option value="text">Plain Text</option>
          </select>

          {isMermaid && (
            <div className="flex items-center rounded-md border border-slate-800 bg-slate-950/70 p-0.5 text-[11px]">
              {(
                [
                  ["preview", "预览"],
                  ["split", "分栏"],
                  ["code", "源码"],
                ] as const
              ).map(([modeId, label]) => (
                <button
                  key={modeId}
                  type="button"
                  onClick={() => setMermaidView(modeId)}
                  className={`rounded px-1.5 py-0.5 transition sm:px-2 ${
                    mermaidView === modeId
                      ? "bg-sky-500/20 text-sky-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {matchedRunner && !isMermaid && matchedRunner.id !== "sql" && (
            <div className="hidden items-center gap-1.5 sm:flex">
              <button
                type="button"
                onClick={() => setAllowNetwork((v) => !v)}
                className={`flex items-center gap-1 rounded-md border px-2 py-0.5 transition ${
                  allowNetwork
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                    : "border-slate-700/70 bg-slate-950/60 text-slate-400 hover:text-slate-200"
                }`}
                title="默认严格断网沙箱，点击切换联网权限"
              >
                {allowNetwork ? (
                  <Globe className="h-3 w-3" />
                ) : (
                  <GlobeLock className="h-3 w-3" />
                )}
                <span>{allowNetwork ? "允许联网" : "断网沙箱"}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowStdin((v) => !v)}
                className={`rounded-md border px-2 py-0.5 transition ${
                  showStdin
                    ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                    : "border-slate-700/70 bg-slate-950/60 text-slate-400 hover:text-slate-200"
                }`}
              >
                stdin
              </button>

              <button
                type="button"
                onClick={() => setShowJudge((v) => !v)}
                className={`flex items-center gap-1 rounded-md border px-2 py-0.5 transition ${
                  showJudge
                    ? "border-violet-500/40 bg-violet-500/15 text-violet-300"
                    : "border-slate-700/70 bg-slate-950/60 text-slate-400 hover:text-slate-200"
                }`}
                title="添加多组输入输出测试用例批量自动判题"
              >
                <FlaskConical className="h-3 w-3" />
                <span>判题</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isMermaid && (
            <span className="mr-1 hidden items-center gap-1 text-[11px] text-sky-400/80 sm:inline-flex">
              <Workflow className="h-3.5 w-3.5" />
              <span>实时图表</span>
            </span>
          )}

          {/* Mobile ⋯ toggle to keep code header single-row and thumb-friendly */}
          {!isMermaid && (
            <button
              type="button"
              onClick={() => setMobileToolsOpen((v) => !v)}
              className={`rounded-md border p-1 sm:hidden ${
                mobileToolsOpen
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                  : "border-slate-700/70 text-slate-400"
              }`}
              title="更多选项（沙箱、stdin、判题、复制）"
            >
              <Ellipsis className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="hidden rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200 sm:inline-flex"
            title="复制代码"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>

          {!isMermaid && (stdout || stderr) && (
            <button
              type="button"
              onClick={handleInsertOutputToNote}
              className="hidden items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-sky-300 sm:flex"
              title="将本次运行输出作为引用块插入到代码块下方"
            >
              {insertedOutput ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <FileDown className="h-3 w-3" />
              )}
              <span>{insertedOutput ? "已写入" : "写入笔记"}</span>
            </button>
          )}

          {!isMermaid && (stdout || stderr || summary) && (
            <button
              type="button"
              onClick={() => {
                setStdout("");
                setStderr("");
                setSummary(null);
                setWrapNote(null);
                setContextCount(0);
                setTruncated(false);
              }}
              className="hidden rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200 sm:inline-flex"
              title="清空输出"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}

          {matchedRunner &&
            !isMermaid &&
            (running ? (
              <button
                type="button"
                onClick={() => void handleStop()}
                className="flex items-center gap-1 rounded-md bg-rose-500/20 px-2.5 py-1 font-medium text-rose-300 ring-1 ring-rose-500/40 transition hover:bg-rose-500/30 sm:py-0.5"
              >
                <Square className="h-3 w-3" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRun()}
                className="flex items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-1 font-medium text-emerald-300 ring-1 ring-emerald-500/30 transition hover:bg-emerald-500/30 sm:py-0.5"
                title="运行代码块 (Ctrl+Enter)"
              >
                <Play className="h-3 w-3" />
                <span>运行</span>
              </button>
            ))}
        </div>
      </div>

      {/* Collapsible Mobile Secondary Code Actions Tray */}
      {mobileToolsOpen && !isMermaid && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/80 bg-slate-950/70 px-2.5 py-1.5 text-[11px] sm:hidden">
          {matchedRunner && matchedRunner.id !== "sql" && (
            <>
              <button
                type="button"
                onClick={() => setAllowNetwork((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 ${
                  allowNetwork
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                    : "border-slate-700/70 text-slate-300"
                }`}
              >
                {allowNetwork ? (
                  <Globe className="h-3 w-3" />
                ) : (
                  <GlobeLock className="h-3 w-3" />
                )}
                <span>{allowNetwork ? "允许联网" : "断网沙箱"}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowStdin((v) => !v)}
                className={`rounded-md border px-2 py-1 ${
                  showStdin
                    ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                    : "border-slate-700/70 text-slate-300"
                }`}
              >
                stdin
              </button>
              <button
                type="button"
                onClick={() => setShowJudge((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 ${
                  showJudge
                    ? "border-violet-500/40 bg-violet-500/15 text-violet-300"
                    : "border-slate-700/70 text-slate-300"
                }`}
              >
                <FlaskConical className="h-3 w-3" />
                <span>判题</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700/70 px-2 py-1 text-slate-300"
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
          {(stdout || stderr) && (
            <button
              type="button"
              onClick={handleInsertOutputToNote}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700/70 px-2 py-1 text-slate-300"
            >
              <FileDown className="h-3 w-3" />
              <span>{insertedOutput ? "已写入" : "写入笔记"}</span>
            </button>
          )}
          {(stdout || stderr || summary) && (
            <button
              type="button"
              onClick={() => {
                setStdout("");
                setStderr("");
                setSummary(null);
                setWrapNote(null);
                setContextCount(0);
                setTruncated(false);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700/70 px-2 py-1 text-slate-300"
            >
              <Trash2 className="h-3 w-3" />
              <span>清空输出</span>
            </button>
          )}
        </div>
      )}

      {/* Missing Toolchain Beginner Guide */}
      {missingGuide && !isMermaid && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <div className="flex min-w-0 items-center gap-2">
            <Wrench className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="truncate">
              未检测到 <code className="font-mono">{missingGuide.program}</code>，可运行：
              <code className="ml-1 rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-[11px] text-amber-100">
                {missingGuide.ubuntu}
              </code>
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyInstallCmd(missingGuide.ubuntu)}
            className="shrink-0 rounded border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-200 hover:bg-amber-500/25"
          >
            {copiedInstall ? "已复制命令" : "复制安装命令"}
          </button>
        </div>
      )}

      {/* Body: Mermaid Diagram or CodeMirror 6 Editor */}
      {isMermaid ? (
        <div
          className={
            mermaidView === "split"
              ? "grid grid-cols-1 divide-y divide-slate-800 md:grid-cols-2 md:divide-x md:divide-y-0"
              : ""
          }
        >
          {(mermaidView === "code" || mermaidView === "split") && (
            <div className="py-1.5">
              <CodeMirrorBox
                value={node.textContent}
                language="text"
                onChange={syncCodeToDoc}
                minHeight="90px"
              />
            </div>
          )}
          {(mermaidView === "preview" || mermaidView === "split") && (
            <Suspense
              fallback={
                <div className="px-4 py-6 text-center text-xs text-slate-500">
                  正在加载 Mermaid 图表引擎...
                </div>
              }
            >
              <MermaidPreview code={node.textContent} />
            </Suspense>
          )}
        </div>
      ) : editorMounted ? (
        <div className="py-1.5">
          <CodeMirrorBox
            value={node.textContent}
            language={language}
            onChange={syncCodeToDoc}
            onRunShortcut={matchedRunner ? () => void handleRun() : undefined}
            minHeight="56px"
            errorLines={errorLines}
            focusLine={focusLine}
          />
        </div>
      ) : (
        <div
          onClick={() => setEditorMounted(true)}
          className="group relative cursor-text overflow-x-auto px-3.5 py-2.5 font-mono text-[13px] leading-relaxed text-slate-200 transition hover:bg-slate-900/35"
          title="点击即可进入 CodeMirror 6 完整编辑模式"
        >
          <span className="pointer-events-none absolute right-2.5 top-2 rounded bg-slate-800/80 px-1.5 py-0.5 font-sans text-[10px] text-slate-400 opacity-0 transition group-hover:opacity-100">
            点击编辑
          </span>
          <pre className="m-0 whitespace-pre bg-transparent p-0 font-mono text-[13px] leading-[1.6] text-slate-200">
            <code>{node.textContent}</code>
          </pre>
        </div>
      )}

      {/* Optional stdin drawer */}
      {showStdin && !isMermaid && (
        <div className="border-t border-slate-800 bg-slate-900/60 px-3 py-2">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <label className="font-mono text-[11px] text-slate-400">
              标准输入 (stdin)
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={interactiveStdin}
                onChange={(e) => setInteractiveStdin(e.target.checked)}
                className="h-3.5 w-3.5 accent-sky-500"
              />
              <span>运行时实时交互输入 (Live Stdin)</span>
            </label>
          </div>
          <textarea
            value={stdin}
            onChange={(e) => setStdin(e.target.value)}
            rows={2}
            placeholder={
              interactiveStdin
                ? "预置初始输入（可选）；运行后可在下方输出区逐行实时发送输入..."
                : "每行作为一次 input() / scanf() 输入..."
            }
            className="w-full rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-200 focus:border-sky-500/60 focus:outline-none"
          />
        </div>
      )}

      {/* Algorithm Multi-Test-Case Auto Judge Drawer */}
      {showJudge && !isMermaid && (
        <div className="border-t border-slate-800 bg-slate-900/75 px-3 py-2.5 text-xs">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2 font-medium text-violet-300">
              <FlaskConical className="h-3.5 w-3.5" />
              <span>刷题测试用例自动判题</span>
              {judgeEvaluated && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] ${
                    judgePassCount === judgeCases.length
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-amber-500/20 text-amber-300"
                  }`}
                >
                  {judgePassCount}/{judgeCases.length} AC
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setJudgeCases((prev) => [
                    ...prev,
                    { id: `case-${Date.now()}`, input: "", expected: "" },
                  ])
                }
                className="flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                <Plus className="h-3 w-3" />
                <span>添加用例</span>
              </button>
              <button
                type="button"
                disabled={judgeRunning}
                onClick={() => void handleRunJudge()}
                className="flex items-center gap-1 rounded bg-violet-500/25 px-2.5 py-0.5 text-[11px] font-medium text-violet-200 ring-1 ring-violet-500/40 hover:bg-violet-500/35 disabled:opacity-50"
              >
                <Play className="h-3 w-3" />
                <span>{judgeRunning ? "判题中..." : "批量判题"}</span>
              </button>
            </div>
          </div>

          <div className="space-y-2">
            {judgeCases.map((tc, idx) => (
              <div
                key={tc.id}
                className="rounded-lg border border-slate-800 bg-slate-950/80 p-2"
              >
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className="font-mono text-slate-400">
                    用例 #{idx + 1}
                  </span>
                  <div className="flex items-center gap-2">
                    {tc.passed !== undefined && (
                      <span
                        className={`inline-flex items-center gap-1 font-mono text-[11px] font-semibold ${
                          tc.passed ? "text-emerald-400" : "text-rose-400"
                        }`}
                      >
                        {tc.passed ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5" />
                        )}
                        {tc.passed ? "AC" : "WA"} ({tc.elapsedMs ?? 0}ms)
                      </span>
                    )}
                    {judgeCases.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setJudgeCases((prev) =>
                            prev.filter((c) => c.id !== tc.id)
                          )
                        }
                        className="text-slate-500 hover:text-rose-400"
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <textarea
                    rows={2}
                    value={tc.input}
                    onChange={(e) =>
                      setJudgeCases((prev) =>
                        prev.map((c) =>
                          c.id === tc.id ? { ...c, input: e.target.value } : c
                        )
                      )
                    }
                    placeholder="输入 (stdin)"
                    className="rounded border border-slate-800 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200 focus:border-violet-500/50 focus:outline-none"
                  />
                  <textarea
                    rows={2}
                    value={tc.expected}
                    onChange={(e) =>
                      setJudgeCases((prev) =>
                        prev.map((c) =>
                          c.id === tc.id
                            ? { ...c, expected: e.target.value }
                            : c
                        )
                      )
                    }
                    placeholder="期望输出 (expected stdout)"
                    className="rounded border border-slate-800 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200 focus:border-violet-500/50 focus:outline-none"
                  />
                </div>
                {tc.passed === false && (
                  <div className="mt-1.5 rounded bg-rose-500/10 px-2 py-1 font-mono text-[11px] text-rose-200">
                    实际输出：{tc.actual || "(空)"}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Streaming Output & SQL Tables & Beginner Diagnostics Panel */}
      {!isMermaid && (running || stdout || stderr || summary) && (
        <div className="docrun-code-header border-t border-slate-800 px-3.5 py-2.5 font-mono text-xs">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-400">
            <span className="flex flex-wrap items-center gap-1.5">
              <Terminal className="h-3.5 w-3.5 text-sky-400" />
              {running
                ? stage === "compiling"
                  ? "编译中..."
                  : "本地沙箱运行中..."
                : summary?.timedOut
                  ? "已超时强杀"
                  : summary?.cancelled
                    ? "已手动停止"
                    : summary?.exitCode === 0
                      ? "执行成功 (exit 0)"
                      : `执行失败 (exit ${summary?.exitCode ?? "?"})`}
              {contextCount > 0 && (
                <span
                  className="inline-flex items-center gap-1 rounded border border-violet-500/30 bg-violet-500/10 px-1.5 py-0.5 font-sans text-[10px] text-violet-300"
                  title="Notebook 模式：自动继承了前面同语言代码块的变量/表定义"
                >
                  <Layers className="h-2.5 w-2.5" />
                  <span>串联前 {contextCount} 块</span>
                </span>
              )}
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

          {/* Beginner-friendly diagnostic highlights & jump buttons */}
          {diagnostics.length > 0 && (
            <div className="mb-2 space-y-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 font-sans text-xs">
              {diagnostics.map((d, idx) => (
                <div key={`${d.line}-${idx}`} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-rose-200">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <button
                      type="button"
                      onClick={() =>
                        setFocusLine({ line: d.line, nonce: Date.now() })
                      }
                      className="rounded bg-rose-500/25 px-1.5 py-0.5 font-mono text-[11px] font-medium text-rose-100 underline-offset-2 hover:bg-rose-500/40 hover:underline"
                      title="点击定位到出错代码行"
                    >
                      第 {d.line} 行{d.column ? `:${d.column}` : ""}
                    </button>
                    <span className="font-mono text-[11px] text-rose-200/95">
                      {d.message}
                    </span>
                  </div>
                  {d.friendlyHint && (
                    <div className="flex items-start gap-1.5 pl-5 text-[11px] leading-relaxed text-amber-200">
                      <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span>{d.friendlyHint}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* SQL Interactive Data Tables */}
          {sqlParsed.tables.length > 0 && (
            <SqlResultTables tables={sqlParsed.tables} />
          )}

          {/* Rich Media Outputs (Charts, SVG, Collapsible JSON, Tables) */}
          {richParsed.items.length > 0 && (
            <RichOutputPanel items={richParsed.items} />
          )}

          {richParsed.plainText && (
            <pre className="m-0 whitespace-pre-wrap break-words bg-transparent p-0 text-emerald-200">
              {richParsed.plainText}
            </pre>
          )}
          {stderr && (
            <pre className="m-0 mt-1 whitespace-pre-wrap break-words bg-transparent p-0 text-rose-300">
              {stderr}
            </pre>
          )}
          {!running &&
            (Boolean(stderr.trim()) ||
              (summary !== null &&
                summary.exitCode !== null &&
                summary.exitCode !== 0)) && (
              <CodeAiFixPanel
                language={language}
                code={codeRef.current}
                stderr={stderr}
                stdout={richParsed.plainText}
                exitCode={summary?.exitCode ?? null}
                onApplyFix={(fixedCode, runAfter) => {
                  setEditorMounted(true);
                  syncCodeToDoc(fixedCode);
                  if (runAfter) {
                    window.setTimeout(() => void handleRun(), 60);
                  }
                }}
              />
            )}
          {truncated && (
            <p className="mt-1.5 text-amber-300">
              [输出超过安全上限，已自动截断]
            </p>
          )}
          {running && interactiveStdin && activeRunIdRef.current && (
            <form
              className="mt-2 flex items-center gap-1.5 border-t border-slate-800/80 pt-2"
              onSubmit={(e) => {
                e.preventDefault();
                const rid = activeRunIdRef.current;
                if (!rid) return;
                const line = liveInput + "\n";
                setLiveInput("");
                setStdout((prev) => prev + `> ${line}`);
                void sendCodeStdin(rid, line);
              }}
            >
              <span className="font-mono text-sky-400">&gt;</span>
              <input
                type="text"
                value={liveInput}
                onChange={(e) => setLiveInput(e.target.value)}
                placeholder="输入一行并回车发送到正在运行的程序..."
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              />
              <button
                type="submit"
                className="shrink-0 rounded bg-sky-600 px-2.5 py-1 font-sans text-[11px] font-medium text-white hover:bg-sky-500"
              >
                发送
              </button>
              <button
                type="button"
                onClick={() => {
                  const rid = activeRunIdRef.current;
                  if (rid) void closeCodeStdin(rid);
                }}
                title="关闭标准输入流 (发送 EOF / Ctrl+D)"
                className="shrink-0 rounded border border-slate-700 px-2 py-1 font-sans text-[11px] text-slate-300 hover:bg-slate-800"
              >
                EOF
              </button>
            </form>
          )}
        </div>
      )}
      <ContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
    </NodeViewWrapper>
  );
});

/**
 * TipTap CodeBlock extension rendered with embedded CodeMirror 6 + DocRun local sandbox execution
 * (plus Notebook cross-block context, built-in SQL table rendering, auto-judge, and live Mermaid).
 */
export const RunnableCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(RunnableCodeBlockView, {
      stopEvent: () => true,
      ignoreMutation: () => true,
    });
  },
});

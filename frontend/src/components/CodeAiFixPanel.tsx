import { useMemo, useRef, useState } from "react";
import { Check, Loader2, Play, Sparkles, Square, X } from "lucide-react";
import {
  extractFixedCodeBlock,
  getAiApiKey,
  loadAiConfig,
} from "../lib/aiConfig";
import { computeSideBySideDiff } from "../lib/diffEngine";
import { aiChatStream, aiStopChat } from "../lib/ipc";

interface CodeAiFixPanelProps {
  language: string;
  code: string;
  stderr: string;
  stdout: string;
  exitCode: number | null;
  onApplyFix: (fixedCode: string, runAfter: boolean) => void;
}

export default function CodeAiFixPanel({
  language,
  code,
  stderr,
  stdout,
  exitCode,
  onApplyFix,
}: CodeAiFixPanelProps) {
  const [open, setOpen] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [reply, setReply] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState(false);
  const reqIdRef = useRef<string | null>(null);

  const fixedCode = useMemo(() => extractFixedCodeBlock(reply), [reply]);
  const diffRows = useMemo(() => {
    if (!fixedCode || fixedCode === code) return [];
    return computeSideBySideDiff(code, fixedCode).rows.filter(
      (r) => r.kind !== "equal"
    );
  }, [code, fixedCode]);

  const handleDiagnose = async () => {
    const cfg = loadAiConfig();
    const apiKey = getAiApiKey();
    setOpen(true);
    setStreaming(true);
    setReply("");
    setError(null);
    setApplied(false);

    const requestId = `code-fix-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    reqIdRef.current = requestId;

    const prompt = [
      `以下是一段在本地沙箱运行失败的 ${language} 代码（exit_code=${exitCode ?? "unknown"}）：`,
      "",
      `\`\`\`${language}`,
      code,
      "```",
      "",
      stderr ? `错误信息 (stderr):\n\`\`\`\n${stderr.slice(0, 3000)}\n\`\`\`` : "",
      stdout ? `标准输出 (stdout):\n\`\`\`\n${stdout.slice(0, 1000)}\n\`\`\`` : "",
      "",
      "请用简洁中文完成两件事：",
      "1. 用 1~3 句话说明报错原因；",
      `2. 给出可直接替换运行的完整修复后代码，且只放在一个 \`\`\`${language} ... \`\`\` 代码块中。`,
    ]
      .filter(Boolean)
      .join("\n");

    try {
      await aiChatStream(
        requestId,
        {
          base_url: cfg.baseUrl,
          api_key: apiKey || undefined,
          model: cfg.model,
          temperature: 0.2,
          messages: [
            {
              role: "system",
              content:
                "你是精通多语言调试的编程助手。精准分析报错并输出可直接运行的完整修复代码。",
            },
            { role: "user", content: prompt },
          ],
        },
        (ev) => {
          if (ev.kind === "delta") {
            setReply((prev) => prev + ev.text);
          } else if (ev.kind === "done") {
            if (ev.full_text) setReply(ev.full_text);
            setStreaming(false);
          } else if (ev.kind === "error") {
            setError(ev.message);
            setStreaming(false);
          }
        }
      );
    } catch (err) {
      setError(
        `${String(err)}（提示：请点击顶部「AI 助手」确认 Ollama 或 API Key 已配置）`
      );
    } finally {
      setStreaming(false);
      reqIdRef.current = null;
    }
  };

  const handleStop = () => {
    if (reqIdRef.current) {
      void aiStopChat(reqIdRef.current);
      reqIdRef.current = null;
    }
    setStreaming(false);
  };

  return (
    <div className="mt-2 font-sans">
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={streaming}
          onClick={() => void handleDiagnose()}
          className="inline-flex items-center gap-1.5 rounded-md border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-[11px] font-medium text-violet-200 transition hover:bg-violet-500/25 disabled:opacity-50"
          title="使用你配置的 BYOK 本地 Ollama / 云端 AI 诊断报错并生成 Diff 修复"
        >
          {streaming ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Sparkles className="h-3 w-3 text-violet-300" />
          )}
          <span>{streaming ? "AI 诊断中..." : "AI 诊断修复"}</span>
        </button>

        {streaming && (
          <button
            type="button"
            onClick={handleStop}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            <Square className="h-3 w-3" />
            <span>停止</span>
          </button>
        )}

        {open && !streaming && (
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="inline-flex items-center gap-0.5 text-[11px] text-slate-500 hover:text-slate-300"
          >
            <X className="h-3 w-3" />
            <span>收起</span>
          </button>
        )}
      </div>

      {open && (
        <div className="mt-2 space-y-2 rounded-lg border border-violet-500/30 bg-slate-950/85 p-3 text-xs">
          {error && (
            <div className="rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
              {error}
            </div>
          )}

          {reply && (
            <div className="whitespace-pre-wrap break-words text-[11.5px] leading-relaxed text-slate-200">
              {reply.replace(/```[^\r\n]*\r?\n[\s\S]*?```/, "").trim() ||
                (streaming ? "正在生成修复方案..." : "已生成修复补丁：")}
            </div>
          )}

          {fixedCode && (
            <div className="overflow-hidden rounded-md border border-slate-800 bg-slate-900/70">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-2.5 py-1.5">
                <span className="text-[11px] font-medium text-violet-300">
                  修复 Diff 预览（{diffRows.length} 处行变更）
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onApplyFix(fixedCode, false);
                      setApplied(true);
                    }}
                    className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700"
                  >
                    <Check className="h-3 w-3 text-emerald-400" />
                    <span>{applied ? "已应用" : "应用修复"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyFix(fixedCode, true);
                      setApplied(true);
                      setOpen(false);
                    }}
                    className="inline-flex items-center gap-1 rounded bg-emerald-600/80 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-500"
                  >
                    <Play className="h-3 w-3" />
                    <span>应用并重新运行</span>
                  </button>
                </div>
              </div>
              <div className="max-h-56 overflow-auto p-2 font-mono text-[11px] leading-relaxed">
                {diffRows.length === 0 ? (
                  <pre className="m-0 whitespace-pre-wrap text-emerald-200">
                    {fixedCode}
                  </pre>
                ) : (
                  diffRows.map((row, idx) => (
                    <div
                      key={idx}
                      className={
                        row.kind === "del"
                          ? "bg-rose-500/15 px-1.5 text-rose-300"
                          : row.kind === "add"
                            ? "bg-emerald-500/15 px-1.5 text-emerald-300"
                            : "px-1.5 text-amber-200"
                      }
                    >
                      {row.kind === "del" && <div>- {row.leftText}</div>}
                      {row.kind === "add" && <div>+ {row.rightText}</div>}
                      {row.kind === "replace" && (
                        <>
                          <div className="bg-rose-500/15 text-rose-300">
                            - {row.leftText}
                          </div>
                          <div className="bg-emerald-500/15 text-emerald-300">
                            + {row.rightText}
                          </div>
                        </>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

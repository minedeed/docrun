import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bot,
  Check,
  Copy,
  Database,
  FilePlus2,
  FileText,
  RefreshCw,
  Send,
  Settings2,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  acpGetStatus,
  aiChatStream,
  aiListModels,
  aiStopChat,
  isDesktopAcpSupported,
  readVaultNote,
  vaultSearch,
  type AiChatMessage,
} from "../lib/ipc";
import {
  AI_CONFIG_KEY,
  AI_PRESETS,
  loadAiConfig,
  type AiProviderConfig,
} from "../lib/aiConfig";
import { getCachedSecret, saveSecret, SECRET_KEYS } from "../lib/secureStore";
import AntigravityAgentTab from "./AntigravityAgentTab";

export type { AiProviderConfig };

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  ragSources?: string[];
}

interface AiAssistantModalProps {
  open: boolean;
  docked?: boolean;
  initialPrompt?: string | null;
  activeNotePath: string | null;
  activeNoteMarkdown: string;
  onClose: () => void;
  onInsertToNote: (markdown: string) => void;
  onCreateNote: (title: string, content: string) => void;
  onShowToast: (msg: string) => void;
}

const AI_DRAWER_ENGINE_KEY = "docrun_ai_drawer_engine_v1";

export default function AiAssistantModal({
  open,
  docked = false,
  initialPrompt,
  activeNotePath,
  activeNoteMarkdown,
  onClose,
  onInsertToNote,
  onCreateNote,
  onShowToast,
}: AiAssistantModalProps) {
  const desktopAcp = isDesktopAcpSupported();
  const [engine, setEngine] = useState<"acp" | "http">(() => {
    if (!desktopAcp) return "http";
    try {
      const saved = localStorage.getItem(AI_DRAWER_ENGINE_KEY);
      if (saved === "acp" || saved === "http") return saved;
    } catch {
      // ignore
    }
    return "http";
  });
  const [acpDetected, setAcpDetected] = useState(false);

  const [config, setConfig] = useState<AiProviderConfig>(loadAiConfig);
  const [apiKey, setApiKey] = useState(() => getCachedSecret(SECRET_KEYS.AI_API_KEY));
  const [showConfig, setShowConfig] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);

  const [contextMode, setContextMode] = useState<"note" | "vault_rag" | "none">("note");
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activeReqIdRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const selectEngine = useCallback((next: "acp" | "http") => {
    setEngine(next);
    try {
      localStorage.setItem(AI_DRAWER_ENGINE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!open || !desktopAcp) return;
    let cancelled = false;
    void acpGetStatus().then((st) => {
      if (cancelled) return;
      setAcpDetected(st.available || st.connected);
      try {
        const saved = localStorage.getItem(AI_DRAWER_ENGINE_KEY);
        if (!saved && (st.available || st.connected)) {
          setEngine("acp");
        }
      } catch {
        // ignore
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, desktopAcp]);

  const saveConfig = useCallback((next: AiProviderConfig) => {
    setConfig(next);
    try {
      localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setApiKey(getCachedSecret(SECRET_KEYS.AI_API_KEY));
    if (initialPrompt?.trim()) {
      setInput(initialPrompt.trim());
    }
  }, [open, initialPrompt]);

  useEffect(() => {
    if (!open || docked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, docked, onClose]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, streaming]);

  const handleFetchModels = async () => {
    setModelsLoading(true);
    setErrorMsg(null);
    try {
      const list = await aiListModels(config.baseUrl, apiKey || undefined);
      setModels(list);
      if (list.length > 0 && !list.includes(config.model)) {
        saveConfig({ ...config, model: list[0] });
      }
      onShowToast(`已获取 ${list.length} 个可用模型`);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setModelsLoading(false);
    }
  };

  const handleSend = useCallback(
    async (overridePrompt?: string) => {
      const prompt = (overridePrompt ?? input).trim();
      if (!prompt || streaming) return;

      setErrorMsg(null);
      setInput("");
      const userId = `u_${Date.now()}`;
      const assistantId = `a_${Date.now() + 1}`;
      const reqId = `ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      activeReqIdRef.current = reqId;

      const ragSources: string[] = [];
      let contextBlock = "";

      if (contextMode === "note" && activeNoteMarkdown.trim()) {
        const snippet = activeNoteMarkdown.slice(0, 12000);
        contextBlock = `以下是用户当前打开的笔记《${activeNotePath ?? "未命名"}》内容（仅供回答参考）：\n\n${snippet}`;
      } else if (contextMode === "vault_rag") {
        try {
          const keywords = prompt
            .replace(/[^\p{L}\p{N}\s]+/gu, " ")
            .trim()
            .split(/\s+/)
            .filter((w) => w.length >= 2)
            .slice(0, 4)
            .join(" ");
          const hits = await vaultSearch(keywords || prompt.slice(0, 24));
          const topPaths = Array.from(new Set(hits.map((h) => h.rel_path))).slice(0, 4);
          const chunks: string[] = [];
          for (const rel of topPaths) {
            try {
              const txt = await readVaultNote(rel);
              ragSources.push(rel);
              chunks.push(`### 笔记：${rel}\n${txt.slice(0, 3200)}`);
            } catch {
              // ignore unreadable note
            }
          }
          if (chunks.length > 0) {
            contextBlock = `以下是从用户本地 Vault 知识库检索到的最相关笔记片段，请优先基于这些内容回答并标注引用来源：\n\n${chunks.join("\n\n---\n\n")}`;
          }
        } catch {
          // ignore search failure
        }
      }

      const historyMsgs: AiChatMessage[] = [
        {
          role: "system",
          content:
            "你是 DocRun 笔记与阅读软件内置的本地优先技术写作与学习助手。回答请准确、清晰、结构化，使用标准 Markdown；若引用代码请标注语言。",
        },
        ...(contextBlock ? [{ role: "system", content: contextBlock }] : []),
        ...turns.slice(-6).map((t) => ({ role: t.role, content: t.content })),
        { role: "user", content: prompt },
      ];

      setTurns((prev) => [
        ...prev,
        { id: userId, role: "user", content: prompt },
        { id: assistantId, role: "assistant", content: "", ragSources },
      ]);
      setStreaming(true);

      try {
        await aiChatStream(
          reqId,
          {
            base_url: config.baseUrl,
            api_key: apiKey || undefined,
            model: config.model,
            messages: historyMsgs,
            temperature: config.temperature,
          },
          (ev) => {
            if (ev.kind === "delta") {
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === assistantId
                    ? { ...t, content: t.content + ev.text }
                    : t
                )
              );
            } else if (ev.kind === "error") {
              setErrorMsg(ev.message);
            }
          }
        );
      } catch (err) {
        setErrorMsg(String(err));
      } finally {
        setStreaming(false);
        activeReqIdRef.current = null;
      }
    },
    [input, streaming, contextMode, activeNoteMarkdown, activeNotePath, turns, config, apiKey]
  );

  const handleStop = () => {
    if (activeReqIdRef.current) {
      void aiStopChat(activeReqIdRef.current);
    }
  };

  if (!open) return null;

  const panelBody = (
      <aside
        className={
          docked
            ? "flex h-full min-h-0 w-full flex-col bg-slate-900/85"
            : "docrun-popover flex h-full w-full max-w-xl flex-col border-l border-slate-700/80 shadow-2xl"
        }
        onClick={docked ? undefined : (e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-slate-100">
                {engine === "acp"
                  ? "Antigravity Agent (ACP)"
                  : "BYOK AI 写作与知识助手"}
              </div>
              <div className="truncate font-mono text-[10px] text-slate-400">
                {engine === "acp"
                  ? "Google Antigravity CLI · 官方 Agent Client Protocol"
                  : `${config.model} · ${AI_PRESETS[config.preset].label}`}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {engine === "http" && (
              <>
                <button
                  type="button"
                  onClick={() => setShowConfig((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition ${
                    showConfig
                      ? "border-sky-500/50 bg-sky-500/20 text-sky-200"
                      : "border-slate-700 text-slate-300 hover:bg-slate-800"
                  }`}
                  title="模型与 API 配置"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  <span>模型配置</span>
                </button>
                {turns.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setTurns([])}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                    title="清空对话"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Engine Switcher: Antigravity ACP vs BYOK HTTP API */}
        {desktopAcp && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-950/60 px-4 py-1.5 text-[11px]">
            <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => selectEngine("acp")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                  engine === "acp"
                    ? "bg-sky-500/25 text-sky-200"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Terminal className="h-3 w-3" />
                <span>Antigravity ACP</span>
                {acpDetected && (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                )}
              </button>
              <button
                type="button"
                onClick={() => selectEngine("http")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                  engine === "http"
                    ? "bg-sky-500/20 text-sky-200"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Bot className="h-3 w-3" />
                <span>BYOK HTTP API</span>
              </button>
            </div>
            <span className="hidden text-[10px] text-slate-500 sm:inline">
              {engine === "acp" ? "本机 agy 账号直连" : "Ollama / OpenAI 兼容"}
            </span>
          </div>
        )}

        {engine === "acp" ? (
          <AntigravityAgentTab
            open={open}
            initialPrompt={initialPrompt}
            activeNotePath={activeNotePath}
            activeNoteMarkdown={activeNoteMarkdown}
            onInsertToNote={onInsertToNote}
            onCreateNote={onCreateNote}
            onShowToast={onShowToast}
          />
        ) : (
          <>

        {/* Collapsible Provider Configuration */}
        {showConfig && (
          <div className="shrink-0 space-y-2.5 border-b border-slate-800 bg-slate-950/75 p-3.5 text-xs">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">服务预设</span>
                <select
                  value={config.preset}
                  onChange={(e) => {
                    const preset = e.target.value as AiProviderConfig["preset"];
                    saveConfig({
                      ...config,
                      preset,
                      baseUrl: AI_PRESETS[preset].baseUrl,
                      model: AI_PRESETS[preset].defaultModel,
                    });
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                >
                  {Object.entries(AI_PRESETS).map(([id, meta]) => (
                    <option key={id} value={id}>
                      {meta.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">模型名称</span>
                <div className="flex gap-1">
                  {models.length > 0 ? (
                    <select
                      value={config.model}
                      onChange={(e) => saveConfig({ ...config, model: e.target.value })}
                      className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-100"
                    >
                      {!models.includes(config.model) && (
                        <option value={config.model}>{config.model}</option>
                      )}
                      {models.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={config.model}
                      onChange={(e) => saveConfig({ ...config, model: e.target.value })}
                      placeholder="如 qwen2.5:7b / deepseek-chat"
                      className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                    />
                  )}
                  <button
                    type="button"
                    disabled={modelsLoading}
                    onClick={() => void handleFetchModels()}
                    className="shrink-0 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-slate-300 hover:border-sky-500/40"
                    title="拉取可用模型列表"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${modelsLoading ? "animate-spin" : ""}`} />
                  </button>
                </div>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">
                API Base URL（OpenAI 兼容，经由 Rust 后端直连，无 CORS 限制）
              </span>
              <input
                type="text"
                value={config.baseUrl}
                onChange={(e) => saveConfig({ ...config, baseUrl: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">
                API Key（可选，本地 Ollama 留空；自动加密存入本地凭据库）
              </span>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => {
                  const v = e.target.value;
                  setApiKey(v);
                  void saveSecret(SECRET_KEYS.AI_API_KEY, v);
                }}
                placeholder="sk-..."
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
              />
            </label>
          </div>
        )}

        {/* Context Scope Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/50 px-4 py-2 text-[11px]">
          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-0.5">
            <button
              type="button"
              onClick={() => setContextMode("note")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                contextMode === "note"
                  ? "bg-sky-500/20 text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <FileText className="h-3 w-3" />
              <span>当前笔记</span>
            </button>
            <button
              type="button"
              onClick={() => setContextMode("vault_rag")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                contextMode === "vault_rag"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Database className="h-3 w-3" />
              <span>全库 RAG 检索</span>
            </button>
            <button
              type="button"
              onClick={() => setContextMode("none")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                contextMode === "none"
                  ? "bg-slate-700 text-slate-100"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Bot className="h-3 w-3" />
              <span>自由对话</span>
            </button>
          </div>
          {contextMode === "note" && activeNotePath && (
            <span className="max-w-[200px] truncate font-mono text-[10px] text-slate-500">
              {activeNotePath}
            </span>
          )}
        </div>

        {/* Chat Messages */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          {turns.length === 0 && (
            <div className="space-y-3 py-4">
              <p className="text-center text-slate-400">
                完全由你掌控模型与密钥（支持本机 Ollama 零成本离线运行或 DeepSeek / OpenAI）。
              </p>
              <div className="grid grid-cols-2 gap-2">
                {[
                  ["总结当前笔记要点", "请用精炼的 Markdown 要点总结当前笔记的核心观点与行动项。"],
                  ["提炼标题与 #标签", "请为当前笔记建议 3 个精准标题和 5 个以 # 开头的主题标签，并给出简短摘要。"],
                  ["润色并纠正病句", "请在不改变原意的前提下润色当前笔记的表达，指出逻辑或语法问题并给出优化版本。"],
                  ["基于笔记库问答", "请总结我笔记库里最近记录的关键技术知识点和待办事项。"],
                ].map(([label, prompt]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => {
                      if (label === "基于笔记库问答") setContextMode("vault_rag");
                      void handleSend(prompt);
                    }}
                    className="rounded-xl border border-slate-800 bg-slate-900/70 p-2.5 text-left text-slate-300 transition hover:border-sky-500/40 hover:text-slate-100"
                  >
                    <div className="font-medium text-sky-300">{label}</div>
                    <div className="mt-0.5 line-clamp-2 text-[10px] text-slate-500">
                      {prompt}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {turns.map((turn) => (
            <div
              key={turn.id}
              className={`rounded-xl border p-3 ${
                turn.role === "user"
                  ? "ml-8 border-sky-500/30 bg-sky-500/10 text-slate-100"
                  : "mr-4 border-slate-800 bg-slate-900/80 text-slate-200"
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between text-[10px] text-slate-500">
                <span>{turn.role === "user" ? "你" : config.model}</span>
                {turn.ragSources && turn.ragSources.length > 0 && (
                  <span className="truncate text-emerald-400">
                    引用：{turn.ragSources.join(", ")}
                  </span>
                )}
              </div>
              <div className="whitespace-pre-wrap break-words leading-relaxed">
                {turn.content || (streaming ? "正在思考生成..." : "")}
              </div>
              {turn.role === "assistant" && turn.content.trim() && (
                <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-t border-slate-800/80 pt-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      onInsertToNote(`\n${turn.content.trim()}\n`);
                      onShowToast("已追加 AI 回复到当前笔记");
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-0.5 text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
                  >
                    <Send className="h-3 w-3" />
                    <span>插入当前笔记</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCreateNote(
                        `AI 笔记 ${new Date().toISOString().slice(0, 10)}`,
                        turn.content.trim()
                      );
                      onShowToast("已保存为新笔记");
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-0.5 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300"
                  >
                    <FilePlus2 className="h-3 w-3" />
                    <span>存为新笔记</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(turn.content.trim());
                      setCopiedId(turn.id);
                      window.setTimeout(() => setCopiedId(null), 1200);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-0.5 text-slate-400 hover:text-slate-100"
                  >
                    {copiedId === turn.id ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                </div>
              )}
            </div>
          ))}

          {errorMsg && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Input Composer */}
        <div className="shrink-0 border-t border-slate-800 bg-slate-900/80 p-3">
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="输入问题或写作指令（Enter 发送，Shift+Enter 换行）..."
              className="min-w-0 flex-1 resize-none rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
            />
            {streaming ? (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-rose-500/20 px-3 text-xs font-medium text-rose-200 hover:bg-rose-500/30"
              >
                <Square className="h-3.5 w-3.5" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!input.trim()}
                onClick={() => void handleSend()}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                <span>发送</span>
              </button>
            )}
          </div>
        </div>
          </>
        )}
      </aside>
  );

  if (docked) {
    return panelBody;
  }

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex justify-end backdrop-blur-xs"
      onClick={onClose}
    >
      {panelBody}
    </div>
  );
}

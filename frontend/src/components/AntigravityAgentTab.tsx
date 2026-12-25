import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileDiff,
  FilePlus2,
  FileText,
  FolderOpen,
  Loader2,
  Plug,
  Plus,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  Unplug,
  Wrench,
  XCircle,
} from "lucide-react";
import {
  acpCancel,
  acpConnect,
  acpDisconnect,
  acpGetStatus,
  acpNewSession,
  acpRespondPermission,
  acpSendPrompt,
  acpSetConfigOption,
  acpSetMode,
  isDesktopAcpSupported,
  onAcpEvent,
  type AcpConfigOption,
  type AcpStatus,
  type AcpUsage,
} from "../lib/ipc";
import {
  applyAcpEventToTurns,
  buildAcpPromptWithNote,
  formatUsageSummary,
  loadAcpPrefs,
  saveAcpPrefs,
  type AcpChatTurn,
  type AcpPendingPermission,
  type AcpToolCallState,
  type AcpUserPrefs,
} from "../lib/acpHelpers";

interface AntigravityAgentTabProps {
  open: boolean;
  initialPrompt?: string | null;
  activeNotePath: string | null;
  activeNoteMarkdown: string;
  onInsertToNote: (markdown: string) => void;
  onCreateNote: (title: string, content: string) => void;
  onShowToast: (msg: string) => void;
}

const MODE_LABELS: Record<string, string> = {
  default: "默认（按需审批）",
  "accept-edits": "自动接受改文件",
  auto: "智能自动",
  plan: "仅规划（Plan）",
};

function ToolCallCard({ tool }: { tool: AcpToolCallState }) {
  const [expanded, setExpanded] = useState(false);
  const isDone = tool.status === "completed" || tool.status === "done";
  const isFailed = tool.status === "failed" || tool.status === "error";
  const isRunning = !isDone && !isFailed;
  const hasDetails = Boolean(tool.rawInput || tool.outputText || tool.diff);

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/80 text-[11px]">
      <button
        type="button"
        onClick={() => hasDetails && setExpanded((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-slate-900/70"
      >
        {hasDetails ? (
          expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
          )
        ) : (
          <Wrench className="h-3 w-3 shrink-0 text-slate-500" />
        )}
        {tool.diff ? (
          <FileDiff className="h-3 w-3 shrink-0 text-amber-400" />
        ) : tool.toolKind === "execute" ? (
          <Terminal className="h-3 w-3 shrink-0 text-sky-400" />
        ) : (
          <Wrench className="h-3 w-3 shrink-0 text-slate-400" />
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-slate-200">
          {tool.title || tool.name}
        </span>
        <span
          className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
            isDone
              ? "bg-emerald-500/15 text-emerald-300"
              : isFailed
                ? "bg-rose-500/15 text-rose-300"
                : "bg-sky-500/15 text-sky-300"
          }`}
        >
          {isRunning ? (
            <Loader2 className="h-2.5 w-2.5 animate-spin" />
          ) : isDone ? (
            <CheckCircle2 className="h-2.5 w-2.5" />
          ) : (
            <XCircle className="h-2.5 w-2.5" />
          )}
          <span>{isRunning ? "执行中" : isDone ? "完成" : "失败"}</span>
        </span>
      </button>

      {expanded && hasDetails && (
        <div className="space-y-2 border-t border-slate-800/80 px-2.5 py-2 font-mono text-[10px]">
          {tool.path && (
            <div className="truncate text-slate-400">路径：{tool.path}</div>
          )}
          {tool.rawInput && (
            <div>
              <div className="mb-0.5 text-slate-500">参数</div>
              <pre className="max-h-36 overflow-auto rounded bg-slate-900/90 p-2 whitespace-pre-wrap break-all text-slate-300">
                {tool.rawInput}
              </pre>
            </div>
          )}
          {tool.diff && (
            <div className="space-y-1">
              <div className="text-amber-300">
                文件变更 Diff（{tool.diff.path || tool.path || "文件"}）
              </div>
              {tool.diff.old_text && (
                <pre className="max-h-36 overflow-auto rounded border border-rose-500/25 bg-rose-950/30 p-2 whitespace-pre-wrap break-words text-rose-200">
                  {tool.diff.old_text}
                </pre>
              )}
              {tool.diff.new_text && (
                <pre className="max-h-36 overflow-auto rounded border border-emerald-500/25 bg-emerald-950/30 p-2 whitespace-pre-wrap break-words text-emerald-200">
                  {tool.diff.new_text}
                </pre>
              )}
            </div>
          )}
          {tool.outputText && (
            <div>
              <div className="mb-0.5 text-slate-500">输出</div>
              <pre className="max-h-40 overflow-auto rounded bg-slate-900/90 p-2 whitespace-pre-wrap break-words text-slate-300">
                {tool.outputText}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function AntigravityAgentTab({
  open,
  initialPrompt,
  activeNotePath,
  activeNoteMarkdown,
  onInsertToNote,
  onCreateNote,
  onShowToast,
}: AntigravityAgentTabProps) {
  const desktopSupported = isDesktopAcpSupported();
  const [prefs, setPrefs] = useState<AcpUserPrefs>(loadAcpPrefs);
  const [status, setStatus] = useState<AcpStatus | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [turns, setTurns] = useState<AcpChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [sessionTitle, setSessionTitle] = useState<string | null>(null);
  const [usage, setUsage] = useState<AcpUsage | null>(null);
  const [pendingPerms, setPendingPerms] = useState<AcpPendingPermission[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [expandedToolGroups, setExpandedToolGroups] = useState<Record<string, boolean>>({});

  const activeTurnIdRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const updatePrefs = useCallback((patch: Partial<AcpUserPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveAcpPrefs(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    if (initialPrompt?.trim()) {
      setInput(initialPrompt.trim());
    }
  }, [open, initialPrompt]);

  // Query live status whenever drawer opens
  useEffect(() => {
    if (!open || !desktopSupported) return;
    let cancelled = false;
    void acpGetStatus(prefs.customBinary).then((st) => {
      if (!cancelled) setStatus(st);
    });
    return () => {
      cancelled = true;
    };
  }, [open, desktopSupported, prefs.customBinary]);

  // Subscribe to ACP streaming events from Rust backend
  useEffect(() => {
    if (!desktopSupported) return;
    let unlisten: (() => void) | null = null;
    void onAcpEvent((ev) => {
      if (
        ev.kind === "message_chunk" ||
        ev.kind === "thought_chunk" ||
        ev.kind === "tool_call"
      ) {
        setTurns((prev) =>
          applyAcpEventToTurns(prev, activeTurnIdRef.current, ev)
        );
      } else if (ev.kind === "permission_request") {
        setPendingPerms((prev) => {
          if (prev.some((p) => p.requestId === ev.request_id)) return prev;
          return [
            ...prev,
            {
              requestId: ev.request_id,
              sessionId: ev.session_id,
              toolCallId: ev.tool_call_id,
              title: ev.title,
              toolKind: ev.tool_kind,
              toolName: ev.tool_name,
              rawInput: ev.raw_input,
              options: ev.options,
            },
          ];
        });
      } else if (ev.kind === "usage_update") {
        setUsage(ev.usage);
      } else if (ev.kind === "config_options_updated") {
        setStatus((prev) =>
          prev ? { ...prev, config_options: ev.config_options } : prev
        );
      } else if (ev.kind === "mode_updated") {
        setStatus((prev) =>
          prev ? { ...prev, current_mode_id: ev.mode_id } : prev
        );
      } else if (ev.kind === "session_info_updated") {
        setSessionTitle(ev.title);
      } else if (ev.kind === "status_changed") {
        setStatus((prev) =>
          prev ? { ...prev, connected: ev.connected } : prev
        );
        if (!ev.connected) {
          setStreaming(false);
          setPendingPerms([]);
          if (ev.reason) {
            setErrorMsg(`Antigravity ACP 已断开：${ev.reason}`);
          }
        }
      } else if (ev.kind === "error") {
        setErrorMsg(ev.message);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [desktopSupported]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, pendingPerms, streaming]);

  const handleConnect = useCallback(async () => {
    setConnecting(true);
    setErrorMsg(null);
    try {
      const st = await acpConnect({
        customBinary: prefs.customBinary,
        sandbox: prefs.sandbox,
      });
      setStatus(st);
      onShowToast(
        `已连接 ${st.agent_name ?? "Antigravity ACP"}${st.tier_name ? ` · ${st.tier_name}` : ""}`
      );
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setConnecting(false);
    }
  }, [prefs.customBinary, prefs.sandbox, onShowToast]);

  const handleDisconnect = useCallback(async () => {
    try {
      await acpDisconnect();
      setStreaming(false);
      setPendingPerms([]);
      setUsage(null);
      setSessionTitle(null);
      const st = await acpGetStatus(prefs.customBinary);
      setStatus(st);
      onShowToast("已断开 Antigravity ACP");
    } catch (err) {
      setErrorMsg(String(err));
    }
  }, [prefs.customBinary, onShowToast]);

  const handleNewSession = useCallback(async () => {
    if (streaming) return;
    setErrorMsg(null);
    try {
      const st = await acpNewSession();
      setStatus(st);
      setTurns([]);
      setPendingPerms([]);
      setUsage(null);
      setSessionTitle(null);
      onShowToast("已创建新的 ACP 会话");
    } catch (err) {
      setErrorMsg(String(err));
    }
  }, [streaming, onShowToast]);

  const handleConfigChange = useCallback(
    async (opt: AcpConfigOption, value: string) => {
      setErrorMsg(null);
      try {
        if (opt.id === "mode") {
          await acpSetMode(value, status?.session_id);
          setStatus((prev) =>
            prev
              ? {
                  ...prev,
                  current_mode_id: value,
                  config_options: prev.config_options.map((c) =>
                    c.id === "mode" ? { ...c, current_value: value } : c
                  ),
                }
              : prev
          );
        } else {
          const updated = await acpSetConfigOption(
            opt.id,
            value,
            status?.session_id
          );
          if (updated.length > 0) {
            setStatus((prev) =>
              prev ? { ...prev, config_options: updated } : prev
            );
          }
        }
      } catch (err) {
        setErrorMsg(String(err));
      }
    },
    [status?.session_id]
  );

  const handleSend = useCallback(
    async (overridePrompt?: string) => {
      const rawPrompt = (overridePrompt ?? input).trim();
      if (!rawPrompt || streaming) return;

      setErrorMsg(null);
      setInput("");

      // Auto-connect seamlessly on first send if `agy` is available
      let currentStatus = status;
      if (!currentStatus?.connected) {
        setConnecting(true);
        try {
          currentStatus = await acpConnect({
            customBinary: prefs.customBinary,
            sandbox: prefs.sandbox,
          });
          setStatus(currentStatus);
        } catch (err) {
          setErrorMsg(String(err));
          setInput(rawPrompt);
          setConnecting(false);
          return;
        } finally {
          setConnecting(false);
        }
      }

      const finalPrompt = buildAcpPromptWithNote(
        rawPrompt,
        prefs.attachActiveNote,
        activeNotePath,
        activeNoteMarkdown
      );

      const userId = `acp_u_${Date.now()}`;
      const assistantId = `acp_a_${Date.now() + 1}`;
      activeTurnIdRef.current = assistantId;

      setTurns((prev) => [
        ...prev,
        {
          id: userId,
          role: "user",
          content: rawPrompt,
          noteAttached: prefs.attachActiveNote ? activeNotePath : null,
        },
        {
          id: assistantId,
          role: "assistant",
          content: "",
          thought: "",
          toolCalls: [],
        },
      ]);
      setStreaming(true);

      try {
        await acpSendPrompt(finalPrompt, currentStatus.session_id);
      } catch (err) {
        setErrorMsg(String(err));
      } finally {
        setStreaming(false);
        setPendingPerms([]);
        activeTurnIdRef.current = null;
      }
    },
    [
      input,
      streaming,
      status,
      prefs.customBinary,
      prefs.sandbox,
      prefs.attachActiveNote,
      activeNotePath,
      activeNoteMarkdown,
    ]
  );

  const handleCancel = useCallback(() => {
    void acpCancel(status?.session_id);
  }, [status?.session_id]);

  const handlePermissionDecision = useCallback(
    async (requestId: string, optionId: string | null) => {
      setPendingPerms((prev) => prev.filter((p) => p.requestId !== requestId));
      try {
        await acpRespondPermission(requestId, optionId);
      } catch (err) {
        setErrorMsg(String(err));
      }
    },
    []
  );

  const configMap = useMemo(() => {
    const map = new Map<string, AcpConfigOption>();
    for (const c of status?.config_options ?? []) {
      map.set(c.id, c);
    }
    return map;
  }, [status?.config_options]);

  const modelOption = configMap.get("model");
  const thoughtOption = configMap.get("thought_level");
  const modeOption = configMap.get("mode");
  const usageLabel = formatUsageSummary(usage);

  if (!desktopSupported) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-slate-400">
        <Terminal className="h-8 w-8 text-slate-500" />
        <div className="font-medium text-slate-200">
          Antigravity ACP 仅支持桌面端
        </div>
        <p className="max-w-sm leading-relaxed">
          ACP 协议直接连接你电脑上安装的官方 Google Antigravity CLI（
          <code className="text-sky-300">agy acp</code>
          ）。移动端或纯浏览器预览请切换到上方的「BYOK HTTP API」模式。
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Connection & Controls Strip */}
      <div className="shrink-0 space-y-2 border-b border-slate-800 bg-slate-950/65 px-3.5 py-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                status?.connected
                  ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]"
                  : status?.available
                    ? "bg-amber-400"
                    : "bg-slate-600"
              }`}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 truncate font-medium text-slate-100">
                <span className="truncate">
                  {status?.connected
                    ? `${status.agent_name ?? "Antigravity ACP"} ${status.agent_version ? `v${status.agent_version}` : ""}`
                    : status?.available
                      ? "已检测到本机 agy CLI（未连接）"
                      : "未检测到本机 agy CLI"}
                </span>
                {status?.tier_name && (
                  <span className="shrink-0 rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-200">
                    {status.tier_name}
                  </span>
                )}
              </div>
              {status?.cwd && (
                <div className="flex items-center gap-1 truncate font-mono text-[10px] text-slate-500">
                  <FolderOpen className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{status.cwd}</span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1">
            {status?.connected ? (
              <>
                <button
                  type="button"
                  disabled={streaming}
                  onClick={() => void handleNewSession()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                  title="新建干净 ACP 会话"
                >
                  <Plus className="h-3 w-3" />
                  <span>新会话</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                  title="断开 ACP 进程"
                >
                  <Unplug className="h-3 w-3" />
                  <span>断开</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={connecting}
                onClick={() => void handleConnect()}
                className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-1 text-[11px] font-medium text-emerald-200 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-50"
              >
                {connecting ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Plug className="h-3 w-3" />
                )}
                <span>{connecting ? "握手中..." : "连接 agy acp"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className={`rounded-md border p-1 transition ${
                showAdvanced
                  ? "border-sky-500/50 bg-sky-500/20 text-sky-200"
                  : "border-slate-700 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              }`}
              title="ACP 高级选项（自定义路径 / 终端沙箱）"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </button>
            {turns.length > 0 && (
              <button
                type="button"
                onClick={() => setTurns([])}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                title="清空界面记录"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Live ACP Model / Thinking / Permission Mode Selectors */}
        {status?.connected && (modelOption || thoughtOption || modeOption) && (
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
            {modelOption && (
              <select
                value={modelOption.current_value}
                onChange={(e) =>
                  void handleConfigChange(modelOption, e.target.value)
                }
                disabled={streaming}
                className="rounded-md border border-slate-700/90 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-sky-500 disabled:opacity-50"
                title="ACP 模型选择"
              >
                {modelOption.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.name}
                  </option>
                ))}
              </select>
            )}
            {thoughtOption && (
              <select
                value={thoughtOption.current_value}
                onChange={(e) =>
                  void handleConfigChange(thoughtOption, e.target.value)
                }
                disabled={streaming}
                className="rounded-md border border-slate-700/90 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-sky-500 disabled:opacity-50"
                title="思考深度（Thinking Level）"
              >
                {thoughtOption.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    思考：{opt.name}
                  </option>
                ))}
              </select>
            )}
            {modeOption && (
              <select
                value={status.current_mode_id ?? modeOption.current_value}
                onChange={(e) =>
                  void handleConfigChange(modeOption, e.target.value)
                }
                disabled={streaming}
                className="rounded-md border border-slate-700/90 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-sky-500 disabled:opacity-50"
                title="Agent 权限与执行模式"
              >
                {modeOption.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {MODE_LABELS[opt.value] ?? opt.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        {/* Advanced ACP Settings */}
        {showAdvanced && (
          <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-[11px]">
            <label className="block space-y-1">
              <span className="text-slate-400">
                自定义 ACP 命令路径（留空则自动探测系统 `agy`）
              </span>
              <input
                type="text"
                value={prefs.customBinary}
                onChange={(e) => updatePrefs({ customBinary: e.target.value })}
                placeholder={status?.binary_path ?? "/usr/local/bin/agy"}
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-[11px] text-slate-100"
              />
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={prefs.sandbox}
                onChange={(e) => updatePrefs({ sandbox: e.target.checked })}
                className="rounded border-slate-600"
              />
              <span>
                启用 <code className="text-sky-300">--sandbox</code>{" "}
                终端隔离模式（重连生效）
              </span>
            </label>
          </div>
        )}

        {/* Context Bar: Active Note Toggle + Session Title + Token Usage */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <button
            type="button"
            onClick={() =>
              updatePrefs({ attachActiveNote: !prefs.attachActiveNote })
            }
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 transition ${
              prefs.attachActiveNote && activeNotePath
                ? "border-sky-500/40 bg-sky-500/15 text-sky-200"
                : "border-slate-700 text-slate-400 hover:text-slate-200"
            }`}
            title="发送消息时附带当前正在编辑的笔记路径与内容"
          >
            <FileText className="h-3 w-3" />
            <span>
              {prefs.attachActiveNote && activeNotePath
                ? `附带当前笔记：${activeNotePath}`
                : "仅按 Vault 工作区上下文对话"}
            </span>
          </button>

          <div className="flex items-center gap-2 font-mono text-[10px] text-slate-500">
            {sessionTitle && (
              <span className="max-w-[140px] truncate text-slate-400">
                {sessionTitle}
              </span>
            )}
            {usageLabel && <span>{usageLabel}</span>}
          </div>
        </div>
      </div>

      {/* Messages Timeline */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-xs">
        {turns.length === 0 && (
          <div className="space-y-3 py-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-slate-300">
              <div className="flex items-center gap-1.5 font-medium text-sky-300">
                <ShieldCheck className="h-4 w-4" />
                <span>Google Antigravity CLI · 官方 ACP 协议直连</span>
              </div>
              <p className="mt-1.5 leading-relaxed text-[11px] text-slate-400">
                复用你本机 <code className="text-slate-200">agy login</code>{" "}
                的官方登录态与配额，以当前 DocRun Vault 为工作区，支持多轮 Agent
                推理、直接读写笔记、Diff 预览与工具权限审批。
              </p>
              {!status?.available && (
                <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                  未在 PATH 中找到 <code>agy</code>。请先安装 Google Antigravity
                  CLI 并执行 <code>agy login</code>，或在上方齿轮中指定路径。
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              {[
                [
                  "整理并润色当前笔记",
                  "请阅读当前笔记，梳理结构层次、修正表达并给出可直接替换的清晰 Markdown 版本。",
                ],
                [
                  "审查笔记中的代码",
                  "请检查当前笔记中的所有代码块，指出潜在 Bug 或边界问题，并给出修复方案。",
                ],
                [
                  "检索全库并总结",
                  "请检索我当前 Vault 笔记库中的相关笔记，帮我梳理最近的重点知识点与待办事项。",
                ],
                [
                  "直接起草新笔记",
                  "请帮我围绕当前主题整理一份结构化的学习指南，包含核心概念、示例和自测题。",
                ],
              ].map(([label, prompt]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => void handleSend(prompt)}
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

        {turns.map((turn) => {
          const isThoughtOpen = Boolean(expandedThoughts[turn.id]);
          const hasThought = Boolean(turn.thought?.trim());
          const hasTools = Boolean(turn.toolCalls && turn.toolCalls.length > 0);
          const isActiveTurn = streaming && activeTurnIdRef.current === turn.id;

          return (
            <div
              key={turn.id}
              className={`rounded-xl border p-3 ${
                turn.role === "user"
                  ? "ml-8 border-sky-500/30 bg-sky-500/10 text-slate-100"
                  : "mr-2 border-slate-800 bg-slate-900/80 text-slate-200"
              }`}
            >
              <div className="mb-1.5 flex items-center justify-between text-[10px] text-slate-500">
                <span>
                  {turn.role === "user"
                    ? "你"
                    : modelOption?.options.find(
                        (o) => o.value === modelOption.current_value
                      )?.name ?? "Antigravity Agent"}
                </span>
                {turn.noteAttached && (
                  <span className="max-w-[190px] truncate text-sky-400">
                    上下文：{turn.noteAttached}
                  </span>
                )}
              </div>

              {/* Compact Single-Row Thought + Collapsed Tool Steps */}
              {turn.role === "assistant" && (hasThought || hasTools) && (() => {
                const tools = turn.toolCalls ?? [];
                const toolsOpen = Boolean(expandedToolGroups[turn.id]);
                const runningTool = tools.find(
                  (tc) =>
                    tc.status !== "completed" &&
                    tc.status !== "done" &&
                    tc.status !== "failed" &&
                    tc.status !== "error"
                );
                const failedCount = tools.filter(
                  (tc) => tc.status === "failed" || tc.status === "error"
                ).length;

                return (
                  <div className="mb-2 space-y-1.5">
                    <div className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden">
                      {hasThought && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedThoughts((prev) => ({
                              ...prev,
                              [turn.id]: !prev[turn.id],
                            }))
                          }
                          className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                            isThoughtOpen
                              ? "border-sky-500/40 bg-sky-500/15 text-sky-200"
                              : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                          }`}
                        >
                          {isThoughtOpen ? (
                            <ChevronDown className="h-3 w-3 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3 w-3 shrink-0" />
                          )}
                          <Brain className="h-3 w-3 shrink-0 text-sky-400" />
                          <span>思考</span>
                          <span className="text-[10px] opacity-65">
                            {turn.thought?.length ?? 0}字
                          </span>
                        </button>
                      )}

                      {hasTools && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedToolGroups((prev) => ({
                              ...prev,
                              [turn.id]: !prev[turn.id],
                            }))
                          }
                          className={`inline-flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition ${
                            runningTool
                              ? "border-sky-500/40 bg-sky-500/15 text-sky-200"
                              : toolsOpen
                                ? "border-slate-700 bg-slate-900 text-slate-200"
                                : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                          }`}
                        >
                          {toolsOpen ? (
                            <ChevronDown className="h-3 w-3 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3 w-3 shrink-0" />
                          )}
                          {runningTool ? (
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
                          ) : failedCount > 0 ? (
                            <XCircle className="h-3 w-3 shrink-0 text-rose-400" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                          )}
                          <span className="min-w-0 truncate">
                            {runningTool
                              ? `执行中：${runningTool.title || runningTool.name} (${tools.length}步)`
                              : `已执行 ${tools.length} 步${
                                  failedCount > 0 ? ` · ${failedCount} 失败` : ""
                                }`}
                          </span>
                        </button>
                      )}
                    </div>

                    {hasThought && isThoughtOpen && (
                      <div className="docrun-ai-expand max-h-52 overflow-y-auto rounded-lg border border-sky-500/20 bg-sky-950/20 px-2.5 py-2 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-300">
                        {turn.thought}
                      </div>
                    )}

                    {hasTools && toolsOpen && (
                      <div className="docrun-ai-expand max-h-56 space-y-1 overflow-y-auto">
                        {tools.map((tc) => (
                          <ToolCallCard key={tc.toolCallId} tool={tc} />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Assistant / User Text */}
              <div className="whitespace-pre-wrap break-words leading-relaxed">
                {turn.content ||
                  (isActiveTurn
                    ? hasTools
                      ? "Agent 正在执行工具并整理结果..."
                      : "Agent 正在思考..."
                    : "")}
              </div>

              {turn.role === "assistant" && turn.content.trim() && (
                <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-t border-slate-800/80 pt-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      onInsertToNote(`\n${turn.content.trim()}\n`);
                      onShowToast("已追加 Agent 回复到当前笔记");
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
                        `Agent 笔记 ${new Date().toISOString().slice(0, 10)}`,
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
          );
        })}

        {/* Interactive ACP Permission Approval Cards */}
        {pendingPerms.map((perm) => (
          <div
            key={perm.requestId}
            className="space-y-2 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 text-xs text-amber-100"
          >
            <div className="flex items-center gap-1.5 font-semibold text-amber-300">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>Agent 请求权限审批：{perm.title || perm.toolName}</span>
            </div>
            {perm.rawInput && (
              <pre className="max-h-36 overflow-auto rounded-lg border border-amber-500/20 bg-slate-950/90 p-2 font-mono text-[10px] whitespace-pre-wrap break-all text-slate-200">
                {perm.rawInput}
              </pre>
            )}
            <div className="flex flex-wrap gap-1.5 pt-1">
              {perm.options.map((opt) => {
                const isReject =
                  opt.kind?.includes("reject") ||
                  opt.option_id.toLowerCase().includes("reject");
                return (
                  <button
                    key={opt.option_id}
                    type="button"
                    onClick={() =>
                      void handlePermissionDecision(
                        perm.requestId,
                        opt.option_id
                      )
                    }
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      isReject
                        ? "border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                        : "border border-emerald-500/40 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30"
                    }`}
                  >
                    {opt.name}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() =>
                  void handlePermissionDecision(perm.requestId, null)
                }
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                取消
              </button>
            </div>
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
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              status?.connected
                ? "向 Antigravity Agent 下达指令（Enter 发送，Shift+Enter 换行）..."
                : "输入指令后将自动连接本机 agy acp 并发送..."
            }
            className="min-w-0 flex-1 resize-none rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
          />
          {streaming ? (
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-rose-500/20 px-3 text-xs font-medium text-rose-200 hover:bg-rose-500/30"
            >
              <Square className="h-3.5 w-3.5" />
              <span>中断</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!input.trim() || connecting}
              onClick={() => void handleSend()}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              <span>发送</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

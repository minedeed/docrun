import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  FileDiff,
  FolderGit2,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  Wifi,
  X,
} from "lucide-react";
import {
  aiWbCancelThread,
  aiWbConnectThread,
  aiWbDisconnectThread,
  aiWbGitChanges,
  aiWbGitFileDiff,
  aiWbLoadState,
  aiWbPatchState,
  aiWbRespondPermission,
  aiWbSendPrompt,
  aiWbSetAutoApprove,
  aiWbSetConfigOption,
  aiWbThreadStatus,
  onAiWorkbenchEvent,
  onAiWorkbenchStateChanged,
  type GitChangesSnapshot,
  type RemoteClientStatus,
  type WorkbenchThreadStatus,
} from "../../lib/ipc";
import {
  applyAcpEventToTurns,
  mapPendingPermissionSnapshots,
  resolveStreamingTargetTurnId,
  type AcpChatTurn,
  type AcpPendingPermission,
} from "../../lib/acpHelpers";
import {
  parsePersistedWorkbenchState,
  type AiProject,
  type AiThread,
  type AiWorkbenchPersistedState,
} from "../../lib/aiWorkbenchHelpers";
import WorkbenchChatCanvas from "./WorkbenchChatCanvas";

interface MobileRemoteWorkbenchProps {
  visible: boolean;
  clientStatus: RemoteClientStatus | null;
  onExit: () => void;
  onOpenCompanion: () => void;
  onInsertToNote: (markdown: string) => void;
  onCreateNote: (title: string, content: string) => void;
  onShowToast: (msg: string) => void;
}

export default function MobileRemoteWorkbench({
  visible,
  clientStatus,
  onExit,
  onOpenCompanion,
  onInsertToNote,
  onCreateNote,
  onShowToast,
}: MobileRemoteWorkbenchProps) {
  const [state, setState] = useState<AiWorkbenchPersistedState>(() =>
    parsePersistedWorkbenchState(null)
  );
  const [loadingState, setLoadingState] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [statusMap, setStatusMap] = useState<
    Record<string, WorkbenchThreadStatus>
  >({});
  const [connecting, setConnecting] = useState(false);
  const [streamingByThread, setStreamingByThread] = useState<
    Record<string, boolean>
  >({});
  const [permsByThread, setPermsByThread] = useState<
    Record<string, AcpPendingPermission[]>
  >({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);

  // Mobile Diff drawer state
  const [diffOpen, setDiffOpen] = useState(false);
  const [gitChanges, setGitChanges] = useState<GitChangesSnapshot | null>(null);
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [selectedDiffText, setSelectedDiffText] = useState<string>("");
  const [diffLoading, setDiffLoading] = useState(false);

  const stateRef = useRef(state);
  stateRef.current = state;

  const activeThread: AiThread | null = useMemo(() => {
    if (activeThreadId) {
      const found = state.threads.find((t) => t.id === activeThreadId);
      if (found) return found;
    }
    return state.threads[0] ?? null;
  }, [state.threads, activeThreadId]);

  const activeProject: AiProject | null = useMemo(() => {
    if (!activeThread) return state.projects[0] ?? null;
    return (
      state.projects.find((p) => p.id === activeThread.projectId) ??
      state.projects[0] ??
      null
    );
  }, [state.projects, activeThread]);

  const activeStatus = activeThread ? statusMap[activeThread.id] ?? null : null;
  const activeStreaming = activeThread
    ? Boolean(streamingByThread[activeThread.id])
    : false;
  const activePerms = activeThread ? permsByThread[activeThread.id] ?? [] : [];

  const hydrateFromHost = useCallback(async () => {
    if (!clientStatus?.connected) return;
    setLoadingState(true);
    setErrorMsg(null);
    try {
      const raw = await aiWbLoadState();
      const parsed = parsePersistedWorkbenchState(raw);
      setState(parsed);
      setActiveThreadId((prev) => {
        if (prev && parsed.threads.some((t) => t.id === prev)) return prev;
        return parsed.activeThreadId ?? parsed.threads[0]?.id ?? null;
      });
    } catch (e) {
      setErrorMsg(`拉取电脑端工作台状态失败: ${String(e)}`);
    } finally {
      setLoadingState(false);
    }
  }, [clientStatus?.connected]);

  useEffect(() => {
    if (!visible || !clientStatus?.connected) return;
    void hydrateFromHost();
  }, [visible, clientStatus?.connected, hydrateFromHost]);

  // Query live status of currently viewed thread
  const refreshThreadStatus = useCallback(async (thread: AiThread | null) => {
    if (!thread || !clientStatus?.connected) return;
    try {
      const st = await aiWbThreadStatus(thread.id, thread.provider);
      setStatusMap((prev) => ({ ...prev, [thread.id]: st }));
      setStreamingByThread((prev) => ({
        ...prev,
        [thread.id]: Boolean(st.streaming),
      }));
      const pendingList = st.pending_permissions ?? [];
      if (pendingList.length > 0) {
        setPermsByThread((prev) => ({
          ...prev,
          [thread.id]: mapPendingPermissionSnapshots(pendingList),
        }));
      }
    } catch {
      // ignore transient error
    }
  }, [clientStatus?.connected]);

  useEffect(() => {
    if (!visible || !activeThread || !clientStatus?.connected) return;
    void refreshThreadStatus(activeThread);
  }, [visible, activeThread?.id, clientStatus?.connected, refreshThreadStatus]);

  // Subscribe to host AI Workbench streaming events & state updates
  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    const unsubs: Array<() => void> = [];

    void onAiWorkbenchEvent(({ thread_id: tid, event: ev }) => {
      if (!mounted) return;
      if (ev.kind === "prompt_started") {
        setStreamingByThread((prev) => ({ ...prev, [tid]: true }));
      } else if (
        ev.kind === "prompt_finished" ||
        (ev.kind === "status_changed" && !ev.connected)
      ) {
        setStreamingByThread((prev) => ({ ...prev, [tid]: false }));
      } else if (ev.kind === "config_options_updated") {
        setStatusMap((prev) => {
          const cur = prev[tid];
          if (!cur) return prev;
          return {
            ...prev,
            [tid]: { ...cur, config_options: ev.config_options },
          };
        });
      }

      if (ev.kind === "permission_request") {
        setPermsByThread((prev) => {
          const list = prev[tid] ?? [];
          if (list.some((p) => p.requestId === ev.request_id)) return prev;
          return {
            ...prev,
            [tid]: [
              ...list,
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
            ],
          };
        });
      } else if (ev.kind === "permission_resolved") {
        setPermsByThread((prev) => ({
          ...prev,
          [tid]: (prev[tid] ?? []).filter((p) => p.requestId !== ev.request_id),
        }));
      }

      setState((prev) => {
        const idx = prev.threads.findIndex((t) => t.id === tid);
        if (idx === -1) return prev;
        const target = prev.threads[idx];
        const targetTurnId = resolveStreamingTargetTurnId(target.turns, null);
        const nextTurns = applyAcpEventToTurns(target.turns, targetTurnId, ev);
        if (nextTurns === target.turns) return prev;
        const nextThreads = [...prev.threads];
        nextThreads[idx] = {
          ...target,
          turns: nextTurns,
          updatedAt: Date.now(),
        };
        return { ...prev, threads: nextThreads };
      });
    }).then((u) => unsubs.push(u));

    void onAiWorkbenchStateChanged(() => {
      if (mounted) void hydrateFromHost();
    }).then((u) => unsubs.push(u));

    return () => {
      mounted = false;
      for (const u of unsubs) u();
    };
  }, [visible, hydrateFromHost]);

  const ensureConnected = useCallback(
    async (thread: AiThread, proj: AiProject): Promise<boolean> => {
      const cur = statusMap[thread.id];
      if (cur?.connected) return true;
      setConnecting(true);
      setErrorMsg(null);
      try {
        const st = await aiWbConnectThread({
          threadId: thread.id,
          provider: thread.provider,
          cwd: thread.worktree?.path ?? proj.path,
          customBinary: stateRef.current.prefs.customAcpBinary,
          sandbox: thread.sandbox,
          autoApprove: thread.autoApprove,
          remote: proj.remote ?? null,
        });
        setStatusMap((prev) => ({ ...prev, [thread.id]: st }));
        return st.connected;
      } catch (e) {
        setErrorMsg(`连接电脑端 CLI 失败: ${String(e)}`);
        return false;
      } finally {
        setConnecting(false);
      }
    },
    [statusMap]
  );

  const handleSend = useCallback(
    async (overridePrompt?: string) => {
      const text = (overridePrompt ?? input).trim();
      if (!text || !activeThread || !activeProject) return;
      if (!clientStatus?.connected) {
        onOpenCompanion();
        return;
      }

      setErrorMsg(null);
      const ok = await ensureConnected(activeThread, activeProject);
      if (!ok) return;

      if (!overridePrompt) setInput("");
      const now = Date.now();
      const userTurn: AcpChatTurn = {
        id: `u_${now}_${Math.random().toString(36).slice(2, 7)}`,
        role: "user",
        content: text,
      };
      const assistantTurn: AcpChatTurn = {
        id: `a_${now}_${Math.random().toString(36).slice(2, 7)}`,
        role: "assistant",
        content: "",
        thought: "",
        toolCalls: [],
      };
      const updatedThread: AiThread = {
        ...activeThread,
        title:
          activeThread.turns.length === 0
            ? text.slice(0, 32)
            : activeThread.title,
        turns: [...activeThread.turns, userTurn, assistantTurn],
        updatedAt: Date.now(),
      };

      setState((prev) => ({
        ...prev,
        threads: prev.threads.map((t) =>
          t.id === updatedThread.id ? updatedThread : t
        ),
      }));
      setStreamingByThread((prev) => ({ ...prev, [updatedThread.id]: true }));
      void aiWbPatchState({
        upsertThread: updatedThread,
        activeThreadId: updatedThread.id,
      }).catch(() => {});

      try {
        await aiWbSendPrompt(updatedThread.id, text, [], assistantTurn.id);
      } catch (e) {
        setStreamingByThread((prev) => ({
          ...prev,
          [updatedThread.id]: false,
        }));
        setErrorMsg(`发送失败: ${String(e)}`);
      }
    },
    [
      input,
      activeThread,
      activeProject,
      clientStatus?.connected,
      ensureConnected,
      onOpenCompanion,
    ]
  );

  const handleCreateNewThread = useCallback(
    async (proj: AiProject) => {
      const now = Date.now();
      const created: AiThread = {
        id: `th_${now}_${Math.random().toString(36).slice(2, 8)}`,
        projectId: proj.id,
        title: "新对话",
        provider: "antigravity",
        turns: [],
        sandbox: false,
        autoApprove: stateRef.current.prefs.defaultAutoApprove,
        createdAt: now,
        updatedAt: now,
      };
      setState((prev) => ({
        ...prev,
        threads: [created, ...prev.threads],
        activeThreadId: created.id,
      }));
      setActiveThreadId(created.id);
      setPickerOpen(false);
      void aiWbPatchState({
        upsertThread: created,
        activeThreadId: created.id,
      }).catch(() => {});
    },
    []
  );

  const handleOpenDiff = useCallback(async () => {
    if (!activeProject) return;
    setDiffOpen(true);
    setDiffLoading(true);
    setSelectedDiffFile(null);
    setSelectedDiffText("");
    try {
      const cwd = activeThread?.worktree?.path ?? activeProject.path;
      const snap = await aiWbGitChanges(cwd, activeProject.remote ?? null);
      setGitChanges(snap);
    } catch (e) {
      onShowToast(`读取 Git 变更失败: ${String(e)}`);
    } finally {
      setDiffLoading(false);
    }
  }, [activeProject, activeThread?.worktree?.path, onShowToast]);

  const handleSelectDiffFile = useCallback(
    async (relPath: string, untracked: boolean) => {
      if (!activeProject) return;
      setSelectedDiffFile(relPath);
      setSelectedDiffText("正在加载 Diff…");
      try {
        const cwd = activeThread?.worktree?.path ?? activeProject.path;
        const diff = await aiWbGitFileDiff(
          cwd,
          relPath,
          untracked,
          activeProject.remote ?? null
        );
        setSelectedDiffText(diff || "(无文本差异)");
      } catch (e) {
        setSelectedDiffText(`读取失败: ${String(e)}`);
      }
    },
    [activeProject, activeThread?.worktree?.path]
  );

  const modelConfigOption = useMemo(
    () =>
      activeStatus?.config_options.find(
        (o) => o.category === "model" || o.id.toLowerCase().includes("model")
      ) ?? null,
    [activeStatus?.config_options]
  );

  if (!visible) return null;

  const transportBadge =
    clientStatus?.transport === "lan"
      ? "🟢 局域网"
      : clientStatus?.transport === "p2p"
        ? typeof clientStatus.p2p_rtt_ms === "number"
          ? `🟢 P2P ${clientStatus.p2p_rtt_ms}ms`
          : "🟢 P2P"
        : clientStatus?.connected
          ? "🟡 5G中继"
          : "⚪ 离线";

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-slate-100">
      {/* Top Bar */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-900/95 px-2.5 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={onExit}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
            title="返回笔记"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-left"
          >
            <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-slate-100">
                {activeThread?.title || activeProject?.name || "选择电脑项目"}
              </div>
              <div className="truncate text-[10px] text-slate-400">
                {activeProject?.name || clientStatus?.host_name || "远程主机"}
              </div>
            </div>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onOpenCompanion}
            className="rounded-full border border-slate-700/80 bg-slate-950/80 px-2 py-1 text-[10.5px] font-medium text-slate-200"
            title="远程联机状态"
          >
            {transportBadge}
          </button>
          <button
            type="button"
            onClick={() => void handleOpenDiff()}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
            title="查看电脑端 Git 变更"
          >
            <FileDiff className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void hydrateFromHost()}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
            title="同步最新线程"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingState ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </header>

      {/* Main Chat Area */}
      {!clientStatus?.connected ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <Wifi className="h-10 w-10 text-slate-600" />
          <div className="text-sm font-semibold text-slate-200">
            尚未联机到桌面端电脑
          </div>
          <p className="max-w-xs text-xs leading-relaxed text-slate-400">
            先通过扫码或 6 位配对码绑定电脑，即可在 5G / Wi-Fi 下随时远程操控电脑上的 CLI 工作台。
          </p>
          <button
            type="button"
            onClick={onOpenCompanion}
            className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
          >
            去配对 / 一键联机
          </button>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-hidden">
            <WorkbenchChatCanvas
              project={activeProject}
              thread={activeThread}
              status={activeStatus}
              connecting={connecting}
              streaming={activeStreaming}
              pendingPerms={activePerms}
              errorMsg={errorMsg}
              showInspector={false}
              onConnect={() => {
                if (activeThread && activeProject) {
                  void ensureConnected(activeThread, activeProject);
                }
              }}
              onDisconnect={() => {
                if (activeThread) {
                  void aiWbDisconnectThread(activeThread.id).then(() =>
                    refreshThreadStatus(activeThread)
                  );
                }
              }}
              onQuickPrompt={(p) => void handleSend(p)}
              onRespondPermission={(requestId, optionId) => {
                if (!activeThread) return;
                void aiWbRespondPermission(
                  activeThread.id,
                  requestId,
                  optionId ?? null
                );
              }}
              onEnableAutoApproveNow={() => {
                if (!activeThread) return;
                void aiWbSetAutoApprove(activeThread.id, true);
              }}
              onInsertToNote={onInsertToNote}
              onCreateNote={onCreateNote}
              onAddProject={() => {
                onShowToast("请在电脑端添加新项目目录，手机端刷新即可同步");
              }}
            />
          </div>

          {/* Bottom Composer */}
          <div className="shrink-0 border-t border-slate-800/90 bg-slate-900/95 px-3 pb-[max(0.6rem,env(safe-area-inset-bottom))] pt-2">
            {/* Compact controls strip */}
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
              <div className="flex min-w-0 items-center gap-1.5">
                {modelConfigOption && (
                  <select
                    value={modelConfigOption.current_value}
                    onChange={(e) => {
                      if (!activeThread) return;
                      void aiWbSetConfigOption(
                        activeThread.id,
                        modelConfigOption.id,
                        e.target.value
                      ).then((opts) => {
                        setStatusMap((prev) => {
                          const cur = prev[activeThread.id];
                          if (!cur) return prev;
                          return {
                            ...prev,
                            [activeThread.id]: {
                              ...cur,
                              config_options: opts,
                            },
                          };
                        });
                      });
                    }}
                    className="max-w-[170px] truncate rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-200 focus:border-sky-500 focus:outline-none"
                  >
                    {modelConfigOption.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.name}
                      </option>
                    ))}
                  </select>
                )}
                {activeThread && (
                  <button
                    type="button"
                    onClick={() => {
                      const nextVal = !(activeStatus?.auto_approve ?? true);
                      void aiWbSetAutoApprove(activeThread.id, nextVal).then(
                        () => refreshThreadStatus(activeThread)
                      );
                    }}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] ${
                      activeStatus?.auto_approve
                        ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                        : "border-amber-500/35 bg-amber-500/15 text-amber-200"
                    }`}
                  >
                    <ShieldCheck className="h-3 w-3" />
                    <span>
                      {activeStatus?.auto_approve ? "自动批准" : "手动审批"}
                    </span>
                  </button>
                )}
              </div>

              {activeProject && (
                <button
                  type="button"
                  onClick={() => void handleCreateNewThread(activeProject)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10.5px] text-slate-300"
                >
                  <MessageSquarePlus className="h-3 w-3 text-sky-400" />
                  <span>新对话</span>
                </button>
              )}
            </div>

            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={
                  activeProject
                    ? `向电脑端「${activeProject.name}」发送指令…`
                    : "请先选择电脑端项目…"
                }
                className="max-h-32 min-h-[42px] flex-1 resize-none rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              {activeStreaming && activeThread ? (
                <button
                  type="button"
                  onClick={() => void aiWbCancelThread(activeThread.id)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-500"
                  title="中断生成"
                >
                  <Square className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!input.trim() || !activeProject || connecting}
                  onClick={() => void handleSend()}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-45"
                  title="发送指令"
                >
                  {connecting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {/* Project & Thread Picker Drawer */}
      {pickerOpen && (
        <div
          onClick={() => setPickerOpen(false)}
          className="fixed inset-0 z-50 flex items-end bg-slate-950/75 sm:items-center sm:justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[80vh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-slate-700 bg-slate-900 sm:max-w-md sm:rounded-2xl sm:border"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <span className="text-xs font-semibold text-slate-100">
                电脑端项目与会话（{clientStatus?.host_name}）
              </span>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-3">
              {state.projects.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  电脑端 AI 工作台暂无项目，请先在电脑上添加一个项目目录。
                </div>
              ) : (
                state.projects.map((proj) => {
                  const projThreads = state.threads.filter(
                    (t) => t.projectId === proj.id
                  );
                  return (
                    <div
                      key={proj.id}
                      className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5"
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-slate-100">
                            {proj.name}
                          </div>
                          <div className="truncate font-mono text-[10px] text-slate-500">
                            {proj.path}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCreateNewThread(proj)}
                          className="shrink-0 rounded-md bg-sky-600/20 px-2 py-1 text-[10.5px] font-medium text-sky-300"
                        >
                          + 新对话
                        </button>
                      </div>
                      <div className="space-y-1">
                        {projThreads.map((th) => (
                          <button
                            key={th.id}
                            type="button"
                            onClick={() => {
                              setActiveThreadId(th.id);
                              setPickerOpen(false);
                            }}
                            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs ${
                              activeThread?.id === th.id
                                ? "bg-sky-500/20 text-sky-200"
                                : "text-slate-300 hover:bg-slate-800/70"
                            }`}
                          >
                            <span className="truncate">{th.title}</span>
                            <span className="ml-2 shrink-0 text-[10px] text-slate-500">
                              {th.turns.length} 条
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mobile Git Diff Drawer */}
      {diffOpen && (
        <div
          onClick={() => setDiffOpen(false)}
          className="fixed inset-0 z-50 flex items-end bg-slate-950/75 sm:items-center sm:justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[82vh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-slate-700 bg-slate-900 sm:max-w-2xl sm:rounded-2xl sm:border"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                <FileDiff className="h-4 w-4 text-sky-400" />
                <span>
                  Git 变更审阅
                  {gitChanges?.branch ? ` (${gitChanges.branch})` : ""}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDiffOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3 text-xs">
              {diffLoading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>正在检查电脑端 Git 状态…</span>
                </div>
              ) : !gitChanges?.is_git_repo ? (
                <div className="py-8 text-center text-slate-500">
                  当前项目不是 Git 仓库
                </div>
              ) : gitChanges.files.length === 0 ? (
                <div className="py-8 text-center text-slate-500">
                  工作区干净，暂无未提交变更
                </div>
              ) : (
                <div className="space-y-2">
                  {gitChanges.files.map((f) => (
                    <div
                      key={f.path}
                      className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/70"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          void handleSelectDiffFile(f.path, f.untracked)
                        }
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-900"
                      >
                        <span className="truncate font-mono text-[11px] text-slate-200">
                          {f.path}
                        </span>
                        <span className="shrink-0 font-mono text-[10.5px]">
                          <span className="text-emerald-400">
                            +{f.additions}
                          </span>{" "}
                          <span className="text-rose-400">-{f.deletions}</span>
                        </span>
                      </button>
                      {selectedDiffFile === f.path && (
                        <pre className="max-h-72 overflow-auto border-t border-slate-800 bg-slate-950 p-2.5 font-mono text-[10.5px] leading-relaxed text-slate-300">
                          {selectedDiffText}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

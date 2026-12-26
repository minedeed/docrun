import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  FileDiff,
  FolderGit2,
  ListOrdered,
  ListPlus,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Play,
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
  aiWbReadContextFile,
  aiWbRespondPermission,
  aiWbSendPrompt,
  aiWbSetAutoApprove,
  aiWbSetConfigOption,
  aiWbThreadStatus,
  onAiWorkbenchEvent,
  onAiWorkbenchStateChanged,
  type AiPromptImage,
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
  type AcpTurnImage,
} from "../../lib/acpHelpers";
import {
  buildWorkbenchPrompt,
  compactThreadForPersistence,
  dequeueTaskForThread,
  enqueueTaskForThread,
  mergeThreadsPreservingLiveTurns,
  moveQueuedTaskUp,
  parsePersistedWorkbenchState,
  removeQueuedTaskById,
  shouldAutoContinueQueuedTasks,
  type AiContextAttachment,
  type AiProject,
  type AiThread,
  type AiWorkbenchPersistedState,
  type QueuedWorkbenchTask,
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
  const statusMapRef = useRef(statusMap);
  statusMapRef.current = statusMap;
  const streamingByThreadRef = useRef(streamingByThread);
  streamingByThreadRef.current = streamingByThread;
  const clientConnectedRef = useRef(Boolean(clientStatus?.connected));
  clientConnectedRef.current = Boolean(clientStatus?.connected);

  const sendingByThreadRef = useRef<Set<string>>(new Set());
  const activeTurnIdByThreadRef = useRef<Record<string, string | null>>({});
  const manualStopByThreadRef = useRef<Set<string>>(new Set());
  const drainTimerByThreadRef = useRef<Record<string, number>>({});
  const dispatchedQueuedTaskIdsRef = useRef<Set<string>>(new Set());
  const drainQueuedTaskRef = useRef<
    (
      threadId: string,
      opts?: {
        stopReason?: string | null;
        error?: string | null;
        force?: boolean;
        taskId?: string;
      }
    ) => void
  >(() => {});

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
  const activeQueuedTasks = activeThread?.queuedTasks ?? [];

  const hydrateFromHost = useCallback(async () => {
    if (!clientConnectedRef.current) return;
    setLoadingState(true);
    setErrorMsg(null);
    try {
      const raw = await aiWbLoadState();
      const parsed = parsePersistedWorkbenchState(raw);
      const streamingIds = new Set(
        Object.entries(streamingByThreadRef.current)
          .filter(([, s]) => Boolean(s))
          .map(([tid]) => tid)
      );
      setState((prev) => {
        const mergedThreads =
          prev.threads.length > 0
            ? mergeThreadsPreservingLiveTurns(
                prev.threads,
                parsed.threads,
                activeTurnIdByThreadRef.current,
                streamingIds
              )
            : parsed.threads;
        const next: AiWorkbenchPersistedState = {
          ...parsed,
          threads: mergedThreads,
        };
        stateRef.current = next;
        return next;
      });
      setActiveThreadId((prev) => {
        if (prev && parsed.threads.some((t) => t.id === prev)) return prev;
        return parsed.activeThreadId ?? parsed.threads[0]?.id ?? null;
      });
    } catch (e) {
      setErrorMsg(`拉取电脑端工作台状态失败: ${String(e)}`);
    } finally {
      setLoadingState(false);
    }
  }, []);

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
        // Another side (desktop) or this client started a turn -> cancel pending auto-drain
        const pendingTimer = drainTimerByThreadRef.current[tid];
        if (pendingTimer) {
          window.clearTimeout(pendingTimer);
          delete drainTimerByThreadRef.current[tid];
        }
        if (ev.turn_id) {
          activeTurnIdByThreadRef.current[tid] = ev.turn_id;
        }
        setStreamingByThread((prev) => {
          const next = { ...prev, [tid]: true };
          streamingByThreadRef.current = next;
          return next;
        });
      } else if (ev.kind === "prompt_finished") {
        activeTurnIdByThreadRef.current[tid] = null;
        setStreamingByThread((prev) => {
          const next = { ...prev, [tid]: false };
          streamingByThreadRef.current = next;
          return next;
        });
        if (!sendingByThreadRef.current.has(tid)) {
          drainQueuedTaskRef.current(tid, {
            stopReason: ev.stop_reason,
            error: ev.error ?? null,
          });
        }
      } else if (ev.kind === "status_changed" && !ev.connected) {
        const pendingTimer = drainTimerByThreadRef.current[tid];
        if (pendingTimer) {
          window.clearTimeout(pendingTimer);
          delete drainTimerByThreadRef.current[tid];
        }
        activeTurnIdByThreadRef.current[tid] = null;
        setStreamingByThread((prev) => {
          const next = { ...prev, [tid]: false };
          streamingByThreadRef.current = next;
          return next;
        });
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
        const targetTurnId = resolveStreamingTargetTurnId(
          target.turns,
          activeTurnIdByThreadRef.current[tid] ?? null
        );
        const nextTurns = applyAcpEventToTurns(target.turns, targetTurnId, ev);
        if (nextTurns === target.turns) return prev;
        const nextThreads = [...prev.threads];
        nextThreads[idx] = {
          ...target,
          turns: nextTurns,
          updatedAt: Date.now(),
        };
        const nextState = { ...prev, threads: nextThreads };
        stateRef.current = nextState;
        return nextState;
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
      const cur = statusMapRef.current[thread.id];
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
        setStatusMap((prev) => {
          const next = { ...prev, [thread.id]: st };
          statusMapRef.current = next;
          return next;
        });
        return st.connected;
      } catch (e) {
        setErrorMsg(`连接电脑端 CLI 失败: ${String(e)}`);
        return false;
      } finally {
        setConnecting(false);
      }
    },
    []
  );

  const updateThreadQueuedTasks = useCallback(
    (
      threadId: string,
      updater: (
        prevTasks: QueuedWorkbenchTask[] | undefined
      ) => QueuedWorkbenchTask[]
    ) => {
      const target = stateRef.current.threads.find((t) => t.id === threadId);
      if (!target) return;
      const nextList = updater(target.queuedTasks);
      const updatedThread: AiThread = {
        ...target,
        queuedTasks: nextList.length > 0 ? nextList : undefined,
        updatedAt: Date.now(),
      };
      const nextState: AiWorkbenchPersistedState = {
        ...stateRef.current,
        threads: stateRef.current.threads.map((t) =>
          t.id === threadId ? updatedThread : t
        ),
      };
      stateRef.current = nextState;
      setState(nextState);
      void aiWbPatchState({
        upsertThread: compactThreadForPersistence(updatedThread),
      }).catch(() => {});
    },
    []
  );

  const handleEnqueueTask = useCallback(
    (threadId: string, rawPrompt: string) => {
      const trimmed = rawPrompt.trim();
      if (!trimmed) return;
      const task: QueuedWorkbenchTask = {
        id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        prompt: trimmed,
        attachments: [],
        createdAt: Date.now(),
      };
      updateThreadQueuedTasks(threadId, (prevTasks) =>
        enqueueTaskForThread(prevTasks, task)
      );
      onShowToast("已加入连续任务队列，当前任务完成后自动执行");
    },
    [updateThreadQueuedTasks, onShowToast]
  );

  const handleStopThread = useCallback((threadId: string) => {
    manualStopByThreadRef.current.add(threadId);
    const timer = drainTimerByThreadRef.current[threadId];
    if (timer) {
      window.clearTimeout(timer);
      delete drainTimerByThreadRef.current[threadId];
    }
    void aiWbCancelThread(threadId);
  }, []);

  const handleSendForThread = useCallback(
    async (
      threadId: string,
      rawPrompt: string,
      overrideAttachments?: AiContextAttachment[],
      requeueTaskOnConnectFail?: QueuedWorkbenchTask
    ) => {
      const text = rawPrompt.trim();
      const hasImages = Boolean(
        overrideAttachments?.some(
          (a) => a.kind === "image" && Boolean(a.base64Data)
        )
      );
      if (!text && !hasImages) return;
      if (!clientConnectedRef.current) {
        onOpenCompanion();
        return;
      }

      if (
        sendingByThreadRef.current.has(threadId) ||
        streamingByThreadRef.current[threadId]
      ) {
        if (!requeueTaskOnConnectFail) {
          handleEnqueueTask(threadId, text);
        } else {
          updateThreadQueuedTasks(threadId, (prevTasks) => [
            requeueTaskOnConnectFail,
            ...(prevTasks ?? []).filter(
              (t) => t.id !== requeueTaskOnConnectFail.id
            ),
          ]);
        }
        return;
      }

      const thread = stateRef.current.threads.find((t) => t.id === threadId);
      if (!thread) return;
      const project = stateRef.current.projects.find(
        (p) => p.id === thread.projectId
      );
      if (!project) return;

      sendingByThreadRef.current.add(threadId);
      manualStopByThreadRef.current.delete(threadId);
      setErrorMsg(null);

      const ok = await ensureConnected(thread, project);
      if (!ok) {
        sendingByThreadRef.current.delete(threadId);
        if (requeueTaskOnConnectFail) {
          dispatchedQueuedTaskIdsRef.current.delete(
            requeueTaskOnConnectFail.id
          );
          updateThreadQueuedTasks(threadId, (prevTasks) => [
            requeueTaskOnConnectFail,
            ...(prevTasks ?? []).filter(
              (t) => t.id !== requeueTaskOnConnectFail.id
            ),
          ]);
        }
        return;
      }

      const cwd = thread.worktree?.path ?? project.path;
      const hydratedAttachments: AiContextAttachment[] = [];
      const imageAttachments: AiContextAttachment[] = [];
      for (const att of overrideAttachments ?? []) {
        if (att.kind === "image") {
          if (att.base64Data) imageAttachments.push(att);
          continue;
        }
        if (att.kind === "file" && !att.content) {
          try {
            const content = await aiWbReadContextFile(
              cwd,
              att.relPath,
              48 * 1024,
              project.remote ?? null
            );
            hydratedAttachments.push({ ...att, content });
          } catch {
            hydratedAttachments.push(att);
          }
        } else {
          hydratedAttachments.push(att);
        }
      }

      const finalPrompt =
        hydratedAttachments.length > 0 || imageAttachments.length > 0
          ? buildWorkbenchPrompt(
              text,
              [...hydratedAttachments, ...imageAttachments],
              ""
            )
          : text;
      const turnImages: AcpTurnImage[] = imageAttachments
        .filter((img) => Boolean(img.previewDataUrl || img.dataUrl))
        .map((img) => ({
          id: img.id,
          name: img.label,
          mimeType: img.mimeType ?? "image/png",
          dataUrl: img.previewDataUrl || img.dataUrl || "",
        }));
      const imagesPayload: AiPromptImage[] = imageAttachments
        .filter((img) => Boolean(img.base64Data))
        .map((img) => ({
          data: img.base64Data!,
          mimeType: img.mimeType ?? "image/png",
        }));

      const now = Date.now();
      const userTurn: AcpChatTurn = {
        id: `u_${now}_${Math.random().toString(36).slice(2, 7)}`,
        role: "user",
        content: text,
        noteAttached:
          hydratedAttachments.length > 0
            ? hydratedAttachments.map((a) => a.label).join(" · ")
            : null,
        images: turnImages.length > 0 ? turnImages : undefined,
      };
      const assistantTurnId = `a_${now}_${Math.random().toString(36).slice(2, 7)}`;
      const assistantTurn: AcpChatTurn = {
        id: assistantTurnId,
        role: "assistant",
        content: "",
        thought: "",
        toolCalls: [],
      };
      activeTurnIdByThreadRef.current[threadId] = assistantTurnId;

      const latestThread =
        stateRef.current.threads.find((t) => t.id === threadId) ?? thread;
      const updatedThread: AiThread = {
        ...latestThread,
        title:
          latestThread.turns.length === 0
            ? text.slice(0, 32) || (turnImages.length > 0 ? "图片分析" : "新对话")
            : latestThread.title,
        turns: [...latestThread.turns, userTurn, assistantTurn],
        queuedTasks: removeQueuedTaskById(
          latestThread.queuedTasks,
          requeueTaskOnConnectFail?.id
        ),
        updatedAt: Date.now(),
      };

      const nextState: AiWorkbenchPersistedState = {
        ...stateRef.current,
        threads: stateRef.current.threads.map((t) =>
          t.id === updatedThread.id ? updatedThread : t
        ),
      };
      stateRef.current = nextState;
      setState(nextState);
      setStreamingByThread((prev) => {
        const next = { ...prev, [updatedThread.id]: true };
        streamingByThreadRef.current = next;
        return next;
      });
      void aiWbPatchState({
        upsertThread: compactThreadForPersistence(updatedThread),
        activeThreadId: updatedThread.id,
      }).catch(() => {});

      let finishStopReason: string | null = null;
      let finishError: string | null = null;
      let hitHostBusyRace = false;
      try {
        const res = await aiWbSendPrompt(
          updatedThread.id,
          finalPrompt,
          imagesPayload,
          assistantTurnId
        );
        finishStopReason = res?.stop_reason ?? "end_turn";
      } catch (e) {
        const msg = String(e);
        if (requeueTaskOnConnectFail && msg.includes("正在执行任务")) {
          // Desktop already dispatched the next queued task in parallel -> sync cleanly
          hitHostBusyRace = true;
        } else {
          finishError = msg;
          setErrorMsg(`发送失败: ${msg}`);
        }
      } finally {
        sendingByThreadRef.current.delete(threadId);
        activeTurnIdByThreadRef.current[threadId] = null;
        if (hitHostBusyRace) {
          void hydrateFromHost();
        } else {
          setStreamingByThread((prev) => {
            const next = { ...prev, [updatedThread.id]: false };
            streamingByThreadRef.current = next;
            return next;
          });
          // Persist completed assistant turn so desktop (even if closed to notes) & reloads keep full history
          const finishedThread = stateRef.current.threads.find(
            (t) => t.id === updatedThread.id
          );
          if (finishedThread) {
            void aiWbPatchState({
              upsertThread: compactThreadForPersistence(finishedThread),
            }).catch(() => {});
          }
          drainQueuedTaskRef.current(threadId, {
            stopReason: finishStopReason,
            error: finishError,
          });
        }
      }
    },
    [
      ensureConnected,
      handleEnqueueTask,
      hydrateFromHost,
      onOpenCompanion,
      updateThreadQueuedTasks,
    ]
  );

  const scheduleDrainQueuedTask = useCallback(
    (
      threadId: string,
      opts?: {
        stopReason?: string | null;
        error?: string | null;
        force?: boolean;
        taskId?: string;
      }
    ) => {
      const prevTimer = drainTimerByThreadRef.current[threadId];
      if (prevTimer) {
        window.clearTimeout(prevTimer);
      }

      const runNow = async () => {
        delete drainTimerByThreadRef.current[threadId];
        const wasManuallyStopped = manualStopByThreadRef.current.has(threadId);
        if (wasManuallyStopped) {
          manualStopByThreadRef.current.delete(threadId);
        }
        if (
          !clientConnectedRef.current ||
          sendingByThreadRef.current.has(threadId) ||
          streamingByThreadRef.current[threadId]
        ) {
          return;
        }

        let curThread = stateRef.current.threads.find((t) => t.id === threadId);
        let rawQueued = curThread?.queuedTasks ?? [];
        if (rawQueued.length === 0) return;

        if (
          !opts?.force &&
          !shouldAutoContinueQueuedTasks(
            opts?.stopReason,
            opts?.error,
            wasManuallyStopped
          )
        ) {
          onShowToast(
            `已暂停连续队列（剩余 ${rawQueued.length} 条任务，可点击「继续」恢复）`
          );
          return;
        }

        // For automatic continuation, double-check host state after giving desktop AiWorkbenchView priority
        if (!opts?.force && curThread) {
          try {
            const [st, raw] = await Promise.all([
              aiWbThreadStatus(threadId, curThread.provider),
              aiWbLoadState(),
            ]);
            if (st.streaming || sendingByThreadRef.current.has(threadId)) {
              setStreamingByThread((prev) => {
                const next = { ...prev, [threadId]: true };
                streamingByThreadRef.current = next;
                return next;
              });
              return;
            }
            const parsed = parsePersistedWorkbenchState(raw);
            const diskThread = parsed.threads.find((t) => t.id === threadId);
            if (!diskThread) return;
            rawQueued = diskThread.queuedTasks ?? [];
            if (rawQueued.length === 0) {
              // Desktop already popped the queue; sync local view
              setState((prev) => {
                const next = {
                  ...prev,
                  threads: prev.threads.map((t) =>
                    t.id === threadId
                      ? { ...t, queuedTasks: undefined }
                      : t
                  ),
                };
                stateRef.current = next;
                return next;
              });
              return;
            }
            curThread = { ...curThread, queuedTasks: rawQueued };
          } catch {
            // Fall back to local queue if transient check fails
          }
        }

        const queued = rawQueued.filter(
          (t) => !dispatchedQueuedTaskIdsRef.current.has(t.id)
        );
        if (queued.length !== rawQueued.length) {
          updateThreadQueuedTasks(threadId, () => queued);
        }
        if (queued.length === 0) return;

        let picked: QueuedWorkbenchTask | null = null;
        let rest: QueuedWorkbenchTask[] = [];
        if (opts?.taskId) {
          picked = queued.find((t) => t.id === opts.taskId) ?? null;
          rest = queued.filter((t) => t.id !== opts.taskId);
        } else {
          const popped = dequeueTaskForThread(queued);
          picked = popped.next;
          rest = popped.rest;
        }
        if (!picked) return;

        dispatchedQueuedTaskIdsRef.current.add(picked.id);
        updateThreadQueuedTasks(threadId, () => rest);
        void handleSendForThread(
          threadId,
          picked.prompt,
          picked.attachments,
          picked
        );
      };

      if (opts?.force) {
        void runNow();
      } else {
        // 450ms gives desktop AiWorkbenchView (90ms) priority when open while still auto-continuing if desktop is closed
        drainTimerByThreadRef.current[threadId] = window.setTimeout(() => {
          void runNow();
        }, 450);
      }
    },
    [handleSendForThread, onShowToast, updateThreadQueuedTasks]
  );

  drainQueuedTaskRef.current = scheduleDrainQueuedTask;

  useEffect(() => {
    return () => {
      for (const timer of Object.values(drainTimerByThreadRef.current)) {
        window.clearTimeout(timer);
      }
      drainTimerByThreadRef.current = {};
    };
  }, []);

  const handleSend = useCallback(
    async (overridePrompt?: string) => {
      const text = (overridePrompt ?? input).trim();
      if (!text || !activeThread || !activeProject) return;
      if (!clientStatus?.connected) {
        onOpenCompanion();
        return;
      }
      if (!overridePrompt) setInput("");
      if (
        activeStreaming ||
        sendingByThreadRef.current.has(activeThread.id)
      ) {
        handleEnqueueTask(activeThread.id, text);
        return;
      }
      await handleSendForThread(activeThread.id, text);
    },
    [
      input,
      activeThread,
      activeProject,
      activeStreaming,
      clientStatus?.connected,
      handleEnqueueTask,
      handleSendForThread,
      onOpenCompanion,
    ]
  );

  const handleEditQueuedTask = useCallback(
    (threadId: string, task: QueuedWorkbenchTask) => {
      setInput((prev) =>
        prev.trim()
          ? `${prev.trimEnd()}\n\n${task.prompt}`
          : task.prompt
      );
      updateThreadQueuedTasks(threadId, (prevTasks) =>
        removeQueuedTaskById(prevTasks, task.id) ?? []
      );
    },
    [updateThreadQueuedTasks]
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
    <div className="fixed inset-0 z-50 flex h-[100dvh] flex-col overflow-hidden bg-slate-950 text-slate-100">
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
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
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

          {/* Queued Follow-Up Tasks Panel (Mobile Continuous Task Queue) */}
          {activeThread && activeQueuedTasks.length > 0 && (
            <div className="shrink-0 border-t border-slate-800/90 bg-slate-950/90 px-3 py-2">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                <div className="flex min-w-0 items-center gap-1.5 text-sky-300">
                  <ListOrdered className="h-3.5 w-3.5 shrink-0" />
                  <span className="shrink-0 font-medium">
                    连续任务队列 ({activeQueuedTasks.length})
                  </span>
                  <span className="truncate text-[10px] text-slate-500">
                    {activeStreaming
                      ? "完成后自动执行"
                      : "已暂停，点击继续"}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {!activeStreaming && (
                    <button
                      type="button"
                      onClick={() =>
                        scheduleDrainQueuedTask(activeThread.id, {
                          force: true,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-200 hover:bg-sky-500/25"
                      title="立即继续执行队列中的下一条任务"
                    >
                      <Play className="h-2.5 w-2.5 fill-current" />
                      <span>继续</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      updateThreadQueuedTasks(activeThread.id, () => [])
                    }
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-slate-400 hover:bg-slate-800 hover:text-rose-300"
                    title="清空全部待执行任务"
                  >
                    清空
                  </button>
                </div>
              </div>

              <div className="max-h-28 space-y-1 overflow-y-auto pr-0.5">
                {activeQueuedTasks.map((task, idx) => {
                  const imgCount = task.attachments.filter(
                    (a) => a.kind === "image"
                  ).length;
                  const refCount = task.attachments.length - imgCount;
                  const summary =
                    task.prompt.trim() ||
                    (imgCount > 0
                      ? `图片任务 (${imgCount} 张)`
                      : "待执行任务");
                  return (
                    <div
                      key={task.id}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-800/80 bg-slate-900/80 px-2 py-1 text-[11px] text-slate-200"
                    >
                      <span className="shrink-0 font-mono text-[10px] text-sky-400/90">
                        #{idx + 1}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {summary}
                      </span>
                      {imgCount > 0 && (
                        <span className="shrink-0 rounded bg-sky-500/15 px-1 text-[9.5px] text-sky-300">
                          图×{imgCount}
                        </span>
                      )}
                      {refCount > 0 && (
                        <span className="shrink-0 rounded bg-amber-500/15 px-1 text-[9.5px] text-amber-300">
                          引×{refCount}
                        </span>
                      )}
                      <div className="flex shrink-0 items-center gap-0.5">
                        {!activeStreaming && (
                          <button
                            type="button"
                            onClick={() =>
                              scheduleDrainQueuedTask(activeThread.id, {
                                force: true,
                                taskId: task.id,
                              })
                            }
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                            title="立即执行此任务"
                          >
                            <Play className="h-3 w-3" />
                          </button>
                        )}
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              updateThreadQueuedTasks(
                                activeThread.id,
                                (prev) => moveQueuedTaskUp(prev, task.id)
                              )
                            }
                            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                            title="上移优先执行"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            handleEditQueuedTask(activeThread.id, task)
                          }
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                          title="撤回输入框修改"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateThreadQueuedTasks(
                              activeThread.id,
                              (prev) =>
                                removeQueuedTaskById(prev, task.id) ?? []
                            )
                          }
                          className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                          title="移除此待执行任务"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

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
                  activeStreaming
                    ? "Agent 正在执行… 继续输入将加入连续任务队列"
                    : activeProject
                      ? `向电脑端「${activeProject.name}」发送指令…`
                      : "请先选择电脑端项目…"
                }
                className="max-h-32 min-h-[42px] flex-1 resize-none rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              {activeStreaming && activeThread ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  {input.trim() && (
                    <button
                      type="button"
                      onClick={() => void handleSend()}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white hover:bg-sky-500"
                      title="加入连续任务队列，当前任务完成后自动执行"
                    >
                      <ListPlus className="h-4 w-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleStopThread(activeThread.id)}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-500"
                    title="中断生成"
                  >
                    <Square className="h-4 w-4" />
                  </button>
                </div>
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
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y p-3 space-y-3">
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
                            <span className="ml-2 flex shrink-0 items-center gap-1.5 text-[10px] text-slate-500">
                              {(th.queuedTasks?.length ?? 0) > 0 && (
                                <span className="rounded bg-sky-500/15 px-1 text-[9.5px] text-sky-300">
                                  队列 {th.queuedTasks!.length}
                                </span>
                              )}
                              <span>{th.turns.length} 条</span>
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
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y p-3 text-xs">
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

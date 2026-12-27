import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  FileDiff,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Pin,
  Plug,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  Unplug,
  Wifi,
  X,
} from "lucide-react";
import {
  aiWbCancelThread,
  aiWbCliQuota,
  aiWbConnectThread,
  aiWbCreateWorktree,
  aiWbDisconnectThread,
  aiWbLoadState,
  aiWbPatchState,
  aiWbReadContextFile,
  aiWbRespondPermission,
  aiWbSendPrompt,
  aiWbSetAutoApprove,
  aiWbSetConfigOption,
  aiWbSetMode,
  aiWbThreadStatus,
  onAiWorkbenchEvent,
  onAiWorkbenchStateChanged,
  readVaultNote,
  type AiPromptImage,
  type CliQuotaSnapshot,
  type RemoteClientStatus,
  type RemoteSshConfig,
  type WorkbenchThreadStatus,
} from "../../lib/ipc";
import {
  applyAcpEventToTurns,
  mapPendingPermissionSnapshots,
  reconcileActiveTurnSnapshot,
  resolveStreamingTargetTurnId,
  type AcpChatTurn,
  type AcpPendingPermission,
  type AcpToolCallState,
  type AcpTurnImage,
} from "../../lib/acpHelpers";
import {
  areRemoteSshConfigsEqual,
  buildRemoteSshKey,
  buildSessionContinuityPreamble,
  buildWorkbenchPrompt,
  compactThreadForPersistence,
  dequeueTaskForThread,
  enqueueTaskForThread,
  formatProjectLocation,
  formatRemoteSshLabel,
  FULL_AUTO_MODE_VALUE,
  mergeThreadsPreservingLiveTurns,
  moveQueuedTaskUp,
  parsePersistedWorkbenchState,
  removeQueuedTaskById,
  shouldAutoContinueQueuedTasks,
  WORKBENCH_MODE_LABELS,
  type AiContextAttachment,
  type AiFolder,
  type AiMemoryItem,
  type AiProject,
  type AiThread,
  type AiWorkbenchPersistedState,
  type QueuedWorkbenchTask,
  type WorkbenchSlashCommand,
} from "../../lib/aiWorkbenchHelpers";
import WorkbenchChatCanvas from "./WorkbenchChatCanvas";
import WorkbenchComposer, { type VaultNoteRef } from "./WorkbenchComposer";
import WorkbenchInspector from "./WorkbenchInspector";
import CreateProjectModal, {
  type CreateProjectConfirmPayload,
} from "./CreateProjectModal";

const EMPTY_MEMORIES: AiMemoryItem[] = [];
const EMPTY_ATTACHMENTS: AiContextAttachment[] = [];

function makeId(prefix: string): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

interface MobileRemoteWorkbenchProps {
  visible: boolean;
  clientStatus: RemoteClientStatus | null;
  vaultNotes: VaultNoteRef[];
  activeNotePath: string | null;
  activeNoteMarkdown: string;
  onExit: () => void;
  onOpenCompanion: () => void;
  onInsertToNote: (markdown: string) => void;
  onCreateNote: (title: string, content: string) => void;
  onShowToast: (msg: string) => void;
}

export default function MobileRemoteWorkbench({
  visible,
  clientStatus,
  vaultNotes,
  activeNotePath,
  activeNoteMarkdown,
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
  const [attachmentsByThread, setAttachmentsByThread] = useState<
    Record<string, AiContextAttachment[]>
  >({});
  const [cliQuotaByKey, setCliQuotaByKey] = useState<
    Record<string, CliQuotaSnapshot>
  >({});
  const [cliQuotaLoadingKey, setCliQuotaLoadingKey] = useState<string | null>(
    null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [diffRefreshNonce, setDiffRefreshNonce] = useState(0);

  // Picker drawer folder collapse + inline thread rename/delete state
  const [collapsedFolders, setCollapsedFolders] = useState<
    Record<string, boolean>
  >({});
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [confirmDeleteThreadId, setConfirmDeleteThreadId] = useState<
    string | null
  >(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const statusMapRef = useRef(statusMap);
  statusMapRef.current = statusMap;
  const streamingByThreadRef = useRef(streamingByThread);
  streamingByThreadRef.current = streamingByThread;
  const attachmentsByThreadRef = useRef(attachmentsByThread);
  attachmentsByThreadRef.current = attachmentsByThread;
  const clientConnectedRef = useRef(Boolean(clientStatus?.connected));
  clientConnectedRef.current = Boolean(clientStatus?.connected);

  const sendingByThreadRef = useRef<Set<string>>(new Set());
  const activeTurnIdByThreadRef = useRef<Record<string, string | null>>({});
  const hydratedCliSessionsRef = useRef<Set<string>>(new Set());
  const manuallyDisconnectedRef = useRef<Set<string>>(new Set());
  const autoConnectAttemptedRef = useRef<Set<string>>(new Set());
  const manualStopByThreadRef = useRef<Set<string>>(new Set());
  const drainTimerByThreadRef = useRef<Record<string, number>>({});
  const dispatchedQueuedTaskIdsRef = useRef<Set<string>>(new Set());
  const lastQuotaFetchAtRef = useRef<Record<string, number>>({});
  const quotaInFlightRef = useRef<Set<string>>(new Set());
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
  const activeCwd = activeThread?.worktree?.path ?? activeProject?.path ?? null;
  const activeAttachments = activeThread
    ? attachmentsByThread[activeThread.id] ?? EMPTY_ATTACHMENTS
    : EMPTY_ATTACHMENTS;
  const activeRemoteKey = buildRemoteSshKey(activeProject?.remote ?? null);

  const activeToolCalls = useMemo<AcpToolCallState[]>(() => {
    if (!activeThread) return [];
    const list: AcpToolCallState[] = [];
    for (const turn of activeThread.turns) {
      if (turn.toolCalls?.length) {
        list.push(...turn.toolCalls);
      }
    }
    return list;
  }, [activeThread]);

  const refreshCliQuota = useCallback(
    async (remote?: RemoteSshConfig | null, force = false) => {
      if (!clientConnectedRef.current) return;
      const key = buildRemoteSshKey(remote);
      const now = Date.now();
      const last = lastQuotaFetchAtRef.current[key] ?? 0;
      if (!force && now - last < 45_000) return;
      if (quotaInFlightRef.current.has(key)) return;
      quotaInFlightRef.current.add(key);
      setCliQuotaLoadingKey(key);
      try {
        const snap = await aiWbCliQuota(
          stateRef.current.prefs.customAcpBinary,
          remote ?? null
        );
        lastQuotaFetchAtRef.current[key] = Date.now();
        setCliQuotaByKey((prev) => ({ ...prev, [key]: snap }));
      } catch {
        // Keep previous snapshot silently on transient remote link error
      } finally {
        quotaInFlightRef.current.delete(key);
        setCliQuotaLoadingKey((cur) => (cur === key ? null : cur));
      }
    },
    []
  );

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
      setStatusMap((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const t of parsed.threads) {
          const cur = next[t.id];
          if (!cur) continue;
          const desiredAuto = t.autoApprove ?? parsed.prefs.defaultAutoApprove;
          const desiredMode = t.preferredModeId ?? cur.current_mode_id;
          if (
            cur.auto_approve !== desiredAuto ||
            (desiredMode && cur.current_mode_id !== desiredMode)
          ) {
            changed = true;
            next[t.id] = {
              ...cur,
              auto_approve: desiredAuto,
              current_mode_id: desiredMode ?? cur.current_mode_id,
            };
          }
        }
        if (changed) {
          statusMapRef.current = next;
          return next;
        }
        return prev;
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

  useEffect(() => {
    if (!visible || !clientStatus?.connected) return;
    void refreshCliQuota(activeProject?.remote ?? null, false);
  }, [
    visible,
    clientStatus?.connected,
    activeRemoteKey,
    activeProject?.remote,
    refreshCliQuota,
  ]);

  // Apply live status snapshot including active_turn reconciliation & pending permissions
  const applyLiveThreadStatus = useCallback(
    (tid: string, st: WorkbenchThreadStatus) => {
      setStatusMap((prev) => {
        const next = { ...prev, [tid]: st };
        statusMapRef.current = next;
        return next;
      });
      const effectiveStreaming =
        Boolean(st.streaming) ||
        Boolean(st.active_turn?.streaming) ||
        sendingByThreadRef.current.has(tid);
      setStreamingByThread((prev) => {
        const next = { ...prev, [tid]: effectiveStreaming };
        streamingByThreadRef.current = next;
        return next;
      });
      setPermsByThread((prev) => ({
        ...prev,
        [tid]: mapPendingPermissionSnapshots(st.pending_permissions),
      }));

      const snap = st.active_turn;
      if (snap && (snap.streaming || snap.content || snap.thought || snap.tool_calls.length > 0)) {
        if (snap.streaming && snap.turn_id) {
          activeTurnIdByThreadRef.current[tid] = snap.turn_id;
        }
        setState((prev) => {
          const idx = prev.threads.findIndex((t) => t.id === tid);
          if (idx === -1) return prev;
          const target = prev.threads[idx];
          const reconciled = reconcileActiveTurnSnapshot(target.turns, snap);
          if (reconciled === target.turns) return prev;
          const nextThreads = [...prev.threads];
          nextThreads[idx] = {
            ...target,
            turns: reconciled,
            updatedAt: Date.now(),
          };
          const nextState = { ...prev, threads: nextThreads };
          stateRef.current = nextState;
          return nextState;
        });
      } else if (!effectiveStreaming) {
        activeTurnIdByThreadRef.current[tid] = null;
      }
    },
    []
  );

  // Query live status of currently viewed thread
  const refreshThreadStatus = useCallback(
    async (thread: AiThread | null): Promise<WorkbenchThreadStatus | null> => {
      if (!thread || !clientConnectedRef.current) return null;
      try {
        const st = await aiWbThreadStatus(thread.id, thread.provider);
        applyLiveThreadStatus(thread.id, st);
        return st;
      } catch {
        return null;
      }
    },
    [applyLiveThreadStatus]
  );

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
        setDiffRefreshNonce((n) => n + 1);
        const finishedThread = stateRef.current.threads.find(
          (t) => t.id === tid
        );
        const finishedProj = finishedThread
          ? stateRef.current.projects.find(
              (p) => p.id === finishedThread.projectId
            )
          : undefined;
        void refreshCliQuota(finishedProj?.remote ?? null, true);
        if (!sendingByThreadRef.current.has(tid)) {
          drainQueuedTaskRef.current(tid, {
            stopReason: ev.stop_reason,
            error: ev.error ?? null,
          });
        }
      } else if (ev.kind === "status_changed") {
        if (!ev.connected) {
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
        }
        setStatusMap((prev) => {
          const cur = prev[tid];
          if (!cur) return prev;
          const next = {
            ...prev,
            [tid]: {
              ...cur,
              connected: ev.connected,
              streaming: ev.connected ? cur.streaming : false,
            },
          };
          statusMapRef.current = next;
          return next;
        });
        if (!ev.connected && ev.reason && activeThread?.id === tid) {
          setErrorMsg(`CLI 会话已断开：${ev.reason}`);
        }
      } else if (ev.kind === "config_options_updated") {
        setStatusMap((prev) => {
          const cur = prev[tid];
          if (!cur) return prev;
          const next = {
            ...prev,
            [tid]: { ...cur, config_options: ev.config_options },
          };
          statusMapRef.current = next;
          return next;
        });
      } else if (ev.kind === "mode_updated") {
        setStatusMap((prev) => {
          const cur = prev[tid];
          if (!cur) return prev;
          const next = {
            ...prev,
            [tid]: {
              ...cur,
              current_mode_id: ev.mode_id,
              config_options: cur.config_options.map((c) =>
                c.category === "mode" || c.id === "mode"
                  ? { ...c, current_value: ev.mode_id }
                  : c
              ),
            },
          };
          statusMapRef.current = next;
          return next;
        });
      } else if (ev.kind === "usage_update") {
        setState((prev) => {
          const next = {
            ...prev,
            threads: prev.threads.map((t) =>
              t.id === tid ? { ...t, usage: ev.usage } : t
            ),
          };
          stateRef.current = next;
          return next;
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
          [tid]: (prev[tid] ?? []).filter(
            (p) => p.requestId !== ev.request_id
          ),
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
  }, [visible, activeThread?.id, hydrateFromHost, refreshCliQuota]);

  const ensureConnected = useCallback(
    async (
      thread: AiThread,
      proj: AiProject
    ): Promise<WorkbenchThreadStatus | null> => {
      const cwd = thread.worktree?.path ?? proj.path;
      const effectiveAutoApprove =
        thread.autoApprove ?? stateRef.current.prefs.defaultAutoApprove;
      const cur = statusMapRef.current[thread.id];
      if (
        cur?.connected &&
        cur.cwd === cwd &&
        areRemoteSshConfigsEqual(cur.remote, proj.remote) &&
        cur.sandbox === thread.sandbox &&
        cur.provider === thread.provider &&
        cur.auto_approve === effectiveAutoApprove
      ) {
        return cur;
      }
      setConnecting(true);
      setErrorMsg(null);
      try {
        let st = await aiWbConnectThread({
          threadId: thread.id,
          provider: thread.provider,
          cwd,
          customBinary: stateRef.current.prefs.customAcpBinary,
          sandbox: thread.sandbox,
          autoApprove: effectiveAutoApprove,
          remote: proj.remote ?? null,
        });
        if (
          !effectiveAutoApprove &&
          thread.preferredModeId &&
          thread.preferredModeId !== "default" &&
          thread.preferredModeId !== st.current_mode_id
        ) {
          const modeCfg = st.config_options.find(
            (c) => c.category === "mode" || c.id === "mode"
          );
          try {
            if (modeCfg) {
              const updatedOpts = await aiWbSetConfigOption(
                thread.id,
                modeCfg.id,
                thread.preferredModeId
              );
              if (updatedOpts.length > 0) {
                st = {
                  ...st,
                  config_options: updatedOpts,
                  current_mode_id: thread.preferredModeId,
                };
              }
            } else {
              await aiWbSetMode(thread.id, thread.preferredModeId);
              st = { ...st, current_mode_id: thread.preferredModeId };
            }
          } catch {
            // Keep connected session even if mode option isn't supported
          }
        }
        applyLiveThreadStatus(thread.id, st);
        return st;
      } catch (e) {
        setErrorMsg(`连接电脑端 CLI 失败: ${String(e)}`);
        return null;
      } finally {
        setConnecting(false);
      }
    },
    [applyLiveThreadStatus]
  );

  // Query live status of currently viewed thread, and auto-connect once if idle (matching Desktop UX)
  useEffect(() => {
    if (!visible || !activeThread || !clientStatus?.connected) return;
    let cancelled = false;
    void refreshThreadStatus(activeThread).then((st) => {
      if (cancelled || !st || st.connected) return;
      if (manuallyDisconnectedRef.current.has(activeThread.id)) return;
      const proj = stateRef.current.projects.find(
        (p) => p.id === activeThread.projectId
      );
      if (!proj) return;
      const cwd = activeThread.worktree?.path ?? proj.path;
      const attemptKey = `${activeThread.id}|${cwd}|${activeThread.sandbox ? 1 : 0}|${activeThread.provider}`;
      if (autoConnectAttemptedRef.current.has(attemptKey)) return;
      autoConnectAttemptedRef.current.add(attemptKey);
      void ensureConnected(activeThread, proj);
    });
    return () => {
      cancelled = true;
    };
  }, [
    visible,
    activeThread?.id,
    clientStatus?.connected,
    refreshThreadStatus,
    ensureConnected,
  ]);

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
      const pendingAttachments = attachmentsByThreadRef.current[threadId] ?? [];
      if (!trimmed && pendingAttachments.length === 0) return;
      const task: QueuedWorkbenchTask = {
        id: makeId("q"),
        prompt: trimmed,
        attachments: pendingAttachments.map((a) => ({ ...a })),
        createdAt: Date.now(),
      };
      if (pendingAttachments.length > 0) {
        setAttachmentsByThread((prev) => ({ ...prev, [threadId]: [] }));
      }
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
      const rawAttachments =
        overrideAttachments ?? attachmentsByThreadRef.current[threadId] ?? [];
      const hasImages = Boolean(
        rawAttachments.some(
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

      const st = await ensureConnected(thread, project);
      if (!st?.connected) {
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
      for (const att of rawAttachments) {
        if (att.kind === "image") {
          if (att.base64Data) imageAttachments.push(att);
          continue;
        }
        if (att.kind === "vault_note") {
          try {
            const content =
              att.content ??
              (activeNotePath && att.relPath === activeNotePath
                ? activeNoteMarkdown
                : await readVaultNote(att.relPath));
            hydratedAttachments.push({ ...att, content });
          } catch {
            hydratedAttachments.push(att);
          }
        } else if (att.kind === "file" && !att.content) {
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

      const sessionKey = `${threadId}:${st.session_id ?? "live"}`;
      let continuityPreamble = "";
      if (
        !st.has_sent_prompt &&
        !hydratedCliSessionsRef.current.has(sessionKey)
      ) {
        continuityPreamble = buildSessionContinuityPreamble(
          project.memories,
          thread.turns
        );
        hydratedCliSessionsRef.current.add(sessionKey);
      } else {
        hydratedCliSessionsRef.current.add(sessionKey);
      }

      const finalPrompt = buildWorkbenchPrompt(
        text,
        [...hydratedAttachments, ...imageAttachments],
        continuityPreamble
      );
      const turnImages: AcpTurnImage[] = imageAttachments
        .filter((img) => Boolean(img.dataUrl || img.previewDataUrl))
        .map((img) => ({
          id: img.id,
          name: img.label,
          mimeType: img.mimeType ?? "image/png",
          dataUrl: img.dataUrl || img.previewDataUrl || "",
          previewDataUrl:
            img.previewDataUrl && img.previewDataUrl !== img.dataUrl
              ? img.previewDataUrl
              : undefined,
        }));
      const imagesPayload: AiPromptImage[] = imageAttachments
        .filter((img) => Boolean(img.base64Data))
        .map((img) => ({
          data: img.base64Data!,
          mimeType: img.mimeType ?? "image/png",
        }));

      const userTurn: AcpChatTurn = {
        id: makeId("u"),
        role: "user",
        content: text,
        noteAttached:
          hydratedAttachments.length > 0
            ? hydratedAttachments.map((a) => a.label).join(" · ")
            : null,
        images: turnImages.length > 0 ? turnImages : undefined,
      };
      const assistantTurnId = makeId("a");
      const assistantTurn: AcpChatTurn = {
        id: assistantTurnId,
        role: "assistant",
        content: "",
        thought: "",
        toolCalls: [],
      };
      activeTurnIdByThreadRef.current[threadId] = assistantTurnId;

      if (!overrideAttachments) {
        setAttachmentsByThread((prev) => ({ ...prev, [threadId]: [] }));
      }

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
          setDiffRefreshNonce((n) => n + 1);
          void refreshCliQuota(project.remote ?? null, true);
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
      activeNoteMarkdown,
      activeNotePath,
      ensureConnected,
      handleEnqueueTask,
      hydrateFromHost,
      onOpenCompanion,
      refreshCliQuota,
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
                    t.id === threadId ? { ...t, queuedTasks: undefined } : t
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

  // Unified permission & execution mode selector (100% synced with Desktop AiWorkbenchView)
  const handleSelectPermissionMode = useCallback(
    async (threadId: string, selectedValue: string) => {
      const thread = stateRef.current.threads.find((t) => t.id === threadId);
      if (!thread) return;
      const isFullAuto = selectedValue === FULL_AUTO_MODE_VALUE;
      const nextPreferredMode = isFullAuto ? "default" : selectedValue;
      const wasAutoApprove =
        thread.autoApprove ?? stateRef.current.prefs.defaultAutoApprove;

      const nextThread: AiThread = {
        ...thread,
        autoApprove: isFullAuto,
        preferredModeId: nextPreferredMode,
        updatedAt: Date.now(),
      };
      const project = stateRef.current.projects.find(
        (p) => p.id === thread.projectId
      );

      setState((prev) => {
        const next: AiWorkbenchPersistedState = {
          ...prev,
          prefs: { ...prev.prefs, defaultAutoApprove: isFullAuto },
          threads: prev.threads.map((t) =>
            t.id === threadId ? nextThread : t
          ),
        };
        stateRef.current = next;
        return next;
      });
      void aiWbPatchState({
        upsertThread: compactThreadForPersistence(nextThread),
        defaultAutoApprove: isFullAuto,
      }).catch(() => {});

      const liveStatus = statusMapRef.current[threadId];
      const modeCfg = liveStatus?.config_options.find(
        (c) => c.category === "mode" || c.id === "mode"
      );

      const applyLiveAcpMode = async (modeId: string) => {
        if (modeCfg) {
          const updated = await aiWbSetConfigOption(
            threadId,
            modeCfg.id,
            modeId
          );
          setStatusMap((prev) => {
            const cur = prev[threadId];
            if (!cur) return prev;
            const next = {
              ...prev,
              [threadId]: {
                ...cur,
                config_options:
                  updated.length > 0 ? updated : cur.config_options,
                current_mode_id: modeId,
              },
            };
            statusMapRef.current = next;
            return next;
          });
        } else {
          await aiWbSetMode(threadId, modeId);
          setStatusMap((prev) => {
            const cur = prev[threadId];
            if (!cur) return prev;
            const next = {
              ...prev,
              [threadId]: { ...cur, current_mode_id: modeId },
            };
            statusMapRef.current = next;
            return next;
          });
        }
      };

      try {
        if (isFullAuto) {
          await aiWbSetAutoApprove(threadId, true);
          if (liveStatus?.connected && liveStatus.current_mode_id === "plan") {
            await applyLiveAcpMode("default").catch(() => {});
          }
          setPermsByThread((prev) => ({ ...prev, [threadId]: [] }));
          setStatusMap((prev) => {
            const cur = prev[threadId];
            if (!cur) return prev;
            const next = {
              ...prev,
              [threadId]: { ...cur, auto_approve: true },
            };
            statusMapRef.current = next;
            return next;
          });
          onShowToast("已开启全自动模式：自动批准所有工具与命令权限");
          return;
        }

        let disconnected = false;
        if (wasAutoApprove || liveStatus?.auto_approve) {
          disconnected = await aiWbSetAutoApprove(threadId, false);
        }
        if (disconnected) {
          // Graceful fallback if connected to an older desktop host that still restarts on disable
          setStatusMap((prev) => {
            const cur = prev[threadId];
            if (!cur) return prev;
            const next = {
              ...prev,
              [threadId]: {
                ...cur,
                connected: false,
                auto_approve: false,
                current_mode_id: nextPreferredMode,
              },
            };
            statusMapRef.current = next;
            return next;
          });
          if (project) {
            void ensureConnected(nextThread, project);
          }
        } else if (liveStatus?.connected) {
          await applyLiveAcpMode(nextPreferredMode);
          setStatusMap((prev) => {
            const cur = prev[threadId];
            if (!cur) return prev;
            const next = {
              ...prev,
              [threadId]: { ...cur, auto_approve: false },
            };
            statusMapRef.current = next;
            return next;
          });
        }
        const label =
          WORKBENCH_MODE_LABELS[nextPreferredMode] ?? nextPreferredMode;
        onShowToast(
          disconnected
            ? `已切换为「${label}」，正在重新连接 CLI…`
            : `已切换为「${label}」`
        );
      } catch (err) {
        onShowToast(`切换审批模式失败：${String(err)}`);
      }
    },
    [ensureConnected, onShowToast]
  );

  const handleChangeConfigOption = useCallback(
    async (threadId: string, configId: string, value: string) => {
      try {
        const updated = await aiWbSetConfigOption(threadId, configId, value);
        if (updated.length > 0) {
          setStatusMap((prev) => {
            const cur = prev[threadId];
            if (!cur) return prev;
            const next = {
              ...prev,
              [threadId]: { ...cur, config_options: updated },
            };
            statusMapRef.current = next;
            return next;
          });
        }
      } catch (err) {
        onShowToast(`切换配置失败：${String(err)}`);
      }
    },
    [onShowToast]
  );

  const handleToggleSandbox = useCallback(
    (threadId: string) => {
      const target = stateRef.current.threads.find((t) => t.id === threadId);
      if (!target) return;
      const nextSandbox = !target.sandbox;
      const updatedThread: AiThread = {
        ...target,
        sandbox: nextSandbox,
        updatedAt: Date.now(),
      };
      setState((prev) => {
        const next = {
          ...prev,
          threads: prev.threads.map((t) =>
            t.id === threadId ? updatedThread : t
          ),
        };
        stateRef.current = next;
        return next;
      });
      void aiWbPatchState({
        upsertThread: compactThreadForPersistence(updatedThread),
      }).catch(() => {});
      onShowToast(
        nextSandbox
          ? "已为此线程启用沙箱（重新连接 CLI 后生效）"
          : "已为此线程关闭沙箱（重新连接 CLI 后生效）"
      );
    },
    [onShowToast]
  );

  const handleCreateNewThread = useCallback(
    async (proj: AiProject, useWorktree = false) => {
      const now = Date.now();
      const threadId = makeId("th");
      let worktree: AiThread["worktree"] = null;

      if (useWorktree) {
        try {
          const wt = await aiWbCreateWorktree({
            repoPath: proj.path,
            threadId,
            remote: proj.remote ?? null,
          });
          worktree = {
            path: wt.worktree_path,
            branch: wt.branch_name,
            baseBranch: wt.base_branch,
          };
        } catch (err) {
          onShowToast(`创建 Worktree 失败：${String(err)}`);
          return;
        }
      }

      const created: AiThread = {
        id: threadId,
        projectId: proj.id,
        title: useWorktree ? `隔离任务 (${worktree?.branch ?? "worktree"})` : "新对话",
        provider: stateRef.current.prefs.defaultProvider ?? "antigravity",
        turns: [],
        worktree,
        sandbox: false,
        autoApprove: stateRef.current.prefs.defaultAutoApprove,
        createdAt: now,
        updatedAt: now,
      };
      setState((prev) => {
        const next: AiWorkbenchPersistedState = {
          ...prev,
          threads: [created, ...prev.threads],
          activeProjectId: proj.id,
          activeThreadId: created.id,
        };
        stateRef.current = next;
        return next;
      });
      setActiveThreadId(created.id);
      setPickerOpen(false);
      void aiWbPatchState({
        upsertThread: created,
        activeThreadId: created.id,
      }).catch(() => {});
      if (useWorktree) {
        onShowToast(`已创建 Git Worktree 隔离线程 (${worktree?.branch ?? ""})`);
      }
    },
    [onShowToast]
  );

  const handleSlashCommand = useCallback(
    (threadId: string, cmd: WorkbenchSlashCommand) => {
      const thread = stateRef.current.threads.find((t) => t.id === threadId);
      if (!thread) return;
      const project = stateRef.current.projects.find(
        (p) => p.id === thread.projectId
      );
      if (cmd.action === "new_thread" && project) {
        void handleCreateNewThread(project, false);
        return;
      }
      if (cmd.action === "clear_view") {
        void aiWbDisconnectThread(threadId);
        const cleared: AiThread = {
          ...thread,
          turns: [],
          usage: null,
          updatedAt: Date.now(),
        };
        setState((prev) => {
          const next = {
            ...prev,
            threads: prev.threads.map((t) => (t.id === threadId ? cleared : t)),
          };
          stateRef.current = next;
          return next;
        });
        void aiWbPatchState({
          upsertThread: compactThreadForPersistence(cleared),
        }).catch(() => {});
        onShowToast("已清空当前线程记录");
        return;
      }
      if (cmd.action === "mode_plan") {
        void handleSelectPermissionMode(threadId, "plan");
        return;
      }
      if (cmd.promptTemplate) {
        void handleSendForThread(threadId, cmd.promptTemplate);
      }
    },
    [
      handleCreateNewThread,
      handleSelectPermissionMode,
      handleSendForThread,
      onShowToast,
    ]
  );

  const handleAddProjectMemory = useCallback(
    (projectId: string, content: string) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      const proj = stateRef.current.projects.find((p) => p.id === projectId);
      if (!proj) return;
      const item: AiMemoryItem = {
        id: makeId("mem"),
        content: trimmed,
        createdAt: Date.now(),
      };
      const nextMemories = [item, ...(proj.memories ?? [])];
      setState((prev) => {
        const next = {
          ...prev,
          projects: prev.projects.map((p) =>
            p.id === projectId ? { ...p, memories: nextMemories } : p
          ),
        };
        stateRef.current = next;
        return next;
      });
      void aiWbPatchState({
        projectIdForMemories: projectId,
        memories: nextMemories,
      }).catch(() => {});
      onShowToast("已添加到项目持久记忆");
    },
    [onShowToast]
  );

  const handleDeleteProjectMemory = useCallback(
    (projectId: string, memoryId: string) => {
      const proj = stateRef.current.projects.find((p) => p.id === projectId);
      if (!proj) return;
      const nextMemories = (proj.memories ?? []).filter(
        (m) => m.id !== memoryId
      );
      setState((prev) => {
        const next = {
          ...prev,
          projects: prev.projects.map((p) =>
            p.id === projectId ? { ...p, memories: nextMemories } : p
          ),
        };
        stateRef.current = next;
        return next;
      });
      void aiWbPatchState({
        projectIdForMemories: projectId,
        memories: nextMemories,
      }).catch(() => {});
    },
    []
  );

  const handleWorktreeMerged = useCallback((cleanedUp: boolean) => {
    if (!activeThread || !cleanedUp) return;
    void aiWbDisconnectThread(activeThread.id);
    const updated: AiThread = {
      ...activeThread,
      worktree: null,
      updatedAt: Date.now(),
    };
    setState((prev) => {
      const next = {
        ...prev,
        threads: prev.threads.map((t) =>
          t.id === activeThread.id ? updated : t
        ),
      };
      stateRef.current = next;
      return next;
    });
    void aiWbPatchState({
      upsertThread: compactThreadForPersistence(updated),
    }).catch(() => {});
  }, [activeThread]);

  const handleTogglePinThread = useCallback((threadId: string) => {
    const target = stateRef.current.threads.find((t) => t.id === threadId);
    if (!target) return;
    const updated: AiThread = {
      ...target,
      pinned: !target.pinned,
      updatedAt: Date.now(),
    };
    setState((prev) => {
      const next = {
        ...prev,
        threads: prev.threads.map((t) => (t.id === threadId ? updated : t)),
      };
      stateRef.current = next;
      return next;
    });
    void aiWbPatchState({
      upsertThread: compactThreadForPersistence(updated),
    }).catch(() => {});
  }, []);

  const handleCommitRenameThread = useCallback((threadId: string) => {
    const trimmed = editingTitle.trim();
    setEditingThreadId(null);
    if (!trimmed) return;
    const target = stateRef.current.threads.find((t) => t.id === threadId);
    if (!target || target.title === trimmed) return;
    const updated: AiThread = {
      ...target,
      title: trimmed,
      updatedAt: Date.now(),
    };
    setState((prev) => {
      const next = {
        ...prev,
        threads: prev.threads.map((t) => (t.id === threadId ? updated : t)),
      };
      stateRef.current = next;
      return next;
    });
    void aiWbPatchState({
      upsertThread: compactThreadForPersistence(updated),
    }).catch(() => {});
  }, [editingTitle]);

  const handleDeleteThread = useCallback(
    (threadId: string) => {
      setConfirmDeleteThreadId(null);
      void aiWbDisconnectThread(threadId);
      const remaining = stateRef.current.threads.filter(
        (t) => t.id !== threadId
      );
      const nextActiveId =
        activeThread?.id === threadId
          ? remaining[0]?.id ?? null
          : activeThreadId;
      setState((prev) => {
        const next: AiWorkbenchPersistedState = {
          ...prev,
          threads: remaining,
          activeThreadId: nextActiveId,
        };
        stateRef.current = next;
        return next;
      });
      setActiveThreadId(nextActiveId);
      void aiWbPatchState({
        deleteThreadId: threadId,
        activeThreadId: nextActiveId ?? undefined,
      }).catch(() => {});
      onShowToast("已删除会话");
    },
    [activeThread?.id, activeThreadId, onShowToast]
  );

  // Organize projects by Desktop folder tree in the Picker Drawer
  const renderProjectCard = (proj: AiProject) => {
    const projThreads = state.threads
      .filter((t) => t.projectId === proj.id)
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) {
          return a.pinned ? -1 : 1;
        }
        return b.updatedAt - a.updatedAt;
      });
    const threadIdSet = new Set(projThreads.map((t) => t.id));
    const rootThreads = projThreads.filter(
      (t) => !t.forkedFromThreadId || !threadIdSet.has(t.forkedFromThreadId)
    );
    const childrenByParent = new Map<string, AiThread[]>();
    for (const t of projThreads) {
      if (t.forkedFromThreadId && threadIdSet.has(t.forkedFromThreadId)) {
        const list = childrenByParent.get(t.forkedFromThreadId) ?? [];
        list.push(t);
        childrenByParent.set(t.forkedFromThreadId, list);
      }
    }

    const renderThreadRow = (th: AiThread, depth: number): React.ReactNode => {
      const isStreaming = Boolean(streamingByThread[th.id]);
      const permCount = permsByThread[th.id]?.length ?? 0;
      const isEditing = editingThreadId === th.id;
      const isConfirmDel = confirmDeleteThreadId === th.id;
      const kids = childrenByParent.get(th.id) ?? [];

      return (
        <div key={th.id}>
          <div
            style={{ paddingLeft: depth > 0 ? `${Math.min(depth, 3) * 14}px` : undefined }}
            className="flex items-center gap-1"
          >
            {isEditing ? (
              <div className="flex flex-1 items-center gap-1 rounded-lg border border-sky-500/50 bg-slate-900 px-2 py-1">
                <input
                  autoFocus
                  value={editingTitle}
                  onChange={(e) => setEditingTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleCommitRenameThread(th.id);
                    if (e.key === "Escape") setEditingThreadId(null);
                  }}
                  className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleCommitRenameThread(th.id)}
                  className="rounded p-1 text-emerald-400 hover:bg-slate-800"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div
                className={`flex min-w-0 flex-1 items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-xs ${
                  activeThread?.id === th.id
                    ? "bg-sky-500/20 text-sky-200"
                    : "text-slate-300 hover:bg-slate-800/70"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setActiveThreadId(th.id);
                    setPickerOpen(false);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                >
                  {depth > 0 && (
                    <span className="shrink-0 font-mono text-[10px] text-slate-600">
                      └
                    </span>
                  )}
                  {isStreaming && (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
                  )}
                  {th.pinned && (
                    <Pin className="h-3 w-3 shrink-0 text-amber-400" />
                  )}
                  <span className="truncate">{th.title}</span>
                  {th.worktree && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-500/15 px-1 text-[9.5px] text-emerald-300">
                      <GitBranch className="h-2.5 w-2.5" />
                      WT
                    </span>
                  )}
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  {permCount > 0 && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/20 px-1 text-[9.5px] font-semibold text-amber-300">
                      <ShieldAlert className="h-2.5 w-2.5" />
                      {permCount}
                    </span>
                  )}
                  {(th.queuedTasks?.length ?? 0) > 0 && (
                    <span className="rounded bg-sky-500/15 px-1 text-[9.5px] text-sky-300">
                      队列 {th.queuedTasks!.length}
                    </span>
                  )}
                  <span className="text-[10px] text-slate-500">
                    {th.turns.length}
                  </span>

                  {isConfirmDel ? (
                    <div className="ml-1 flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => handleDeleteThread(th.id)}
                        className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-medium text-white"
                      >
                        删除
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteThreadId(null)}
                        className="rounded px-1 py-0.5 text-[10px] text-slate-400"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <div className="ml-0.5 flex items-center">
                      <button
                        type="button"
                        onClick={() => handleTogglePinThread(th.id)}
                        className={`rounded p-1 hover:bg-slate-800 ${
                          th.pinned ? "text-amber-400" : "text-slate-500"
                        }`}
                        title={th.pinned ? "取消置顶" : "置顶会话"}
                      >
                        <Pin className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingThreadId(th.id);
                          setEditingTitle(th.title);
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                        title="重命名"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteThreadId(th.id)}
                        className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-300"
                        title="删除会话"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
          {kids.map((child) => renderThreadRow(child, depth + 1))}
        </div>
      );
    };

    return (
      <div
        key={proj.id}
        className="rounded-xl border border-slate-800 bg-slate-950/60 p-2.5"
      >
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              {proj.remote ? (
                <Server className="h-3.5 w-3.5 shrink-0 text-violet-400" />
              ) : (
                <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              )}
              <span className="truncate text-xs font-semibold text-slate-100">
                {proj.name}
              </span>
              {proj.remote && (
                <span className="shrink-0 rounded bg-violet-500/20 px-1 text-[9.5px] font-medium text-violet-300">
                  SSH · {formatRemoteSshLabel(proj.remote)}
                </span>
              )}
            </div>
            <div className="truncate font-mono text-[10px] text-slate-500">
              {formatProjectLocation(proj)}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {proj.isGitRepo && (
              <button
                type="button"
                onClick={() => void handleCreateNewThread(proj, true)}
                className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-1 text-[10px] font-medium text-emerald-300"
                title="新建 Git Worktree 隔离线程"
              >
                +WT
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleCreateNewThread(proj, false)}
              className="rounded-md bg-sky-600/20 px-2 py-1 text-[10.5px] font-medium text-sky-300"
            >
              + 新对话
            </button>
          </div>
        </div>
        <div className="space-y-1">
          {rootThreads.length === 0 ? (
            <div className="py-1.5 text-center text-[10.5px] text-slate-600">
              暂无会话，点击「+ 新对话」开始
            </div>
          ) : (
            rootThreads.map((th) => renderThreadRow(th, 0))
          )}
        </div>
      </div>
    );
  };

  const renderFolderTree = (
    parentId: string | null,
    depth = 0
  ): React.ReactNode => {
    const validFolderIds = new Set((state.folders ?? []).map((f) => f.id));
    const childFolders = (state.folders ?? []).filter((f: AiFolder) => {
      const normalizedParent =
        f.parentId && validFolderIds.has(f.parentId) ? f.parentId : null;
      return normalizedParent === parentId;
    });
    const childProjects = state.projects.filter((p) => {
      const normalizedFolder =
        p.folderId && validFolderIds.has(p.folderId) ? p.folderId : null;
      return normalizedFolder === parentId;
    });

    return (
      <>
        {childFolders.map((folder) => {
          const isCollapsed = Boolean(
            collapsedFolders[folder.id] ?? folder.collapsed
          );
          return (
            <div
              key={folder.id}
              style={{ marginLeft: depth > 0 ? "10px" : undefined }}
              className="space-y-2"
            >
              <button
                type="button"
                onClick={() =>
                  setCollapsedFolders((prev) => ({
                    ...prev,
                    [folder.id]: !isCollapsed,
                  }))
                }
                className="flex w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-[11px] font-semibold text-slate-300 hover:bg-slate-800/60"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                )}
                {isCollapsed ? (
                  <Folder className="h-3.5 w-3.5 text-amber-400/80" />
                ) : (
                  <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
                )}
                <span className="truncate">{folder.name}</span>
              </button>
              {!isCollapsed && (
                <div className="space-y-2 pl-2 border-l border-slate-800/80">
                  {renderFolderTree(folder.id, depth + 1)}
                </div>
              )}
            </div>
          );
        })}
        {childProjects.map((proj) => renderProjectCard(proj))}
      </>
    );
  };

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
      {/* Unified Single-Row Mobile Top Bar (respects safe-area-inset-top) */}
      <header className="flex shrink-0 items-center justify-between gap-1.5 border-b border-slate-800/90 bg-slate-900/95 px-2 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <button
            type="button"
            onClick={onExit}
            className="shrink-0 rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
            title="返回笔记"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-left"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                connecting
                  ? "animate-pulse bg-sky-400"
                  : activeStatus?.connected
                    ? "bg-emerald-400"
                    : "bg-slate-500"
              }`}
              title={
                connecting
                  ? "正在连接 CLI"
                  : activeStatus?.connected
                    ? "CLI 已连接"
                    : "CLI 未连接"
              }
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-slate-100">
                {activeThread?.title || activeProject?.name || "选择电脑项目"}
              </div>
              <div className="flex items-center gap-1 truncate text-[10px] text-slate-400">
                <span className="truncate">
                  {activeProject?.name || clientStatus?.host_name || "远程主机"}
                </span>
                {activeThread?.forkedFromThreadId && (
                  <span className="shrink-0 rounded bg-sky-500/15 px-1 text-[9px] text-sky-300">
                    分支
                  </span>
                )}
                {activeThread?.worktree && (
                  <span className="shrink-0 truncate rounded bg-emerald-500/15 px-1 font-mono text-[9px] text-emerald-300">
                    {activeThread.worktree.branch}
                  </span>
                )}
              </div>
            </div>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onOpenCompanion}
            className="mr-0.5 rounded-full border border-slate-700/80 bg-slate-950/80 px-2 py-1 text-[10px] font-medium text-slate-200"
            title="远程联机状态"
          >
            {transportBadge}
          </button>
          {activeProject && (
            <button
              type="button"
              onClick={() => void handleCreateNewThread(activeProject, false)}
              className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
              title="在当前项目新建对话"
            >
              <MessageSquarePlus className="h-4 w-4 text-sky-400" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setDiffRefreshNonce((n) => n + 1);
              setInspectorOpen(true);
            }}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
            title="Git Diff / 工具活动 / 项目记忆"
          >
            <FileDiff className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              void hydrateFromHost();
              if (activeThread) void refreshThreadStatus(activeThread);
              void refreshCliQuota(activeProject?.remote ?? null, true);
            }}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
            title="同步最新线程与状态"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loadingState ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </header>

      {/* Slim conditional CLI connection banner (only shown when disconnected or connecting) */}
      {clientStatus?.connected &&
        activeThread &&
        activeProject &&
        (!activeStatus?.connected || connecting) && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/70 bg-slate-900/60 px-3 py-1.5 text-[11px]">
            <div className="flex min-w-0 items-center gap-1.5 text-slate-400">
              {connecting ? (
                <>
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
                  <span className="truncate">正在连接电脑端 CLI…</span>
                </>
              ) : (
                <>
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-slate-500" />
                  <span className="truncate">当前线程 CLI 未连接</span>
                </>
              )}
            </div>
            {!connecting && (
              <button
                type="button"
                onClick={() => {
                  manuallyDisconnectedRef.current.delete(activeThread.id);
                  void ensureConnected(activeThread, activeProject);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10.5px] font-medium text-sky-300"
              >
                <Plug className="h-3 w-3" />
                <span>连接 CLI</span>
              </button>
            )}
          </div>
        )}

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
              loadingState={loadingState}
              onRetryLoad={() => void hydrateFromHost()}
              showInspector={inspectorOpen}
              hideHeader
              onToggleInspector={() => {
                setDiffRefreshNonce((n) => n + 1);
                setInspectorOpen((v) => !v);
              }}
              onConnect={() => {
                if (activeThread && activeProject) {
                  manuallyDisconnectedRef.current.delete(activeThread.id);
                  void ensureConnected(activeThread, activeProject);
                }
              }}
              onDisconnect={() => {
                if (activeThread) {
                  manuallyDisconnectedRef.current.add(activeThread.id);
                  void aiWbDisconnectThread(activeThread.id).then(() =>
                    refreshThreadStatus(activeThread)
                  );
                }
              }}
              onQuickPrompt={(p) => {
                if (activeThread) {
                  void handleSendForThread(activeThread.id, p);
                }
              }}
              onRespondPermission={(requestId, optionId) => {
                if (!activeThread) return;
                setPermsByThread((prev) => ({
                  ...prev,
                  [activeThread.id]: (prev[activeThread.id] ?? []).filter(
                    (p) => p.requestId !== requestId
                  ),
                }));
                void aiWbRespondPermission(
                  activeThread.id,
                  requestId,
                  optionId ?? null
                );
              }}
              onEnableAutoApproveNow={() => {
                if (!activeThread) return;
                void handleSelectPermissionMode(
                  activeThread.id,
                  FULL_AUTO_MODE_VALUE
                );
              }}
              onInsertToNote={onInsertToNote}
              onCreateNote={onCreateNote}
              onSaveMemory={
                activeProject
                  ? (content) =>
                      handleAddProjectMemory(activeProject.id, content)
                  : undefined
              }
              onCreateProject={() => setCreateProjectOpen(true)}
              onAddProject={() => {
                setCreateProjectOpen(true);
              }}
            />
          </div>

          {/* Unified Desktop-Parity Composer (floating card without double outer border) */}
          {activeProject && activeThread && (
            <div className="shrink-0 bg-slate-950/95">
              <WorkbenchComposer
                mobileMode
                cwd={activeCwd}
                remote={activeProject.remote}
                status={activeStatus}
                usage={activeThread.usage ?? null}
                cliQuota={cliQuotaByKey[activeRemoteKey] ?? null}
                cliQuotaLoading={cliQuotaLoadingKey === activeRemoteKey}
                onRefreshCliQuota={() =>
                  void refreshCliQuota(activeProject.remote ?? null, true)
                }
                streaming={activeStreaming}
                connecting={connecting}
                sandbox={activeThread.sandbox}
                autoApprove={
                  activeThread.autoApprove ?? state.prefs.defaultAutoApprove
                }
                preferredModeId={activeThread.preferredModeId}
                vaultNotes={vaultNotes}
                attachments={activeAttachments}
                queuedTasks={activeThread.queuedTasks ?? []}
                onAddAttachment={(att) => {
                  const tid = activeThread.id;
                  setAttachmentsByThread((prev) => {
                    const cur = prev[tid] ?? [];
                    if (cur.some((x) => x.id === att.id)) return prev;
                    return { ...prev, [tid]: [...cur, att] };
                  });
                }}
                onRemoveAttachment={(id) => {
                  const tid = activeThread.id;
                  setAttachmentsByThread((prev) => ({
                    ...prev,
                    [tid]: (prev[tid] ?? []).filter((x) => x.id !== id),
                  }));
                }}
                onSend={(prompt) =>
                  void handleSendForThread(activeThread.id, prompt)
                }
                onQueueTask={(prompt) =>
                  handleEnqueueTask(activeThread.id, prompt)
                }
                onRemoveQueuedTask={(taskId) =>
                  updateThreadQueuedTasks(activeThread.id, (prev) =>
                    (prev ?? []).filter((t) => t.id !== taskId)
                  )
                }
                onMoveQueuedTaskUp={(taskId) =>
                  updateThreadQueuedTasks(activeThread.id, (prev) =>
                    moveQueuedTaskUp(prev, taskId)
                  )
                }
                onClearQueuedTasks={() =>
                  updateThreadQueuedTasks(activeThread.id, () => [])
                }
                onRunQueuedTaskNow={(taskId) =>
                  scheduleDrainQueuedTask(activeThread.id, {
                    force: true,
                    taskId,
                  })
                }
                onRestoreQueuedAttachments={(restored) => {
                  const tid = activeThread.id;
                  setAttachmentsByThread((prev) => {
                    const cur = prev[tid] ?? [];
                    const seen = new Set(cur.map((a) => a.id));
                    const merged = [...cur];
                    for (const att of restored) {
                      if (!seen.has(att.id)) {
                        seen.add(att.id);
                        merged.push(att);
                      }
                    }
                    return { ...prev, [tid]: merged };
                  });
                }}
                onStop={() => handleStopThread(activeThread.id)}
                onSlashCommand={(cmd) =>
                  handleSlashCommand(activeThread.id, cmd)
                }
                onToggleSandbox={() => handleToggleSandbox(activeThread.id)}
                onSelectPermissionMode={(val) =>
                  void handleSelectPermissionMode(activeThread.id, val)
                }
                onChangeConfigOption={(cid, val) =>
                  void handleChangeConfigOption(activeThread.id, cid, val)
                }
              />
            </div>
          )}
        </>
      )}

      {/* Project, Folder Tree & Thread Picker Drawer */}
      {pickerOpen && (
        <div
          onClick={() => {
            setPickerOpen(false);
            setEditingThreadId(null);
            setConfirmDeleteThreadId(null);
          }}
          className="fixed inset-0 z-50 flex items-end bg-slate-950/75 sm:items-center sm:justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[82vh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-slate-700 bg-slate-900 sm:max-w-md sm:rounded-2xl sm:border"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
              <span className="truncate text-xs font-semibold text-slate-100">
                电脑端项目与会话（{clientStatus?.host_name}）
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {clientStatus?.connected && (
                  <button
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      setCreateProjectOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10.5px] font-medium text-sky-200"
                    title="在电脑端输出目录下新建项目"
                  >
                    <FolderPlus className="h-3 w-3" />
                    <span>新建项目</span>
                  </button>
                )}
                {activeThread && activeProject && (
                  activeStatus?.connected ? (
                    <button
                      type="button"
                      onClick={() => {
                        manuallyDisconnectedRef.current.add(activeThread.id);
                        void aiWbDisconnectThread(activeThread.id).then(() =>
                          refreshThreadStatus(activeThread)
                        );
                        onShowToast("已断开当前线程 CLI");
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-2 py-1 text-[10.5px] text-emerald-300"
                      title="断开当前线程 CLI 进程"
                    >
                      <Unplug className="h-3 w-3" />
                      <span>断开 CLI</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        manuallyDisconnectedRef.current.delete(activeThread.id);
                        void ensureConnected(activeThread, activeProject);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10.5px] text-sky-300"
                      title="连接当前线程 CLI 进程"
                    >
                      <Plug className="h-3 w-3" />
                      <span>连接 CLI</span>
                    </button>
                  )
                )}
                <button
                  type="button"
                  onClick={() => setPickerOpen(false)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain touch-pan-y p-3">
              {state.projects.length === 0 ? (
                <div className="flex flex-col items-center gap-3 py-8 text-center text-xs text-slate-500">
                  <div>电脑端 AI 工作台暂无项目，可直接新建一个项目。</div>
                  {clientStatus?.connected && (
                    <button
                      type="button"
                      onClick={() => {
                        setPickerOpen(false);
                        setCreateProjectOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                      <span>在电脑端新建项目</span>
                    </button>
                  )}
                </div>
              ) : (
                renderFolderTree(null, 0)
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create Project on Connected Desktop Host */}
      <CreateProjectModal
        open={createProjectOpen}
        initialFolderId={null}
        folders={state.folders}
        defaultOutputDir={state.prefs.defaultProjectOutputDir}
        canBrowseDirectory={false}
        hostHint={clientStatus?.host_name ?? null}
        onClose={() => setCreateProjectOpen(false)}
        onConfirm={(payload: CreateProjectConfirmPayload) => {
          const { info, outputDir, saveAsDefaultOutputDir, folderId } = payload;
          const normalized = info.path.replace(/[\\/]+$/, "") || info.path;
          const now = Date.now();
          const projectId = makeId("proj");
          const threadId = makeId("thr");
          const newProject: AiProject = {
            id: projectId,
            name: info.name || normalized.split(/[\\/]/).pop() || normalized,
            path: normalized,
            folderId,
            isGitRepo: info.is_git_repo,
            branch: info.branch,
            collapsed: false,
            addedAt: now,
          };
          const initialThread: AiThread = {
            id: threadId,
            projectId,
            title: "新对话",
            provider: stateRef.current.prefs.defaultProvider,
            sandbox: stateRef.current.prefs.defaultSandbox,
            autoApprove: stateRef.current.prefs.defaultAutoApprove,
            worktree: null,
            turns: [],
            createdAt: now,
            updatedAt: now,
          };
          setState((prev) => ({
            ...prev,
            prefs: saveAsDefaultOutputDir
              ? { ...prev.prefs, defaultProjectOutputDir: outputDir }
              : prev.prefs,
            projects: [newProject, ...prev.projects],
            threads: [initialThread, ...prev.threads],
            activeProjectId: projectId,
            activeThreadId: threadId,
          }));
          setActiveThreadId(threadId);
          void aiWbPatchState({
            upsertProject: newProject,
            upsertThread: compactThreadForPersistence(initialThread),
            activeProjectId: projectId,
            activeThreadId: threadId,
            ...(saveAsDefaultOutputDir
              ? { defaultProjectOutputDir: outputDir }
              : {}),
          }).catch(() => {});
          onShowToast(`已在电脑端新建项目：${newProject.name}`);
        }}
      />

      {/* Full Inspector Drawer (Git Diff + Revert + Worktree Merge + Activity + Project Memory) */}
      {inspectorOpen && (
        <div
          onClick={() => setInspectorOpen(false)}
          className="fixed inset-0 z-50 flex items-end bg-slate-950/75 sm:items-center sm:justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex h-[84vh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-slate-700 bg-slate-900 sm:max-w-2xl sm:rounded-2xl sm:border"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-4 py-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                <FileDiff className="h-4 w-4 text-sky-400" />
                <span>
                  工作台检查器
                  {activeProject ? ` · ${activeProject.name}` : ""}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              <WorkbenchInspector
                repoPath={activeProject?.path ?? null}
                cwd={activeCwd}
                remote={activeProject?.remote}
                worktree={activeThread?.worktree}
                memories={activeProject?.memories ?? EMPTY_MEMORIES}
                toolCalls={activeToolCalls}
                refreshNonce={diffRefreshNonce}
                onAddMemory={(content) => {
                  if (activeProject) {
                    handleAddProjectMemory(activeProject.id, content);
                  }
                }}
                onDeleteMemory={(id) => {
                  if (activeProject) {
                    handleDeleteProjectMemory(activeProject.id, id);
                  }
                }}
                onWorktreeMerged={handleWorktreeMerged}
                onSaveDiffAsNote={(title, content) => {
                  onCreateNote(title, content);
                  onShowToast("已将 Diff 保存为新笔记");
                }}
                onNotify={onShowToast}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

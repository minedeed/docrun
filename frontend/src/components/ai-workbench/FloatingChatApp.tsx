import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import {
  GripHorizontal,
  Layers,
  Loader2,
  Minus,
  PanelRight,
  PictureInPicture2,
  Pin,
  PinOff,
  X,
} from "lucide-react";
import {
  aiWbCancelThread,
  aiWbCloseFloatingWindow,
  aiWbConnectThread,
  aiWbDisconnectThread,
  aiWbDockThreadToMain,
  aiWbLoadState,
  aiWbOpenFloatingWindow,
  aiWbPatchState,
  aiWbReadContextFile,
  aiWbRespondPermission,
  aiWbSendPrompt,
  aiWbSetAutoApprove,
  aiWbSetConfigOption,
  aiWbSetMode,
  aiWbShowMainWindow,
  aiWbThreadStatus,
  emitFloatingDragState,
  onAiWorkbenchEvent,
  onAiWorkbenchStateChanged,
  onFloatingDragState,
  openDefaultVault,
  readVaultNote,
  type FloatingDragPayload,
  type WorkbenchThreadStatus,
} from "../../lib/ipc";
import {
  applyAcpEventToTurns,
  type AcpChatTurn,
  type AcpPendingPermission,
} from "../../lib/acpHelpers";
import {
  buildSessionContinuityPreamble,
  buildWorkbenchPrompt,
  createEmptyWorkbenchState,
  deriveThreadTitle,
  detachThreadFromFloatingWindow,
  getFloatingWindowThreadIds,
  mergeFloatingChatWindows,
  moveThreadBetweenFloatingWindows,
  parsePersistedWorkbenchState,
  removeThreadFromFloatingWindow,
  type AiContextAttachment,
  type AiMemoryItem,
  type AiProject,
  type AiThread,
  type AiWorkbenchPersistedState,
  type PersistedFloatingChat,
  type WorkbenchSlashCommand,
} from "../../lib/aiWorkbenchHelpers";
import { isAppTheme, isEinkEdition, syncSystemBarsWithTheme } from "../../lib/themes";
import WorkbenchChatCanvas from "./WorkbenchChatCanvas";
import WorkbenchComposer, { type VaultNoteRef } from "./WorkbenchComposer";

const DOCRUN_FLOAT_DND_PREFIX = "docrun-ai-float:";

interface FloatingDndPayload {
  sourceWinId: string;
  threadId: string;
  mode: "window" | "tab";
  title: string;
}

interface ThreadRuntimeState {
  status?: WorkbenchThreadStatus;
  connecting?: boolean;
  streaming?: boolean;
  pendingPerms: AcpPendingPermission[];
  unread?: boolean;
  errorMsg?: string | null;
}

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function flattenVaultNotes(
  entries: Array<{
    is_dir: boolean;
    rel_path: string;
    name: string;
    children?: Array<{
      is_dir: boolean;
      rel_path: string;
      name: string;
      children?: unknown[];
    }>;
  }>
): VaultNoteRef[] {
  const out: VaultNoteRef[] = [];
  const walk = (nodes: typeof entries) => {
    for (const node of nodes) {
      if (node.is_dir && Array.isArray(node.children)) {
        walk(node.children as typeof entries);
      } else if (!node.is_dir && /\.(md|markdown)$/i.test(node.rel_path)) {
        out.push({
          relPath: node.rel_path,
          title: node.name.replace(/\.(md|markdown)$/i, ""),
        });
      }
    }
  };
  walk(entries);
  return out;
}

export default function FloatingChatApp({ windowId }: { windowId: string }) {
  const [state, setState] = useState<AiWorkbenchPersistedState>(
    createEmptyWorkbenchState
  );
  const [hydrated, setHydrated] = useState(false);
  const [vaultNotes, setVaultNotes] = useState<VaultNoteRef[]>([]);
  const [runtimeMap, setRuntimeMap] = useState<
    Record<string, ThreadRuntimeState>
  >({});
  const [attachmentsByThread, setAttachmentsByThread] = useState<
    Record<string, AiContextAttachment[]>
  >({});
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [windowMaximized, setWindowMaximized] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [mergeMenuOpen, setMergeMenuOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const hydratedRef = useRef(false);
  const activeDragRef = useRef<FloatingDragPayload | null>(null);
  const activeTurnIdByThreadRef = useRef<Record<string, string | null>>({});
  const hydratedCliSessionsRef = useRef<Set<string>>(new Set());
  const dragCounterRef = useRef(0);
  const myLabel = useMemo(() => {
    try {
      return getCurrentWindow().label;
    } catch {
      return `ai-float-${windowId}`;
    }
  }, [windowId]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  // 1) Sync DocRun theme with main window settings
  useEffect(() => {
    const applyTheme = () => {
      try {
        const saved = localStorage.getItem("docrun_app_theme_v1");
        const theme = isAppTheme(saved)
          ? saved
          : isEinkEdition()
            ? "eink"
            : "dark";
        document.documentElement.dataset.theme = theme;
        syncSystemBarsWithTheme(theme);
      } catch {
        // ignore
      }
    };
    applyTheme();
    const onStorage = () => applyTheme();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // 2) Load workbench state & subscribe to cross-window state changes
  const reloadStateFromDisk = useCallback(async () => {
    try {
      const raw = await aiWbLoadState();
      const parsed = parsePersistedWorkbenchState(raw);
      setState(parsed);
      const wasHydrated = hydratedRef.current;
      hydratedRef.current = true;
      setHydrated(true);

      const exists = (parsed.floatingChats ?? []).some((w) => w.id === windowId);
      if (!exists && wasHydrated) {
        // This floating window was merged into another window or closed externally
        try {
          await getCurrentWindow().destroy();
        } catch {
          // ignore
        }
      }
    } catch {
      hydratedRef.current = true;
      setHydrated(true);
    }
  }, [windowId]);

  useEffect(() => {
    void reloadStateFromDisk();
  }, [reloadStateFromDisk]);

  // Listen for cross-window drag broadcasts (makes Wayland/X11 cross-window merge 100% reliable)
  useEffect(() => {
    let unlistenDrag: (() => void) | undefined;
    let unlistenClose: (() => void) | undefined;
    void onFloatingDragState((payload) => {
      activeDragRef.current = payload.active ? payload : null;
      if (!payload.active) {
        dragCounterRef.current = 0;
        setIsDragOver(false);
      }
    }).then((fn) => {
      unlistenDrag = fn;
    });

    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        const nextFloats = (stateRef.current.floatingChats ?? []).filter(
          (w) => w.id !== windowId
        );
        await aiWbPatchState({ floatingChats: nextFloats }).catch(() => {});
        await getCurrentWindow().destroy().catch(() => {});
      })
      .then((fn) => {
        unlistenClose = fn;
      })
      .catch(() => {});

    void getCurrentWindow()
      .isMaximized()
      .then((m) => setWindowMaximized(m))
      .catch(() => {});

    let unlistenResized: (() => void) | undefined;
    void getCurrentWindow()
      .onResized(() => {
        void getCurrentWindow()
          .isMaximized()
          .then((m) => setWindowMaximized(m))
          .catch(() => {});
      })
      .then((fn) => {
        unlistenResized = fn;
      })
      .catch(() => {});

    return () => {
      unlistenDrag?.();
      unlistenClose?.();
      unlistenResized?.();
    };
  }, [windowId]);

  // Load vault notes lazily for @笔记 references inside floating window
  useEffect(() => {
    let cancelled = false;
    void openDefaultVault()
      .then((v) => {
        if (!cancelled && v?.entries) {
          setVaultNotes(flattenVaultNotes(v.entries as never));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onAiWorkbenchStateChanged(({ sourceLabel }) => {
      if (sourceLabel === myLabel) return;
      void reloadStateFromDisk();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [myLabel, reloadStateFromDisk]);

  const floatingChats = state.floatingChats ?? [];
  const myWin = useMemo<PersistedFloatingChat | null>(
    () => floatingChats.find((w) => w.id === windowId) ?? null,
    [floatingChats, windowId]
  );
  const tabs = useMemo(
    () => (myWin ? getFloatingWindowThreadIds(myWin) : []),
    [myWin]
  );
  const activeThreadId = myWin?.threadId ?? tabs[0] ?? null;
  const activeThread = useMemo<AiThread | null>(
    () => state.threads.find((t) => t.id === activeThreadId) ?? null,
    [state.threads, activeThreadId]
  );
  const activeProject = useMemo<AiProject | null>(
    () =>
      activeThread
        ? state.projects.find((p) => p.id === activeThread.projectId) ?? null
        : null,
    [state.projects, activeThread]
  );
  const otherWindows = useMemo(
    () => floatingChats.filter((w) => w.id !== windowId),
    [floatingChats, windowId]
  );

  // Keep native window title synced
  useEffect(() => {
    if (!activeThread) return;
    const label =
      tabs.length > 1
        ? `${activeThread.title} (${tabs.length} 会话) - DocRun`
        : `${activeThread.title} - DocRun`;
    document.title = label;
    void getCurrentWindow().setTitle(label).catch(() => {});
  }, [activeThread?.title, tabs.length]);

  // Query live CLI status for all tabs inside this floating window
  useEffect(() => {
    for (const tid of tabs) {
      const th = state.threads.find((t) => t.id === tid);
      if (!th) continue;
      void aiWbThreadStatus(tid, th.provider)
        .then((st) => {
          setRuntimeMap((prev) => ({
            ...prev,
            [tid]: {
              ...(prev[tid] ?? { pendingPerms: [] }),
              status: st,
            },
          }));
        })
        .catch(() => {});
    }
  }, [tabs.join(",")]);

  // Subscribe to global streaming ACP events for tabs owned by this floating window
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onAiWorkbenchEvent(({ thread_id: tid, event: ev }) => {
      const currentWin = (stateRef.current.floatingChats ?? []).find(
        (w) => w.id === windowId
      );
      if (!currentWin || !getFloatingWindowThreadIds(currentWin).includes(tid)) {
        return;
      }

      if (
        ev.kind === "message_chunk" ||
        ev.kind === "thought_chunk" ||
        ev.kind === "tool_call"
      ) {
        const targetTurnId = activeTurnIdByThreadRef.current[tid] ?? null;
        if (targetTurnId) {
          setState((prev) => ({
            ...prev,
            threads: prev.threads.map((t) =>
              t.id === tid
                ? {
                    ...t,
                    turns: applyAcpEventToTurns(t.turns, targetTurnId, ev),
                    updatedAt: Date.now(),
                  }
                : t
            ),
          }));
        }
        if (currentWin.threadId !== tid) {
          setRuntimeMap((prev) => ({
            ...prev,
            [tid]: { ...(prev[tid] ?? { pendingPerms: [] }), unread: true },
          }));
        }
      } else if (ev.kind === "permission_request") {
        setRuntimeMap((prev) => {
          const cur = prev[tid] ?? { pendingPerms: [] };
          if (cur.pendingPerms.some((p) => p.requestId === ev.request_id)) {
            return prev;
          }
          return {
            ...prev,
            [tid]: {
              ...cur,
              pendingPerms: [
                ...cur.pendingPerms,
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
            },
          };
        });
      } else if (ev.kind === "usage_update") {
        setState((prev) => ({
          ...prev,
          threads: prev.threads.map((t) =>
            t.id === tid ? { ...t, usage: ev.usage } : t
          ),
        }));
      } else if (ev.kind === "config_options_updated") {
        setRuntimeMap((prev) => {
          const cur = prev[tid] ?? { pendingPerms: [] };
          if (!cur.status) return prev;
          return {
            ...prev,
            [tid]: {
              ...cur,
              status: { ...cur.status, config_options: ev.config_options },
            },
          };
        });
      } else if (ev.kind === "mode_updated") {
        setRuntimeMap((prev) => {
          const cur = prev[tid] ?? { pendingPerms: [] };
          if (!cur.status) return prev;
          return {
            ...prev,
            [tid]: {
              ...cur,
              status: { ...cur.status, current_mode_id: ev.mode_id },
            },
          };
        });
      } else if (ev.kind === "session_info_updated") {
        if (ev.title.trim()) {
          setState((prev) => ({
            ...prev,
            threads: prev.threads.map((t) =>
              t.id === tid && !t.titleCustomized
                ? { ...t, title: ev.title.trim() }
                : t
            ),
          }));
        }
      } else if (ev.kind === "status_changed") {
        if (!ev.connected) {
          hydratedCliSessionsRef.current.delete(tid);
        }
        setRuntimeMap((prev) => {
          const cur = prev[tid] ?? { pendingPerms: [] };
          const nextStatus = cur.status
            ? { ...cur.status, connected: ev.connected }
            : cur.status;
          return {
            ...prev,
            [tid]: {
              ...cur,
              status: nextStatus,
              streaming: ev.connected ? cur.streaming : false,
              pendingPerms: ev.connected ? cur.pendingPerms : [],
              errorMsg: !ev.connected && ev.reason ? ev.reason : cur.errorMsg,
            },
          };
        });
      } else if (ev.kind === "error") {
        setRuntimeMap((prev) => ({
          ...prev,
          [tid]: {
            ...(prev[tid] ?? { pendingPerms: [] }),
            errorMsg: ev.message,
            streaming: false,
            connecting: false,
          },
        }));
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => unlisten?.();
  }, [windowId]);

  // Persist floatingChats atomically via Rust mutex-guarded patch
  const persistFloatingChats = useCallback(
    async (nextFloats: PersistedFloatingChat[]) => {
      setState((prev) => ({ ...prev, floatingChats: nextFloats }));
      await aiWbPatchState({ floatingChats: nextFloats }).catch(() => {});
    },
    []
  );

  // Merge another floating window (or a single tab from it) into THIS window
  const handleMergeFromPayload = useCallback(
    async (payload: FloatingDndPayload) => {
      if (payload.sourceWinId === windowId) return;
      const raw = await aiWbLoadState().catch(() => null);
      const latest = parsePersistedWorkbenchState(raw);
      const latestFloats = latest.floatingChats ?? [];
      const maxZ = latestFloats.reduce((m, w) => Math.max(m, w.zIndex), 80);

      let nextFloats: PersistedFloatingChat[];
      let closeSource = false;

      if (payload.mode === "tab") {
        nextFloats = moveThreadBetweenFloatingWindows(
          latestFloats,
          payload.sourceWinId,
          payload.threadId,
          windowId,
          maxZ + 1
        );
        closeSource = !nextFloats.some((w) => w.id === payload.sourceWinId);
      } else {
        nextFloats = mergeFloatingChatWindows(
          latestFloats,
          payload.sourceWinId,
          windowId,
          maxZ + 1
        );
        closeSource = true;
      }

      setState({ ...latest, floatingChats: nextFloats });
      await aiWbPatchState({ floatingChats: nextFloats }).catch(() => {});

      if (closeSource) {
        await aiWbCloseFloatingWindow(payload.sourceWinId).catch(() => {});
      }

      // Widen this native window cleanly when transitioning into classic QQ left-bar multi-tab mode
      if (window.innerWidth < 660) {
        try {
          await getCurrentWindow().setSize(
            new LogicalSize(Math.max(680, window.innerWidth), Math.max(540, window.innerHeight))
          );
        } catch {
          // ignore
        }
      }
      showToast("已合并为经典 QQ 左侧多标签会话");
    },
    [windowId, showToast]
  );

  // Tear a single tab out into a brand new independent native OS floating window
  const handleDetachTab = useCallback(
    async (tid: string) => {
      const raw = await aiWbLoadState().catch(() => null);
      const latest = parsePersistedWorkbenchState(raw);
      const latestFloats = latest.floatingChats ?? [];
      const maxZ = latestFloats.reduce((m, w) => Math.max(m, w.zIndex), 80);
      const newWinId = makeId("flt");
      const nextFloats = detachThreadFromFloatingWindow(
        latestFloats,
        windowId,
        tid,
        newWinId,
        { x: 240, y: 120 },
        maxZ + 1
      );
      if (nextFloats === latestFloats) return;

      setState({ ...latest, floatingChats: nextFloats });
      await aiWbPatchState({ floatingChats: nextFloats }).catch(() => {});

      const th = latest.threads.find((t) => t.id === tid);
      await aiWbOpenFloatingWindow({
        winId: newWinId,
        title: th?.title ?? "悬浮对话",
        width: 540,
        height: 580,
        alwaysOnTop: false,
      }).catch(() => {});
      showToast("已拆分为独立悬浮窗口");
    },
    [windowId, showToast]
  );

  // Close just one tab inside this floating window (or whole window if last tab)
  const handleCloseTab = useCallback(
    async (tid: string) => {
      const nextFloats = removeThreadFromFloatingWindow(
        stateRef.current.floatingChats ?? [],
        windowId,
        tid
      );
      await persistFloatingChats(nextFloats);
      if (!nextFloats.some((w) => w.id === windowId)) {
        await getCurrentWindow().destroy().catch(() => {});
      }
    },
    [windowId, persistFloatingChats]
  );

  // Dock active tab back into main window
  const handleDockActiveBack = useCallback(async () => {
    if (!activeThreadId) return;
    const nextFloats = removeThreadFromFloatingWindow(
      stateRef.current.floatingChats ?? [],
      windowId,
      activeThreadId
    );
    await persistFloatingChats(nextFloats);
    await aiWbDockThreadToMain(activeThreadId, windowId).catch(() => {});
    if (!nextFloats.some((w) => w.id === windowId)) {
      await getCurrentWindow().destroy().catch(() => {});
    }
  }, [activeThreadId, windowId, persistFloatingChats]);

  // Close entire floating window
  const handleCloseWindow = useCallback(async () => {
    const nextFloats = (stateRef.current.floatingChats ?? []).filter(
      (w) => w.id !== windowId
    );
    await persistFloatingChats(nextFloats);
    await getCurrentWindow().destroy().catch(() => {});
  }, [windowId, persistFloatingChats]);

  // Switch active tab inside this QQ multi-tab floating window
  const handleSelectTab = useCallback(
    (tid: string) => {
      const nextFloats = (stateRef.current.floatingChats ?? []).map((w) =>
        w.id === windowId ? { ...w, threadId: tid } : w
      );
      setRuntimeMap((prev) => {
        const cur = prev[tid];
        if (!cur?.unread) return prev;
        return { ...prev, [tid]: { ...cur, unread: false } };
      });
      void persistFloatingChats(nextFloats);
    },
    [windowId, persistFloatingChats]
  );

  // CLI actions for active thread inside this floating window
  const ensureThreadConnected = useCallback(
    async (
      thread: AiThread,
      project: AiProject
    ): Promise<WorkbenchThreadStatus | null> => {
      const existing = runtimeMap[thread.id]?.status;
      if (existing?.connected) return existing;

      const cwd = thread.worktree?.path ?? project.path;
      setRuntimeMap((prev) => ({
        ...prev,
        [thread.id]: {
          ...(prev[thread.id] ?? { pendingPerms: [] }),
          connecting: true,
          errorMsg: null,
        },
      }));
      try {
        const st = await aiWbConnectThread({
          threadId: thread.id,
          provider: thread.provider,
          cwd,
          customBinary: stateRef.current.prefs.customAcpBinary,
          sandbox: thread.sandbox,
          autoApprove:
            thread.autoApprove ?? stateRef.current.prefs.defaultAutoApprove,
        });
        setRuntimeMap((prev) => ({
          ...prev,
          [thread.id]: {
            ...(prev[thread.id] ?? { pendingPerms: [] }),
            status: st,
            connecting: false,
            errorMsg: null,
          },
        }));
        return st;
      } catch (err) {
        setRuntimeMap((prev) => ({
          ...prev,
          [thread.id]: {
            ...(prev[thread.id] ?? { pendingPerms: [] }),
            connecting: false,
            errorMsg: String(err),
          },
        }));
        return null;
      }
    },
    [runtimeMap]
  );

  const handleSendPrompt = useCallback(
    async (rawPrompt: string) => {
      if (!activeThread || !activeProject) return;
      const trimmed = rawPrompt.trim();
      if (!trimmed) return;

      const threadId = activeThread.id;
      const cwd = activeThread.worktree?.path ?? activeProject.path;
      const hadExistingTurns = activeThread.turns.length > 0;
      const st = await ensureThreadConnected(activeThread, activeProject);
      if (!st?.connected) return;

      const currentAtts = attachmentsByThread[threadId] ?? [];
      const hydratedAtts: AiContextAttachment[] = [];
      for (const att of currentAtts) {
        if (att.content) {
          hydratedAtts.push(att);
        } else if (att.kind === "vault_note") {
          try {
            const content = await readVaultNote(att.relPath);
            hydratedAtts.push({ ...att, content });
          } catch {
            hydratedAtts.push(att);
          }
        } else if (att.kind === "file") {
          try {
            const content = await aiWbReadContextFile(cwd, att.relPath);
            hydratedAtts.push({ ...att, content });
          } catch {
            hydratedAtts.push(att);
          }
        }
      }

      let sessionPreamble = "";
      if (!hydratedCliSessionsRef.current.has(threadId)) {
        sessionPreamble = buildSessionContinuityPreamble(
          activeProject.memories ?? [],
          hadExistingTurns ? activeThread.turns : []
        );
        hydratedCliSessionsRef.current.add(threadId);
      }

      const assembledPrompt = buildWorkbenchPrompt(
        trimmed,
        hydratedAtts,
        sessionPreamble
      );

      const userTurn: AcpChatTurn = {
        id: makeId("u"),
        role: "user",
        content: trimmed,
        noteAttached:
          hydratedAtts.length > 0
            ? hydratedAtts.map((a) => a.label).join(" · ")
            : null,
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

      const nextTitle =
        !activeThread.titleCustomized && activeThread.turns.length === 0
          ? deriveThreadTitle(trimmed)
          : activeThread.title;

      const updatedBeforeSend: AiThread = {
        ...activeThread,
        title: nextTitle,
        turns: [...activeThread.turns, userTurn, assistantTurn],
        updatedAt: Date.now(),
      };

      setState((prev) => ({
        ...prev,
        threads: prev.threads.map((t) =>
          t.id === threadId ? updatedBeforeSend : t
        ),
      }));
      void aiWbPatchState({ upsertThread: updatedBeforeSend }).catch(() => {});

      setAttachmentsByThread((prev) => ({ ...prev, [threadId]: [] }));
      setRuntimeMap((prev) => ({
        ...prev,
        [threadId]: {
          ...(prev[threadId] ?? { pendingPerms: [] }),
          streaming: true,
          errorMsg: null,
        },
      }));

      try {
        await aiWbSendPrompt(threadId, assembledPrompt);
        const latestThread = stateRef.current.threads.find(
          (t) => t.id === threadId
        );
        if (latestThread) {
          void aiWbPatchState({
            upsertThread: { ...latestThread, updatedAt: Date.now() },
          }).catch(() => {});
        }
      } catch (err) {
        const latestThread = stateRef.current.threads.find(
          (t) => t.id === threadId
        );
        if (latestThread) {
          void aiWbPatchState({
            upsertThread: { ...latestThread, updatedAt: Date.now() },
          }).catch(() => {});
        }
        setRuntimeMap((prev) => ({
          ...prev,
          [threadId]: {
            ...(prev[threadId] ?? { pendingPerms: [] }),
            errorMsg: String(err),
          },
        }));
      } finally {
        activeTurnIdByThreadRef.current[threadId] = null;
        setRuntimeMap((prev) => ({
          ...prev,
          [threadId]: {
            ...(prev[threadId] ?? { pendingPerms: [] }),
            streaming: false,
          },
        }));
      }
    },
    [activeThread, activeProject, ensureThreadConnected, attachmentsByThread]
  );

  const handleToggleAutoApprove = useCallback(
    async (forceValue?: boolean) => {
      if (!activeThread) return;
      const tid = activeThread.id;
      const nextVal =
        typeof forceValue === "boolean"
          ? forceValue
          : !(activeThread.autoApprove ?? stateRef.current.prefs.defaultAutoApprove);
      const updatedThread: AiThread = { ...activeThread, autoApprove: nextVal };
      setState((prev) => ({
        ...prev,
        threads: prev.threads.map((t) => (t.id === tid ? updatedThread : t)),
      }));
      void aiWbPatchState({ upsertThread: updatedThread }).catch(() => {});
      try {
        const disconnected = await aiWbSetAutoApprove(tid, nextVal);
        setRuntimeMap((prev) => {
          const cur = prev[tid];
          if (!cur?.status) return prev;
          return {
            ...prev,
            [tid]: {
              ...cur,
              pendingPerms: nextVal ? [] : cur.pendingPerms,
              status: {
                ...cur.status,
                auto_approve: nextVal,
                connected: disconnected ? false : cur.status.connected,
              },
            },
          };
        });
        showToast(nextVal ? "已切换为全自动审批" : "已切换为需审批模式");
      } catch (err) {
        showToast(`切换审批模式失败: ${String(err)}`);
      }
    },
    [activeThread, showToast]
  );

  const handleSaveMemory = useCallback(
    (content: string) => {
      if (!activeProject) return;
      const trimmed = content.trim();
      if (!trimmed) return;
      const item: AiMemoryItem = {
        id: makeId("mem"),
        content: trimmed,
        createdAt: Date.now(),
      };
      const nextMems = [item, ...(activeProject.memories ?? [])];
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === activeProject.id ? { ...p, memories: nextMems } : p
        ),
      }));
      void aiWbPatchState({
        projectIdForMemories: activeProject.id,
        memories: nextMems,
      }).catch(() => {});
      showToast("已保存到项目持久记忆");
    },
    [activeProject, showToast]
  );

  const handleSlashCommand = useCallback(
    (cmd: WorkbenchSlashCommand) => {
      if (!activeThread) return;
      if (cmd.action === "prompt" && cmd.promptTemplate) {
        void handleSendPrompt(cmd.promptTemplate);
      } else if (cmd.action === "mode_plan") {
        void aiWbSetMode(activeThread.id, "plan").catch(() => {});
      } else if (cmd.action === "clear_view") {
        const cleared = { ...activeThread, turns: [] };
        setState((prev) => ({
          ...prev,
          threads: prev.threads.map((t) =>
            t.id === activeThread.id ? cleared : t
          ),
        }));
        void aiWbPatchState({ upsertThread: cleared }).catch(() => {});
      }
    },
    [activeThread, handleSendPrompt]
  );

  // Cross-window HTML5 drag-and-drop handlers on root container
  const isIncomingExternalFloatDrag = (e: React.DragEvent): boolean => {
    if (
      activeDragRef.current?.active &&
      activeDragRef.current.sourceWinId &&
      activeDragRef.current.sourceWinId !== windowId
    ) {
      return true;
    }
    return (
      e.dataTransfer.types.includes("application/x-docrun-ai-float") ||
      e.dataTransfer.types.includes("text/plain")
    );
  };
  const onRootDragEnter = (e: React.DragEvent) => {
    if (!isIncomingExternalFloatDrag(e)) return;
    if (
      activeDragRef.current?.active &&
      activeDragRef.current.sourceWinId === windowId
    ) {
      return;
    }
    e.preventDefault();
    dragCounterRef.current += 1;
    setIsDragOver(true);
  };
  const onRootDragOver = (e: React.DragEvent) => {
    if (!isIncomingExternalFloatDrag(e)) return;
    if (
      activeDragRef.current?.active &&
      activeDragRef.current.sourceWinId === windowId
    ) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!isDragOver) setIsDragOver(true);
  };
  const onRootDragLeave = () => {
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDragOver(false);
    }
  };
  const onRootDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDragOver(false);

    let payload: FloatingDndPayload | null = null;
    const rawCustom = e.dataTransfer.getData("application/x-docrun-ai-float");
    const rawText = e.dataTransfer.getData("text/plain");
    if (rawCustom) {
      try {
        payload = JSON.parse(rawCustom) as FloatingDndPayload;
      } catch {
        payload = null;
      }
    } else if (rawText && rawText.startsWith(DOCRUN_FLOAT_DND_PREFIX)) {
      try {
        payload = JSON.parse(
          rawText.slice(DOCRUN_FLOAT_DND_PREFIX.length)
        ) as FloatingDndPayload;
      } catch {
        payload = null;
      }
    } else if (
      activeDragRef.current?.active &&
      activeDragRef.current.sourceWinId &&
      activeDragRef.current.threadId
    ) {
      payload = {
        sourceWinId: activeDragRef.current.sourceWinId,
        threadId: activeDragRef.current.threadId,
        mode: activeDragRef.current.mode ?? "window",
        title: activeDragRef.current.title ?? "悬浮对话",
      };
    }

    if (payload?.sourceWinId && payload?.threadId && payload.sourceWinId !== windowId) {
      void emitFloatingDragState({ active: false });
      void handleMergeFromPayload(payload);
    }
  };

  const rt = activeThread ? runtimeMap[activeThread.id] ?? { pendingPerms: [] } : { pendingPerms: [] };
  const cwd = activeThread?.worktree?.path ?? activeProject?.path ?? null;
  const isMerged = tabs.length > 1;

  if (!hydrated) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-950 text-xs text-slate-400">
        正在载入悬浮会话…
      </div>
    );
  }

  return (
    <div
      onDragEnter={onRootDragEnter}
      onDragOver={onRootDragOver}
      onDragLeave={onRootDragLeave}
      onDrop={onRootDrop}
      className={`relative flex h-screen w-screen flex-col overflow-hidden border bg-slate-950 text-slate-100 ${
        windowMaximized ? "rounded-none" : "rounded-2xl shadow-2xl"
      } ${
        isDragOver
          ? "border-sky-400 ring-2 ring-inset ring-sky-400/70"
          : "border-slate-700/90"
      }`}
    >
      {/* Native Frameless Titlebar */}
      <header className="flex h-10 shrink-0 select-none items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-900/95 px-2.5">
        {/* Left: Draggable Merge / Dock-Back Pill (exact spot from user's screenshot!) */}
        <div
          draggable={Boolean(activeThread)}
          onDragStart={(e) => {
            if (!activeThread) return;
            const payload: FloatingDndPayload = {
              sourceWinId: windowId,
              threadId: activeThread.id,
              mode: "window",
              title: activeThread.title,
            };
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData(
              "application/x-docrun-ai-float",
              JSON.stringify(payload)
            );
            e.dataTransfer.setData(
              "text/plain",
              DOCRUN_FLOAT_DND_PREFIX + JSON.stringify(payload)
            );
            void emitFloatingDragState({ active: true, ...payload });
          }}
          onDragEnd={() => {
            void emitFloatingDragState({ active: false });
          }}
          onMouseDown={(e) => e.stopPropagation()}
          className="flex max-w-[60%] shrink-0 cursor-grab items-center gap-1.5 rounded-lg border border-transparent px-1.5 py-1 transition hover:border-sky-500/40 hover:bg-slate-800/70 active:cursor-grabbing"
          title="拖到另一个悬浮窗可合并为多标签，拖回 DocRun 主窗口可直接停靠回去"
        >
          <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          {rt.streaming ? (
            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
          ) : (
            <span className="h-2 w-2 shrink-0 rounded-full bg-sky-400" />
          )}
          <span className="truncate text-xs font-semibold text-slate-100">
            {activeThread?.title ?? "悬浮对话"}
          </span>
          {activeProject && (
            <span className="hidden shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400 sm:inline">
              {activeProject.name}
            </span>
          )}
        </div>

        {/* Middle: Native OS Window Drag Region */}
        <div
          onMouseDown={() => void getCurrentWindow().startDragging()}
          onDoubleClick={() => void getCurrentWindow().toggleMaximize()}
          className="flex h-full min-w-[24px] flex-1 cursor-move items-center justify-end pr-1"
          title="按住空白标题栏拖动独立窗口位置（双击最大化/还原）"
        >
          {isMerged && (
            <span className="rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-sky-500/30">
              {tabs.length} 会话
            </span>
          )}
        </div>

        {/* Right Controls */}
        <div className="relative flex shrink-0 items-center gap-0.5">
          {otherWindows.length > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setMergeMenuOpen((v) => !v)}
                className="rounded p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300"
                title="合并其他悬浮窗到此窗口（经典 QQ 多标签）"
              >
                <Layers className="h-3.5 w-3.5" />
              </button>
              {mergeMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setMergeMenuOpen(false)}
                  />
                  <div className="docrun-popover absolute right-0 top-full z-50 mt-1 w-56 rounded-xl border border-slate-700 bg-slate-900 p-1 shadow-2xl">
                    <div className="px-2 py-1 text-[10px] font-medium text-slate-400">
                      将其他悬浮窗合并到此处
                    </div>
                    {otherWindows.map((ow) => {
                      const oThread = state.threads.find(
                        (t) => t.id === ow.threadId
                      );
                      const oTabs = getFloatingWindowThreadIds(ow);
                      return (
                        <button
                          key={ow.id}
                          type="button"
                          onClick={() => {
                            setMergeMenuOpen(false);
                            void handleMergeFromPayload({
                              sourceWinId: ow.id,
                              threadId: ow.threadId,
                              mode: "window",
                              title: oThread?.title ?? "悬浮对话",
                            });
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-slate-800"
                        >
                          <span className="truncate">
                            {oThread?.title ?? "未命名会话"}
                          </span>
                          {oTabs.length > 1 && (
                            <span className="shrink-0 text-[10px] text-slate-400">
                              {oTabs.length} 个
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              const next = !alwaysOnTop;
              setAlwaysOnTop(next);
              void getCurrentWindow().setAlwaysOnTop(next).catch(() => {});
            }}
            className={`rounded p-1.5 transition ${
              alwaysOnTop
                ? "bg-sky-500/20 text-sky-300"
                : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            }`}
            title={alwaysOnTop ? "取消窗口置顶" : "窗口置顶（始终浮在最前）"}
          >
            {alwaysOnTop ? (
              <PinOff className="h-3.5 w-3.5" />
            ) : (
              <Pin className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleDockActiveBack()}
            className="rounded p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300"
            title={isMerged ? "将当前会话停靠回主窗口" : "停靠回主窗口"}
          >
            <PanelRight className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void getCurrentWindow().minimize()}
            className="rounded p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            title="最小化"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void handleCloseWindow()}
            className="rounded p-1.5 text-slate-400 transition hover:bg-rose-500/20 hover:text-rose-300"
            title="关闭此悬浮窗"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Body: Optional Classic QQ Left Vertical Session Bar + Active Chat */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {isMerged && (
          <aside className="flex w-[156px] shrink-0 select-none flex-col border-r border-slate-800/90 bg-slate-900/75">
            <div
              className="flex items-center justify-between border-b border-slate-800/80 px-2.5 py-1.5 text-[10px] font-medium text-slate-400"
              title="按住任意会话拖到窗口外可拆分为独立悬浮窗，拖到另一悬浮窗可移入"
            >
              <span>会话列表</span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-400">
                {tabs.length}
              </span>
            </div>
            <div className="flex-1 overflow-y-auto py-1">
              {tabs.map((tid) => {
                const tabThread = state.threads.find((t) => t.id === tid);
                const tabProj = tabThread
                  ? state.projects.find((p) => p.id === tabThread.projectId)
                  : null;
                const tabRt = runtimeMap[tid];
                const isActiveTab = tid === activeThreadId;
                const tabTitle = tabThread?.title ?? "未命名会话";
                const avatarChar = (
                  tabProj?.name?.[0] ??
                  tabTitle[0] ??
                  "C"
                ).toUpperCase();

                return (
                  <div
                    key={tid}
                    draggable
                    onDragStart={(e) => {
                      const payload: FloatingDndPayload = {
                        sourceWinId: windowId,
                        threadId: tid,
                        mode: "tab",
                        title: tabTitle,
                      };
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData(
                        "application/x-docrun-ai-float",
                        JSON.stringify(payload)
                      );
                      e.dataTransfer.setData(
                        "text/plain",
                        DOCRUN_FLOAT_DND_PREFIX + JSON.stringify(payload)
                      );
                      void emitFloatingDragState({ active: true, ...payload });
                    }}
                    onDragEnd={(e) => {
                      void emitFloatingDragState({ active: false });
                      const droppedOutside =
                        e.dataTransfer.dropEffect === "none" &&
                        (e.clientX < -8 ||
                          e.clientY < -8 ||
                          e.clientX > window.innerWidth + 8 ||
                          e.clientY > window.innerHeight + 8);
                      if (droppedOutside) {
                        void handleDetachTab(tid);
                      }
                    }}
                    onClick={() => handleSelectTab(tid)}
                    className={`group relative flex cursor-pointer items-center gap-2 border-l-2 px-2 py-2 transition ${
                      isActiveTab
                        ? "border-sky-400 bg-sky-500/12 text-slate-100"
                        : "border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                    }`}
                    title={`${tabTitle}${tabProj ? ` (${tabProj.name})` : ""}\n点击切换，拖到窗口外可拆回独立悬浮窗`}
                  >
                    <div className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-[11px] font-semibold text-sky-300 ring-1 ring-slate-700/80">
                      {tabRt?.streaming ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                      ) : (
                        avatarChar
                      )}
                      {Boolean(tabRt?.pendingPerms?.length) ? (
                        <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-slate-900" />
                      ) : tabRt?.unread && !isActiveTab ? (
                        <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-sky-400 ring-2 ring-slate-900" />
                      ) : null}
                    </div>

                    <div className="min-w-0 flex-1 pr-4">
                      <div className="truncate text-xs font-medium leading-tight">
                        {tabTitle}
                      </div>
                      {tabProj && (
                        <div className="mt-0.5 truncate text-[10px] text-slate-500">
                          {tabProj.name}
                        </div>
                      )}
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="absolute right-1 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded bg-slate-900/95 p-0.5 shadow group-hover:flex"
                    >
                      <button
                        type="button"
                        onClick={() => void handleDetachTab(tid)}
                        className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300"
                        title="拆分为独立悬浮窗"
                      >
                        <PictureInPicture2 className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCloseTab(tid)}
                        className="rounded p-0.5 text-slate-400 transition hover:bg-rose-500/20 hover:text-rose-300"
                        title="关闭此会话标签"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>
        )}

        {/* Active Chat Surface */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-slate-950/90">
          {activeThread && activeProject ? (
            <>
              <WorkbenchChatCanvas
                project={activeProject}
                thread={activeThread}
                status={rt.status ?? null}
                connecting={Boolean(rt.connecting)}
                streaming={Boolean(rt.streaming)}
                pendingPerms={rt.pendingPerms}
                errorMsg={rt.errorMsg ?? null}
                showInspector={false}
                onConnect={() => void ensureThreadConnected(activeThread, activeProject)}
                onDisconnect={() => {
                  hydratedCliSessionsRef.current.delete(activeThread.id);
                  void aiWbDisconnectThread(activeThread.id);
                }}
                onQuickPrompt={(p) => void handleSendPrompt(p)}
                onRespondPermission={(reqId, optId) => {
                  setRuntimeMap((prev) => ({
                    ...prev,
                    [activeThread.id]: {
                      ...(prev[activeThread.id] ?? { pendingPerms: [] }),
                      pendingPerms: (
                        prev[activeThread.id]?.pendingPerms ?? []
                      ).filter((x) => x.requestId !== reqId),
                    },
                  }));
                  void aiWbRespondPermission(activeThread.id, reqId, optId);
                }}
                onEnableAutoApproveNow={() => void handleToggleAutoApprove(true)}
                onInsertToNote={() => void aiWbShowMainWindow(false)}
                onCreateNote={() => void aiWbShowMainWindow(false)}
                onSaveMemory={handleSaveMemory}
                onAddProject={() => void aiWbShowMainWindow(true)}
              />

              <WorkbenchComposer
                cwd={cwd}
                status={rt.status ?? null}
                usage={activeThread.usage ?? null}
                streaming={Boolean(rt.streaming)}
                connecting={Boolean(rt.connecting)}
                sandbox={activeThread.sandbox}
                autoApprove={
                  activeThread.autoApprove ?? state.prefs.defaultAutoApprove
                }
                vaultNotes={vaultNotes}
                attachments={attachmentsByThread[activeThread.id] ?? []}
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
                onSend={(p) => void handleSendPrompt(p)}
                onStop={() => void aiWbCancelThread(activeThread.id)}
                onSlashCommand={handleSlashCommand}
                onToggleSandbox={() => {
                  const nextSandbox = !activeThread.sandbox;
                  const updated = { ...activeThread, sandbox: nextSandbox };
                  setState((prev) => ({
                    ...prev,
                    threads: prev.threads.map((t) =>
                      t.id === activeThread.id ? updated : t
                    ),
                  }));
                  void aiWbPatchState({ upsertThread: updated }).catch(() => {});
                  showToast(
                    nextSandbox
                      ? "已启用沙箱（重新连接后生效）"
                      : "已关闭沙箱（重新连接后生效）"
                  );
                }}
                onToggleAutoApprove={() => void handleToggleAutoApprove()}
                onChangeConfigOption={(cid, val) => {
                  void aiWbSetConfigOption(activeThread.id, cid, val)
                    .then((opts) => {
                      setRuntimeMap((prev) => {
                        const cur = prev[activeThread.id];
                        if (!cur?.status) return prev;
                        return {
                          ...prev,
                          [activeThread.id]: {
                            ...cur,
                            status: { ...cur.status, config_options: opts },
                          },
                        };
                      });
                    })
                    .catch(() => {});
                }}
                onChangeMode={(mid) => {
                  void aiWbSetMode(activeThread.id, mid).catch(() => {});
                }}
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <div className="text-xs text-slate-400">
                当前悬浮会话已关闭或不存在
              </div>
              <button
                type="button"
                onClick={() => void handleCloseWindow()}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              >
                关闭窗口
              </button>
            </div>
          )}
        </main>

        {/* Cross-Window Merge Drop Overlay */}
        {isDragOver && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-sky-500/12 backdrop-blur-[1px]">
            <div className="rounded-xl border border-sky-400/70 bg-slate-950/92 px-4 py-2 text-xs font-medium text-sky-200 shadow-xl">
              松开合并为经典 QQ 左侧多标签会话
            </div>
          </div>
        )}
      </div>

      {/* Bottom-Right Native Resize Grip for Frameless Window */}
      <div
        onMouseDown={(e) => {
          e.preventDefault();
          void getCurrentWindow().startResizeDragging("SouthEast");
        }}
        className="absolute bottom-0 right-0 z-30 h-4 w-4 cursor-nwse-resize"
        title="拖动缩放窗口大小"
      >
        <svg
          viewBox="0 0 12 12"
          className="h-3 w-3 translate-x-0.5 translate-y-0.5 text-slate-500/70"
        >
          <path
            d="M11 1L1 11M11 5L5 11M11 9L9 11"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
      </div>

      {/* Transient Toast */}
      {toast && (
        <div className="pointer-events-none fixed bottom-3 left-1/2 z-50 -translate-x-1/2 rounded-full border border-slate-700 bg-slate-900/95 px-3 py-1 text-[11px] text-slate-200 shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}

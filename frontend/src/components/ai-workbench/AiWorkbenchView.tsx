import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Columns2,
  Copy,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  PictureInPicture2,
  Rows2,
  X,
} from "lucide-react";
import ContextMenu, {
  type ContextMenuItem,
  type ContextMenuState,
} from "../ContextMenu";
import {
  aiWbCancelThread,
  aiWbCloseFloatingWindow,
  aiWbConnectThread,
  aiWbCreateWorktree,
  aiWbDisconnectThread,
  aiWbInspectWorkspace,
  aiWbListProviders,
  aiWbLoadState,
  aiWbOpenFloatingWindow,
  aiWbPatchState,
  aiWbReadContextFile,
  aiWbRemoveWorktree,
  aiWbRespondPermission,
  aiWbSaveState,
  aiWbSendPrompt,
  aiWbSetAutoApprove,
  aiWbSetConfigOption,
  aiWbSetMode,
  isAiWorkbenchDesktopSupported,
  onAiWorkbenchDockThread,
  onAiWorkbenchEvent,
  onAiWorkbenchFloatingClosed,
  onAiWorkbenchStateChanged,
  readVaultNote,
  type AgentProviderInfo,
  type AgentProviderKind,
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
  closePaneInTree,
  collectThreadToolCalls,
  createEmptyWorkbenchState,
  createForkedBranchThread,
  deleteFolderPromotingChildren,
  deriveThreadTitle,
  detachThreadFromFloatingWindow,
  findMergeTargetFloatingWindow,
  getFloatingWindowThreadIds,
  isDescendantFolder,
  listLeafPanes,
  LOCAL_STORAGE_FALLBACK_KEY,
  mergeFloatingChatWindows,
  moveThreadBetweenFloatingWindows,
  parsePersistedWorkbenchState,
  removeThreadFromFloatingWindow,
  removeThreadsFromAllFloatingWindows,
  replaceDeletedThreadInTree,
  serializeWorkbenchStateForDisk,
  setPaneThreadInTree,
  splitPaneInTree,
  updateSplitRatioInTree,
  type AiContextAttachment,
  type AiFolder,
  type AiMemoryItem,
  type AiProject,
  type AiThread,
  type AiWorkbenchPersistedState,
  type PersistedFloatingChat,
  type WorkbenchSlashCommand,
  type WorkbenchSplitDirection,
  type WorkbenchSplitNode,
} from "../../lib/aiWorkbenchHelpers";
import FloatingWorkbenchWindow, {
  type FloatingWindowRect,
} from "./FloatingWorkbenchWindow";
import WorkbenchSidebar from "./WorkbenchSidebar";
import WorkbenchChatCanvas from "./WorkbenchChatCanvas";
import WorkbenchComposer, { type VaultNoteRef } from "./WorkbenchComposer";
import WorkbenchInspector from "./WorkbenchInspector";

interface AiWorkbenchViewProps {
  visible: boolean;
  vaultNotes: VaultNoteRef[];
  activeNotePath: string | null;
  activeNoteMarkdown: string;
  onInsertToNote: (markdown: string) => void;
  onCreateNote: (title: string, content: string) => void;
  onShowToast: (msg: string) => void;
}

interface ThreadRuntimeState {
  status?: WorkbenchThreadStatus;
  connecting?: boolean;
  streaming?: boolean;
  pendingPerms: AcpPendingPermission[];
  unread?: boolean;
  errorMsg?: string | null;
}

type FloatingChatWindow = PersistedFloatingChat;

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function AiWorkbenchView({
  visible,
  vaultNotes,
  activeNotePath,
  activeNoteMarkdown,
  onInsertToNote,
  onCreateNote,
  onShowToast,
}: AiWorkbenchViewProps) {
  const desktopSupported = isAiWorkbenchDesktopSupported();
  const [hydrated, setHydrated] = useState(false);
  const [state, setState] = useState<AiWorkbenchPersistedState>(
    createEmptyWorkbenchState
  );
  const [providers, setProviders] = useState<AgentProviderInfo[]>([]);
  const [runtimeMap, setRuntimeMap] = useState<Record<string, ThreadRuntimeState>>(
    {}
  );
  const [attachmentsByThread, setAttachmentsByThread] = useState<
    Record<string, AiContextAttachment[]>
  >({});
  const [diffRefreshNonce, setDiffRefreshNonce] = useState(0);
  const [draggingDivider, setDraggingDivider] = useState<
    "sidebar" | "inspector" | null
  >(null);

  // Split Pane Tree (infinite horizontal/vertical splitting)
  const [splitRoot, setSplitRoot] = useState<WorkbenchSplitNode>({
    type: "leaf",
    id: "pane_main",
    threadId: null,
  });
  const [focusedPaneId, setFocusedPaneId] = useState<string>("pane_main");
  const [draggingSplit, setDraggingSplit] = useState<{
    splitId: string;
    direction: WorkbenchSplitDirection;
    rect: DOMRect;
  } | null>(null);
  const [paneCtxMenu, setPaneCtxMenu] = useState<ContextMenuState | null>(null);

  // QQ-Style Draggable & Resizable Floating Windows (Chat threads + Optional Floating Inspector)
  const zCounterRef = useRef<number>(60);
  const nextZ = () => {
    zCounterRef.current += 1;
    return zCounterRef.current;
  };
  const [floatingChats, setFloatingChats] = useState<FloatingChatWindow[]>([]);
  const floatingChatsRef = useRef<FloatingChatWindow[]>(floatingChats);
  floatingChatsRef.current = floatingChats;
  const [draggingWinId, setDraggingWinId] = useState<string | null>(null);
  const [mergeTargetWinId, setMergeTargetWinId] = useState<string | null>(null);
  const [draggingTab, setDraggingTab] = useState<{
    sourceWinId: string;
    threadId: string;
    title: string;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    active: boolean;
    outsideSource: boolean;
    hoverTargetWinId: string | null;
  } | null>(null);
  const [inspectorFloating, setInspectorFloating] = useState(false);
  const [inspectorFloatRect, setInspectorFloatRect] =
    useState<FloatingWindowRect>(() => ({
      x: 780,
      y: 72,
      width: 420,
      height: 580,
      zIndex: 62,
      minimized: false,
    }));

  // Track active assistant turn ID per thread for lock-free concurrent streaming
  const activeTurnIdByThreadRef = useRef<Record<string, string | null>>({});
  const hydratedCliSessionsRef = useRef<Set<string>>(new Set());
  const activeThreadIdRef = useRef<string | null>(null);
  const stateRef = useRef(state);
  const splitRootRef = useRef(splitRoot);
  splitRootRef.current = splitRoot;
  const focusedPaneIdRef = useRef(focusedPaneId);
  focusedPaneIdRef.current = focusedPaneId;
  const skipNextAutosaveRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    stateRef.current = state;
    activeThreadIdRef.current = state.activeThreadId;
  }, [state]);

  // Helper to immediately persist full workbench state before spawning a native floating window
  const flushFullStateNow = useCallback(
    async (overrides?: {
      nextState?: AiWorkbenchPersistedState;
      nextFloatingChats?: FloatingChatWindow[];
      nextSplitRoot?: WorkbenchSplitNode;
    }) => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const fullState: AiWorkbenchPersistedState = {
        ...(overrides?.nextState ?? stateRef.current),
        splitRoot: overrides?.nextSplitRoot ?? splitRootRef.current,
        focusedPaneId: focusedPaneIdRef.current,
        floatingChats: overrides?.nextFloatingChats ?? floatingChatsRef.current,
        inspectorFloating,
        inspectorFloatRect,
      };
      const payload = serializeWorkbenchStateForDisk(fullState);
      try {
        localStorage.setItem(LOCAL_STORAGE_FALLBACK_KEY, payload);
      } catch {
        // ignore
      }
      await aiWbSaveState(payload).catch(() => {});
    },
    [inspectorFloating, inspectorFloatRect]
  );

  // 1) Hydrate persisted projects & thread history from disk
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let raw: string | null = null;
      try {
        raw = await aiWbLoadState();
      } catch {
        raw = null;
      }
      if (!raw) {
        try {
          raw = localStorage.getItem(LOCAL_STORAGE_FALLBACK_KEY);
        } catch {
          raw = null;
        }
      }
      if (!cancelled) {
        const parsed = parsePersistedWorkbenchState(raw);
        setState(parsed);
        if (parsed.splitRoot) {
          setSplitRoot(parsed.splitRoot);
          setFocusedPaneId(
            parsed.focusedPaneId ?? listLeafPanes(parsed.splitRoot)[0]?.id ?? "pane_main"
          );
        } else {
          setSplitRoot({
            type: "leaf",
            id: "pane_main",
            threadId: parsed.activeThreadId,
          });
          setFocusedPaneId("pane_main");
        }
        if (parsed.floatingChats && parsed.floatingChats.length > 0) {
          const maxW = Math.max(400, window.innerWidth - 40);
          const maxH = Math.max(340, window.innerHeight - 80);
          const clampedChats = parsed.floatingChats.map((w) => ({
            ...w,
            x: Math.max(8, Math.min(Math.max(16, window.innerWidth - 180), w.x)),
            y: Math.max(48, Math.min(Math.max(56, window.innerHeight - 90), w.y)),
            width: Math.min(maxW, Math.max(360, w.width)),
            height: Math.min(maxH, Math.max(300, w.height)),
          }));
          const maxZ = clampedChats.reduce((m, w) => Math.max(m, w.zIndex), 60);
          zCounterRef.current = Math.max(zCounterRef.current, maxZ + 1);
          setFloatingChats(clampedChats);
          // Reopen persisted floating chats as independent native desktop windows
          if (desktopSupported) {
            for (const fw of clampedChats) {
              const th = parsed.threads.find((t) => t.id === fw.threadId);
              const tabs = getFloatingWindowThreadIds(fw);
              void aiWbOpenFloatingWindow({
                winId: fw.id,
                title: th?.title ?? "悬浮对话",
                width: tabs.length > 1 ? Math.max(680, fw.width) : Math.max(520, fw.width),
                height: Math.max(520, fw.height),
                alwaysOnTop: false,
              }).catch(() => {});
            }
          }
        }
        if (parsed.inspectorFloatRect) {
          const r = parsed.inspectorFloatRect;
          setInspectorFloatRect({
            ...r,
            x: Math.max(8, Math.min(Math.max(16, window.innerWidth - 180), r.x)),
            y: Math.max(48, Math.min(Math.max(56, window.innerHeight - 90), r.y)),
          });
          zCounterRef.current = Math.max(zCounterRef.current, r.zIndex + 1);
        }
        if (parsed.inspectorFloating) {
          setInspectorFloating(true);
        }
        setHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [desktopSupported]);

  // 2) Debounced atomic persistence (includes split panes & floating windows!)
  useEffect(() => {
    if (!hydrated) return;
    if (skipNextAutosaveRef.current) {
      skipNextAutosaveRef.current = false;
      return;
    }
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      const fullState: AiWorkbenchPersistedState = {
        ...state,
        splitRoot,
        focusedPaneId,
        floatingChats,
        inspectorFloating,
        inspectorFloatRect,
      };
      const payload = serializeWorkbenchStateForDisk(fullState);
      try {
        localStorage.setItem(LOCAL_STORAGE_FALLBACK_KEY, payload);
      } catch {
        // ignore quota errors
      }
      void aiWbSaveState(payload).catch(() => {});
    }, 350);
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [
    state,
    splitRoot,
    focusedPaneId,
    floatingChats,
    inspectorFloating,
    inspectorFloatRect,
    hydrated,
  ]);

  // 2b) Cross-window live sync with independent native floating desktop windows
  useEffect(() => {
    if (!desktopSupported) return;
    let unlistenState: (() => void) | undefined;
    let unlistenDock: (() => void) | undefined;
    let unlistenClosed: (() => void) | undefined;

    void onAiWorkbenchStateChanged(({ sourceLabel }) => {
      if (sourceLabel === "main") return;
      void aiWbLoadState()
        .then((raw) => {
          const parsed = parsePersistedWorkbenchState(raw);
          skipNextAutosaveRef.current = true;
          setState((prev) => ({
            ...prev,
            projects: parsed.projects,
            threads: parsed.threads,
          }));
          setFloatingChats(parsed.floatingChats ?? []);
        })
        .catch(() => {});
    }).then((fn) => {
      unlistenState = fn;
    });

    void onAiWorkbenchDockThread(({ threadId }) => {
      const leaves = listLeafPanes(splitRootRef.current);
      const emptyLeaf = leaves.find((l) => !l.threadId);
      if (emptyLeaf) {
        setSplitRoot((prev) =>
          setPaneThreadInTree(prev, emptyLeaf.id, threadId)
        );
        setFocusedPaneId(emptyLeaf.id);
      } else {
        const newPaneId = makeId("pane");
        setSplitRoot((prev) =>
          splitPaneInTree(
            prev,
            focusedPaneIdRef.current,
            "horizontal",
            makeId("split"),
            newPaneId,
            threadId
          )
        );
        setFocusedPaneId(newPaneId);
      }
      const target = stateRef.current.threads.find((t) => t.id === threadId);
      if (target) {
        setState((prev) => ({
          ...prev,
          activeProjectId: target.projectId,
          activeThreadId: target.id,
        }));
      }
    }).then((fn) => {
      unlistenDock = fn;
    });

    void onAiWorkbenchFloatingClosed(({ winId }) => {
      setFloatingChats((prev) => {
        if (!prev.some((w) => w.id === winId)) return prev;
        return prev.filter((w) => w.id !== winId);
      });
    }).then((fn) => {
      unlistenClosed = fn;
    });

    return () => {
      unlistenState?.();
      unlistenDock?.();
      unlistenClosed?.();
    };
  }, [desktopSupported]);

  // Non-desktop fallback: drag tab out of in-app merged QQ floating window
  useEffect(() => {
    if (desktopSupported || !draggingTab) return;
    const onMove = (e: MouseEvent) => {
      setDraggingTab((prev) => {
        if (!prev) return null;
        const dist = Math.hypot(e.clientX - prev.startX, e.clientY - prev.startY);
        const active = prev.active || dist > 6;
        if (!active) return { ...prev, curX: e.clientX, curY: e.clientY };
        const src = floatingChatsRef.current.find(
          (w) => w.id === prev.sourceWinId
        );
        const outsideSource = src
          ? e.clientX < src.x ||
            e.clientX > src.x + src.width ||
            e.clientY < src.y ||
            e.clientY > src.y + src.height
          : false;
        const hit = findMergeTargetFloatingWindow(
          floatingChatsRef.current,
          prev.sourceWinId,
          e.clientX,
          e.clientY
        );
        setMergeTargetWinId(hit);
        return {
          ...prev,
          curX: e.clientX,
          curY: e.clientY,
          active: true,
          outsideSource,
          hoverTargetWinId: hit,
        };
      });
    };
    const onUp = (e: MouseEvent) => {
      setDraggingTab((cur) => {
        if (!cur) return null;
        setMergeTargetWinId(null);
        if (!cur.active) {
          setFloatingChats((prev) =>
            prev.map((w) =>
              w.id === cur.sourceWinId
                ? { ...w, threadId: cur.threadId, zIndex: nextZ() }
                : w
            )
          );
          const th = stateRef.current.threads.find(
            (t) => t.id === cur.threadId
          );
          if (th) {
            setState((prev) => ({
              ...prev,
              activeProjectId: th.projectId,
              activeThreadId: th.id,
            }));
          }
          return null;
        }
        const hit = findMergeTargetFloatingWindow(
          floatingChatsRef.current,
          cur.sourceWinId,
          e.clientX,
          e.clientY
        );
        if (hit && hit !== cur.sourceWinId) {
          setFloatingChats((prev) =>
            moveThreadBetweenFloatingWindows(
              prev,
              cur.sourceWinId,
              cur.threadId,
              hit,
              nextZ()
            )
          );
        } else if (cur.outsideSource) {
          const nextX = Math.max(
            16,
            Math.min(window.innerWidth - 480, Math.round(e.clientX - 120))
          );
          const nextY = Math.max(
            56,
            Math.min(window.innerHeight - 420, Math.round(e.clientY - 24))
          );
          setFloatingChats((prev) =>
            detachThreadFromFloatingWindow(
              prev,
              cur.sourceWinId,
              cur.threadId,
              makeId("flt"),
              { x: nextX, y: nextY },
              nextZ()
            )
          );
        }
        return null;
      });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [desktopSupported, draggingTab]);

  // 3) Refresh provider discovery whenever visible or custom binary changes
  useEffect(() => {
    if (!desktopSupported || !visible) return;
    let cancelled = false;
    void aiWbListProviders(state.prefs.customAcpBinary).then((list) => {
      if (!cancelled) setProviders(list);
    });
    return () => {
      cancelled = true;
    };
  }, [desktopSupported, visible, state.prefs.customAcpBinary]);

  // 4) Subscribe to concurrent multi-thread ACP streaming events
  useEffect(() => {
    if (!desktopSupported) return;
    let unlisten: (() => void) | null = null;

    void onAiWorkbenchEvent(({ thread_id: tid, event: ev }) => {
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
        if (
          ev.kind === "tool_call" &&
          (ev.status === "completed" || ev.status === "done") &&
          (ev.tool_kind === "edit" || ev.tool_kind === "execute" || ev.diff)
        ) {
          setDiffRefreshNonce((n) => n + 1);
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
          },
        }));
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      if (unlisten) unlisten();
    };
  }, [desktopSupported]);

  // 5) Resizable outer sidebar/inspector & inner split tree dividers
  useEffect(() => {
    if (!draggingDivider && !draggingSplit) return;
    const onMove = (e: MouseEvent) => {
      if (draggingDivider === "sidebar") {
        const w = Math.max(210, Math.min(420, e.clientX));
        setState((prev) => ({
          ...prev,
          prefs: { ...prev.prefs, sidebarWidth: w },
        }));
      } else if (draggingDivider === "inspector") {
        const w = Math.max(280, Math.min(640, window.innerWidth - e.clientX));
        setState((prev) => ({
          ...prev,
          prefs: { ...prev.prefs, inspectorWidth: w },
        }));
      } else if (draggingSplit) {
        const { splitId, direction, rect } = draggingSplit;
        const ratio =
          direction === "horizontal"
            ? (e.clientX - rect.left) / Math.max(1, rect.width)
            : (e.clientY - rect.top) / Math.max(1, rect.height);
        setSplitRoot((prev) => updateSplitRatioInTree(prev, splitId, ratio));
      }
    };
    const onUp = () => {
      setDraggingDivider(null);
      setDraggingSplit(null);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [draggingDivider, draggingSplit]);

  const leafPanes = useMemo(() => listLeafPanes(splitRoot), [splitRoot]);
  const isMultiPane = leafPanes.length > 1;

  const activeProject = useMemo(
    () => state.projects.find((p) => p.id === state.activeProjectId) ?? null,
    [state.projects, state.activeProjectId]
  );

  const activeThread = useMemo(
    () => state.threads.find((t) => t.id === state.activeThreadId) ?? null,
    [state.threads, state.activeThreadId]
  );

  const effectiveCwd = activeThread?.worktree?.path ?? activeProject?.path ?? null;

  const activeToolCalls = useMemo(
    () => collectThreadToolCalls(activeThread?.turns ?? []),
    [activeThread?.turns]
  );

  const focusThreadGlobally = useCallback((threadId: string | null) => {
    if (!threadId) return;
    const thread = stateRef.current.threads.find((t) => t.id === threadId);
    if (!thread) return;
    setState((prev) => ({
      ...prev,
      activeProjectId: thread.projectId,
      activeThreadId: thread.id,
    }));
    setRuntimeMap((prev) => {
      const cur = prev[threadId];
      if (!cur?.unread) return prev;
      return { ...prev, [threadId]: { ...cur, unread: false } };
    });
    setDiffRefreshNonce((n) => n + 1);
  }, []);

  // Project, Folder & Thread CRUD
  const addProjectByPath = useCallback(
    async (rawPath: string, folderId: string | null = null) => {
      const normalized = rawPath.trim().replace(/[\\/]+$/, "");
      if (!normalized) return;

      const existing = stateRef.current.projects.find(
        (p) => p.path === normalized
      );
      if (existing) {
        const existingThread = stateRef.current.threads.find(
          (t) => t.projectId === existing.id
        );
        setState((prev) => ({
          ...prev,
          projects:
            folderId !== null
              ? prev.projects.map((p) =>
                  p.id === existing.id ? { ...p, folderId } : p
                )
              : prev.projects,
          activeProjectId: existing.id,
          activeThreadId: existingThread?.id ?? prev.activeThreadId,
        }));
        if (existingThread) {
          setSplitRoot((prev) =>
            setPaneThreadInTree(prev, focusedPaneId, existingThread.id)
          );
        }
        onShowToast(`已切换到项目：${existing.name}`);
        return;
      }

      const info = await aiWbInspectWorkspace(normalized);
      if (!info.exists && desktopSupported) {
        onShowToast(`目录不存在：${normalized}`);
        return;
      }

      const projectId = makeId("proj");
      const threadId = makeId("thr");
      const now = Date.now();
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
        projects: [newProject, ...prev.projects],
        threads: [initialThread, ...prev.threads],
        activeProjectId: projectId,
        activeThreadId: threadId,
      }));
      setSplitRoot((prev) =>
        setPaneThreadInTree(prev, focusedPaneId, threadId)
      );
      onShowToast(`已添加项目工作区：${newProject.name}`);
    },
    [desktopSupported, focusedPaneId, onShowToast]
  );

  const handleAddProject = useCallback(
    async (folderId: string | null = null) => {
      if (!desktopSupported) {
        onShowToast("AI 工作台需要在桌面端 Tauri 应用中使用");
        return;
      }
      try {
        const picked = await openDialog({
          directory: true,
          multiple: false,
          title: "选择本地项目目录",
        });
        if (typeof picked === "string" && picked.trim()) {
          await addProjectByPath(picked, folderId);
        }
      } catch (err) {
        onShowToast(`打开目录选择器失败：${String(err)}`);
      }
    },
    [desktopSupported, addProjectByPath, onShowToast]
  );

  const handleCreateFolder = useCallback(
    (parentId: string | null, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const folder: AiFolder = {
        id: makeId("fld"),
        name: trimmed,
        parentId,
        collapsed: false,
        createdAt: Date.now(),
      };
      setState((prev) => ({
        ...prev,
        folders: [
          ...prev.folders.map((f) =>
            f.id === parentId ? { ...f, collapsed: false } : f
          ),
          folder,
        ],
      }));
    },
    []
  );

  const handleMoveFolder = useCallback(
    (folderId: string, targetParentId: string | null) => {
      setState((prev) => {
        if (isDescendantFolder(prev.folders, targetParentId, folderId)) {
          return prev;
        }
        return {
          ...prev,
          folders: prev.folders.map((f) =>
            f.id === folderId
              ? { ...f, parentId: targetParentId }
              : f.id === targetParentId
                ? { ...f, collapsed: false }
                : f
          ),
        };
      });
    },
    []
  );

  const handleMoveProject = useCallback(
    (projectId: string, targetFolderId: string | null) => {
      setState((prev) => ({
        ...prev,
        folders: targetFolderId
          ? prev.folders.map((f) =>
              f.id === targetFolderId ? { ...f, collapsed: false } : f
            )
          : prev.folders,
        projects: prev.projects.map((p) =>
          p.id === projectId ? { ...p, folderId: targetFolderId } : p
        ),
      }));
    },
    []
  );

  const createThreadForProject = useCallback(
    async (
      projectId: string,
      useWorktree: boolean,
      target:
        | { mode: "focused" }
        | { mode: "pane"; paneId: string }
        | { mode: "split"; paneId: string; direction: WorkbenchSplitDirection }
        | { mode: "float" } = { mode: "focused" }
    ): Promise<string | null> => {
      const proj = stateRef.current.projects.find((p) => p.id === projectId);
      if (!proj) return null;
      const threadId = makeId("thr");
      const now = Date.now();

      let worktreeInfo: AiThread["worktree"] = null;
      if (useWorktree) {
        if (!proj.isGitRepo) {
          onShowToast("该项目不是 Git 仓库，无法创建 Worktree 隔离线程");
          return null;
        }
        try {
          const wt = await aiWbCreateWorktree({
            repoPath: proj.path,
            threadId,
            branchHint: "task",
          });
          worktreeInfo = {
            path: wt.worktree_path,
            branch: wt.branch_name,
            baseBranch: wt.base_branch,
          };
          onShowToast(`已创建 Git Worktree 分支：${wt.branch_name}`);
        } catch (err) {
          onShowToast(`创建 Worktree 失败：${String(err)}`);
          return null;
        }
      }

      const newThread: AiThread = {
        id: threadId,
        projectId,
        title: useWorktree ? "Worktree 任务" : "新对话",
        provider: stateRef.current.prefs.defaultProvider,
        sandbox: stateRef.current.prefs.defaultSandbox,
        autoApprove: stateRef.current.prefs.defaultAutoApprove,
        worktree: worktreeInfo,
        turns: [],
        createdAt: now,
        updatedAt: now,
      };

      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === projectId ? { ...p, collapsed: false } : p
        ),
        threads: [newThread, ...prev.threads],
        activeProjectId: projectId,
        activeThreadId: threadId,
      }));

      if (target.mode === "focused") {
        setSplitRoot((prev) =>
          setPaneThreadInTree(prev, focusedPaneId, threadId)
        );
      } else if (target.mode === "pane") {
        setSplitRoot((prev) =>
          setPaneThreadInTree(prev, target.paneId, threadId)
        );
        setFocusedPaneId(target.paneId);
      } else if (target.mode === "split") {
        const newPaneId = makeId("pane");
        setSplitRoot((prev) =>
          splitPaneInTree(
            prev,
            target.paneId,
            target.direction,
            makeId("split"),
            newPaneId,
            threadId
          )
        );
        setFocusedPaneId(newPaneId);
      } else if (target.mode === "float") {
        const offset = (floatingChatsRef.current.length % 5) * 28;
        const newWin: FloatingChatWindow = {
          id: makeId("flt"),
          threadId,
          threadIds: [threadId],
          x: Math.min(window.innerWidth - 520, 320 + offset),
          y: Math.min(window.innerHeight - 480, 84 + offset),
          width: 540,
          height: 580,
          zIndex: nextZ(),
          minimized: false,
        };
        const nextFloats = [...floatingChatsRef.current, newWin];
        setFloatingChats(nextFloats);
        if (desktopSupported) {
          const nextState: AiWorkbenchPersistedState = {
            ...stateRef.current,
            activeProjectId: projectId,
            activeThreadId: threadId,
            threads: [newThread, ...stateRef.current.threads],
          };
          void flushFullStateNow({
            nextState,
            nextFloatingChats: nextFloats,
          }).then(() =>
            aiWbOpenFloatingWindow({
              winId: newWin.id,
              title: newThread.title,
              width: newWin.width,
              height: newWin.height,
              alwaysOnTop: false,
            })
          );
        }
      }

      setDiffRefreshNonce((n) => n + 1);
      return threadId;
    },
    [focusedPaneId, desktopSupported, flushFullStateNow, onShowToast]
  );

  const handleSelectThread = useCallback(
    (projectId: string, threadId: string) => {
      // If this thread is already popped out (standalone or merged QQ tab), focus & activate it
      const existingFloat = floatingChatsRef.current.find((w) =>
        getFloatingWindowThreadIds(w).includes(threadId)
      );
      if (existingFloat) {
        const nextFloats = floatingChatsRef.current.map((w) =>
          w.id === existingFloat.id
            ? { ...w, threadId, minimized: false, zIndex: nextZ() }
            : w
        );
        setFloatingChats(nextFloats);
        focusThreadGlobally(threadId);
        if (desktopSupported) {
          const th = stateRef.current.threads.find((t) => t.id === threadId);
          void aiWbPatchState({ floatingChats: nextFloats })
            .then(() =>
              aiWbOpenFloatingWindow({
                winId: existingFloat.id,
                title: th?.title ?? "悬浮对话",
                width: existingFloat.width,
                height: existingFloat.height,
                alwaysOnTop: false,
              })
            )
            .catch(() => {});
        }
        return;
      }

      setState((prev) => ({
        ...prev,
        activeProjectId: projectId,
        activeThreadId: threadId,
      }));
      setSplitRoot((prev) =>
        setPaneThreadInTree(prev, focusedPaneId, threadId)
      );
      setRuntimeMap((prev) => {
        const cur = prev[threadId];
        if (!cur?.unread) return prev;
        return { ...prev, [threadId]: { ...cur, unread: false } };
      });
      setDiffRefreshNonce((n) => n + 1);
    },
    [focusedPaneId, desktopSupported, focusThreadGlobally]
  );

  const openThreadFloating = useCallback(
    (threadId: string, sourcePaneId?: string | null) => {
      focusThreadGlobally(threadId);

      // 1) Add or focus the floating chat window.
      //    When popped explicitly from a split pane (`sourcePaneId`), always open a dedicated
      //    floating window so two split panes viewing the same context can each pop out independently.
      const currentFloats = floatingChatsRef.current;
      const existing = sourcePaneId
        ? undefined
        : currentFloats.find((w) =>
            getFloatingWindowThreadIds(w).includes(threadId)
          );
      let targetWin: FloatingChatWindow;
      let nextFloats: FloatingChatWindow[];

      if (existing) {
        targetWin = { ...existing, threadId, minimized: false, zIndex: nextZ() };
        nextFloats = currentFloats.map((w) =>
          w.id === existing.id ? targetWin : w
        );
      } else {
        const offset = (currentFloats.length % 5) * 28;
        targetWin = {
          id: makeId("flt"),
          threadId,
          threadIds: [threadId],
          x: Math.max(24, Math.min(window.innerWidth - 540, 320 + offset)),
          y: Math.max(56, Math.min(window.innerHeight - 500, 84 + offset)),
          width: 540,
          height: 580,
          zIndex: nextZ(),
          minimized: false,
        };
        nextFloats = [...currentFloats, targetWin];
      }
      setFloatingChats(nextFloats);

      // 2) Clear ONLY the ONE popped-out pane to `null` — NEVER merge/collapse split panes!
      const leaves = listLeafPanes(splitRootRef.current);
      const targetLeafId =
        sourcePaneId && leaves.some((l) => l.id === sourcePaneId)
          ? sourcePaneId
          : leaves.find((l) => l.threadId === threadId)?.id ?? null;
      const nextSplitRoot = targetLeafId
        ? setPaneThreadInTree(splitRootRef.current, targetLeafId, null)
        : splitRootRef.current;
      if (targetLeafId) {
        setSplitRoot(nextSplitRoot);
      }

      // 3) On desktop Tauri, immediately persist state and open/focus an independent native OS window
      if (desktopSupported) {
        const th = stateRef.current.threads.find((t) => t.id === threadId);
        void flushFullStateNow({
          nextFloatingChats: nextFloats,
          nextSplitRoot,
        }).then(() =>
          aiWbOpenFloatingWindow({
            winId: targetWin.id,
            title: th?.title ?? "悬浮对话",
            width: targetWin.width,
            height: targetWin.height,
            alwaysOnTop: false,
          })
        );
      }
    },
    [desktopSupported, flushFullStateNow, focusThreadGlobally]
  );

  const forkThreadInSplit = useCallback(
    (
      sourcePaneId: string,
      direction: WorkbenchSplitDirection,
      sourceThread: AiThread | null,
      fallbackProject: AiProject | null
    ) => {
      if (!sourceThread) {
        if (fallbackProject) {
          void createThreadForProject(fallbackProject.id, false, {
            mode: "split",
            paneId: sourcePaneId,
            direction,
          });
        }
        return;
      }

      const forked = createForkedBranchThread(
        sourceThread,
        stateRef.current.threads,
        makeId("thr")
      );
      setState((prev) => {
        const idx = prev.threads.findIndex((t) => t.id === sourceThread.id);
        const nextThreads = [...prev.threads];
        if (idx >= 0) {
          nextThreads.splice(idx + 1, 0, forked);
        } else {
          nextThreads.unshift(forked);
        }
        return {
          ...prev,
          activeProjectId: forked.projectId,
          activeThreadId: forked.id,
          threads: nextThreads,
        };
      });

      const newPaneId = makeId("pane");
      setSplitRoot((prev) =>
        splitPaneInTree(
          prev,
          sourcePaneId,
          direction,
          makeId("split"),
          newPaneId,
          forked.id
        )
      );
      setFocusedPaneId(newPaneId);
      onShowToast(`已基于当前上下文分叉新路线「${forked.title}」`);
    },
    [createThreadForProject, onShowToast]
  );

  const openThreadInSplit = useCallback(
    (
      sourcePaneId: string,
      direction: WorkbenchSplitDirection,
      threadId: string | null
    ) => {
      const newPaneId = makeId("pane");
      setSplitRoot((prev) =>
        splitPaneInTree(
          prev,
          sourcePaneId,
          direction,
          makeId("split"),
          newPaneId,
          threadId
        )
      );
      setFocusedPaneId(newPaneId);
      if (threadId) focusThreadGlobally(threadId);
    },
    [focusThreadGlobally]
  );

  const closePane = useCallback(
    (paneId: string) => {
      setSplitRoot((prev) => {
        const next = closePaneInTree(prev, paneId);
        if (!next) return prev;
        const remainingLeaves = listLeafPanes(next);
        if (focusedPaneId === paneId && remainingLeaves[0]) {
          setFocusedPaneId(remainingLeaves[0].id);
          if (remainingLeaves[0].threadId) {
            focusThreadGlobally(remainingLeaves[0].threadId);
          }
        }
        return next;
      });
    },
    [focusedPaneId, focusThreadGlobally]
  );

  const resetToSinglePane = useCallback(
    (keepThreadId: string | null) => {
      setSplitRoot({
        type: "leaf",
        id: "pane_main",
        threadId: keepThreadId,
      });
      setFocusedPaneId("pane_main");
      if (keepThreadId) focusThreadGlobally(keepThreadId);
    },
    [focusThreadGlobally]
  );

  const handleDeleteThread = useCallback(async (threadId: string) => {
    const target = stateRef.current.threads.find((t) => t.id === threadId);
    if (!target) return;

    void aiWbDisconnectThread(threadId);
    if (target.worktree) {
      const proj = stateRef.current.projects.find(
        (p) => p.id === target.projectId
      );
      if (proj) {
        void aiWbRemoveWorktree({
          repoPath: proj.path,
          worktreePath: target.worktree.path,
          deleteBranch: false,
          branchName: target.worktree.branch,
        }).catch(() => {});
      }
    }

    const remaining = stateRef.current.threads.filter((t) => t.id !== threadId);
    const sibling = remaining.find((t) => t.projectId === target.projectId);
    const fallbackId = sibling?.id ?? remaining[0]?.id ?? null;

    setState((prev) => ({
      ...prev,
      threads: prev.threads
        .filter((t) => t.id !== threadId)
        .map((t) =>
          t.forkedFromThreadId === threadId
            ? { ...t, forkedFromThreadId: target.forkedFromThreadId ?? null }
            : t
        ),
      activeThreadId:
        prev.activeThreadId === threadId ? fallbackId : prev.activeThreadId,
    }));
    setSplitRoot((prev) =>
      replaceDeletedThreadInTree(prev, threadId, fallbackId)
    );
    const prevFloats = floatingChatsRef.current;
    const nextFloats = removeThreadsFromAllFloatingWindows(
      prevFloats,
      new Set([threadId])
    );
    setFloatingChats(nextFloats);
    if (desktopSupported) {
      const stillAlive = new Set(nextFloats.map((w) => w.id));
      for (const fw of prevFloats) {
        if (!stillAlive.has(fw.id)) {
          void aiWbCloseFloatingWindow(fw.id).catch(() => {});
        }
      }
    }
    setRuntimeMap((prev) => {
      const copy = { ...prev };
      delete copy[threadId];
      return copy;
    });
  }, []);

  const handleRemoveProject = useCallback((projectId: string) => {
    const toRemoveThreads = stateRef.current.threads.filter(
      (t) => t.projectId === projectId
    );
    const removedSet = new Set(toRemoveThreads.map((t) => t.id));
    for (const t of toRemoveThreads) {
      void aiWbDisconnectThread(t.id);
    }

    const nextProjects = stateRef.current.projects.filter(
      (p) => p.id !== projectId
    );
    const nextThreads = stateRef.current.threads.filter(
      (t) => t.projectId !== projectId
    );
    const nextProjectId =
      stateRef.current.activeProjectId === projectId
        ? nextProjects[0]?.id ?? null
        : stateRef.current.activeProjectId;
    const nextThreadId =
      stateRef.current.activeThreadId &&
      nextThreads.some((t) => t.id === stateRef.current.activeThreadId)
        ? stateRef.current.activeThreadId
        : nextThreads.find((t) => t.projectId === nextProjectId)?.id ??
          nextThreads[0]?.id ??
          null;

    setState((prev) => ({
      ...prev,
      projects: nextProjects,
      threads: nextThreads,
      activeProjectId: nextProjectId,
      activeThreadId: nextThreadId,
    }));
    setSplitRoot((prev) => {
      let cur = prev;
      for (const tid of removedSet) {
        cur = replaceDeletedThreadInTree(cur, tid, nextThreadId);
      }
      return cur;
    });
    const prevFloats = floatingChatsRef.current;
    const nextFloats = removeThreadsFromAllFloatingWindows(
      prevFloats,
      removedSet
    );
    setFloatingChats(nextFloats);
    if (desktopSupported) {
      const stillAlive = new Set(nextFloats.map((w) => w.id));
      for (const fw of prevFloats) {
        if (!stillAlive.has(fw.id)) {
          void aiWbCloseFloatingWindow(fw.id).catch(() => {});
        }
      }
    }
  }, []);

  // Thread-parameterized CLI actions (works independently across all split panes & floating windows!)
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

  const handleConnectThread = useCallback(
    (threadId: string) => {
      const thread = stateRef.current.threads.find((t) => t.id === threadId);
      if (!thread) return;
      const project = stateRef.current.projects.find(
        (p) => p.id === thread.projectId
      );
      if (!project) return;
      void ensureThreadConnected(thread, project);
    },
    [ensureThreadConnected]
  );

  const handleDisconnectThread = useCallback(async (threadId: string) => {
    await aiWbDisconnectThread(threadId);
    setRuntimeMap((prev) => ({
      ...prev,
      [threadId]: {
        ...(prev[threadId] ?? { pendingPerms: [] }),
        status: prev[threadId]?.status
          ? { ...prev[threadId].status!, connected: false }
          : undefined,
        streaming: false,
        pendingPerms: [],
      },
    }));
  }, []);

  const handleSendPromptForThread = useCallback(
    async (threadId: string, rawPrompt: string) => {
      const thread = stateRef.current.threads.find((t) => t.id === threadId);
      if (!thread) return;
      const project = stateRef.current.projects.find(
        (p) => p.id === thread.projectId
      );
      if (!project) return;

      const cwd = thread.worktree?.path ?? project.path;
      const st = await ensureThreadConnected(thread, project);
      if (!st?.connected) return;

      const rawAttachments = attachmentsByThread[threadId] ?? [];
      const hydratedAttachments: AiContextAttachment[] = [];
      for (const att of rawAttachments) {
        if (att.kind === "vault_note") {
          try {
            const content =
              activeNotePath && att.relPath === activeNotePath
                ? activeNoteMarkdown
                : await readVaultNote(att.relPath);
            hydratedAttachments.push({ ...att, content });
          } catch {
            hydratedAttachments.push(att);
          }
        } else {
          try {
            const content = await aiWbReadContextFile(
              cwd,
              att.relPath,
              48 * 1024
            );
            hydratedAttachments.push({ ...att, content });
          } catch {
            hydratedAttachments.push(att);
          }
        }
      }

      const sessionKey = `${threadId}:${st.session_id ?? "live"}`;
      let continuityPreamble = "";
      if (!hydratedCliSessionsRef.current.has(sessionKey)) {
        continuityPreamble = buildSessionContinuityPreamble(
          project.memories,
          thread.turns
        );
        hydratedCliSessionsRef.current.add(sessionKey);
      }

      const finalPrompt = buildWorkbenchPrompt(
        rawPrompt,
        hydratedAttachments,
        continuityPreamble
      );
      const userTurn: AcpChatTurn = {
        id: makeId("u"),
        role: "user",
        content: rawPrompt,
        noteAttached:
          hydratedAttachments.length > 0
            ? hydratedAttachments.map((a) => a.label).join(" · ")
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
      setAttachmentsByThread((prev) => ({ ...prev, [threadId]: [] }));

      setState((prev) => ({
        ...prev,
        threads: prev.threads.map((t) => {
          if (t.id !== threadId) return t;
          const autoTitle =
            !t.titleCustomized && t.turns.length === 0
              ? deriveThreadTitle(rawPrompt)
              : t.title;
          return {
            ...t,
            title: autoTitle,
            turns: [...t.turns, userTurn, assistantTurn],
            updatedAt: Date.now(),
          };
        }),
      }));

      setRuntimeMap((prev) => ({
        ...prev,
        [threadId]: {
          ...(prev[threadId] ?? { pendingPerms: [] }),
          streaming: true,
          errorMsg: null,
        },
      }));

      try {
        await aiWbSendPrompt(threadId, finalPrompt);
      } catch (err) {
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
            unread: activeThreadIdRef.current !== threadId,
          },
        }));
        setDiffRefreshNonce((n) => n + 1);
      }
    },
    [
      attachmentsByThread,
      activeNotePath,
      activeNoteMarkdown,
      ensureThreadConnected,
    ]
  );

  const handleSlashCommandForThread = useCallback(
    (threadId: string, paneId: string | null, cmd: WorkbenchSlashCommand) => {
      const thread = stateRef.current.threads.find((t) => t.id === threadId);
      if (!thread) return;
      if (cmd.action === "new_thread") {
        void createThreadForProject(
          thread.projectId,
          false,
          paneId ? { mode: "pane", paneId } : { mode: "focused" }
        );
        return;
      }
      if (cmd.action === "clear_view") {
        void aiWbDisconnectThread(threadId);
        setState((prev) => ({
          ...prev,
          threads: prev.threads.map((t) =>
            t.id === threadId ? { ...t, turns: [], usage: null } : t
          ),
        }));
        onShowToast("已清空当前线程记录");
        return;
      }
      if (cmd.action === "mode_plan") {
        void aiWbSetMode(threadId, "plan")
          .then(() => onShowToast("已切换到仅规划模式（Plan）"))
          .catch(() => onShowToast("请先连接 CLI 会话后再切换模式"));
        return;
      }
      if (cmd.promptTemplate) {
        void handleSendPromptForThread(threadId, cmd.promptTemplate);
      }
    },
    [createThreadForProject, handleSendPromptForThread, onShowToast]
  );

  const handleRespondPermissionForThread = useCallback(
    async (
      threadId: string,
      requestId: string,
      optionId?: string | null
    ) => {
      setRuntimeMap((prev) => {
        const cur = prev[threadId];
        if (!cur) return prev;
        return {
          ...prev,
          [threadId]: {
            ...cur,
            pendingPerms: cur.pendingPerms.filter(
              (p) => p.requestId !== requestId
            ),
          },
        };
      });
      try {
        await aiWbRespondPermission(threadId, requestId, optionId);
      } catch (err) {
        onShowToast(`发送审批响应失败：${String(err)}`);
      }
    },
    [onShowToast]
  );

  const handleToggleAutoApproveForThread = useCallback(
    async (threadId: string, forceValue?: boolean) => {
      const thread = stateRef.current.threads.find((t) => t.id === threadId);
      if (!thread) return;
      const current =
        thread.autoApprove ?? stateRef.current.prefs.defaultAutoApprove;
      const next = forceValue !== undefined ? forceValue : !current;

      setState((prev) => ({
        ...prev,
        prefs: { ...prev.prefs, defaultAutoApprove: next },
        threads: prev.threads.map((t) =>
          t.id === threadId ? { ...t, autoApprove: next } : t
        ),
      }));

      try {
        const disconnected = await aiWbSetAutoApprove(threadId, next);
        if (next) {
          setRuntimeMap((prev) => {
            const cur = prev[threadId];
            if (!cur) return prev;
            return {
              ...prev,
              [threadId]: {
                ...cur,
                status: cur.status
                  ? { ...cur.status, auto_approve: true }
                  : cur.status,
                pendingPerms: [],
              },
            };
          });
          onShowToast("已开启全自动模式：自动批准所有工具与命令权限");
        } else {
          if (disconnected) {
            setRuntimeMap((prev) => {
              const cur = prev[threadId];
              if (!cur) return prev;
              return {
                ...prev,
                [threadId]: {
                  ...cur,
                  status: cur.status
                    ? { ...cur.status, connected: false, auto_approve: false }
                    : cur.status,
                  streaming: false,
                },
              };
            });
          }
          onShowToast("已切换为手动审批模式（下一条消息起将按需弹窗确认）");
        }
      } catch (err) {
        onShowToast(`切换审批模式失败：${String(err)}`);
      }
    },
    [onShowToast]
  );

  const handleChangeConfigOptionForThread = useCallback(
    async (threadId: string, configId: string, value: string) => {
      try {
        const updated = await aiWbSetConfigOption(threadId, configId, value);
        if (updated.length > 0) {
          setRuntimeMap((prev) => {
            const cur = prev[threadId];
            if (!cur?.status) return prev;
            return {
              ...prev,
              [threadId]: {
                ...cur,
                status: { ...cur.status, config_options: updated },
              },
            };
          });
        }
      } catch (err) {
        onShowToast(`切换配置失败：${String(err)}`);
      }
    },
    [onShowToast]
  );

  const handleChangeModeForThread = useCallback(
    async (threadId: string, modeId: string) => {
      try {
        await aiWbSetMode(threadId, modeId);
        setRuntimeMap((prev) => {
          const cur = prev[threadId];
          if (!cur?.status) return prev;
          return {
            ...prev,
            [threadId]: {
              ...cur,
              status: { ...cur.status, current_mode_id: modeId },
            },
          };
        });
      } catch (err) {
        onShowToast(`切换执行模式失败：${String(err)}`);
      }
    },
    [onShowToast]
  );

  const handleAddProjectMemory = useCallback(
    (projectId: string, content: string) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      const item: AiMemoryItem = {
        id: makeId("mem"),
        content: trimmed,
        createdAt: Date.now(),
      };
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === projectId
            ? { ...p, memories: [item, ...(p.memories ?? [])] }
            : p
        ),
      }));
      onShowToast("已添加到项目持久记忆");
    },
    [onShowToast]
  );

  const handleDeleteProjectMemory = useCallback(
    (projectId: string, memoryId: string) => {
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === projectId
            ? {
                ...p,
                memories: (p.memories ?? []).filter((m) => m.id !== memoryId),
              }
            : p
        ),
      }));
    },
    []
  );

  const handleWorktreeMerged = useCallback(
    (cleanedUp: boolean) => {
      if (!activeThread) return;
      if (cleanedUp) {
        void aiWbDisconnectThread(activeThread.id);
        setState((prev) => ({
          ...prev,
          threads: prev.threads.map((t) =>
            t.id === activeThread.id ? { ...t, worktree: null } : t
          ),
        }));
      }
      setDiffRefreshNonce((n) => n + 1);
    },
    [activeThread]
  );

  // Right-click menu on any chat pane (Split Right / Split Down / Float QQ-style Window / Close)
  const openChatPaneContextMenu = useCallback(
    (
      e: React.MouseEvent,
      paneId: string,
      thread: AiThread | null,
      project: AiProject | null
    ) => {
      // Let native input/textarea context menus work inside the composer
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "TEXTAREA" || tag === "INPUT") return;

      e.preventDefault();
      e.stopPropagation();

      setFocusedPaneId(paneId);
      if (thread) focusThreadGlobally(thread.id);

      const selectedText = window.getSelection()?.toString().trim() ?? "";
      const items: ContextMenuItem[] = [];

      if (selectedText) {
        items.push({
          id: "copy-selection",
          label: "复制选中内容",
          icon: <Copy className="h-3.5 w-3.5" />,
          dividerAfter: true,
          onClick: () => {
            void navigator.clipboard.writeText(selectedText).catch(() => {});
          },
        });
      }

      items.push(
        {
          id: "split-right",
          label: "向右拆分分支（继承上下文）",
          icon: <Columns2 className="h-3.5 w-3.5 text-sky-400" />,
          onClick: () =>
            forkThreadInSplit(paneId, "horizontal", thread, project),
        },
        {
          id: "split-down",
          label: "向下拆分分支（继承上下文）",
          icon: <Rows2 className="h-3.5 w-3.5 text-sky-400" />,
          dividerAfter: Boolean(project),
          onClick: () =>
            forkThreadInSplit(paneId, "vertical", thread, project),
        }
      );

      if (project) {
        items.push(
          {
            id: "split-right-new",
            label: "向右拆分并新建线程",
            icon: <MessageSquarePlus className="h-3.5 w-3.5 text-emerald-400" />,
            onClick: () =>
              void createThreadForProject(project.id, false, {
                mode: "split",
                paneId,
                direction: "horizontal",
              }),
          },
          {
            id: "split-down-new",
            label: "向下拆分并新建线程",
            icon: <MessageSquarePlus className="h-3.5 w-3.5 text-emerald-400" />,
            dividerAfter: true,
            onClick: () =>
              void createThreadForProject(project.id, false, {
                mode: "split",
                paneId,
                direction: "vertical",
              }),
          }
        );
      }

      if (thread) {
        items.push({
          id: "pop-out-float",
          label: "弹出为悬浮聊天窗",
          icon: <PictureInPicture2 className="h-3.5 w-3.5 text-amber-400" />,
          onClick: () => openThreadFloating(thread.id, paneId),
        });
      }
      if (project) {
        items.push({
          id: "new-floating-chat",
          label: "新建悬浮聊天窗",
          icon: <PictureInPicture2 className="h-3.5 w-3.5 text-sky-400" />,
          dividerAfter: isMultiPane,
          onClick: () =>
            void createThreadForProject(project.id, false, { mode: "float" }),
        });
      }

      if (isMultiPane) {
        items.push(
          {
            id: "close-pane",
            label: "关闭当前分屏",
            icon: <X className="h-3.5 w-3.5" />,
            danger: true,
            onClick: () => closePane(paneId),
          },
          {
            id: "reset-single",
            label: "合并为单窗",
            icon: <Maximize2 className="h-3.5 w-3.5" />,
            onClick: () => resetToSinglePane(thread?.id ?? null),
          }
        );
      }

      setPaneCtxMenu({ x: e.clientX, y: e.clientY, items });
    },
    [
      focusThreadGlobally,
      forkThreadInSplit,
      createThreadForProject,
      openThreadFloating,
      isMultiPane,
      closePane,
      resetToSinglePane,
    ]
  );

  // Reusable chat surface renderer (used by BOTH split panes AND QQ-style floating windows!)
  const renderChatSurface = (opts: {
    paneId: string | null;
    threadId: string | null;
    isFloating?: boolean;
  }) => {
    const thread = opts.threadId
      ? state.threads.find((t) => t.id === opts.threadId) ?? null
      : null;
    const project = thread
      ? state.projects.find((p) => p.id === thread.projectId) ?? null
      : activeProject;
    const rt: ThreadRuntimeState = thread
      ? runtimeMap[thread.id] ?? { pendingPerms: [] }
      : { pendingPerms: [] };
    const cwd = thread?.worktree?.path ?? project?.path ?? null;
    const attachments = thread ? attachmentsByThread[thread.id] ?? [] : [];
    const isFocused = !opts.isFloating && opts.paneId === focusedPaneId;

    return (
      <div
        onMouseDown={() => {
          if (opts.paneId) setFocusedPaneId(opts.paneId);
          if (thread) focusThreadGlobally(thread.id);
        }}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-slate-950/90"
      >
        <WorkbenchChatCanvas
          project={project}
          thread={thread}
          status={rt.status ?? null}
          connecting={Boolean(rt.connecting)}
          streaming={Boolean(rt.streaming)}
          pendingPerms={rt.pendingPerms}
          errorMsg={rt.errorMsg ?? null}
          showInspector={state.prefs.showInspector}
          isMultiPane={isMultiPane && !opts.isFloating}
          isFocused={isFocused}
          onSplitRight={
            !opts.isFloating && opts.paneId
              ? () =>
                  forkThreadInSplit(opts.paneId!, "horizontal", thread, project)
              : undefined
          }
          onSplitDown={
            !opts.isFloating && opts.paneId
              ? () =>
                  forkThreadInSplit(opts.paneId!, "vertical", thread, project)
              : undefined
          }
          onPopOutFloat={
            !opts.isFloating && thread
              ? () => openThreadFloating(thread.id, opts.paneId)
              : undefined
          }
          onClosePane={
            !opts.isFloating && opts.paneId && isMultiPane
              ? () => closePane(opts.paneId!)
              : undefined
          }
          onContextMenu={
            !opts.isFloating && opts.paneId
              ? (e) => openChatPaneContextMenu(e, opts.paneId!, thread, project)
              : undefined
          }
          onToggleInspector={() => {
            if (inspectorFloating) {
              setInspectorFloating(false);
              setState((prev) => ({
                ...prev,
                prefs: { ...prev.prefs, showInspector: true },
              }));
            } else {
              setState((prev) => ({
                ...prev,
                prefs: {
                  ...prev.prefs,
                  showInspector: !prev.prefs.showInspector,
                },
              }));
            }
          }}
          onConnect={() => thread && handleConnectThread(thread.id)}
          onDisconnect={() => thread && void handleDisconnectThread(thread.id)}
          onQuickPrompt={(prompt) =>
            thread && void handleSendPromptForThread(thread.id, prompt)
          }
          onRespondPermission={(reqId, optId) =>
            thread &&
            void handleRespondPermissionForThread(thread.id, reqId, optId)
          }
          onEnableAutoApproveNow={() =>
            thread && void handleToggleAutoApproveForThread(thread.id, true)
          }
          onInsertToNote={onInsertToNote}
          onCreateNote={onCreateNote}
          onSaveMemory={
            project
              ? (content) => handleAddProjectMemory(project.id, content)
              : undefined
          }
          onAddProject={() => void handleAddProject()}
        />

        {project && thread && (
          <WorkbenchComposer
            cwd={cwd}
            status={rt.status ?? null}
            usage={thread.usage ?? null}
            streaming={Boolean(rt.streaming)}
            connecting={Boolean(rt.connecting)}
            sandbox={thread.sandbox}
            autoApprove={thread.autoApprove ?? state.prefs.defaultAutoApprove}
            vaultNotes={vaultNotes}
            attachments={attachments}
            onAddAttachment={(att) => {
              const tid = thread.id;
              setAttachmentsByThread((prev) => {
                const cur = prev[tid] ?? [];
                if (cur.some((x) => x.id === att.id)) return prev;
                return { ...prev, [tid]: [...cur, att] };
              });
            }}
            onRemoveAttachment={(id) => {
              const tid = thread.id;
              setAttachmentsByThread((prev) => ({
                ...prev,
                [tid]: (prev[tid] ?? []).filter((x) => x.id !== id),
              }));
            }}
            onSend={(prompt) =>
              void handleSendPromptForThread(thread.id, prompt)
            }
            onStop={() => void aiWbCancelThread(thread.id)}
            onSlashCommand={(cmd) =>
              handleSlashCommandForThread(thread.id, opts.paneId, cmd)
            }
            onToggleSandbox={() => {
              const nextSandbox = !thread.sandbox;
              setState((prev) => ({
                ...prev,
                threads: prev.threads.map((t) =>
                  t.id === thread.id ? { ...t, sandbox: nextSandbox } : t
                ),
              }));
              onShowToast(
                nextSandbox
                  ? "已为此线程启用沙箱（重新连接 CLI 后生效）"
                  : "已为此线程关闭沙箱（重新连接 CLI 后生效）"
              );
            }}
            onToggleAutoApprove={() =>
              void handleToggleAutoApproveForThread(thread.id)
            }
            onChangeConfigOption={(cid, val) =>
              void handleChangeConfigOptionForThread(thread.id, cid, val)
            }
            onChangeMode={(mid) =>
              void handleChangeModeForThread(thread.id, mid)
            }
          />
        )}
      </div>
    );
  };

  // Recursive split tree renderer
  const renderSplitTree = (node: WorkbenchSplitNode): React.ReactNode => {
    if (node.type === "leaf") {
      const resolvedTid =
        node.threadId && state.threads.some((t) => t.id === node.threadId)
          ? node.threadId
          : null;

      if (!resolvedTid && state.projects.length > 0) {
        const isFocusedLeaf = node.id === focusedPaneId;
        return (
          <div
            key={node.id}
            onMouseDown={() => setFocusedPaneId(node.id)}
            onContextMenu={(e) =>
              openChatPaneContextMenu(e, node.id, null, activeProject)
            }
            className={`group/empty relative flex min-h-0 min-w-0 flex-1 bg-slate-950/90 ${
              isMultiPane && isFocusedLeaf
                ? "ring-1 ring-inset ring-sky-500/25"
                : ""
            }`}
          >
            {isMultiPane && (
              <button
                type="button"
                onClick={() => closePane(node.id)}
                className="absolute right-2.5 top-2.5 rounded-md p-1 text-slate-500 opacity-0 transition hover:bg-slate-800/80 hover:text-rose-300 group-hover/empty:opacity-100"
                title="关闭此分屏"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        );
      }

      return (
        <div
          key={node.id}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {renderChatSurface({ paneId: node.id, threadId: resolvedTid })}
        </div>
      );
    }

    const isHoriz = node.direction === "horizontal";
    const pctFirst = `${(node.ratio * 100).toFixed(2)}%`;
    const pctSecond = `${((1 - node.ratio) * 100).toFixed(2)}%`;

    return (
      <div
        key={node.id}
        className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${
          isHoriz ? "flex-row" : "flex-col"
        }`}
      >
        <div
          style={
            isHoriz
              ? { width: pctFirst, flexBasis: pctFirst }
              : { height: pctFirst, flexBasis: pctFirst }
          }
          className="flex min-h-0 min-w-0 shrink-0 overflow-hidden"
        >
          {renderSplitTree(node.first)}
        </div>

        <div
          onMouseDown={(e) => {
            e.preventDefault();
            const parentRect = e.currentTarget.parentElement?.getBoundingClientRect();
            if (!parentRect) return;
            setDraggingSplit({
              splitId: node.id,
              direction: node.direction,
              rect: parentRect,
            });
          }}
          onDoubleClick={() =>
            setSplitRoot((prev) => updateSplitRatioInTree(prev, node.id, 0.5))
          }
          className={`shrink-0 bg-slate-800/80 transition-colors hover:bg-sky-500/60 ${
            isHoriz
              ? "w-[3px] cursor-col-resize"
              : "h-[3px] cursor-row-resize"
          }`}
          title="拖动调节分屏比例（双击恢复 50/50）"
        />

        <div
          style={
            isHoriz
              ? { width: pctSecond, flexBasis: pctSecond }
              : { height: pctSecond, flexBasis: pctSecond }
          }
          className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
        >
          {renderSplitTree(node.second)}
        </div>
      </div>
    );
  };

  const sidebarRuntimeSummary = useMemo(() => {
    const out: Record<
      string,
      {
        status?: WorkbenchThreadStatus;
        streaming?: boolean;
        pendingPermCount?: number;
        unread?: boolean;
      }
    > = {};
    for (const [tid, rt] of Object.entries(runtimeMap)) {
      out[tid] = {
        status: rt.status,
        streaming: rt.streaming,
        pendingPermCount: rt.pendingPerms.length,
        unread: rt.unread,
      };
    }
    return out;
  }, [runtimeMap]);

  const inspectorNode = (
    <WorkbenchInspector
      repoPath={activeProject?.path ?? null}
      cwd={effectiveCwd}
      worktree={activeThread?.worktree}
      memories={activeProject?.memories ?? []}
      toolCalls={activeToolCalls}
      refreshNonce={diffRefreshNonce}
      onAddMemory={(c) =>
        activeProject && handleAddProjectMemory(activeProject.id, c)
      }
      onDeleteMemory={(mid) =>
        activeProject && handleDeleteProjectMemory(activeProject.id, mid)
      }
      onWorktreeMerged={handleWorktreeMerged}
      onPopOutFloat={
        !inspectorFloating
          ? () => {
              setInspectorFloatRect((prev) => ({
                ...prev,
                x: Math.max(40, window.innerWidth - 460),
                y: 68,
                zIndex: nextZ(),
                minimized: false,
              }));
              setInspectorFloating(true);
            }
          : undefined
      }
      onSaveDiffAsNote={onCreateNote}
      onNotify={onShowToast}
    />
  );

  return (
    <div
      className={`${
        visible ? "flex" : "hidden"
      } relative min-h-0 flex-1 overflow-hidden bg-slate-950 text-slate-100`}
    >
      {/* Pointer shield while resizing panes */}
      {(draggingDivider || draggingSplit) && (
        <div
          className={`fixed inset-0 z-50 select-none ${
            draggingSplit?.direction === "vertical"
              ? "cursor-row-resize"
              : "cursor-col-resize"
          }`}
        />
      )}

      {/* Left Rail: Projects & Threads */}
      <aside
        style={{ width: `${state.prefs.sidebarWidth}px` }}
        className="flex h-full shrink-0 flex-col border-r border-slate-800/80"
      >
        <WorkbenchSidebar
          folders={state.folders}
          projects={state.projects}
          threads={state.threads}
          activeProjectId={state.activeProjectId}
          activeThreadId={state.activeThreadId}
          providers={providers}
          defaultProvider={state.prefs.defaultProvider}
          customAcpBinary={state.prefs.customAcpBinary}
          threadRuntime={sidebarRuntimeSummary}
          onAddProject={(fid) => void handleAddProject(fid ?? null)}
          onCreateFolder={handleCreateFolder}
          onRenameFolder={(fid, name) =>
            setState((prev) => ({
              ...prev,
              folders: prev.folders.map((f) =>
                f.id === fid ? { ...f, name } : f
              ),
            }))
          }
          onToggleFolderCollapsed={(fid) =>
            setState((prev) => ({
              ...prev,
              folders: prev.folders.map((f) =>
                f.id === fid ? { ...f, collapsed: !f.collapsed } : f
              ),
            }))
          }
          onDeleteFolder={(fid) =>
            setState((prev) => deleteFolderPromotingChildren(prev, fid))
          }
          onMoveFolder={handleMoveFolder}
          onMoveProject={handleMoveProject}
          onSetAllCollapsed={(collapsed) =>
            setState((prev) => ({
              ...prev,
              folders: prev.folders.map((f) => ({ ...f, collapsed })),
              projects: prev.projects.map((p) => ({ ...p, collapsed })),
            }))
          }
          onToggleProjectCollapsed={(pid) =>
            setState((prev) => ({
              ...prev,
              projects: prev.projects.map((p) =>
                p.id === pid ? { ...p, collapsed: !p.collapsed } : p
              ),
            }))
          }
          onRemoveProject={handleRemoveProject}
          onCreateThread={(pid, useWt) =>
            void createThreadForProject(pid, useWt, { mode: "focused" })
          }
          onSelectThread={handleSelectThread}
          onOpenThreadInSplitRight={(_pid, tid) =>
            openThreadInSplit(focusedPaneId, "horizontal", tid)
          }
          onOpenThreadFloating={(_pid, tid) => openThreadFloating(tid)}
          onRenameThread={(tid, title) =>
            setState((prev) => ({
              ...prev,
              threads: prev.threads.map((t) =>
                t.id === tid ? { ...t, title, titleCustomized: true } : t
              ),
            }))
          }
          onTogglePinThread={(tid) =>
            setState((prev) => ({
              ...prev,
              threads: prev.threads.map((t) =>
                t.id === tid ? { ...t, pinned: !t.pinned } : t
              ),
            }))
          }
          onDeleteThread={(tid) => void handleDeleteThread(tid)}
          onChangeDefaultProvider={(prov: AgentProviderKind) =>
            setState((prev) => ({
              ...prev,
              prefs: { ...prev.prefs, defaultProvider: prov },
            }))
          }
          onChangeCustomAcpBinary={(bin: string) =>
            setState((prev) => ({
              ...prev,
              prefs: { ...prev.prefs, customAcpBinary: bin },
            }))
          }
        />
      </aside>

      {/* Left Resize Divider */}
      <div
        onMouseDown={() => setDraggingDivider("sidebar")}
        className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-sky-500/40"
        title="拖动调整侧边栏宽度"
      />

      {/* Center: Recursive Horizontal/Vertical Split Chat Panes */}
      <section className="flex min-w-0 flex-1 overflow-hidden">
        {renderSplitTree(splitRoot)}
      </section>

      {/* Docked Right Inspector: Git Changes / Unified Diff / Tool Activity / Project Memory */}
      {state.prefs.showInspector && !inspectorFloating && (
        <>
          <div
            onMouseDown={() => setDraggingDivider("inspector")}
            className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-sky-500/40"
            title="拖动调整 Diff 审阅栏宽度"
          />
          <aside
            style={{ width: `${state.prefs.inspectorWidth}px` }}
            className="hidden h-full shrink-0 flex-col border-l border-slate-800/80 lg:flex"
          >
            {inspectorNode}
          </aside>
        </>
      )}

      {/* QQ-Style Floating Chat Windows: on desktop Tauri these are independent native OS windows (ai-float-*);
          keep in-app overlay windows only as a graceful non-desktop fallback, plus optional floating Inspector */}
      <div className={visible ? "contents" : "hidden"}>
        {!desktopSupported &&
          floatingChats.map((win) => {
          const tabs = getFloatingWindowThreadIds(win);
          const isMerged = tabs.length > 1;
          const thread =
            state.threads.find((t) => t.id === win.threadId) ?? null;
          const proj = thread
            ? state.projects.find((p) => p.id === thread.projectId) ?? null
            : null;
          const rt = thread ? runtimeMap[thread.id] : undefined;
          const isTarget = mergeTargetWinId === win.id;
          const isBeingDraggedToMerge =
            draggingWinId === win.id && Boolean(mergeTargetWinId);

          return (
            <FloatingWorkbenchWindow
              key={win.id}
              title={thread?.title ?? "悬浮对话"}
              subtitle={proj?.name ?? null}
              badgeText={isMerged ? `${tabs.length} 会话` : null}
              streaming={Boolean(rt?.streaming)}
              rect={win}
              isMergeTarget={isTarget}
              isDraggingOverTarget={isBeingDraggedToMerge}
              mergeHintText={
                draggingTab?.active
                  ? `松开将「${draggingTab.title}」合并到此悬浮窗`
                  : "松开合并为左侧多标签会话（经典 QQ 模式）"
              }
              onBringToFront={() => {
                setFloatingChats((prev) =>
                  prev.map((w) =>
                    w.id === win.id ? { ...w, zIndex: nextZ() } : w
                  )
                );
                if (thread) focusThreadGlobally(thread.id);
              }}
              onChangeRect={(patch) =>
                setFloatingChats((prev) =>
                  prev.map((w) => (w.id === win.id ? { ...w, ...patch } : w))
                )
              }
              onMoveDrag={(cx, cy) => {
                setDraggingWinId(win.id);
                const hit = findMergeTargetFloatingWindow(
                  floatingChatsRef.current,
                  win.id,
                  cx,
                  cy
                );
                setMergeTargetWinId(hit);
              }}
              onMoveEnd={(cx, cy) => {
                const hit = findMergeTargetFloatingWindow(
                  floatingChatsRef.current,
                  win.id,
                  cx,
                  cy
                );
                setDraggingWinId(null);
                setMergeTargetWinId(null);
                if (hit && hit !== win.id) {
                  setFloatingChats((prev) =>
                    mergeFloatingChatWindows(prev, win.id, hit, nextZ())
                  );
                  if (thread) focusThreadGlobally(thread.id);
                  onShowToast("已合并为经典 QQ 多标签悬浮窗（可从左侧栏拖出拆分）");
                }
              }}
              dockLabel={isMerged ? "将当前会话停靠回主界面" : "停靠回主界面"}
              onDockBack={() => {
                const emptyLeaf = listLeafPanes(splitRoot).find(
                  (l) => !l.threadId
                );
                if (emptyLeaf) {
                  setSplitRoot((prev) =>
                    setPaneThreadInTree(prev, emptyLeaf.id, win.threadId)
                  );
                  setFocusedPaneId(emptyLeaf.id);
                  focusThreadGlobally(win.threadId);
                } else {
                  openThreadInSplit(focusedPaneId, "horizontal", win.threadId);
                }
                setFloatingChats((prev) =>
                  removeThreadFromFloatingWindow(prev, win.id, win.threadId)
                );
              }}
              onClose={() =>
                setFloatingChats((prev) => prev.filter((w) => w.id !== win.id))
              }
            >
              <div className="flex min-h-0 flex-1 overflow-hidden">
                {/* Classic QQ Left Vertical Session Bar (when 2+ chats are merged) */}
                {isMerged && (
                  <div className="flex w-[156px] shrink-0 select-none flex-col border-r border-slate-800/90 bg-slate-900/75">
                    <div
                      className="flex items-center justify-between border-b border-slate-800/80 px-2.5 py-1.5 text-[10px] font-medium text-slate-400"
                      title="按住任意会话拖到窗口外可重新拆分为独立悬浮窗"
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
                          ? state.projects.find(
                              (p) => p.id === tabThread.projectId
                            )
                          : null;
                        const tabRt = runtimeMap[tid];
                        const isActiveTab = tid === win.threadId;
                        const tabTitle = tabThread?.title ?? "未命名会话";
                        const avatarChar = (
                          tabProj?.name?.[0] ??
                          tabTitle[0] ??
                          "C"
                        ).toUpperCase();
                        const isBeingTornOut =
                          draggingTab?.active &&
                          draggingTab.sourceWinId === win.id &&
                          draggingTab.threadId === tid;

                        return (
                          <div
                            key={tid}
                            onMouseDown={(e) => {
                              if (e.button !== 0) return;
                              e.stopPropagation();
                              setDraggingTab({
                                sourceWinId: win.id,
                                threadId: tid,
                                title: tabTitle,
                                startX: e.clientX,
                                startY: e.clientY,
                                curX: e.clientX,
                                curY: e.clientY,
                                active: false,
                                outsideSource: false,
                                hoverTargetWinId: null,
                              });
                            }}
                            className={`group relative flex cursor-pointer items-center gap-2 border-l-2 px-2 py-2 transition ${
                              isActiveTab
                                ? "border-sky-400 bg-sky-500/12 text-slate-100"
                                : "border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                            } ${isBeingTornOut ? "opacity-45" : ""}`}
                            title={`${tabTitle}${tabProj ? ` (${tabProj.name})` : ""}\n点击切换，拖到窗口外拆分为独立悬浮窗`}
                          >
                            {/* Compact QQ-style Session Avatar + Live Status Dot */}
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

                            <div className="min-w-0 flex-1 pr-3">
                              <div className="truncate text-xs font-medium leading-tight">
                                {tabTitle}
                              </div>
                              {tabProj && (
                                <div className="mt-0.5 truncate text-[10px] text-slate-500">
                                  {tabProj.name}
                                </div>
                              )}
                            </div>

                            {/* Hover Actions: Tear out / Close Tab */}
                            <div
                              onMouseDown={(e) => e.stopPropagation()}
                              className="absolute right-1 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded bg-slate-900/95 p-0.5 shadow group-hover:flex"
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nextX = Math.max(
                                    16,
                                    Math.min(window.innerWidth - 480, win.x + 36)
                                  );
                                  const nextY = Math.max(
                                    56,
                                    Math.min(window.innerHeight - 420, win.y + 36)
                                  );
                                  setFloatingChats((prev) =>
                                    detachThreadFromFloatingWindow(
                                      prev,
                                      win.id,
                                      tid,
                                      makeId("flt"),
                                      { x: nextX, y: nextY },
                                      nextZ()
                                    )
                                  );
                                  focusThreadGlobally(tid);
                                }}
                                className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300"
                                title="拆分为独立悬浮窗"
                              >
                                <PictureInPicture2 className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFloatingChats((prev) =>
                                    removeThreadFromFloatingWindow(prev, win.id, tid)
                                  );
                                }}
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
                  </div>
                )}

                {/* Active Chat Pane */}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  {renderChatSurface({
                    paneId: null,
                    threadId: win.threadId,
                    isFloating: true,
                  })}
                </div>
              </div>
            </FloatingWorkbenchWindow>
          );
        })}

        {/* Floating Ghost Pill when dragging a tab out of a merged QQ window */}
        {draggingTab?.active && (
          <div
            style={{
              left: `${draggingTab.curX + 14}px`,
              top: `${draggingTab.curY + 14}px`,
            }}
            className="pointer-events-none fixed z-[9999] flex items-center gap-2 rounded-xl border border-sky-400/70 bg-slate-950/95 px-3 py-1.5 text-xs shadow-2xl backdrop-blur"
          >
            <span className="h-2 w-2 rounded-full bg-sky-400" />
            <span className="max-w-[160px] truncate font-medium text-slate-100">
              {draggingTab.title}
            </span>
            <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-300">
              {draggingTab.hoverTargetWinId
                ? "松开合并到此窗口"
                : draggingTab.outsideSource
                  ? "松开拆分为独立悬浮窗"
                  : "拖到窗口外拆分"}
            </span>
          </div>
        )}

        {/* Floating Inspector Window (when popped out) */}
        {inspectorFloating && (
          <FloatingWorkbenchWindow
            title="变更 · 工具 · 记忆"
            subtitle={activeProject?.name ?? null}
            rect={inspectorFloatRect}
            onBringToFront={() =>
              setInspectorFloatRect((prev) => ({ ...prev, zIndex: nextZ() }))
            }
            onChangeRect={(patch) =>
              setInspectorFloatRect((prev) => ({ ...prev, ...patch }))
            }
            dockLabel="停靠回右侧栏"
            onDockBack={() => setInspectorFloating(false)}
            onClose={() => {
              setInspectorFloating(false);
              setState((prev) => ({
                ...prev,
                prefs: { ...prev.prefs, showInspector: false },
              }));
            }}
          >
            {inspectorNode}
          </FloatingWorkbenchWindow>
        )}
      </div>

      {/* Right-Click Context Menu for Split / Float / Close */}
      <ContextMenu menu={paneCtxMenu} onClose={() => setPaneCtxMenu(null)} />
    </div>
  );
}

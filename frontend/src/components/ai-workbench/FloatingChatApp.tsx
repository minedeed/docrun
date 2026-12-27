import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import {
  Copy,
  GripHorizontal,
  Layers,
  Loader2,
  Minus,
  PanelRight,
  PictureInPicture2,
  Pin,
  PinOff,
  Square,
  X,
} from "lucide-react";
import {
  aiWbCancelThread,
  aiWbCliQuota,
  aiWbCloseFloatingWindow,
  aiWbConnectThread,
  aiWbDisconnectThread,
  aiWbDockThreadToMain,
  aiWbLoadState,
  aiWbMarkStandbyReady,
  aiWbOpenFloatingWindow,
  aiWbPatchState,
  aiWbReadContextFile,
  aiWbRespondPermission,
  aiWbRevealFloatingWindow,
  aiWbSendPrompt,
  aiWbSetAutoApprove,
  aiWbSetConfigOption,
  aiWbSetMode,
  aiWbShowMainWindow,
  aiWbTakeFloatingBootstrap,
  aiWbThreadStatus,
  emitFloatingDragState,
  onAiWorkbenchEvent,
  onAiWorkbenchStateChanged,
  onBindFloatingWindow,
  onFloatingDragState,
  openDefaultVault,
  readVaultNote,
  toggleWindowMaximize,
  type AcpEvent,
  type AiPromptImage,
  type CliQuotaSnapshot,
  type FloatingDragPayload,
  type RemoteSshConfig,
  type WorkbenchThreadStatus,
} from "../../lib/ipc";
import {
  applyAcpEventBatchToTurns,
  applyAcpEventToTurns,
  mapPendingPermissionSnapshots,
  reconcileActiveTurnSnapshot,
  resolveStreamingTargetTurnId,
  type AcpChatTurn,
  type AcpPendingPermission,
  type AcpTurnImage,
} from "../../lib/acpHelpers";
import {
  areRemoteSshConfigsEqual,
  buildRemoteSshKey,
  buildSessionContinuityPreamble,
  buildThreadAutoConnectKey,
  buildWorkbenchPrompt,
  compactThreadForPersistence,
  createEmptyWorkbenchState,
  dequeueTaskForThread,
  deriveThreadTitle,
  detachThreadFromFloatingWindow,
  enqueueTaskForThread,
  FULL_AUTO_MODE_VALUE,
  getFloatingWindowThreadIds,
  isProviderAutoConnectable,
  mergeFloatingChatWindows,
  mergeThreadsPreservingLiveTurns,
  moveQueuedTaskUp,
  moveThreadBetweenFloatingWindows,
  parsePersistedWorkbenchState,
  removeQueuedTaskById,
  removeThreadFromFloatingWindow,
  shouldAutoContinueQueuedTasks,
  WORKBENCH_MODE_LABELS,
  type AiContextAttachment,
  type AiMemoryItem,
  type AiProject,
  type AiThread,
  type AiWorkbenchPersistedState,
  type PersistedFloatingChat,
  type QueuedWorkbenchTask,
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

export default function FloatingChatApp({
  initialWindowId,
}: {
  initialWindowId: string | null;
}) {
  const [bound, setBound] = useState<{
    winId: string;
    bootstrapJson: string | null;
  } | null>(() =>
    initialWindowId ? { winId: initialWindowId, bootstrapJson: null } : null
  );

  useEffect(() => {
    if (initialWindowId) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void onBindFloatingWindow(({ winId, bootstrapJson }) => {
      if (cancelled || !winId) return;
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
      setBound({ winId, bootstrapJson: bootstrapJson ?? null });
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
      void aiWbMarkStandbyReady().catch(() => {});
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [initialWindowId]);

  if (!bound) {
    return (
      <div className="h-screen w-screen rounded-2xl bg-slate-950 ring-1 ring-inset ring-slate-800/80" />
    );
  }

  return (
    <FloatingChatAppInner
      key={bound.winId}
      windowId={bound.winId}
      initialBootstrapJson={bound.bootstrapJson}
    />
  );
}

function FloatingChatAppInner({
  windowId,
  initialBootstrapJson,
}: {
  windowId: string;
  initialBootstrapJson: string | null;
}) {
  const initialParsed = useMemo(
    () =>
      initialBootstrapJson
        ? parsePersistedWorkbenchState(initialBootstrapJson)
        : null,
    [initialBootstrapJson]
  );
  const [state, setState] = useState<AiWorkbenchPersistedState>(
    () => initialParsed ?? createEmptyWorkbenchState()
  );
  const [hydrated, setHydrated] = useState<boolean>(() => Boolean(initialParsed));
  const [vaultNotes, setVaultNotes] = useState<VaultNoteRef[]>([]);
  const [cliQuotaByKey, setCliQuotaByKey] = useState<
    Record<string, CliQuotaSnapshot>
  >({});
  const [cliQuotaLoadingKey, setCliQuotaLoadingKey] = useState<string | null>(
    null
  );
  const lastQuotaFetchAtRef = useRef<Record<string, number>>({});
  const quotaInFlightRef = useRef<Set<string>>(new Set());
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
  const runtimeMapRef = useRef(runtimeMap);
  runtimeMapRef.current = runtimeMap;
  const connectPromiseByThreadRef = useRef<
    Record<string, Promise<WorkbenchThreadStatus | null>>
  >({});
  const manuallyDisconnectedRef = useRef<Set<string>>(new Set());
  const manualStopByThreadRef = useRef<Set<string>>(new Set());
  const autoConnectAttemptedRef = useRef<Set<string>>(new Set());
  const sendingPromptByThreadRef = useRef<Set<string>>(new Set());
  const dispatchedQueuedTaskIdsRef = useRef<Set<string>>(new Set());
  const drainTimerByThreadRef = useRef<Record<string, number>>({});
  const drainQueuedTaskRef = useRef<
    (
      threadId: string,
      opts?: { stopReason?: string | null; error?: string | null; force?: boolean; taskId?: string }
    ) => void
  >(() => {});
  const hydratedRef = useRef(Boolean(initialParsed));
  const revealedRef = useRef(false);

  // Reveal the native floating window right after React commits & flushes the bound chat layout
  // so Wayland/WebKitGTK never flashes an unpainted black box before the first frame renders.
  useLayoutEffect(() => {
    if (!hydrated || revealedRef.current) return;
    void document.documentElement.offsetHeight;
    const timer = window.setTimeout(() => {
      if (revealedRef.current) return;
      revealedRef.current = true;
      void aiWbRevealFloatingWindow().catch(() => {});
    }, 24);
    return () => window.clearTimeout(timer);
  }, [hydrated]);
  const activeDragRef = useRef<FloatingDragPayload | null>(null);
  const activeTurnIdByThreadRef = useRef<Record<string, string | null>>({});
  const lastAppliedSeqByThreadRef = useRef<Record<string, number>>({});
  const hydratedSnapshotSeqByThreadRef = useRef<Record<string, number>>({});
  const recentEventsByThreadRef = useRef<
    Record<string, Array<{ seq: number; event: AcpEvent }>>
  >({});
  const pendingStreamEventsByThreadRef = useRef<Record<string, AcpEvent[]>>({});
  const streamFlushTimerRef = useRef<number | null>(null);
  const hydratedCliSessionsRef = useRef<Set<string>>(new Set());
  const dragCounterRef = useRef(0);
  const lastMaximizeToggleAtRef = useRef(0);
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

  const handleToggleMaximize = useCallback(() => {
    const now = Date.now();
    if (now - lastMaximizeToggleAtRef.current < 220) return;
    lastMaximizeToggleAtRef.current = now;

    void toggleWindowMaximize()
      .then((next) => {
        setWindowMaximized(next);
        window.requestAnimationFrame(() => {
          window.dispatchEvent(new Event("resize"));
        });
      })
      .catch(() => {
        const win = getCurrentWindow();
        void win
          .toggleMaximize()
          .then(() => win.isMaximized())
          .then((m) => setWindowMaximized(m))
          .catch(() => {});
      });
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
      setState((prev) => {
        if (!hydratedRef.current) return parsed;
        const streamingIds = new Set(
          Object.entries(runtimeMapRef.current)
            .filter(([, rt]) => Boolean(rt?.streaming))
            .map(([tid]) => tid)
        );
        return {
          ...parsed,
          threads: mergeThreadsPreservingLiveTurns(
            prev.threads,
            parsed.threads,
            activeTurnIdByThreadRef.current,
            streamingIds
          ),
        };
      });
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
    // Fast path: already hydrated synchronously from standby bind bootstrap payload
    if (hydratedRef.current) return;
    let cancelled = false;
    void (async () => {
      // Fallback fast path: check Rust in-memory bootstrap cache before touching disk
      const memRaw = await aiWbTakeFloatingBootstrap(windowId).catch(() => null);
      if (cancelled) return;
      if (memRaw) {
        const parsed = parsePersistedWorkbenchState(memRaw);
        stateRef.current = parsed;
        setState(parsed);
        hydratedRef.current = true;
        setHydrated(true);
        return;
      }
      await reloadStateFromDisk();
    })();
    return () => {
      cancelled = true;
    };
  }, [windowId, reloadStateFromDisk]);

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
        const curWin = (stateRef.current.floatingChats ?? []).find(
          (w) => w.id === windowId
        );
        const curThread = curWin
          ? stateRef.current.threads.find((t) => t.id === curWin.threadId)
          : undefined;
        const nextFloats = (stateRef.current.floatingChats ?? []).filter(
          (w) => w.id !== windowId
        );
        await aiWbPatchState({
          floatingChats: nextFloats,
          ...(curThread
            ? { upsertThread: compactThreadForPersistence(curThread) }
            : {}),
        }).catch(() => {});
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

  // Load vault notes lazily after idle so popping out a floating window never stalls on vault FS scan
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void openDefaultVault()
        .then((v) => {
          if (!cancelled && v?.entries) {
            setVaultNotes(flattenVaultNotes(v.entries as never));
          }
        })
        .catch(() => {});
    }, 2200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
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

  // Reconcile backend live session status (streaming progress, active turn snapshot & pending permissions)
  const applyLiveThreadStatus = useCallback(
    (tid: string, st: WorkbenchThreadStatus) => {
      if (st.has_sent_prompt) {
        hydratedCliSessionsRef.current.add(tid);
      }
      const snap = st.active_turn ?? null;
      let effectiveStreaming = Boolean(st.connected && st.streaming);

      if (snap) {
        const hasThreadLoaded = stateRef.current.threads.some(
          (t) => t.id === tid
        );
        const prevHydratedSeq =
          hydratedSnapshotSeqByThreadRef.current[tid] ?? 0;
        if (hasThreadLoaded && snap.seq > prevHydratedSeq) {
          hydratedSnapshotSeqByThreadRef.current[tid] = snap.seq;
          const buffered = (recentEventsByThreadRef.current[tid] ?? [])
            .filter((entry) => entry.seq > snap.seq)
            .sort((a, b) => a.seq - b.seq);

          let maxSeq = snap.seq;
          let targetTurnId =
            snap.turn_id ?? activeTurnIdByThreadRef.current[tid] ?? null;
          if (snap.streaming && targetTurnId) {
            activeTurnIdByThreadRef.current[tid] = targetTurnId;
          } else if (
            !snap.streaming &&
            activeTurnIdByThreadRef.current[tid] === snap.turn_id
          ) {
            activeTurnIdByThreadRef.current[tid] = null;
          }

          for (const entry of buffered) {
            maxSeq = Math.max(maxSeq, entry.seq);
            if (entry.event.kind === "prompt_started") {
              effectiveStreaming = true;
              targetTurnId = entry.event.turn_id ?? targetTurnId;
              if (targetTurnId) {
                activeTurnIdByThreadRef.current[tid] = targetTurnId;
              }
            } else if (entry.event.kind === "prompt_finished") {
              effectiveStreaming = false;
              activeTurnIdByThreadRef.current[tid] = null;
            }
          }

          lastAppliedSeqByThreadRef.current[tid] = Math.max(
            lastAppliedSeqByThreadRef.current[tid] ?? 0,
            maxSeq
          );

          setState((prev) => ({
            ...prev,
            threads: prev.threads.map((t) => {
              if (t.id !== tid) return t;
              let nextTurns = reconcileActiveTurnSnapshot(t.turns, snap);
              let replayTarget = resolveStreamingTargetTurnId(
                nextTurns,
                snap.turn_id ?? activeTurnIdByThreadRef.current[tid]
              );
              for (const entry of buffered) {
                if (entry.event.kind === "prompt_started") {
                  replayTarget = entry.event.turn_id ?? replayTarget;
                } else if (
                  entry.event.kind === "message_chunk" ||
                  entry.event.kind === "thought_chunk" ||
                  entry.event.kind === "tool_call"
                ) {
                  replayTarget = resolveStreamingTargetTurnId(
                    nextTurns,
                    replayTarget
                  );
                  if (replayTarget) {
                    nextTurns = applyAcpEventToTurns(
                      nextTurns,
                      replayTarget,
                      entry.event
                    );
                  }
                }
              }
              return {
                ...t,
                turns: nextTurns,
                updatedAt: Date.now(),
              };
            }),
          }));
        } else if (snap.streaming && snap.turn_id) {
          activeTurnIdByThreadRef.current[tid] = snap.turn_id;
        }
      } else if (
        !effectiveStreaming &&
        !sendingPromptByThreadRef.current.has(tid)
      ) {
        activeTurnIdByThreadRef.current[tid] = null;
      }

      setRuntimeMap((prev) => {
        const cur = prev[tid] ?? { pendingPerms: [] };
        return {
          ...prev,
          [tid]: {
            ...cur,
            status: st,
            connecting: false,
            streaming:
              effectiveStreaming || sendingPromptByThreadRef.current.has(tid),
            pendingPerms: mapPendingPermissionSnapshots(st.pending_permissions),
          },
        };
      });
    },
    []
  );

  const refreshCliQuota = useCallback(
    async (remote?: RemoteSshConfig | null, force = false) => {
      const key = buildRemoteSshKey(remote);
      const now = Date.now();
      if (!force && now - (lastQuotaFetchAtRef.current[key] ?? 0) < 20_000) {
        return;
      }
      if (quotaInFlightRef.current.has(key)) return;
      quotaInFlightRef.current.add(key);
      lastQuotaFetchAtRef.current[key] = now;
      setCliQuotaLoadingKey(key);
      try {
        const snap = await aiWbCliQuota(
          stateRef.current.prefs.customAcpBinary,
          remote ?? null
        );
        setCliQuotaByKey((prev) => ({ ...prev, [key]: snap }));
      } catch {
        // ignore transient quota lookup errors
      } finally {
        quotaInFlightRef.current.delete(key);
        setCliQuotaLoadingKey((cur) => (cur === key ? null : cur));
      }
    },
    []
  );

  // Query live CLI status (including in-flight streaming progress) for all tabs inside this floating window
  useEffect(() => {
    if (!hydrated) return;
    for (const tid of tabs) {
      const th = stateRef.current.threads.find((t) => t.id === tid);
      if (!th) continue;
      void aiWbThreadStatus(tid, th.provider)
        .then((st) => applyLiveThreadStatus(tid, st))
        .catch(() => {});
    }
  }, [hydrated, tabs.join(","), applyLiveThreadStatus]);

  // Subscribe to global streaming ACP events for tabs owned by this floating window (coalesced at ~20fps)
  useEffect(() => {
    let unlisten: (() => void) | undefined;

    const flushPendingStreamEvents = (onlyThreadId?: string) => {
      if (!onlyThreadId && streamFlushTimerRef.current !== null) {
        window.clearTimeout(streamFlushTimerRef.current);
        streamFlushTimerRef.current = null;
      }
      const pendingMap = pendingStreamEventsByThreadRef.current;
      const targetIds = onlyThreadId
        ? pendingMap[onlyThreadId]?.length
          ? [onlyThreadId]
          : []
        : Object.keys(pendingMap).filter((id) => pendingMap[id].length > 0);
      if (targetIds.length === 0) return;

      const batchByThread: Record<string, AcpEvent[]> = {};
      for (const id of targetIds) {
        const list = pendingMap[id];
        if (!list || list.length === 0) continue;
        batchByThread[id] = list;
        delete pendingMap[id];
      }

      // Apply batch synchronously onto `stateRef.current` first so an immediate `prompt_finished`
      // handler in the same tick always persists the complete tail text instead of stale state.
      const baseState = stateRef.current;
      let changed = false;
      const nextThreads = baseState.threads.map((t) => {
        const events = batchByThread[t.id];
        if (!events || events.length === 0) return t;
        const targetTurnId = resolveStreamingTargetTurnId(
          t.turns,
          activeTurnIdByThreadRef.current[t.id]
        );
        if (!targetTurnId) return t;
        if (!activeTurnIdByThreadRef.current[t.id]) {
          activeTurnIdByThreadRef.current[t.id] = targetTurnId;
        }
        const nextTurns = applyAcpEventBatchToTurns(t.turns, targetTurnId, events);
        if (nextTurns === t.turns) return t;
        changed = true;
        return {
          ...t,
          turns: nextTurns,
        };
      });
      if (changed) {
        const nextState = { ...baseState, threads: nextThreads };
        stateRef.current = nextState;
        setState(nextState);
      }

      const curWin = (stateRef.current.floatingChats ?? []).find(
        (w) => w.id === windowId
      );
      setRuntimeMap((prev) => {
        let next = prev;
        for (const id of targetIds) {
          const cur = next[id] ?? { pendingPerms: [] };
          const shouldMarkUnread = Boolean(curWin && curWin.threadId !== id);
          if (cur.streaming && (!shouldMarkUnread || cur.unread)) continue;
          if (next === prev) next = { ...prev };
          next[id] = {
            ...cur,
            streaming: true,
            unread: shouldMarkUnread ? true : cur.unread,
          };
        }
        return next;
      });
    };

    const scheduleStreamFlush = () => {
      if (streamFlushTimerRef.current !== null) return;
      streamFlushTimerRef.current = window.setTimeout(() => {
        streamFlushTimerRef.current = null;
        flushPendingStreamEvents();
      }, 48);
    };

    void onAiWorkbenchEvent(({ thread_id: tid, seq = 0, event: ev }) => {
      // Buffer events even while the window is still hydrating so snapshot+replay never drops a chunk
      if (seq > 0) {
        const buf = recentEventsByThreadRef.current[tid] ?? [];
        buf.push({ seq, event: ev });
        if (buf.length > 200) {
          buf.splice(0, buf.length - 200);
        }
        recentEventsByThreadRef.current[tid] = buf;
      }

      const currentWin = (stateRef.current.floatingChats ?? []).find(
        (w) => w.id === windowId
      );
      if (!currentWin || !getFloatingWindowThreadIds(currentWin).includes(tid)) {
        return;
      }

      if (ev.kind === "prompt_started") {
        if (seq > 0) {
          lastAppliedSeqByThreadRef.current[tid] = Math.max(
            lastAppliedSeqByThreadRef.current[tid] ?? 0,
            seq
          );
        }
        if (ev.turn_id) {
          activeTurnIdByThreadRef.current[tid] = ev.turn_id;
        }
        setRuntimeMap((prev) => ({
          ...prev,
          [tid]: {
            ...(prev[tid] ?? { pendingPerms: [] }),
            streaming: true,
            errorMsg: null,
          },
        }));
      } else if (ev.kind === "prompt_finished") {
        flushPendingStreamEvents(tid);
        if (seq > 0) {
          lastAppliedSeqByThreadRef.current[tid] = Math.max(
            lastAppliedSeqByThreadRef.current[tid] ?? 0,
            seq
          );
        }
        activeTurnIdByThreadRef.current[tid] = null;
        setState((prev) => ({
          ...prev,
          threads: prev.threads.map((t) =>
            t.id === tid ? { ...t, updatedAt: Date.now() } : t
          ),
        }));
        setRuntimeMap((prev) => ({
          ...prev,
          [tid]: {
            ...(prev[tid] ?? { pendingPerms: [] }),
            streaming: false,
            errorMsg: ev.error ?? prev[tid]?.errorMsg ?? null,
          },
        }));
        const finishedThread = stateRef.current.threads.find(
          (t) => t.id === tid
        );
        const finishedProj = finishedThread
          ? stateRef.current.projects.find(
              (p) => p.id === finishedThread.projectId
            )
          : undefined;
        void refreshCliQuota(finishedProj?.remote ?? null, true);
        if (!sendingPromptByThreadRef.current.has(tid)) {
          const latestThread = stateRef.current.threads.find(
            (t) => t.id === tid
          );
          if (latestThread) {
            void aiWbPatchState({
              upsertThread: compactThreadForPersistence({
                ...latestThread,
                updatedAt: Date.now(),
              }),
            }).catch(() => {});
          }
          drainQueuedTaskRef.current(tid, {
            stopReason: ev.stop_reason,
            error: ev.error ?? null,
          });
        }
      } else if (
        ev.kind === "message_chunk" ||
        ev.kind === "thought_chunk" ||
        ev.kind === "tool_call"
      ) {
        if (seq > 0 && seq <= (lastAppliedSeqByThreadRef.current[tid] ?? 0)) {
          return;
        }
        if (seq > 0) {
          lastAppliedSeqByThreadRef.current[tid] = seq;
        }
        const queue = pendingStreamEventsByThreadRef.current[tid];
        if (queue) {
          queue.push(ev);
        } else {
          pendingStreamEventsByThreadRef.current[tid] = [ev];
        }
        scheduleStreamFlush();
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
      } else if (ev.kind === "permission_resolved") {
        setRuntimeMap((prev) => {
          const cur = prev[tid];
          if (!cur) return prev;
          return {
            ...prev,
            [tid]: {
              ...cur,
              pendingPerms: cur.pendingPerms.filter(
                (p) => p.requestId !== ev.request_id
              ),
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

    return () => {
      if (streamFlushTimerRef.current !== null) {
        window.clearTimeout(streamFlushTimerRef.current);
        streamFlushTimerRef.current = null;
      }
      unlisten?.();
    };
  }, [windowId, refreshCliQuota]);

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
      if (!windowMaximized && window.innerWidth < 660) {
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
    [windowId, windowMaximized, showToast]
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
      const bootstrapJson = JSON.stringify({
        version: 1,
        folders: [],
        projects: latest.projects,
        threads: latest.threads
          .filter(
            (t) =>
              t.id === tid || nextFloats.some((fw) => fw.threadId === t.id)
          )
          .map(compactThreadForPersistence),
        activeProjectId: latest.activeProjectId,
        activeThreadId: tid,
        prefs: latest.prefs,
        floatingChats: nextFloats,
      });
      await aiWbOpenFloatingWindow({
        winId: newWinId,
        title: th?.title ?? "悬浮对话",
        width: 540,
        height: 580,
        alwaysOnTop: false,
        bootstrapJson,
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
    const latestActive = stateRef.current.threads.find(
      (t) => t.id === activeThreadId
    );
    const nextFloats = removeThreadFromFloatingWindow(
      stateRef.current.floatingChats ?? [],
      windowId,
      activeThreadId
    );
    setState((prev) => ({ ...prev, floatingChats: nextFloats }));
    await aiWbPatchState({
      floatingChats: nextFloats,
      ...(latestActive
        ? { upsertThread: compactThreadForPersistence(latestActive) }
        : {}),
    }).catch(() => {});
    await aiWbDockThreadToMain(activeThreadId, windowId).catch(() => {});
    if (!nextFloats.some((w) => w.id === windowId)) {
      await getCurrentWindow().destroy().catch(() => {});
    }
  }, [activeThreadId, windowId]);

  // Close entire floating window
  const handleCloseWindow = useCallback(async () => {
    const latestActive = activeThreadId
      ? stateRef.current.threads.find((t) => t.id === activeThreadId)
      : undefined;
    const nextFloats = (stateRef.current.floatingChats ?? []).filter(
      (w) => w.id !== windowId
    );
    setState((prev) => ({ ...prev, floatingChats: nextFloats }));
    await aiWbPatchState({
      floatingChats: nextFloats,
      ...(latestActive
        ? { upsertThread: compactThreadForPersistence(latestActive) }
        : {}),
    }).catch(() => {});
    await getCurrentWindow().destroy().catch(() => {});
  }, [activeThreadId, windowId]);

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
      const th = stateRef.current.threads.find((t) => t.id === tid);
      if (th) {
        void aiWbThreadStatus(tid, th.provider)
          .then((st) => applyLiveThreadStatus(tid, st))
          .catch(() => {});
      }
    },
    [windowId, persistFloatingChats, applyLiveThreadStatus]
  );

  // CLI actions for active thread inside this floating window
  const ensureThreadConnected = useCallback(
    async (
      thread: AiThread,
      project: AiProject
    ): Promise<WorkbenchThreadStatus | null> => {
      const cwd = thread.worktree?.path ?? project.path;
      const effectiveAutoApprove =
        thread.autoApprove ?? stateRef.current.prefs.defaultAutoApprove;
      const existing = runtimeMapRef.current[thread.id]?.status;
      if (
        existing?.connected &&
        existing.cwd === cwd &&
        areRemoteSshConfigsEqual(existing.remote, project.remote) &&
        existing.sandbox === thread.sandbox &&
        existing.provider === thread.provider &&
        existing.auto_approve === effectiveAutoApprove
      ) {
        return existing;
      }

      const inFlight = connectPromiseByThreadRef.current[thread.id];
      if (inFlight) {
        return inFlight;
      }

      const promise = (async (): Promise<WorkbenchThreadStatus | null> => {
        setRuntimeMap((prev) => ({
          ...prev,
          [thread.id]: {
            ...(prev[thread.id] ?? { pendingPerms: [] }),
            connecting: true,
            errorMsg: null,
          },
        }));
        try {
          let st = await aiWbConnectThread({
            threadId: thread.id,
            provider: thread.provider,
            cwd,
            customBinary: stateRef.current.prefs.customAcpBinary,
            sandbox: thread.sandbox,
            autoApprove: effectiveAutoApprove,
            remote: project.remote ?? null,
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
              // ignore unsupported custom mode option
            }
          }
          applyLiveThreadStatus(thread.id, st);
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
        } finally {
          delete connectPromiseByThreadRef.current[thread.id];
        }
      })();

      connectPromiseByThreadRef.current[thread.id] = promise;
      return promise;
    },
    [applyLiveThreadStatus]
  );

  // Auto-connect active floating thread on initialization or tab/config change (never on stream chunks)
  const autoConnectKey = useMemo(() => {
    if (!hydrated || !activeThread || !activeProject) return "";
    const cwd = activeThread.worktree?.path ?? activeProject.path;
    if (!cwd) return "";
    return buildThreadAutoConnectKey(
      activeThread,
      cwd,
      state.prefs.defaultAutoApprove,
      state.prefs.customAcpBinary,
      activeProject.remote
    );
  }, [
    hydrated,
    activeThread?.id,
    activeThread?.provider,
    activeThread?.sandbox,
    activeThread?.autoApprove,
    activeThread?.preferredModeId,
    activeThread?.worktree?.path,
    activeProject?.path,
    activeProject?.remote,
    state.prefs.defaultAutoApprove,
    state.prefs.customAcpBinary,
  ]);

  useEffect(() => {
    if (!hydrated || !autoConnectKey) return;
    const thread = stateRef.current.threads.find((t) => t.id === activeThreadId);
    const project = thread
      ? stateRef.current.projects.find((p) => p.id === thread.projectId)
      : null;
    if (!thread || !project) return;
    if (manuallyDisconnectedRef.current.has(thread.id)) return;
    if (
      !isProviderAutoConnectable(
        thread.provider,
        stateRef.current.prefs.customAcpBinary
      )
    ) {
      return;
    }
    if (autoConnectAttemptedRef.current.has(autoConnectKey)) return;
    autoConnectAttemptedRef.current.add(autoConnectKey);

    void ensureThreadConnected(thread, project);
  }, [hydrated, autoConnectKey, activeThreadId, ensureThreadConnected]);

  const activeRemoteKey = buildRemoteSshKey(activeProject?.remote);
  useEffect(() => {
    if (!hydrated || !activeProject) return;
    void refreshCliQuota(activeProject.remote ?? null, false);
  }, [hydrated, activeRemoteKey, activeProject, refreshCliQuota]);

  const updateThreadQueuedTasks = useCallback(
    (
      threadId: string,
      updater: (prevTasks: QueuedWorkbenchTask[] | undefined) => QueuedWorkbenchTask[]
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
      const currentAtts = attachmentsByThread[threadId] ?? [];
      const hasImages = currentAtts.some(
        (a) => a.kind === "image" && Boolean(a.base64Data)
      );
      const trimmed = rawPrompt.trim();
      if (!trimmed && !hasImages) return;

      const task: QueuedWorkbenchTask = {
        id: makeId("q"),
        prompt: trimmed,
        attachments: currentAtts,
        createdAt: Date.now(),
      };
      setAttachmentsByThread((prev) => ({ ...prev, [threadId]: [] }));
      updateThreadQueuedTasks(threadId, (prevTasks) =>
        enqueueTaskForThread(prevTasks, task)
      );
      showToast("已加入连续任务队列，当前任务完成后自动执行");
    },
    [attachmentsByThread, updateThreadQueuedTasks, showToast]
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

  const handleSendPromptForThread = useCallback(
    async (
      threadId: string,
      rawPrompt: string,
      overrideAttachments?: AiContextAttachment[],
      requeueTaskOnConnectFail?: QueuedWorkbenchTask
    ) => {
      const thread = stateRef.current.threads.find((t) => t.id === threadId);
      if (!thread) return;
      const project = stateRef.current.projects.find(
        (p) => p.id === thread.projectId
      );
      if (!project) return;
      const trimmed = rawPrompt.trim();
      if (
        sendingPromptByThreadRef.current.has(threadId) ||
        runtimeMapRef.current[threadId]?.streaming
      ) {
        if (!overrideAttachments) {
          handleEnqueueTask(threadId, rawPrompt);
        } else if (requeueTaskOnConnectFail) {
          updateThreadQueuedTasks(threadId, (prevTasks) => [
            requeueTaskOnConnectFail,
            ...(prevTasks ?? []),
          ]);
        }
        return;
      }
      const currentAtts =
        overrideAttachments ?? attachmentsByThread[threadId] ?? [];
      const hasImages = currentAtts.some(
        (a) => a.kind === "image" && Boolean(a.base64Data)
      );
      if (!trimmed && !hasImages) return;

      sendingPromptByThreadRef.current.add(threadId);
      manuallyDisconnectedRef.current.delete(threadId);
      manualStopByThreadRef.current.delete(threadId);

      const cwd = thread.worktree?.path ?? project.path;
      const hadExistingTurns = thread.turns.length > 0;
      const st = await ensureThreadConnected(thread, project);
      if (!st?.connected) {
        sendingPromptByThreadRef.current.delete(threadId);
        if (requeueTaskOnConnectFail) {
          dispatchedQueuedTaskIdsRef.current.delete(requeueTaskOnConnectFail.id);
          updateThreadQueuedTasks(threadId, (prevTasks) => [
            requeueTaskOnConnectFail,
            ...(prevTasks ?? []).filter(
              (t) => t.id !== requeueTaskOnConnectFail.id
            ),
          ]);
        }
        return;
      }

      const hydratedAtts: AiContextAttachment[] = [];
      const imageAtts: AiContextAttachment[] = [];
      for (const att of currentAtts) {
        if (att.kind === "image") {
          if (att.base64Data) {
            imageAtts.push(att);
          }
          continue;
        }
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
            const content = await aiWbReadContextFile(
              cwd,
              att.relPath,
              48 * 1024,
              project.remote
            );
            hydratedAtts.push({ ...att, content });
          } catch {
            hydratedAtts.push(att);
          }
        }
      }

      let sessionPreamble = "";
      if (!st.has_sent_prompt && !hydratedCliSessionsRef.current.has(threadId)) {
        sessionPreamble = buildSessionContinuityPreamble(
          project.memories ?? [],
          hadExistingTurns ? thread.turns : []
        );
        hydratedCliSessionsRef.current.add(threadId);
      } else {
        hydratedCliSessionsRef.current.add(threadId);
      }

      const assembledPrompt = buildWorkbenchPrompt(
        trimmed,
        [...hydratedAtts, ...imageAtts],
        sessionPreamble
      );
      const turnImages: AcpTurnImage[] = imageAtts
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
      const imagesPayload: AiPromptImage[] = imageAtts
        .filter((img) => Boolean(img.base64Data))
        .map((img) => ({
          data: img.base64Data!,
          mimeType: img.mimeType ?? "image/png",
        }));

      const userTurn: AcpChatTurn = {
        id: makeId("u"),
        role: "user",
        content: trimmed,
        noteAttached:
          hydratedAtts.length > 0
            ? hydratedAtts.map((a) => a.label).join(" · ")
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

      const latestThreadBeforeSend =
        stateRef.current.threads.find((t) => t.id === threadId) ?? thread;
      const nextTitle =
        !latestThreadBeforeSend.titleCustomized &&
        latestThreadBeforeSend.turns.length === 0
          ? trimmed
            ? deriveThreadTitle(trimmed)
            : turnImages.length > 0
              ? "图片分析"
              : "新对话"
          : latestThreadBeforeSend.title;

      const updatedBeforeSend: AiThread = {
        ...latestThreadBeforeSend,
        title: nextTitle,
        turns: [...latestThreadBeforeSend.turns, userTurn, assistantTurn],
        queuedTasks: removeQueuedTaskById(
          latestThreadBeforeSend.queuedTasks,
          requeueTaskOnConnectFail?.id
        ),
        updatedAt: Date.now(),
      };

      const nextStateBeforeSend: AiWorkbenchPersistedState = {
        ...stateRef.current,
        threads: stateRef.current.threads.map((t) =>
          t.id === threadId ? updatedBeforeSend : t
        ),
      };
      stateRef.current = nextStateBeforeSend;
      setState(nextStateBeforeSend);
      void aiWbPatchState({
        upsertThread: compactThreadForPersistence(updatedBeforeSend),
      }).catch(() => {});

      if (!overrideAttachments) {
        setAttachmentsByThread((prev) => ({ ...prev, [threadId]: [] }));
      }
      setRuntimeMap((prev) => ({
        ...prev,
        [threadId]: {
          ...(prev[threadId] ?? { pendingPerms: [] }),
          streaming: true,
          errorMsg: null,
        },
      }));

      let finishStopReason: string | null = null;
      let finishError: string | null = null;
      try {
        const res = await aiWbSendPrompt(
          threadId,
          assembledPrompt,
          imagesPayload,
          assistantTurnId
        );
        finishStopReason = res?.stop_reason ?? "end_turn";
        const latestThread = stateRef.current.threads.find(
          (t) => t.id === threadId
        );
        if (latestThread) {
          void aiWbPatchState({
            upsertThread: compactThreadForPersistence({
              ...latestThread,
              updatedAt: Date.now(),
            }),
          }).catch(() => {});
        }
      } catch (err) {
        finishError = String(err);
        const latestThread = stateRef.current.threads.find(
          (t) => t.id === threadId
        );
        if (latestThread) {
          void aiWbPatchState({
            upsertThread: compactThreadForPersistence({
              ...latestThread,
              updatedAt: Date.now(),
            }),
          }).catch(() => {});
        }
        setRuntimeMap((prev) => ({
          ...prev,
          [threadId]: {
            ...(prev[threadId] ?? { pendingPerms: [] }),
            errorMsg: finishError,
          },
        }));
      } finally {
        sendingPromptByThreadRef.current.delete(threadId);
        activeTurnIdByThreadRef.current[threadId] = null;
        setRuntimeMap((prev) => ({
          ...prev,
          [threadId]: {
            ...(prev[threadId] ?? { pendingPerms: [] }),
            streaming: false,
          },
        }));
        drainQueuedTaskRef.current(threadId, {
          stopReason: finishStopReason,
          error: finishError,
        });
      }
    },
    [
      ensureThreadConnected,
      attachmentsByThread,
      handleEnqueueTask,
      updateThreadQueuedTasks,
    ]
  );

  const handleSendPrompt = useCallback(
    async (rawPrompt: string) => {
      if (!activeThread) return;
      await handleSendPromptForThread(activeThread.id, rawPrompt);
    },
    [activeThread, handleSendPromptForThread]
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
      const runNow = () => {
        delete drainTimerByThreadRef.current[threadId];
        const wasManuallyStopped = manualStopByThreadRef.current.has(threadId);
        if (wasManuallyStopped) {
          manualStopByThreadRef.current.delete(threadId);
        }
        const currentWin = (stateRef.current.floatingChats ?? []).find(
          (w) => w.id === windowId
        );
        if (
          !currentWin ||
          !getFloatingWindowThreadIds(currentWin).includes(threadId)
        ) {
          return;
        }
        if (
          sendingPromptByThreadRef.current.has(threadId) ||
          runtimeMapRef.current[threadId]?.streaming
        ) {
          return;
        }
        const curThread = stateRef.current.threads.find(
          (t) => t.id === threadId
        );
        const rawQueued = curThread?.queuedTasks ?? [];
        const queued = rawQueued.filter(
          (t) => !dispatchedQueuedTaskIdsRef.current.has(t.id)
        );
        if (queued.length !== rawQueued.length) {
          updateThreadQueuedTasks(threadId, () => queued);
        }
        if (queued.length === 0) return;

        if (
          !opts?.force &&
          !shouldAutoContinueQueuedTasks(
            opts?.stopReason,
            opts?.error,
            wasManuallyStopped
          )
        ) {
          showToast(
            `已暂停连续队列（剩余 ${queued.length} 条任务，可点击「继续」恢复）`
          );
          return;
        }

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
        void handleSendPromptForThread(
          threadId,
          picked.prompt,
          picked.attachments,
          picked
        );
      };

      if (opts?.force) {
        runNow();
      } else {
        drainTimerByThreadRef.current[threadId] = window.setTimeout(runNow, 90);
      }
    },
    [windowId, handleSendPromptForThread, showToast, updateThreadQueuedTasks]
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

  const handleSelectPermissionMode = useCallback(
    async (selectedValue: string) => {
      if (!activeThread) return;
      const tid = activeThread.id;
      const isFullAuto = selectedValue === FULL_AUTO_MODE_VALUE;
      const nextPreferredMode = isFullAuto ? "default" : selectedValue;
      const wasAutoApprove =
        activeThread.autoApprove ?? stateRef.current.prefs.defaultAutoApprove;

      const updatedThread: AiThread = {
        ...activeThread,
        autoApprove: isFullAuto,
        preferredModeId: nextPreferredMode,
      };
      if (activeProject && wasAutoApprove && !isFullAuto) {
        const cwd = updatedThread.worktree?.path ?? activeProject.path;
        autoConnectAttemptedRef.current.add(
          buildThreadAutoConnectKey(
            updatedThread,
            cwd,
            stateRef.current.prefs.defaultAutoApprove,
            stateRef.current.prefs.customAcpBinary,
            activeProject.remote
          )
        );
      }
      setState((prev) => ({
        ...prev,
        threads: prev.threads.map((t) => (t.id === tid ? updatedThread : t)),
      }));
      void aiWbPatchState({
        upsertThread: compactThreadForPersistence(updatedThread),
        defaultAutoApprove: isFullAuto,
      }).catch(() => {});

      const liveStatus = runtimeMap[tid]?.status;
      const modeCfg = liveStatus?.config_options.find(
        (c) => c.category === "mode" || c.id === "mode"
      );

      const applyLiveAcpMode = async (modeId: string) => {
        if (modeCfg) {
          const opts = await aiWbSetConfigOption(tid, modeCfg.id, modeId);
          setRuntimeMap((prev) => {
            const cur = prev[tid];
            if (!cur?.status) return prev;
            return {
              ...prev,
              [tid]: {
                ...cur,
                status: {
                  ...cur.status,
                  config_options:
                    opts.length > 0 ? opts : cur.status.config_options,
                  current_mode_id: modeId,
                },
              },
            };
          });
        } else {
          await aiWbSetMode(tid, modeId);
          setRuntimeMap((prev) => {
            const cur = prev[tid];
            if (!cur?.status) return prev;
            return {
              ...prev,
              [tid]: {
                ...cur,
                status: { ...cur.status, current_mode_id: modeId },
              },
            };
          });
        }
      };

      try {
        if (isFullAuto) {
          await aiWbSetAutoApprove(tid, true);
          if (liveStatus?.connected && liveStatus.current_mode_id === "plan") {
            await applyLiveAcpMode("default").catch(() => {});
          }
          setRuntimeMap((prev) => {
            const cur = prev[tid];
            if (!cur?.status) return prev;
            return {
              ...prev,
              [tid]: {
                ...cur,
                pendingPerms: [],
                status: { ...cur.status, auto_approve: true },
              },
            };
          });
          showToast("已切换为全自动审批");
          return;
        }

        let disconnected = false;
        if (wasAutoApprove) {
          disconnected = await aiWbSetAutoApprove(tid, false);
        }
        if (disconnected) {
          setRuntimeMap((prev) => {
            const cur = prev[tid];
            if (!cur?.status) return prev;
            return {
              ...prev,
              [tid]: {
                ...cur,
                status: {
                  ...cur.status,
                  auto_approve: false,
                  connected: false,
                  current_mode_id: nextPreferredMode,
                },
              },
            };
          });
        } else if (liveStatus?.connected) {
          await applyLiveAcpMode(nextPreferredMode);
          setRuntimeMap((prev) => {
            const cur = prev[tid];
            if (!cur?.status) return prev;
            return {
              ...prev,
              [tid]: {
                ...cur,
                status: { ...cur.status, auto_approve: false },
              },
            };
          });
        }
        const label =
          WORKBENCH_MODE_LABELS[nextPreferredMode] ?? nextPreferredMode;
        if (disconnected && activeProject) {
          manuallyDisconnectedRef.current.delete(tid);
          void ensureThreadConnected(updatedThread, activeProject);
        }
        showToast(
          disconnected
            ? `已切换为「${label}」，正在重新连接 CLI…`
            : `已切换为「${label}」`
        );
      } catch (err) {
        showToast(`切换审批模式失败: ${String(err)}`);
      }
    },
    [activeThread, activeProject, runtimeMap, ensureThreadConnected, showToast]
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
        void handleSelectPermissionMode("plan");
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
    [activeThread, handleSendPrompt, handleSelectPermissionMode]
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
      className={`relative flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100 ${
        windowMaximized ? "rounded-none" : "rounded-2xl"
      } ${
        isDragOver
          ? "ring-2 ring-inset ring-sky-400/80"
          : windowMaximized
            ? ""
            : "ring-1 ring-inset ring-slate-800/80"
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
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            if (e.detail === 2) {
              e.preventDefault();
              handleToggleMaximize();
              return;
            }
            if (e.detail === 1) {
              void getCurrentWindow().startDragging();
            }
          }}
          onDoubleClick={() => handleToggleMaximize()}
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

          <div className="ml-0.5 flex shrink-0 items-center gap-0.5 border-l border-slate-800/80 pl-1">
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
              onClick={() => handleToggleMaximize()}
              className="rounded p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              title={windowMaximized ? "还原窗口" : "最大化窗口"}
            >
              {windowMaximized ? (
                <Copy className="h-3 w-3" />
              ) : (
                <Square className="h-3 w-3" />
              )}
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
                onConnect={() => {
                  manuallyDisconnectedRef.current.delete(activeThread.id);
                  void ensureThreadConnected(activeThread, activeProject);
                }}
                onDisconnect={() => {
                  manuallyDisconnectedRef.current.add(activeThread.id);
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
                onEnableAutoApproveNow={() =>
                  void handleSelectPermissionMode(FULL_AUTO_MODE_VALUE)
                }
                onInsertToNote={() => void aiWbShowMainWindow(false)}
                onCreateNote={() => void aiWbShowMainWindow(false)}
                onSaveMemory={handleSaveMemory}
                onAddProject={() => void aiWbShowMainWindow(true)}
              />

              <WorkbenchComposer
                cwd={cwd}
                remote={activeProject.remote}
                status={rt.status ?? null}
                usage={activeThread.usage ?? null}
                cliQuota={
                  cliQuotaByKey[buildRemoteSshKey(activeProject.remote)] ?? null
                }
                cliQuotaLoading={
                  cliQuotaLoadingKey ===
                  buildRemoteSshKey(activeProject.remote)
                }
                onRefreshCliQuota={() =>
                  void refreshCliQuota(activeProject.remote ?? null, true)
                }
                streaming={Boolean(rt.streaming)}
                connecting={Boolean(rt.connecting)}
                sandbox={activeThread.sandbox}
                autoApprove={
                  activeThread.autoApprove ?? state.prefs.defaultAutoApprove
                }
                preferredModeId={activeThread.preferredModeId}
                vaultNotes={vaultNotes}
                attachments={attachmentsByThread[activeThread.id] ?? []}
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
                onSend={(p) => void handleSendPrompt(p)}
                onQueueTask={(p) => handleEnqueueTask(activeThread.id, p)}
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
                  void aiWbPatchState({
                    upsertThread: compactThreadForPersistence(updated),
                  }).catch(() => {});
                  showToast(
                    nextSandbox
                      ? "已启用沙箱（重新连接后生效）"
                      : "已关闭沙箱（重新连接后生效）"
                  );
                }}
                onSelectPermissionMode={(val) =>
                  void handleSelectPermissionMode(val)
                }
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
      {!windowMaximized && (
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
      )}

      {/* Transient Toast */}
      {toast && (
        <div className="pointer-events-none fixed bottom-3 left-1/2 z-50 -translate-x-1/2 rounded-full border border-slate-700 bg-slate-900/95 px-3 py-1 text-[11px] text-slate-200 shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}

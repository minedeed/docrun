import { lazy, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeft,
  BookOpen,
  BookPlus,
  Calendar,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Ellipsis,
  FilePlus2,
  FileText,
  FileUp,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GitCompare,
  Hash,
  History,
  LayoutTemplate,
  Link2,
  ListTree,
  Network,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Rss,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import CommandPalette, { type PaletteAction } from "./components/CommandPalette";
import ContextMenu, {
  type ContextMenuItem,
  type ContextMenuState,
} from "./components/ContextMenu";
import type { EncodeDecodeTab } from "./components/EncodeDecodeModal";
import MarkdownEditor, {
  type EditorMode,
  type EditorSelectionActions,
} from "./components/MarkdownEditor";
import ReaderPane, { type ReaderJumpTarget } from "./components/ReaderPane";
import type { WorkbenchTab } from "./components/TextWorkbenchModal";
import TitleBar, { type WorkspaceViewMode } from "./components/TitleBar";
import {
  getAutoCheckUpdateEnabled,
  UpdateAvailableModal,
} from "./components/UpdatePanel";

import TtsPlayerBar from "./components/TtsPlayerBar";
import LookupPopover from "./components/LookupPopover";
import ImageLightbox, {
  onGlobalImageLightbox,
  type ImageLightboxPayload,
} from "./components/ImageLightbox";
import { ttsController } from "./lib/tts";
import {
  getCachedSecret,
  hydrateAndMigrateSecrets,
  saveSecret,
  SECRET_KEYS,
} from "./lib/secureStore";

const AiAssistantModal = lazy(() => import("./components/AiAssistantModal"));
const AiWorkbenchView = lazy(
  () => import("./components/ai-workbench/AiWorkbenchView")
);
const MobileRemoteWorkbench = lazy(
  () => import("./components/ai-workbench/MobileRemoteWorkbench")
);
const CalendarStatsModal = lazy(() => import("./components/CalendarStatsModal"));
const FlashcardsModal = lazy(() => import("./components/FlashcardsModal"));
const CompanionModal = lazy(() => import("./components/CompanionModal"));
const CsvEditorModal = lazy(() => import("./components/CsvEditorModal"));
const DiffCompareModal = lazy(() => import("./components/DiffCompareModal"));
const EncodeDecodeModal = lazy(() => import("./components/EncodeDecodeModal"));
const GlobalReplaceModal = lazy(() => import("./components/GlobalReplaceModal"));
const HighlightsHubModal = lazy(() => import("./components/HighlightsHubModal"));
const HistoryTrashModal = lazy(() => import("./components/HistoryTrashModal"));
const KnowledgeGraphModal = lazy(() => import("./components/KnowledgeGraphModal"));
const LargeFileModal = lazy(() => import("./components/LargeFileModal"));
const MacroModal = lazy(() => import("./components/MacroModal"));
const SettingsModal = lazy(() => import("./components/SettingsModal"));
const TemplatesModal = lazy(() => import("./components/TemplatesModal"));
const TextWorkbenchModal = lazy(() => import("./components/TextWorkbenchModal"));
import { getToolchainGuide } from "./lib/diagnostics";
import {
  dumpBase64TextToBinaryFile,
  pickBinaryFileAsBase64,
} from "./lib/encodeDecodeActions";
import { useT } from "./lib/i18n";
import { loadSavedMacros, runJsMacro } from "./lib/macros";
import {
  matchesShortcut,
  stepUiZoom,
  UI_ZOOM_DEFAULT,
} from "./lib/settings";
import {
  APP_THEMES,
  isEinkEdition,
  syncSystemBarsWithTheme,
} from "./lib/themes";
import {
  createLongPressHandlers,
  type ContextPointEvent,
} from "./lib/touch";
import {
  parsePersistedWorkbenchState,
  pickStartupPrewarmThread,
  removeThreadFromFloatingWindow,
} from "./lib/aiWorkbenchHelpers";
import {
  exportNoteAsHtml,
  exportNoteAsMarkdown,
  exportNoteAsPdf,
} from "./lib/exporter";
import {
  aiWbCloseFloatingWindow,
  aiWbConnectThread,
  aiWbDockThreadToMain,
  aiWbLoadState,
  aiWbPatchState,
  aiWbSetConfigOption,
  aiWbSetMode,
  appCheckUpdate,
  consumeAndroidPendingIntent,
  createVaultNote,
  deleteVaultNote,
  ebookDeleteBook,
  ebookImportBytes,
  ebookImportFile,
  ebookListBooks,
  emitFloatingDragState,
  fetchAppStatus,
  fetchRunners,
  flushVaultSaves,
  getLaunchOpenFiles,
  isAiWorkbenchDesktopSupported,
  isMobilePlatform,
  isTauriRuntime,
  listenOpenFiles,
  listenVaultChanged,
  onAndroidIntent,
  onFloatingDragState,
  onRemoteLinkClientStatus,
  onRemoteLinkHostStatus,
  onRemoteLinkPairRequest,
  onTrayOpenAi,
  openDefaultVault,
  remoteLinkClientStatus,
  remoteLinkHostRespondApproval,
  remoteLinkHostStatus,
  type FloatingDragPayload,
  type PendingPairApproval,
  type RemoteClientStatus,
  type RemoteHostStatus,
  openExternalUrl,
  pickAndImportBookToShelf,
  pickAndOpenVault,
  pickImportMarkdownFiles,
  pickLocalMarkdownFile,
  readLocalTextFile,
  readVaultNote,
  readerLoadArticle,
  refreshVault,
  renameVaultNote,
  rssListState,
  rssMarkRead,
  rssRefreshAll,
  rssRefreshFeed,
  rssSubscribe,
  rssUnsubscribe,
  saveVaultAttachmentFromPath,
  setAndroidImmersiveFullscreen,
  vaultBaiduSync,
  vaultCreateBackup,
  vaultCreateFolder,
  vaultDeleteFolder,
  vaultGetBacklinks,
  vaultGitStatus,
  vaultGitSync,
  vaultListSyncConflicts,
  vaultListTags,
  vaultRenameFolder,
  vaultResolveWikilink,
  vaultS3Sync,
  vaultWebdavSync,
  writeLocalTextFile,
  writeVaultNote,
  type AndroidIncomingIntent,
  type AppUpdateInfo,
  type BacklinkItem,
  type BaiduPanConfig,
  type EbookBookMeta,
  type NoteEntry,
  type RssItem,
  type RssState,
  type S3BackupConfig,
  type SyncConflictPair,
  type TagSummary,
  type UnifiedHighlightItem,
  type VaultAttachmentMeta,
  type WebDavConfig,
} from "./lib/ipc";
import { extractOutline } from "./lib/markdown";
import { CURATED_RSS_PRESETS } from "./lib/rssPresets";
import { installAndroidBackHandling } from "./lib/androidBack";
import { BackPriority, useBackHandler } from "./lib/backStack";
import { useIsCompactLayout } from "./lib/useCompactLayout";
import { useDocRunStore } from "./store/docrunStore";

import HelpAndToolchainModals from "./components/HelpAndToolchainModals";
import StatusBar from "./components/StatusBar";
import {
  filterTreeBySet,
  findFirstNote,
  flattenNotes,
  formatRssRelativeTime,
  formatTodayDate,
  getNoteDisplayName,
  isEbookExt,
  isExternalNotePath,
  isMarkdownLikeExt,
  resolveVaultRelPathIfInside,
  toExternalNoteKey,
  unwrapExternalNotePath,
  type MobileTab,
} from "./lib/vaultHelpers";

export default function App() {
  const {
    status,
    runners,
    vault,
    activeNotePath,
    codeOutputs,
    appTheme,
    settings,
    setStatus,
    setRunners,
    setVault,
    setActiveNotePath,
    setAppTheme,
  } = useDocRunStore();
  const { t } = useT();

  const [mobileTab, setMobileTab] = useState<MobileTab>(() =>
    isEinkEdition() ? "books" : "files"
  );
  const [mobileImmersiveBook, setMobileImmersiveBook] = useState(false);
  const [fullscreenPane, setFullscreenPane] = useState<null | "editor" | "reader">(
    null
  );
  const fullscreenPaneRef = useRef(fullscreenPane);
  fullscreenPaneRef.current = fullscreenPane;
  const mobileFullscreen = fullscreenPane !== null;

  const toggleEditorFullscreen = useCallback(() => {
    const next = fullscreenPaneRef.current === "editor" ? null : "editor";
    setFullscreenPane(next);
    if (next) {
      showToast("已进入全屏阅读（再次双击或返回退出）");
    }
  }, []);

  const toggleReaderFullscreen = useCallback(() => {
    const next = fullscreenPaneRef.current === "reader" ? null : "reader";
    setFullscreenPane(next);
    if (next) {
      showToast("已进入全屏阅读（再次双击或返回退出）");
    }
  }, []);

  const exitReaderFullscreen = useCallback(() => {
    setFullscreenPane((cur) => (cur === "reader" ? null : cur));
  }, []);

  // Sync Android / DocRun Ink native status & navigation bars with fullscreen reading mode.
  useEffect(() => {
    setAndroidImmersiveFullscreen(mobileFullscreen);
  }, [mobileFullscreen]);

  useEffect(() => {
    return () => setAndroidImmersiveFullscreen(false);
  }, []);

  // Leave fullscreen reading if user switches back to the files list or closes the active note.
  useEffect(() => {
    if (mobileTab === "files") {
      setFullscreenPane(null);
    } else if (fullscreenPane === "editor" && !activeNotePath) {
      setFullscreenPane(null);
    }
  }, [mobileTab, fullscreenPane, activeNotePath]);

  // Allow hardware Escape key (e.g. Bluetooth keyboard on E-Ink / tablet) to exit fullscreen reading.
  useEffect(() => {
    if (!mobileFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFullscreenPane(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileFullscreen]);
  const [dragDropActive, setDragDropActive] = useState(false);
  const [showSidebar, setShowSidebar] = useState(true);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceViewMode>(() => {
    if (typeof localStorage === "undefined") return "editor";
    const saved = localStorage.getItem("docrun_workspace_view_v1");
    return saved === "reader" ? "reader" : "editor";
  });
  const showReader = workspaceView === "reader";
  const setShowReader = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setWorkspaceView((cur) => {
        const curVisible = cur === "reader";
        const target = typeof next === "function" ? next(curVisible) : next;
        return target ? "reader" : "editor";
      });
    },
    []
  );

  // Resizable desktop pane widths (persisted to localStorage)
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    if (typeof localStorage === "undefined") return 256;
    const n = Number(localStorage.getItem("docrun_sidebar_width_v1"));
    return Number.isFinite(n) && n >= 180 && n <= 440 ? n : 256;
  });
  const [aiPanelWidth, setAiPanelWidth] = useState<number>(() => {
    if (typeof localStorage === "undefined") return 400;
    const n = Number(localStorage.getItem("docrun_ai_panel_w_v1"));
    return Number.isFinite(n) && n >= 300 && n <= 720 ? n : 400;
  });
  const [draggingPane, setDraggingPane] = useState<null | "sidebar" | "ai">(
    null
  );
  const mainAreaRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("docrun_workspace_view_v1", workspaceView);
    }
  }, [workspaceView]);

  useEffect(() => {
    if (!draggingPane) return;
    const onMove = (e: MouseEvent) => {
      if (draggingPane === "sidebar") {
        const clamped = Math.max(180, Math.min(440, Math.round(e.clientX)));
        setSidebarWidth(clamped);
        if (typeof localStorage !== "undefined") {
          localStorage.setItem("docrun_sidebar_width_v1", String(clamped));
        }
      } else if (draggingPane === "ai") {
        const clamped = Math.max(
          300,
          Math.min(720, Math.round(window.innerWidth - e.clientX))
        );
        setAiPanelWidth(clamped);
        if (typeof localStorage !== "undefined") {
          localStorage.setItem("docrun_ai_panel_w_v1", String(clamped));
        }
      }
    };
    const onUp = () => setDraggingPane(null);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [draggingPane]);

  const [editorMode, setEditorMode] = useState<EditorMode>(
    settings.defaultEditorMode
  );

  // Dual-document split-pane editor state
  const [splitMode, setSplitMode] = useState(false);
  const [secondaryNotePath, setSecondaryNotePath] = useState<string | null>(null);
  const [secondaryMarkdown, setSecondaryMarkdown] = useState("");
  const [secondarySeedMarkdown, setSecondarySeedMarkdown] = useState("");
  const secondarySaveTimerRef = useRef<number | null>(null);
  const secondaryNoteRef = useRef<string | null>(null);
  secondaryNoteRef.current = secondaryNotePath;

  // Multi-tab open notes
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  const [pinnedNotes, setPinnedNotes] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("docrun_pinned_notes_v1");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const [draggedNotePath, setDraggedNotePath] = useState<string | null>(null);
  const [dragOverDir, setDragOverDir] = useState<string | null>(null);
  const [mobileVaultMoreOpen, setMobileVaultMoreOpen] = useState(false);

  const togglePinNote = useCallback((relPath: string) => {
    setPinnedNotes((prev) => {
      const next = prev.includes(relPath)
        ? prev.filter((p) => p !== relPath)
        : [relPath, ...prev];
      try {
        localStorage.setItem("docrun_pinned_notes_v1", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Left sidebar view switcher ("files" | "books" | "rss") & synced bookshelf / RSS
  const [sidebarTab, setSidebarTab] = useState<"files" | "books" | "rss">(() => {
    if (typeof localStorage === "undefined") return "files";
    const saved = localStorage.getItem("docrun_sidebar_tab_v1");
    return saved === "books" || saved === "rss" ? saved : "files";
  });
  useEffect(() => {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("docrun_sidebar_tab_v1", sidebarTab);
    }
  }, [sidebarTab]);
  const [sidebarBooks, setSidebarBooks] = useState<EbookBookMeta[]>([]);
  const [activeBookId, setActiveBookId] = useState<string | null>(null);
  const [sidebarBooksBusy, setSidebarBooksBusy] = useState(false);
  const [booksRefreshNonce, setBooksRefreshNonce] = useState(0);

  // Synced Left Sidebar RSS state
  const [sidebarRss, setSidebarRss] = useState<RssState>({ feeds: [], items: [] });
  const [sidebarRssBusy, setSidebarRssBusy] = useState(false);
  const [sidebarRssUrl, setSidebarRssUrl] = useState("");
  const [sidebarRssFeedId, setSidebarRssFeedId] = useState<string>("all");
  const [sidebarRssUnreadOnly, setSidebarRssUnreadOnly] = useState(false);
  const [activeRssItemId, setActiveRssItemId] = useState<string | null>(null);
  const [rssRefreshNonce, setRssRefreshNonce] = useState(0);

  const refreshSidebarRss = useCallback(async () => {
    try {
      const st = await rssListState();
      setSidebarRss(st);
    } catch {
      // ignore before vault opens
    }
  }, []);

  const handleSidebarRssSubscribe = useCallback(async () => {
    const raw = sidebarRssUrl.trim();
    if (!raw) return;
    const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    setSidebarRssBusy(true);
    try {
      const next = await rssSubscribe(normalized);
      setSidebarRss(next);
      setSidebarRssUrl("");
      setRssRefreshNonce((n) => n + 1);
      showToast("已成功添加 RSS 订阅源");
    } catch (err) {
      showToast(`订阅失败：${String(err)}`);
    } finally {
      setSidebarRssBusy(false);
    }
  }, [sidebarRssUrl]);

  const handleSidebarRssRefresh = useCallback(async () => {
    setSidebarRssBusy(true);
    try {
      const next =
        sidebarRssFeedId !== "all"
          ? await rssRefreshFeed(sidebarRssFeedId)
          : await rssRefreshAll();
      setSidebarRss(next);
      setRssRefreshNonce((n) => n + 1);
      showToast("RSS 订阅已更新");
    } catch (err) {
      showToast(`刷新订阅失败：${String(err)}`);
    } finally {
      setSidebarRssBusy(false);
    }
  }, [sidebarRssFeedId]);

  const handleSidebarRssUnsubscribe = useCallback(
    async (feedId: string, feedTitle: string) => {
      try {
        const next = await rssUnsubscribe(feedId);
        setSidebarRss(next);
        if (sidebarRssFeedId === feedId) {
          setSidebarRssFeedId("all");
        }
        setRssRefreshNonce((n) => n + 1);
        showToast(`已取消订阅：${feedTitle}`);
      } catch (err) {
        showToast(`取消订阅失败：${String(err)}`);
      }
    },
    [sidebarRssFeedId]
  );

  const handleSidebarRssMarkAllRead = useCallback(async () => {
    try {
      const next = await rssMarkRead(
        sidebarRssFeedId !== "all"
          ? { feedId: sidebarRssFeedId, read: true }
          : { read: true }
      );
      setSidebarRss(next);
      setRssRefreshNonce((n) => n + 1);
      showToast("已全部标记为已读");
    } catch (err) {
      showToast(`标记已读失败：${String(err)}`);
    }
  }, [sidebarRssFeedId]);

  const handleOpenRssItemFromSidebar = useCallback((item: RssItem) => {
    setActiveRssItemId(item.id);
    setReaderJumpTarget({ rssItem: item, nonce: Date.now() });
    setWorkspaceView("reader");
    setMobileTab("rss");
  }, []);

  const handleOpenRssPresetsFromSidebar = useCallback(() => {
    setReaderJumpTarget({ openRssPanel: { showPresets: true }, nonce: Date.now() });
    setWorkspaceView("reader");
    setMobileTab("rss");
  }, []);

  const sidebarRssUnreadCount = useMemo(
    () => sidebarRss.items.filter((i) => !i.is_read).length,
    [sidebarRss.items]
  );

  const visibleSidebarRssItems = useMemo(() => {
    return sidebarRss.items.filter((item) => {
      if (sidebarRssFeedId !== "all" && item.feed_id !== sidebarRssFeedId) {
        return false;
      }
      if (sidebarRssUnreadOnly && item.is_read) {
        return false;
      }
      return true;
    });
  }, [sidebarRss.items, sidebarRssFeedId, sidebarRssUnreadOnly]);

  const isEinkUi =
    (appTheme === "eink" || isEinkEdition()) &&
    settings.einkNavMode === "paginated";
  const [sidebarRssPage, setSidebarRssPage] = useState(0);
  const [sidebarBooksPage, setSidebarBooksPage] = useState(0);
  const sidebarWheelCooldownRef = useRef<number>(0);
  const sidebarRssPageSize = 6;
  const sidebarRssTotalPages = Math.max(
    1,
    Math.ceil(visibleSidebarRssItems.length / sidebarRssPageSize)
  );
  const sidebarBooksPageSize = 6;
  const sidebarBooksTotalPages = Math.max(
    1,
    Math.ceil(sidebarBooks.length / sidebarBooksPageSize)
  );

  useEffect(() => {
    setSidebarRssPage(0);
  }, [sidebarRssFeedId, sidebarRssUnreadOnly]);

  useEffect(() => {
    setSidebarRssPage((p) => Math.min(p, Math.max(0, sidebarRssTotalPages - 1)));
  }, [sidebarRssTotalPages]);

  useEffect(() => {
    setSidebarBooksPage((p) =>
      Math.min(p, Math.max(0, sidebarBooksTotalPages - 1))
    );
  }, [sidebarBooksTotalPages]);

  const refreshSidebarBooks = useCallback(async () => {
    try {
      const list = await ebookListBooks();
      setSidebarBooks(list);
    } catch {
      // ignore before vault opens
    }
  }, []);

  const handleOpenBookFromSidebar = useCallback((book: EbookBookMeta) => {
    setActiveBookId(book.id);
    setReaderJumpTarget({ importedBook: book, nonce: Date.now() });
    setWorkspaceView("reader");
    setMobileTab("books");
  }, []);

  const handleImportBookFromSidebar = useCallback(async () => {
    setSidebarBooksBusy(true);
    try {
      const book = await pickAndImportBookToShelf();
      if (!book) return;
      await refreshSidebarBooks();
      setBooksRefreshNonce((n) => n + 1);
      handleOpenBookFromSidebar(book);
      showToast(
        book.already_existed
          ? `《${book.title}》已在书架中，已直接续读`
          : `已加入书架：《${book.title}》`
      );
    } catch (err) {
      showToast(`导入电子书失败：${String(err)}`);
    } finally {
      setSidebarBooksBusy(false);
    }
  }, [handleOpenBookFromSidebar, refreshSidebarBooks]);

  const handleDeleteBookFromSidebar = useCallback(
    async (book: EbookBookMeta) => {
      try {
        await ebookDeleteBook(book.id);
        setSidebarBooks((prev) => prev.filter((b) => b.id !== book.id));
        if (activeBookId === book.id) {
          setActiveBookId(null);
        }
        setBooksRefreshNonce((n) => n + 1);
        showToast(`已移出书架：《${book.title}》`);
      } catch (err) {
        showToast(`移除电子书失败：${String(err)}`);
      }
    },
    [activeBookId]
  );

  useEffect(() => {
    if (!vault?.root) return;
    void refreshSidebarBooks();
    void refreshSidebarRss();
  }, [vault?.root, refreshSidebarBooks, refreshSidebarRss]);

  const [markdown, setMarkdown] = useState("");
  // Frozen seed passed to WYSIWYG mode so WYSIWYG's own auto-saves NEVER trigger
  // redundant MarkdownEditor + 100+ NodeView React re-renders while typing.
  const [editorSeedMarkdown, setEditorSeedMarkdown] = useState("");
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving">(
    "saved"
  );
  const [creatingMode, setCreatingMode] = useState<"note" | "folder" | null>(
    null
  );
  const [newItemName, setNewItemName] = useState("");
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const [scrollToHeading, setScrollToHeading] = useState<number | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [modal, setModal] = useState<"shortcuts" | "about" | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [companionOpen, setCompanionOpen] = useState(false);
  const [pendingPairUri, setPendingPairUri] = useState<string | null>(null);
  const [remoteHostStatus, setRemoteHostStatus] =
    useState<RemoteHostStatus | null>(null);
  const [remoteClientStatus, setRemoteClientStatus] =
    useState<RemoteClientStatus | null>(null);
  const [remotePairAlert, setRemotePairAlert] =
    useState<PendingPairApproval | null>(null);
  const [remoteWorkbenchOpen, setRemoteWorkbenchOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    "general" | "sync" | "backup"
  >("general");
  const [cloudSyncBusy, setCloudSyncBusy] = useState(false);
  const [cloudSyncCheckNonce, setCloudSyncCheckNonce] = useState(0);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [historyTrashOpen, setHistoryTrashOpen] = useState(false);
  const [historyTrashTab, setHistoryTrashTab] = useState<"history" | "trash">(
    "history"
  );
  const [globalReplaceOpen, setGlobalReplaceOpen] = useState(false);
  const [textWorkbenchOpen, setTextWorkbenchOpen] = useState(false);
  const [textWorkbenchTab, setTextWorkbenchTab] =
    useState<WorkbenchTab>("lines");
  const [encodeDecodeOpen, setEncodeDecodeOpen] = useState(false);
  const [encodeDecodeTab, setEncodeDecodeTab] =
    useState<EncodeDecodeTab>("b64-to-bin");
  const [encodeDecodeSelectedText, setEncodeDecodeSelectedText] = useState("");
  const [csvEditorOpen, setCsvEditorOpen] = useState(false);
  const [largeFileOpen, setLargeFileOpen] = useState(false);
  const [diffCompareOpen, setDiffCompareOpen] = useState(false);
  const [diffInitialRightPath, setDiffInitialRightPath] = useState<string | null>(
    null
  );
  const [diffConflictInfo, setDiffConflictInfo] = useState<{
    conflictRelPath: string;
    originalRelPath: string;
  } | null>(null);
  const [syncConflicts, setSyncConflicts] = useState<SyncConflictPair[]>([]);
  const [highlightsHubOpen, setHighlightsHubOpen] = useState(false);
  const [flashcardsOpen, setFlashcardsOpen] = useState(false);
  const [aiAssistantOpen, setAiAssistantOpen] = useState<boolean>(() => {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem("docrun_ai_drawer_open_v1") === "1";
  });
  useEffect(() => {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("docrun_ai_drawer_open_v1", aiAssistantOpen ? "1" : "0");
    }
  }, [aiAssistantOpen]);

  const [aiWorkbenchMode, setAiWorkbenchMode] = useState<boolean>(() => {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem("docrun_ai_workbench_mode_v1") === "1";
  });
  const [incomingFloatDrag, setIncomingFloatDrag] =
    useState<FloatingDragPayload | null>(null);
  const [floatDockHover, setFloatDockHover] = useState(false);
  const [windowMaximized, setWindowMaximized] = useState(false);
  const incomingFloatDragRef = useRef<FloatingDragPayload | null>(null);
  incomingFloatDragRef.current = incomingFloatDrag;
  const floatDockDragDepthRef = useRef(0);
  const [aiWorkbenchMounted, setAiWorkbenchMounted] = useState<boolean>(() => {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem("docrun_ai_workbench_mode_v1") === "1";
  });

  useEffect(() => {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("docrun_ai_workbench_mode_v1", aiWorkbenchMode ? "1" : "0");
    }
  }, [aiWorkbenchMode]);

  // Pre-warm the primary AI Workbench CLI session silently on desktop initialization
  // when starting in Notes mode, so switching to AI Workbench is immediately ready.
  useEffect(() => {
    if (aiWorkbenchMode || !isAiWorkbenchDesktopSupported()) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const raw = await aiWbLoadState();
          if (cancelled || !raw) return;
          const parsed = parsePersistedWorkbenchState(raw);
          const picked = pickStartupPrewarmThread(parsed);
          if (!picked || cancelled) return;
          const { thread, project, cwd } = picked;
          const effectiveAutoApprove =
            thread.autoApprove ?? parsed.prefs.defaultAutoApprove;
          const st = await aiWbConnectThread({
            threadId: thread.id,
            provider: thread.provider,
            cwd,
            customBinary: parsed.prefs.customAcpBinary,
            sandbox: thread.sandbox,
            autoApprove: effectiveAutoApprove,
            remote: project.remote ?? null,
          });
          if (
            !cancelled &&
            !effectiveAutoApprove &&
            thread.preferredModeId &&
            thread.preferredModeId !== "default" &&
            thread.preferredModeId !== st.current_mode_id
          ) {
            const modeCfg = st.config_options.find(
              (c) => c.category === "mode" || c.id === "mode"
            );
            if (modeCfg) {
              await aiWbSetConfigOption(
                thread.id,
                modeCfg.id,
                thread.preferredModeId
              ).catch(() => {});
            } else {
              await aiWbSetMode(thread.id, thread.preferredModeId).catch(
                () => {}
              );
            }
          }
        } catch {
          // Silent background pre-warm: never disturb Notes mode if CLI isn't installed
        }
      })();
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Only run once on desktop app startup
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleAiWorkbenchMode = useCallback(() => {
    setAiWorkbenchMounted(true);
    setAiWorkbenchMode((prev) => !prev);
  }, []);

  useEffect(() => {
    const onShortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        toggleAiWorkbenchMode();
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [toggleAiWorkbenchMode]);
  const [aiInitialPrompt, setAiInitialPrompt] = useState<string | null>(null);
  const [calendarStatsOpen, setCalendarStatsOpen] = useState(false);
  const [lookupQuery, setLookupQuery] = useState<string | null>(null);
  const [macroOpen, setMacroOpen] = useState(false);
  const [draftMacroCode, setDraftMacroCode] = useState<string | null>(null);
  const [macroListVersion, setMacroListVersion] = useState(0);
  const [appCtxMenu, setAppCtxMenu] = useState<ContextMenuState | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(
    null
  );
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const dismissedUpdateVersionRef = useRef<string | null>(null);
  const lastUpdateCheckAtRef = useRef<number>(0);

  // Phone / narrow-tablet layout (< lg) where the bottom tab bar drives navigation.
  const isDesktopApp =
    isTauriRuntime() && !isMobilePlatform(status?.sandbox?.platform);
  const isCompactLayout = useIsCompactLayout();
  // In compact/mobile layout, the desktop sidebar switcher is hidden because the bottom
  // nav bar provides dedicated 书架 / RSS tabs, so the 文件 tab must always render the file tree.
  const effectiveSidebarTab = isCompactLayout ? "files" : sidebarTab;
  const [mobileKeyboardOpen, setMobileKeyboardOpen] = useState(false);

  // Detect mobile soft keyboard across Android native IME resize (`adjustResize`),
  // iOS/browser `visualViewport`, and direct focus inside the Markdown editor.
  useEffect(() => {
    if (!isCompactLayout) {
      setMobileKeyboardOpen(false);
      return;
    }
    let baselineHeight = Math.max(
      window.innerHeight,
      window.visualViewport?.height ?? 0
    );
    let lastWidth = window.innerWidth;

    const isEditorElementFocused = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      return Boolean(
        el.closest(".ProseMirror") ||
          el.closest(".cm-content") ||
          el.getAttribute("contenteditable") === "true"
      );
    };

    const recompute = () => {
      const curW = window.innerWidth;
      const curH = window.visualViewport?.height ?? window.innerHeight;
      if (Math.abs(curW - lastWidth) > 80) {
        // Orientation changed -> reset baseline
        lastWidth = curW;
        baselineHeight = Math.max(window.innerHeight, curH);
      } else if (curH > baselineHeight) {
        baselineHeight = curH;
      }
      const shrunkByIme =
        baselineHeight - curH > 130 || window.innerHeight - curH > 120;
      setMobileKeyboardOpen(shrunkByIme || isEditorElementFocused());
    };

    const onFocusIn = () => window.setTimeout(recompute, 20);
    const onFocusOut = () => window.setTimeout(recompute, 80);

    window.addEventListener("resize", recompute);
    window.visualViewport?.addEventListener("resize", recompute);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      window.removeEventListener("resize", recompute);
      window.visualViewport?.removeEventListener("resize", recompute);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, [isCompactLayout]);

  // Subscribe to global 5G Remote Link host/client status & pairing approval requests
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unsubs: Array<() => void> = [];
    void remoteLinkHostStatus()
      .then((st) => {
        if (active && st) setRemoteHostStatus(st);
      })
      .catch(() => {});
    void remoteLinkClientStatus()
      .then((st) => {
        if (active && st) setRemoteClientStatus(st);
      })
      .catch(() => {});
    void onRemoteLinkHostStatus((st) => {
      if (active) setRemoteHostStatus(st);
    }).then((u) => unsubs.push(u));
    void onRemoteLinkClientStatus((st) => {
      if (active) setRemoteClientStatus(st);
    }).then((u) => unsubs.push(u));
    void onRemoteLinkPairRequest((req) => {
      if (active) setRemotePairAlert(req);
    }).then((u) => unsubs.push(u));
    return () => {
      active = false;
      for (const u of unsubs) u();
    };
  }, []);

  // Android system back gesture / button -> close the topmost in-app layer first.
  const backendPlatform = status?.sandbox?.platform;
  useEffect(() => {
    if (!isTauriRuntime() || !isMobilePlatform(backendPlatform)) return;
    return installAndroidBackHandling();
  }, [backendPlatform]);

  const anyAppModalOpen =
    modal !== null ||
    paletteOpen ||
    companionOpen ||
    remoteWorkbenchOpen ||
    graphOpen ||
    settingsOpen ||
    templatesOpen ||
    historyTrashOpen ||
    globalReplaceOpen ||
    textWorkbenchOpen ||
    encodeDecodeOpen ||
    csvEditorOpen ||
    largeFileOpen ||
    diffCompareOpen ||
    macroOpen ||
    flashcardsOpen ||
    highlightsHubOpen ||
    aiAssistantOpen ||
    calendarStatsOpen ||
    appCtxMenu !== null;
  useBackHandler(
    anyAppModalOpen,
    () => {
      setModal(null);
      setPaletteOpen(false);
      setCompanionOpen(false);
      setRemoteWorkbenchOpen(false);
      setGraphOpen(false);
      setSettingsOpen(false);
      setTemplatesOpen(false);
      setHistoryTrashOpen(false);
      setGlobalReplaceOpen(false);
      setTextWorkbenchOpen(false);
      setEncodeDecodeOpen(false);
      setCsvEditorOpen(false);
      setLargeFileOpen(false);
      setDiffCompareOpen(false);
      setMacroOpen(false);
      setFlashcardsOpen(false);
      setHighlightsHubOpen(false);
      setAiAssistantOpen(false);
      setCalendarStatsOpen(false);
      setAppCtxMenu(null);
    },
    BackPriority.Overlay
  );

  // Fullscreen reading exits on Android back before leaving the note/book/article.
  useBackHandler(
    mobileFullscreen,
    () => setFullscreenPane(null),
    BackPriority.Content + 5
  );

  // Phone tabs: editor -> notes list; other secondary tabs -> home tab; home tab -> leave app.
  const homeMobileTab: MobileTab = isEinkEdition() ? "books" : "files";
  useBackHandler(
    isCompactLayout && mobileTab !== homeMobileTab,
    () => setMobileTab(mobileTab === "editor" ? "files" : homeMobileTab),
    BackPriority.Tab
  );

  const dismissUpdateModal = useCallback(() => {
    setAvailableUpdate((cur) => {
      if (cur?.latest_version) {
        dismissedUpdateVersionRef.current = cur.latest_version;
      }
      return cur;
    });
    setUpdateModalOpen(false);
  }, []);

  useBackHandler(
    updateModalOpen && Boolean(availableUpdate?.has_update),
    dismissUpdateModal,
    BackPriority.Overlay
  );

  // Resilient startup + retry + foreground-resume auto-update check.
  // Retries transient cold-start network errors (e.g. Wi-Fi waking on Android/BOOX)
  // and re-checks when returning to foreground after >= 30 min (single-instance / mobile background).
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let inFlight = false;
    let retryTimer: number | null = null;

    const runCheck = (attempt: number) => {
      if (cancelled || inFlight || !getAutoCheckUpdateEnabled()) return;
      inFlight = true;
      const mirrorUrl =
        useDocRunStore.getState().settings.githubMirrorUrl || undefined;
      void appCheckUpdate(isEinkEdition() ? "eink" : "standard", mirrorUrl)
        .then((info) => {
          lastUpdateCheckAtRef.current = Date.now();
          if (cancelled) return;
          if (info.has_update) {
            setAvailableUpdate(info);
            if (dismissedUpdateVersionRef.current !== info.latest_version) {
              setUpdateModalOpen(true);
            }
          }
        })
        .catch((err) => {
          console.warn("[DocRun] Auto update check failed:", err);
          if (cancelled) return;
          if (attempt < 2) {
            const delayMs = attempt === 0 ? 15000 : 45000;
            retryTimer = window.setTimeout(() => runCheck(attempt + 1), delayMs);
          }
        })
        .finally(() => {
          inFlight = false;
        });
    };

    const initialTimer = window.setTimeout(() => runCheck(0), 1800);

    const checkIfStale = () => {
      if (!getAutoCheckUpdateEnabled()) return;
      const elapsed = Date.now() - lastUpdateCheckAtRef.current;
      if (lastUpdateCheckAtRef.current === 0 || elapsed >= 30 * 60 * 1000) {
        runCheck(0);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        checkIfStale();
      }
    };
    const onOnline = () => {
      if (lastUpdateCheckAtRef.current === 0) {
        runCheck(0);
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  // Suppress native WebKit/Chromium browser menu ("后退/前进/重新加载/检查元素") outside plain text inputs
  useEffect(() => {
    const onGlobalContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      e.preventDefault();
    };
    window.addEventListener("contextmenu", onGlobalContextMenu);
    return () => window.removeEventListener("contextmenu", onGlobalContextMenu);
  }, []);
  const [toolchainModalLang, setToolchainModalLang] = useState<string | null>(
    null
  );
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [readerJumpTarget, setReaderJumpTarget] =
    useState<ReaderJumpTarget | null>(null);

  // Knowledge management state (Tags & Backlinks)
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [backlinks, setBacklinks] = useState<BacklinkItem[]>([]);

  const focusMode = !showSidebar && !showReader;

  const saveTimerRef = useRef<number | null>(null);
  const editorFlushRef = useRef<(() => string | null) | null>(null);
  const editorSelectionRef = useRef<EditorSelectionActions | null>(null);
  const latestMarkdownRef = useRef(markdown);
  const activeNoteRef = useRef(activeNotePath);
  const saveStateRef = useRef(saveState);

  latestMarkdownRef.current = markdown;
  activeNoteRef.current = activeNotePath;
  saveStateRef.current = saveState;

  const registerEditorFlush = useCallback(
    (fn: (() => string | null) | null) => {
      editorFlushRef.current = fn;
    },
    []
  );

  const registerEditorSelection = useCallback(
    (actions: EditorSelectionActions | null) => {
      editorSelectionRef.current = actions;
    },
    []
  );

  const openEncodeDecodeModal = useCallback((tab: EncodeDecodeTab = "b64-to-bin") => {
    const sel =
      editorSelectionRef.current?.getSelectedText() ||
      window.getSelection()?.toString() ||
      "";
    setEncodeDecodeSelectedText(sel);
    setEncodeDecodeTab(tab);
    setEncodeDecodeOpen(true);
  }, []);

  const applyExternalMarkdown = useCallback((nextMd: string) => {
    latestMarkdownRef.current = nextMd;
    setMarkdown(nextMd);
    setEditorSeedMarkdown(nextMd);
  }, []);

  const switchEditorMode = useCallback((nextMode: EditorMode) => {
    if (nextMode === "source") {
      const flushedMd = editorFlushRef.current?.();
      if (flushedMd !== null && flushedMd !== undefined) {
        latestMarkdownRef.current = flushedMd;
        setMarkdown(flushedMd);
      }
    } else {
      setEditorSeedMarkdown(latestMarkdownRef.current);
    }
    setEditorMode(nextMode);
  }, []);

  const toggleEditorMode = useCallback(() => {
    setEditorMode((prev) => {
      const next: EditorMode = prev === "wysiwyg" ? "source" : "wysiwyg";
      if (next === "source") {
        const flushedMd = editorFlushRef.current?.();
        if (flushedMd !== null && flushedMd !== undefined) {
          latestMarkdownRef.current = flushedMd;
          setMarkdown(flushedMd);
        }
      } else {
        setEditorSeedMarkdown(latestMarkdownRef.current);
      }
      return next;
    });
  }, []);

  const handleMarkDirty = useCallback(() => {
    if (saveStateRef.current !== "dirty") {
      saveStateRef.current = "dirty";
      startTransition(() => {
        setSaveState("dirty");
      });
    }
  }, []);

  // Sync global app theme to `<html data-theme="...">` & Android/PWA system bars
  useEffect(() => {
    document.documentElement.dataset.theme = appTheme;
    syncSystemBarsWithTheme(appTheme);
  }, [appTheme]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  const outline = useMemo(() => extractOutline(markdown), [markdown]);
  const allNotes = useMemo(
    () => (vault ? flattenNotes(vault.entries) : []),
    [vault]
  );

  // Status bar document statistics
  const docStats = useMemo(() => {
    const trimmed = markdown.trim();
    const chars = trimmed.replace(/\s+/g, "").length;
    const codeBlocks = (markdown.match(/^```/gm) ?? []).length / 2;
    const readMins = Math.max(1, Math.ceil(chars / 350));
    return {
      chars,
      codeBlocks: Math.floor(codeBlocks),
      readMins,
    };
  }, [markdown]);

  const visibleEntries = useMemo(() => {
    if (!vault) return [];
    if (!selectedTag) return vault.entries;
    const tagObj = tags.find((t) => t.tag === selectedTag);
    if (!tagObj) return vault.entries;
    return filterTreeBySet(vault.entries, new Set(tagObj.notes));
  }, [vault, selectedTag, tags]);

  const refreshKnowledgeMeta = useCallback(async (notePath?: string | null) => {
    try {
      const tagList = await vaultListTags();
      startTransition(() => {
        setTags(tagList);
      });
    } catch {
      // ignore before vault opens
    }
    const target = notePath ?? activeNoteRef.current;
    if (target && !isExternalNotePath(target)) {
      try {
        const bls = await vaultGetBacklinks(target);
        startTransition(() => {
          setBacklinks(bls);
        });
      } catch {
        startTransition(() => {
          setBacklinks([]);
        });
      }
    } else {
      startTransition(() => {
        setBacklinks([]);
      });
    }
  }, []);

  const flushSave = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const targetPath = activeNoteRef.current;
    if (!targetPath) return;

    // Pull any pending unsynced WYSIWYG edits immediately before saving
    const flushedMd = editorFlushRef.current?.();
    if (flushedMd !== null && flushedMd !== undefined) {
      latestMarkdownRef.current = flushedMd;
      setMarkdown(flushedMd);
    }

    setSaveState("saving");
    try {
      if (isExternalNotePath(targetPath)) {
        await writeLocalTextFile(
          unwrapExternalNotePath(targetPath),
          latestMarkdownRef.current
        );
        setSaveState("saved");
      } else {
        await writeVaultNote(targetPath, latestMarkdownRef.current);
        setSaveState("saved");
        setUserSaveSyncNonce((n) => n + 1);
        // Refresh tags & backlinks lazily in background after async SQLite index finishes
        window.setTimeout(() => {
          void refreshKnowledgeMeta(targetPath);
        }, 300);
      }
    } catch (err) {
      setErrorBanner(`保存失败: ${String(err)}`);
      setSaveState("dirty");
    }
  }, [refreshKnowledgeMeta]);

  const loadNote = useCallback(
    async (relPath: string) => {
      if (saveStateRef.current === "dirty" && activeNoteRef.current) {
        await flushSave();
      }
      try {
        const content = isExternalNotePath(relPath)
          ? await readLocalTextFile(unwrapExternalNotePath(relPath))
          : await readVaultNote(relPath);
        setActiveNotePath(relPath);
        setOpenTabs((prev) =>
          prev.includes(relPath) ? prev : [...prev, relPath]
        );
        applyExternalMarkdown(content);
        setSaveState("saved");
        setErrorBanner(null);
        setMobileTab("editor");
        setWorkspaceView((v) => (v === "reader" ? "editor" : v));
        if (!isExternalNotePath(relPath)) {
          window.setTimeout(() => {
            void refreshKnowledgeMeta(relPath);
          }, 250);
        } else {
          setBacklinks([]);
        }
      } catch (err) {
        setErrorBanner(`读取笔记失败: ${String(err)}`);
      }
    },
    [flushSave, refreshKnowledgeMeta, setActiveNotePath]
  );

  // Import one Markdown text payload into the active Vault with collision-safe naming
  const importMarkdownContentToVault = useCallback(
    async (rawFileName: string, content: string, openAfter = true): Promise<string> => {
      const base = rawFileName
        .split(/[\\/]/)
        .pop()
        ?.replace(/[/\\:*?"<>|]/g, "_")
        .replace(/\.(md|markdown|txt)$/i, "")
        .trim() || `导入笔记-${Date.now()}`;

      const existing = new Set(
        flattenNotes(vault?.entries ?? []).map((n) => n.relPath.toLowerCase())
      );
      let candidate = `${base}.md`;
      let suffix = 2;
      while (existing.has(candidate.toLowerCase())) {
        candidate = `${base} (${suffix}).md`;
        suffix += 1;
      }

      const created = await createVaultNote(candidate, content);
      const snap = await refreshVault();
      setVault(snap);
      if (openAfter) {
        await loadNote(created.rel_path);
      }
      return created.rel_path;
    },
    [loadNote, setVault, vault?.entries]
  );

  // Open a local Markdown file directly in-place (Desktop) or import (Mobile/Web)
  const handleOpenLocalMarkdown = useCallback(async () => {
    try {
      const picked = await pickLocalMarkdownFile();
      if (!picked) return;
      if (picked.mode === "path") {
        const insideRel = resolveVaultRelPathIfInside(picked.path, vault?.root);
        if (insideRel) {
          await loadNote(insideRel);
          showToast(`已打开笔记：${insideRel}`);
        } else {
          await loadNote(toExternalNoteKey(picked.path));
          showToast(
            `已直接打开本地文件：${getNoteDisplayName(toExternalNoteKey(picked.path))}（可直接编辑保存，也可一键导入笔记库）`
          );
        }
      } else {
        const rel = await importMarkdownContentToVault(
          picked.fileName,
          picked.content,
          true
        );
        showToast(`已导入并打开：${rel}`);
      }
    } catch (err) {
      setErrorBanner(`打开本地 Markdown 文档失败: ${String(err)}`);
    }
  }, [importMarkdownContentToVault, loadNote, showToast, vault?.root]);

  // Batch-import one or multiple local Markdown files into the current Vault
  const handleImportMarkdownFiles = useCallback(async () => {
    try {
      const items = await pickImportMarkdownFiles();
      if (items.length === 0) return;
      let firstRel: string | null = null;
      for (const item of items) {
        const rel = await importMarkdownContentToVault(
          item.fileName,
          item.content,
          false
        );
        if (!firstRel) firstRel = rel;
      }
      if (firstRel) {
        await loadNote(firstRel);
      }
      showToast(
        items.length === 1
          ? `已导入 Markdown 笔记：${firstRel}`
          : `已批量导入 ${items.length} 篇 Markdown 笔记`
      );
    } catch (err) {
      setErrorBanner(`导入 Markdown 文档失败: ${String(err)}`);
    }
  }, [importMarkdownContentToVault, loadNote, showToast]);

  // 1-click import of currently open external local .md file into the Vault
  const handleImportActiveExternalToVault = useCallback(async () => {
    const cur = activeNoteRef.current;
    if (!cur || !isExternalNotePath(cur)) return;
    if (saveStateRef.current === "dirty") {
      await flushSave();
    }
    try {
      const absPath = unwrapExternalNotePath(cur);
      const fileName = absPath.split(/[\\/]/).pop() || "imported.md";
      const rel = await importMarkdownContentToVault(
        fileName,
        latestMarkdownRef.current,
        true
      );
      setOpenTabs((prev) => prev.filter((p) => p !== cur));
      showToast(`已导入到当前笔记库：${rel}`);
    } catch (err) {
      setErrorBanner(`导入到笔记库失败: ${String(err)}`);
    }
  }, [flushSave, importMarkdownContentToVault, showToast]);

  // Handle dropped or CLI-passed local file paths (supports .md / .markdown / .txt / .epub / .azw3 / .mobi)
  const handleIncomingLocalPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      const mdPaths = paths.filter(isMarkdownLikeExt);
      const bookPaths = paths.filter(isEbookExt);

      for (const bp of bookPaths) {
        try {
          const book = await ebookImportFile(bp);
          setShowReader(true);
          setMobileTab("books");
          setReaderJumpTarget({ importedBook: book, nonce: Date.now() });
          showToast(
            book.already_existed
              ? `《${book.title}》已在书架中，已直接续读`
              : `已导入电子书并打开：《${book.title}》`
          );
        } catch (err) {
          setErrorBanner(`导入电子书失败: ${String(err)}`);
        }
      }

      if (mdPaths.length === 1) {
        const p = mdPaths[0];
        const insideRel = resolveVaultRelPathIfInside(p, vault?.root);
        if (insideRel) {
          await loadNote(insideRel);
          showToast(`已打开笔记：${insideRel}`);
        } else {
          await loadNote(toExternalNoteKey(p));
          showToast(
            `已直接打开拖入的文档：${getNoteDisplayName(toExternalNoteKey(p))}`
          );
        }
      } else if (mdPaths.length > 1) {
        let firstRel: string | null = null;
        for (const p of mdPaths) {
          try {
            const content = await readLocalTextFile(p);
            const rel = await importMarkdownContentToVault(p, content, false);
            if (!firstRel) firstRel = rel;
          } catch (err) {
            setErrorBanner(`导入失败 (${p}): ${String(err)}`);
          }
        }
        if (firstRel) {
          await loadNote(firstRel);
          showToast(`已批量导入 ${mdPaths.length} 篇拖入的 Markdown 文档`);
        }
      } else if (bookPaths.length === 0) {
        showToast("暂仅支持拖入 .md / .markdown / .txt / .epub / .azw3 文档");
      }
    },
    [importMarkdownContentToVault, loadNote, setShowReader, showToast, vault?.root]
  );

  const handleIncomingLocalPathsRef = useRef(handleIncomingLocalPaths);
  handleIncomingLocalPathsRef.current = handleIncomingLocalPaths;

  // Tauri native OS drag-and-drop listener + HTML5 browser fallback
  useEffect(() => {
    let unlistenTauri: (() => void) | null = null;
    if (isTauriRuntime() && !isMobilePlatform()) {
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          const t = event.payload.type;
          if (t === "enter" || t === "over") {
            setDragDropActive(true);
          } else if (t === "leave") {
            setDragDropActive(false);
          } else if (t === "drop") {
            setDragDropActive(false);
            if (event.payload.paths && event.payload.paths.length > 0) {
              void handleIncomingLocalPathsRef.current(event.payload.paths);
            }
          }
        })
        .then((fn) => {
          unlistenTauri = fn;
        })
        .catch(() => {});
    }

    // Browser / PWA fallback for HTML5 drag-and-drop
    let dragDepth = 0;
    const hasFilePayload = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes("Files");

    const onDragEnter = (e: DragEvent) => {
      if (!hasFilePayload(e)) return;
      e.preventDefault();
      dragDepth += 1;
      setDragDropActive(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFilePayload(e)) return;
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFilePayload(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setDragDropActive(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFilePayload(e)) return;
      e.preventDefault();
      dragDepth = 0;
      setDragDropActive(false);
      // In desktop Tauri, native onDragDropEvent handles real paths; only run HTML5 FileReader outside desktop Tauri
      if (isTauriRuntime() && !isMobilePlatform()) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      void (async () => {
        let importedMd = 0;
        let firstRel: string | null = null;
        for (const f of files) {
          if (isEbookExt(f.name)) {
            try {
              const bytes = new Uint8Array(await f.arrayBuffer());
              const book = await ebookImportBytes(f.name, bytes);
              setShowReader(true);
              setMobileTab("books");
              setReaderJumpTarget({ importedBook: book, nonce: Date.now() });
              showToast(
                book.already_existed
                  ? `《${book.title}》已在书架中，已直接续读`
                  : `已导入电子书：《${book.title}》`
              );
            } catch (err) {
              setErrorBanner(`导入电子书失败: ${String(err)}`);
            }
          } else if (isMarkdownLikeExt(f.name)) {
            try {
              const text = await f.text();
              const rel = await importMarkdownContentToVault(f.name, text, false);
              if (!firstRel) firstRel = rel;
              importedMd += 1;
            } catch (err) {
              setErrorBanner(`导入文档失败: ${String(err)}`);
            }
          }
        }
        if (firstRel) {
          await loadNote(firstRel);
          showToast(
            importedMd === 1
              ? `已导入并打开：${firstRel}`
              : `已批量导入 ${importedMd} 篇 Markdown 笔记`
          );
        }
      })();
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      unlistenTauri?.();
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [importMarkdownContentToVault, loadNote, setShowReader, showToast]);

  // Open any .md / .epub / .azw3 files passed on Desktop cold-start OR warm-start ("Open With DocRun")
  useEffect(() => {
    if (!vault?.root) return;
    let disposed = false;
    const drainPendingOpenFiles = () => {
      void getLaunchOpenFiles().then((paths) => {
        if (!disposed && paths.length > 0) {
          void handleIncomingLocalPathsRef.current(paths);
        }
      });
    };
    drainPendingOpenFiles();

    let unlisten: (() => void) | null = null;
    void listenOpenFiles(() => {
      drainPendingOpenFiles();
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [vault?.root]);

  const handleCloseTab = useCallback(
    async (relPath: string) => {
      if (activeNoteRef.current === relPath && saveStateRef.current === "dirty") {
        await flushSave();
      }
      setOpenTabs((prev) => {
        const next = prev.filter((p) => p !== relPath);
        if (activeNoteRef.current === relPath) {
          const fallback = next[next.length - 1] ?? null;
          if (fallback) {
            void loadNote(fallback);
          } else {
            setActiveNotePath(null);
            applyExternalMarkdown("");
            void refreshKnowledgeMeta(null);
          }
        }
        return next;
      });
    },
    [flushSave, loadNote, refreshKnowledgeMeta, setActiveNotePath]
  );

  // Remember last active note for `restoreLastNote`
  useEffect(() => {
    if (activeNotePath && typeof localStorage !== "undefined") {
      try {
        localStorage.setItem("docrun_last_note_v1", activeNotePath);
      } catch {
        // ignore
      }
    }
  }, [activeNotePath]);

  // Initial boot: prioritize opening Vault & first note first; stagger status/runners/tags so startup never stutters
  useEffect(() => {
    void openDefaultVault()
      .then(async (snap) => {
        setVault(snap);
        const savedLast =
          settings.restoreLastNote && typeof localStorage !== "undefined"
            ? localStorage.getItem("docrun_last_note_v1")
            : null;
        const flatPaths = flattenNotes(snap.entries).map((n) => n.relPath);
        const initialNote =
          savedLast && flatPaths.includes(savedLast)
            ? savedLast
            : findFirstNote(snap.entries);
        if (initialNote) {
          const content = await readVaultNote(initialNote);
          setActiveNotePath(initialNote);
          setOpenTabs([initialNote]);
          applyExternalMarkdown(content);
          setSaveState("saved");
          window.setTimeout(() => {
            void refreshKnowledgeMeta(initialNote);
          }, 350);
        } else {
          window.setTimeout(() => {
            void refreshKnowledgeMeta(null);
          }, 350);
        }
        window.setTimeout(() => {
          void fetchAppStatus().then((st) => startTransition(() => setStatus(st)));
          void fetchRunners().then((list) => startTransition(() => setRunners(list)));
        }, 250);

        // Optional daily auto-backup on vault open
        if (settings.autoBackupOnOpen && typeof localStorage !== "undefined") {
          const todayKey = `docrun_autobackup_${formatTodayDate()}`;
          if (!localStorage.getItem(todayKey)) {
            localStorage.setItem(todayKey, "1");
            window.setTimeout(() => {
              void vaultCreateBackup(
                `每日自动备份-${formatTodayDate()}`,
                settings.maxBackups
              ).catch(() => {});
            }, 1500);
          }
        }
      })
      .catch((err) => setErrorBanner(`打开默认 Vault 失败: ${String(err)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // External filesystem live watcher (`notify` -> `"vault-changed"`)
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listenVaultChanged(() => {
      void refreshVault()
        .then((snap) => {
          setVault(snap);
          void refreshKnowledgeMeta();
          const cur = activeNoteRef.current;
          if (cur && saveStateRef.current === "saved") {
            void readVaultNote(cur)
              .then((diskContent) => {
                if (diskContent !== latestMarkdownRef.current) {
                  applyExternalMarkdown(diskContent);
                }
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [refreshKnowledgeMeta, setVault]);

  // Handle Android "Open with DocRun" (ACTION_VIEW) and "Share to DocRun" (ACTION_SEND)
  const handleOpenPdfAttachment = useCallback(
    async (meta: VaultAttachmentMeta) => {
      if (!meta.exists || !meta.abs_path) {
        showToast("PDF 附件文件不存在");
        return;
      }
      try {
        setShowReader(true);
        setMobileTab("books");
        const book = await ebookImportFile(meta.abs_path);
        setReaderJumpTarget({
          importedBook: book,
          nonce: Date.now(),
        });
        showToast(`已在内置阅读器中打开《${book.title}》`);
      } catch (err) {
        showToast(`打开 PDF 失败：${String(err)}`);
      }
    },
    [showToast]
  );

  const handleAndroidIncomingIntent = useCallback(
    async (incoming: AndroidIncomingIntent) => {
      try {
        if (incoming.type === "open_url") {
          setShowReader(true);
          setMobileTab("rss");
          setReaderJumpTarget({ url: incoming.url, nonce: Date.now() });
          showToast("正在阅读器中打开分享链接...");
          return;
        }

        if (incoming.type === "open_ebook") {
          setShowReader(true);
          setMobileTab("books");
          const book = await ebookImportFile(incoming.cachePath);
          setReaderJumpTarget({
            importedBook: book,
            nonce: Date.now(),
          });
          showToast(
            book.already_existed
              ? `《${book.title}》已在书架中，已直接续读`
              : `已加入书架并打开《${book.title}》（${book.format} · ${book.chapter_count} 章）`
          );
          return;
        }

        if (incoming.type === "open_file") {
          const rawName = (incoming.fileName || "外部文档.md").trim();
          const baseName = rawName
            .replace(/[/\\:*?"<>|]/g, "_")
            .replace(/\.(md|markdown|txt)$/i, "");
          const safeTitle = baseName || "外部文档";
          const extMatch = rawName.match(/\.([a-z0-9]+)$/i);
          const ext = extMatch ? extMatch[1].toLowerCase() : "md";
          let noteBody = incoming.content;
          if (ext === "csv" || ext === "tsv" || ext === "json") {
            noteBody = `# ${rawName}\n\n\`\`\`${ext}\n${incoming.content}\n\`\`\`\n`;
          }
          const targetRel = `imported/${safeTitle}.md`;
          try {
            await createVaultNote(targetRel, noteBody);
          } catch {
            // File already exists -> overwrite or create timestamped copy
            const stamp = new Date()
              .toISOString()
              .replace(/[-:T]/g, "")
              .slice(0, 14);
            const fallbackRel = `imported/${safeTitle}-${stamp}.md`;
            await createVaultNote(fallbackRel, noteBody);
            const snap = await refreshVault();
            setVault(snap);
            await loadNote(fallbackRel);
            setMobileTab("editor");
            showToast(`已导入并打开：${rawName}`);
            return;
          }
          const snap = await refreshVault();
          setVault(snap);
          await loadNote(targetRel);
          setMobileTab("editor");
          showToast(`已通过打开方式导入：${rawName}`);
          return;
        }

        if (incoming.type === "share_text") {
          const stamp = new Date()
            .toISOString()
            .replace(/[-:T]/g, "")
            .slice(0, 14);
          const heading = incoming.title?.trim() || `分享笔记 ${stamp}`;
          const safeTitle = heading.replace(/[/\\:*?"<>|]/g, "_").slice(0, 40);
          const targetRel = `imported/${safeTitle}-${stamp}.md`;
          const body = `# ${heading}\n\n${incoming.text}\n`;
          await createVaultNote(targetRel, body);
          const snap = await refreshVault();
          setVault(snap);
          await loadNote(targetRel);
          setMobileTab("editor");
          showToast(`已保存分享内容到：${safeTitle}`);
          return;
        }

        if (incoming.type === "remote_pair" && incoming.url) {
          setPendingPairUri(incoming.url);
          setCompanionOpen(true);
          showToast("检测到远程配对二维码，已打开联机面板");
          return;
        }

        if (incoming.type === "share_images" && incoming.items?.length) {
          const imageLines: string[] = [];
          for (const item of incoming.items) {
            const srcPath = item.stdCachePath || item.cachePath;
            if (!srcPath) continue;
            const saved = await saveVaultAttachmentFromPath(
              srcPath,
              item.fileName
            );
            imageLines.push(`![${saved.file_name}](${saved.rel_path})`);
          }
          if (imageLines.length === 0) return;
          const block = imageLines.join("\n\n");
          const curPath = useDocRunStore.getState().activeNotePath;
          if (curPath) {
            const existing = await readVaultNote(curPath).catch(() => "");
            const sep = existing.endsWith("\n") ? "\n" : "\n\n";
            const nextMd = `${existing}${sep}${block}\n`;
            await writeVaultNote(curPath, nextMd);
            setMarkdown(nextMd);
            setEditorSeedMarkdown(nextMd);
            setMobileTab("editor");
            showToast(`已将 ${imageLines.length} 张分享图片插入当前笔记`);
            return;
          }
          const stamp = new Date()
            .toISOString()
            .replace(/[-:T]/g, "")
            .slice(0, 14);
          const heading = `图片随手记 ${stamp.slice(0, 8)}`;
          const targetRel = `imported/图片随手记-${stamp}.md`;
          const body = `# ${heading}\n\n${block}\n`;
          await createVaultNote(targetRel, body);
          const snap = await refreshVault();
          setVault(snap);
          await loadNote(targetRel);
          setMobileTab("editor");
          showToast(`已保存 ${imageLines.length} 张分享图片到新笔记`);
        }
      } catch (err) {
        setErrorBanner(`处理外部分享/打开失败: ${String(err)}`);
      }
    },
    [loadNote, setVault, showToast]
  );

  useEffect(() => {
    if (!vault) return;
    const pending = consumeAndroidPendingIntent();
    if (pending) {
      void handleAndroidIncomingIntent(pending);
    }
    return onAndroidIntent((incoming) => {
      void handleAndroidIncomingIntent(incoming);
    });
  }, [vault, handleAndroidIncomingIntent]);

  // On desktop close button, flush unsaved note edits and hide main window to system tray
  // so independent floating AI chat windows stay open on the desktop.
  useEffect(() => {
    if (!isTauriRuntime() || isMobilePlatform()) return;
    let unlistenClose: (() => void) | undefined;
    let unlistenTrayAi: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        try {
          if (saveStateRef.current !== "saved" && activeNoteRef.current) {
            await flushSave();
            await flushVaultSaves();
          }
        } finally {
          await getCurrentWindow().hide();
        }
      })
      .then((fn) => {
        unlistenClose = fn;
      })
      .catch(() => {});

    void onTrayOpenAi(() => {
      setAiWorkbenchMounted(true);
      setAiWorkbenchMode(true);
    })
      .then((fn) => {
        unlistenTrayAi = fn;
      })
      .catch(() => {});

    let unlistenFloatDrag: (() => void) | undefined;
    void onFloatingDragState((payload) => {
      if (payload.active) {
        setIncomingFloatDrag(payload);
      } else {
        setIncomingFloatDrag(null);
        setFloatDockHover(false);
        floatDockDragDepthRef.current = 0;
      }
    })
      .then((fn) => {
        unlistenFloatDrag = fn;
      })
      .catch(() => {});

    let unlistenResized: (() => void) | undefined;
    void getCurrentWindow()
      .isMaximized()
      .then((m) => setWindowMaximized(m))
      .catch(() => {});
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
      unlistenClose?.();
      unlistenTrayAi?.();
      unlistenFloatDrag?.();
      unlistenResized?.();
    };
  }, [flushSave]);

  // Global safety net: NEVER let any unhandled external <a> click hijack the Tauri WebView window.
  useEffect(() => {
    const onGlobalClick = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const anchor = (e.target as HTMLElement | null)?.closest("a");
      if (!anchor) return;
      const href = anchor.getAttribute("href")?.trim();
      if (!href || !/^https?:\/\//i.test(href)) return;
      e.preventDefault();
      void openExternalUrl(href);
    };
    document.addEventListener("click", onGlobalClick);
    return () => document.removeEventListener("click", onGlobalClick);
  }, []);

  const loadSecondaryNote = useCallback(async (relPath: string) => {
    try {
      const content = isExternalNotePath(relPath)
        ? await readLocalTextFile(unwrapExternalNotePath(relPath))
        : await readVaultNote(relPath);
      setSecondaryNotePath(relPath);
      setSecondaryMarkdown(content);
      setSecondarySeedMarkdown(content);
    } catch (err) {
      setErrorBanner(`无法打开分屏笔记 ${getNoteDisplayName(relPath)}: ${String(err)}`);
    }
  }, []);

  const handleToggleSplit = useCallback(() => {
    setSplitMode((prev) => {
      const next = !prev;
      if (next && !secondaryNoteRef.current) {
        const candidate =
          allNotes.find((n) => n.relPath !== activeNoteRef.current)?.relPath ??
          activeNoteRef.current;
        if (candidate) {
          void loadSecondaryNote(candidate);
        }
      }
      return next;
    });
  }, [allNotes, loadSecondaryNote]);

  const handleSecondaryEditorChange = useCallback(
    (nextMd: string) => {
      setSecondaryMarkdown(nextMd);
      const target = secondaryNoteRef.current;
      if (!target || !settings.autoSave) return;
      if (secondarySaveTimerRef.current !== null) {
        window.clearTimeout(secondarySaveTimerRef.current);
      }
      secondarySaveTimerRef.current = window.setTimeout(() => {
        if (isExternalNotePath(target)) {
          void writeLocalTextFile(unwrapExternalNotePath(target), nextMd).catch(() => {});
        } else {
          void writeVaultNote(target, nextMd).catch(() => {});
        }
      }, settings.autoSaveDelayMs);
    },
    [settings.autoSave, settings.autoSaveDelayMs]
  );

  // Global keyboard shortcuts driven by customizable Keymap settings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey || e.altKey)) return;
      const kb = settings.keybindings;
      if (
        matchesShortcut(e, kb.commandPalette) ||
        ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "p")
      ) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (matchesShortcut(e, kb.save)) {
        e.preventDefault();
        void flushSave();
      } else if (matchesShortcut(e, kb.newNote)) {
        e.preventDefault();
        setShowSidebar(true);
        setMobileTab("files");
        setCreatingMode("note");
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        void handleOpenLocalMarkdown();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        void handlePickVault();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        void handleImportMarkdownFiles();
      } else if (matchesShortcut(e, kb.openSettings)) {
        e.preventDefault();
        setSettingsOpen((v) => !v);
      } else if (matchesShortcut(e, kb.globalReplace)) {
        e.preventDefault();
        setGlobalReplaceOpen((v) => !v);
      } else if (matchesShortcut(e, kb.openTemplates)) {
        e.preventDefault();
        setTemplatesOpen((v) => !v);
      } else if (matchesShortcut(e, kb.openHistory)) {
        e.preventDefault();
        setHistoryTrashTab("history");
        setHistoryTrashOpen((v) => !v);
      } else if (matchesShortcut(e, kb.toggleSplit)) {
        e.preventDefault();
        handleToggleSplit();
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        setTextWorkbenchOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        openEncodeDecodeModal("b64-to-bin");
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "g") {
        e.preventDefault();
        setCsvEditorOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        setLargeFileOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setDiffCompareOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        setDraftMacroCode(null);
        setMacroOpen((v) => !v);
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        (e.key === "=" || e.key === "+")
      ) {
        if (document.querySelector('[data-docrun-image-lightbox="true"]')) return;
        e.preventDefault();
        const cur = useDocRunStore.getState().settings.uiZoom;
        const next = stepUiZoom(cur, 5);
        useDocRunStore.getState().updateSettings({ uiZoom: next });
        showToast(`界面缩放：${next}%`);
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === "-") {
        if (document.querySelector('[data-docrun-image-lightbox="true"]')) return;
        e.preventDefault();
        const cur = useDocRunStore.getState().settings.uiZoom;
        const next = stepUiZoom(cur, -5);
        useDocRunStore.getState().updateSettings({ uiZoom: next });
        showToast(`界面缩放：${next}%`);
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key === "0"
      ) {
        if (document.querySelector('[data-docrun-image-lightbox="true"]')) return;
        e.preventDefault();
        useDocRunStore.getState().updateSettings({ uiZoom: UI_ZOOM_DEFAULT });
        showToast("界面缩放：100%（已还原默认）");
      } else if (matchesShortcut(e, kb.toggleSidebar)) {
        e.preventDefault();
        setShowSidebar((v) => !v);
      } else if (matchesShortcut(e, kb.toggleReader)) {
        e.preventDefault();
        setShowReader((v) => !v);
      } else if (matchesShortcut(e, kb.toggleMode)) {
        e.preventDefault();
        toggleEditorMode();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    flushSave,
    settings.keybindings,
    handleToggleSplit,
    handleOpenLocalMarkdown,
    handleImportMarkdownFiles,
  ]);

  const [globalLightboxImage, setGlobalLightboxImage] =
    useState<ImageLightboxPayload | null>(null);

  useEffect(() => {
    return onGlobalImageLightbox((payload) => {
      setGlobalLightboxImage(payload);
    });
  }, []);

  // Global Ctrl/Cmd + Mouse Wheel (and trackpad pinch) interface zoom
  useEffect(() => {
    let accum = 0;
    let lastTs = 0;

    const onWheelZoom = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.deltaY === 0) return;
      // Never hijack zoom when an ImageLightbox is open (the lightbox zooms ONLY the image)
      if (document.querySelector('[data-docrun-image-lightbox="true"]')) return;

      // Prevent browser/WebView untracked zoom and block child E-Ink wheel page-turn handlers
      e.preventDefault();
      e.stopPropagation();

      const now = Date.now();
      const rawDelta =
        e.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? e.deltaY * 32
          : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? e.deltaY * 400
            : e.deltaY;

      // Reset fine accumulator on pause or direction reversal
      if (now - lastTs > 300 || (accum !== 0 && Math.sign(rawDelta) !== Math.sign(accum))) {
        accum = 0;
      }
      lastTs = now;

      let stepDelta = 0;
      if (Math.abs(rawDelta) >= 40) {
        // Discrete mouse wheel notch -> immediate 5% step
        stepDelta = rawDelta < 0 ? 5 : -5;
        accum = 0;
      } else {
        // Smooth trackpad pinch -> step every 24px accumulated
        accum += rawDelta;
        if (Math.abs(accum) >= 24) {
          stepDelta = accum < 0 ? 5 : -5;
          accum = accum - Math.sign(accum) * 24;
        }
      }

      if (stepDelta !== 0) {
        const cur = useDocRunStore.getState().settings.uiZoom;
        const next = stepUiZoom(cur, stepDelta);
        if (next !== cur) {
          useDocRunStore.getState().updateSettings({ uiZoom: next });
          showToast(`界面缩放：${next}%`);
        }
      }
    };

    window.addEventListener("wheel", onWheelZoom, {
      passive: false,
      capture: true,
    });
    return () => {
      window.removeEventListener("wheel", onWheelZoom, { capture: true });
    };
  }, [showToast]);

  const handleEditorChange = useCallback(
    (nextMd: string) => {
      latestMarkdownRef.current = nextMd;
      startTransition(() => {
        setMarkdown(nextMd);
      });
      setSaveState("dirty");

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      if (settings.autoSave) {
        saveTimerRef.current = window.setTimeout(() => {
          void flushSave();
        }, Math.max(150, settings.autoSaveDelayMs));
      }
    },
    [flushSave, settings.autoSave, settings.autoSaveDelayMs]
  );

  const handleAppendToNote = useCallback(
    (markdownSnippet: string) => {
      if (!activeNoteRef.current) {
        setErrorBanner("请先打开或新建一篇笔记，再进行摘录或克隆代码块。");
        return;
      }
      const base = latestMarkdownRef.current.trimEnd();
      const nextMd = `${base}\n\n${markdownSnippet.trim()}\n`;
      setEditorSeedMarkdown(nextMd);
      handleEditorChange(nextMd);
    },
    [handleEditorChange]
  );

  const handleClipArticleToVault = useCallback(
    async (
      relPath: string,
      clippedMd: string,
      imageStats?: { savedCount: number; failedCount: number }
    ) => {
      if (saveStateRef.current === "dirty") await flushSave();
      await writeVaultNote(relPath, clippedMd);
      const snap = await refreshVault();
      setVault(snap);
      await loadNote(relPath);
      const imgSuffix =
        imageStats && imageStats.savedCount > 0
          ? `（已本地缓存 ${imageStats.savedCount} 张图片${
              imageStats.failedCount > 0
                ? `，${imageStats.failedCount} 张跳过`
                : ""
            }）`
          : "";
      showToast(`已整理到本地：${relPath}${imgSuffix}`);
    },
    [flushSave, loadNote, setVault, showToast]
  );

  const handleOpenDailyNote = useCallback(async () => {
    const today = formatTodayDate();
    const dir = settings.dailyDir.replace(/^\/+|\/+$/g, "") || "daily";
    const relPath = `${dir}/${today}.md`;
    try {
      const existing = await vaultResolveWikilink(relPath);
      if (existing) {
        await loadNote(existing);
        return;
      }
      const template = `# ${today} 学习日记\n\n> [!NOTE]\n> 今日学习目标与编程实验记录。\n\n## 今日任务\n\n- [ ] 阅读 1 篇技术教程并试跑示例代码\n- [ ] 整理核心知识点与反链笔记\n\n## 代码草稿箱\n\n\`\`\`python\nprint("Hello, ${today}!")\n\`\`\`\n\n#日记 #学习记录\n`;
      if (saveStateRef.current === "dirty") await flushSave();
      const created = await createVaultNote(relPath, template);
      const snap = await refreshVault();
      setVault(snap);
      await loadNote(created.rel_path);
      showToast(`已创建今日日记：${created.rel_path}`);
    } catch (err) {
      setErrorBanner(`打开每日日记失败: ${String(err)}`);
    }
  }, [flushSave, loadNote, setVault, showToast]);

  const handleOpenReaderBacklink = useCallback(
    (target: { articleId?: string; highlightId?: string; url?: string }) => {
      setShowReader(true);
      setMobileTab("rss");
      setReaderJumpTarget({
        articleId: target.articleId,
        highlightId: target.highlightId,
        url: target.url,
        nonce: Date.now(),
      });
    },
    []
  );

  const handleOpenWikilink = useCallback(
    async (target: string) => {
      try {
        const resolved = await vaultResolveWikilink(target);
        if (resolved) {
          await loadNote(resolved);
          return;
        }
        const clean = target.replace(/\.md$/i, "").trim();
        if (!clean) return;
        if (window.confirm(`笔记 “${clean}” 尚不存在，是否立即新建并打开？`)) {
          if (saveStateRef.current === "dirty") await flushSave();
          const created = await createVaultNote(clean);
          const snap = await refreshVault();
          setVault(snap);
          await loadNote(created.rel_path);
          showToast(`已新建双链笔记：${created.rel_path}`);
        }
      } catch (err) {
        setErrorBanner(`双链跳转失败: ${String(err)}`);
      }
    },
    [flushSave, loadNote, setVault, showToast]
  );

  const handlePickVault = async () => {
    try {
      if (saveStateRef.current === "dirty") await flushSave();
      const snap = await pickAndOpenVault();
      if (!snap) return;
      setVault(snap);
      setSelectedTag(null);
      setOpenTabs([]);
      void fetchRunners().then(setRunners);
      const first = findFirstNote(snap.entries);
      if (first) {
        await loadNote(first);
      } else {
        setActiveNotePath(null);
        applyExternalMarkdown("");
        void refreshKnowledgeMeta(null);
      }
    } catch (err) {
      setErrorBanner(`切换文件夹失败: ${String(err)}`);
    }
  };

  const handleRefreshVault = async () => {
    try {
      const snap = await refreshVault();
      setVault(snap);
      void refreshKnowledgeMeta();
      void fetchRunners().then(setRunners);
    } catch (err) {
      setErrorBanner(`刷新目录失败: ${String(err)}`);
    }
  };

  const handleCreateItemSubmit = async () => {
    const trimmed = newItemName.trim();
    const mode = creatingMode;
    if (!trimmed || !mode) {
      setCreatingMode(null);
      return;
    }
    try {
      if (mode === "folder") {
        await vaultCreateFolder(trimmed);
        const snap = await refreshVault();
        setVault(snap);
        showToast(`已创建文件夹：${trimmed}`);
      } else {
        if (saveStateRef.current === "dirty") await flushSave();
        const created = await createVaultNote(trimmed);
        const snap = await refreshVault();
        setVault(snap);
        await loadNote(created.rel_path);
      }
      setCreatingMode(null);
      setNewItemName("");
    } catch (err) {
      setErrorBanner(`创建失败: ${String(err)}`);
    }
  };

  const handleCommitRename = async (oldRelPath: string) => {
    const trimmed = renameDraft.trim();
    setRenamingPath(null);
    if (!trimmed) return;
    const oldDir = oldRelPath.includes("/")
      ? oldRelPath.slice(0, oldRelPath.lastIndexOf("/") + 1)
      : "";
    const nextRel = trimmed.includes("/") ? trimmed : `${oldDir}${trimmed}`;
    if (nextRel === oldRelPath || `${nextRel}.md` === oldRelPath) return;

    try {
      if (saveStateRef.current === "dirty" && activeNoteRef.current === oldRelPath) {
        await flushSave();
      }
      const renamed = await renameVaultNote(oldRelPath, nextRel);
      const snap = await refreshVault();
      setVault(snap);
      setOpenTabs((prev) => prev.map((p) => (p === oldRelPath ? renamed : p)));
      setPinnedNotes((prev) => {
        if (!prev.includes(oldRelPath)) return prev;
        const next = prev.map((p) => (p === oldRelPath ? renamed : p));
        try {
          localStorage.setItem("docrun_pinned_notes_v1", JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      if (activeNoteRef.current === oldRelPath) {
        setActiveNotePath(renamed);
      }
      void refreshKnowledgeMeta(renamed);
      showToast(`已重命名为 ${renamed}（双链已自动同步）`);
    } catch (err) {
      setErrorBanner(`重命名失败: ${String(err)}`);
    }
  };

  const handleMoveNoteToFolder = async (
    oldRelPath: string,
    targetFolderRel: string
  ) => {
    const fileName = oldRelPath.includes("/")
      ? oldRelPath.slice(oldRelPath.lastIndexOf("/") + 1)
      : oldRelPath;
    const nextRel = targetFolderRel ? `${targetFolderRel}/${fileName}` : fileName;
    if (nextRel === oldRelPath) return;
    try {
      if (saveStateRef.current === "dirty" && activeNoteRef.current === oldRelPath) {
        await flushSave();
      }
      const renamed = await renameVaultNote(oldRelPath, nextRel);
      const snap = await refreshVault();
      setVault(snap);
      setOpenTabs((prev) => prev.map((p) => (p === oldRelPath ? renamed : p)));
      setPinnedNotes((prev) => {
        if (!prev.includes(oldRelPath)) return prev;
        const next = prev.map((p) => (p === oldRelPath ? renamed : p));
        try {
          localStorage.setItem("docrun_pinned_notes_v1", JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      if (activeNoteRef.current === oldRelPath) {
        setActiveNotePath(renamed);
      }
      void refreshKnowledgeMeta(renamed);
      showToast(`已移动到 ${renamed}`);
    } catch (err) {
      setErrorBanner(`移动笔记失败: ${String(err)}`);
    }
  };

  const handleRenameFolder = async (oldFolderRel: string) => {
    const nextInput = window.prompt(
      "输入新的文件夹路径或名称：",
      oldFolderRel
    );
    const trimmed = nextInput?.trim().replace(/^\/+|\/+$/g, "");
    if (!trimmed || trimmed === oldFolderRel) return;
    try {
      if (saveStateRef.current === "dirty") await flushSave();
      const renamed = await vaultRenameFolder(oldFolderRel, trimmed);
      const snap = await refreshVault();
      setVault(snap);
      const oldPrefix = `${oldFolderRel}/`;
      const newPrefix = `${renamed}/`;
      setOpenTabs((prev) =>
        prev.map((p) =>
          p.startsWith(oldPrefix) ? `${newPrefix}${p.slice(oldPrefix.length)}` : p
        )
      );
      setPinnedNotes((prev) => {
        const next = prev.map((p) =>
          p.startsWith(oldPrefix) ? `${newPrefix}${p.slice(oldPrefix.length)}` : p
        );
        try {
          localStorage.setItem("docrun_pinned_notes_v1", JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
      if (activeNoteRef.current?.startsWith(oldPrefix)) {
        setActiveNotePath(
          `${newPrefix}${activeNoteRef.current.slice(oldPrefix.length)}`
        );
      }
      void refreshKnowledgeMeta();
      showToast(`文件夹已重命名为 ${renamed}`);
    } catch (err) {
      setErrorBanner(`重命名文件夹失败: ${String(err)}`);
    }
  };

  const handleDeleteFolder = async (folderRel: string) => {
    if (
      !window.confirm(
        `确定删除文件夹 "${folderRel}" 吗？\n其中的所有 Markdown 笔记会先安全移入回收站，可在「历史与回收站」恢复。`
      )
    ) {
      return;
    }
    try {
      if (saveStateRef.current === "dirty") await flushSave();
      const trashedCount = await vaultDeleteFolder(folderRel);
      const snap = await refreshVault();
      setVault(snap);
      const prefix = `${folderRel}/`;
      setOpenTabs((prev) => prev.filter((p) => !p.startsWith(prefix)));
      if (activeNoteRef.current?.startsWith(prefix)) {
        const next = findFirstNote(snap.entries);
        if (next) {
          await loadNote(next);
        } else {
          setActiveNotePath(null);
          applyExternalMarkdown("");
          void refreshKnowledgeMeta(null);
        }
      } else {
        void refreshKnowledgeMeta();
      }
      showToast(
        trashedCount > 0
          ? `已删除文件夹，${trashedCount} 篇笔记已移入回收站`
          : `已删除空文件夹 ${folderRel}`
      );
    } catch (err) {
      setErrorBanner(`删除文件夹失败: ${String(err)}`);
    }
  };

  const handleDeleteNote = async (relPath: string) => {
    if (!window.confirm(`确定删除本地文件 "${relPath}" 吗？`)) return;
    try {
      await deleteVaultNote(relPath);
      const snap = await refreshVault();
      setVault(snap);
      setOpenTabs((prev) => prev.filter((p) => p !== relPath));
      if (activeNotePath === relPath) {
        const next = findFirstNote(snap.entries);
        if (next) {
          await loadNote(next);
        } else {
          setActiveNotePath(null);
          applyExternalMarkdown("");
          void refreshKnowledgeMeta(null);
        }
      } else {
        void refreshKnowledgeMeta();
      }
    } catch (err) {
      setErrorBanner(`删除失败: ${String(err)}`);
    }
  };

  const activeNoteTitle = useMemo(() => {
    if (!activeNotePath) return "DocRun-Note";
    return getNoteDisplayName(activeNotePath) || "DocRun-Note";
  }, [activeNotePath]);

  const handleExportHtml = useCallback(async () => {
    if (!activeNotePath) {
      setErrorBanner("请先打开一篇笔记再导出。");
      return;
    }
    try {
      const saved = await exportNoteAsHtml({
        noteTitle: activeNoteTitle,
        noteRelPath: activeNotePath,
        markdown: latestMarkdownRef.current,
        codeOutputs,
        includeOutputs: true,
      });
      if (saved) showToast(`已导出 HTML：${saved}`);
    } catch (err) {
      setErrorBanner(`导出 HTML 失败: ${String(err)}`);
    }
  }, [activeNotePath, activeNoteTitle, codeOutputs, showToast]);

  const handleExportMarkdown = useCallback(async () => {
    if (!activeNotePath) {
      setErrorBanner("请先打开一篇笔记再导出。");
      return;
    }
    try {
      const saved = await exportNoteAsMarkdown({
        noteTitle: activeNoteTitle,
        noteRelPath: activeNotePath,
        markdown: latestMarkdownRef.current,
        codeOutputs,
        includeOutputs: true,
        inlineImagesAsBase64: true,
      });
      if (saved) showToast(`已导出 Markdown（图片已内嵌 Base64）：${saved}`);
    } catch (err) {
      setErrorBanner(`导出 Markdown 失败: ${String(err)}`);
    }
  }, [activeNotePath, activeNoteTitle, codeOutputs, showToast]);

  const handleExportPdf = useCallback(() => {
    if (!activeNotePath) {
      setErrorBanner("请先打开一篇笔记再导出 PDF。");
      return;
    }
    switchEditorMode("wysiwyg");
    window.setTimeout(() => {
      void exportNoteAsPdf({
        noteTitle: activeNoteTitle,
        markdown: latestMarkdownRef.current,
        codeOutputs,
      }).then((res) => {
        if (res === "exported_html") {
          showToast("移动端已导出可打印排版 HTML，可在浏览器中另存为 PDF");
        }
      });
    }, 120);
  }, [activeNotePath, activeNoteTitle, codeOutputs, showToast, switchEditorMode]);

  const handleCreateNoteFromText = useCallback(
    async (title: string, content: string) => {
      try {
        if (saveStateRef.current === "dirty") await flushSave();
        const safe = title.replace(/[\\/:*?"<>|]+/g, "-").trim() || "导出笔记";
        let rel = `${safe}.md`;
        try {
          const created = await createVaultNote(rel, content);
          rel = created.rel_path;
        } catch {
          rel = `${safe}-${String(Date.now()).slice(-4)}.md`;
          const created = await createVaultNote(rel, content);
          rel = created.rel_path;
        }
        const snap = await refreshVault();
        setVault(snap);
        await loadNote(rel);
        showToast(`已创建新笔记：${rel}`);
      } catch (err) {
        setErrorBanner(`创建新笔记失败: ${String(err)}`);
      }
    },
    [flushSave, loadNote, setVault, showToast]
  );

  const handleApplyTransformedMarkdown = useCallback(
    (nextText: string) => {
      setEditorSeedMarkdown(nextText);
      handleEditorChange(nextText);
      showToast("已将处理结果应用到当前笔记");
    },
    [handleEditorChange, showToast]
  );

  const handleDirectBinaryToBase64 = useCallback(async () => {
    try {
      const res = await pickBinaryFileAsBase64();
      if (res.cancelled) return;
      if (res.base64 !== undefined) {
        const cur = editorFlushRef.current?.() ?? latestMarkdownRef.current;
        const next = cur ? `${cur}\n${res.base64}` : res.base64;
        setEditorSeedMarkdown(next);
        handleEditorChange(next);
      }
      showToast(res.summary);
    } catch (err) {
      setErrorBanner(`二进制转 Base64 失败：${String(err)}`);
    }
  }, [handleEditorChange, showToast]);

  const handleDirectBase64ToBinary = useCallback(async () => {
    try {
      const sel =
        editorSelectionRef.current?.getSelectedText().trim() ||
        window.getSelection()?.toString().trim() ||
        "";
      const cur = editorFlushRef.current?.() ?? latestMarkdownRef.current;
      const res = await dumpBase64TextToBinaryFile(sel || cur);
      if (res.cancelled) return;
      showToast(res.summary);
    } catch (err) {
      setErrorBanner(`Base64 转二进制失败：${String(err)}`);
    }
  }, [showToast]);

  const paletteActions: PaletteAction[] = useMemo(
    () => {
      void macroListVersion;
      const savedMacros = loadSavedMacros();
      return [
      {
        id: "new-note",
        label: "新建 Markdown 笔记",
        hint: "Ctrl+N",
        icon: "new",
        run: () => {
          setShowSidebar(true);
          setMobileTab("files");
          setCreatingMode("note");
        },
      },
      {
        id: "daily-note",
        label: "打开或创建今日学习日记",
        icon: "new",
        run: () => void handleOpenDailyNote(),
      },
      {
        id: "open-graph",
        label: "打开双链知识图谱",
        icon: "focus",
        run: () => setGraphOpen(true),
      },
      {
        id: "toggle-mode",
        label:
          editorMode === "wysiwyg"
            ? "切换至纯 Markdown 源码模式"
            : "切换至所见即所得渲染模式",
        hint: "Ctrl+/",
        icon: "mode",
        run: toggleEditorMode,
      },
      {
        id: "toggle-reader",
        label: showReader ? "切换到 MD 笔记" : "切换到阅读 / RSS",
        hint: "Ctrl+\\",
        icon: "reader",
        run: () => setShowReader((v) => !v),
      },
      {
        id: "focus-mode",
        label: focusMode ? "退出专注写作模式" : "进入专注写作模式",
        icon: "focus",
        run: () => {
          if (focusMode) {
            setShowSidebar(true);
          } else {
            setShowSidebar(false);
            setShowReader(false);
          }
        },
      },
      {
        id: "export-html",
        label: "导出当前笔记为独立 HTML",
        icon: "html",
        run: () => void handleExportHtml(),
      },
      {
        id: "export-md",
        label: "导出当前 Markdown（附带最新代码运行输出）",
        icon: "md",
        run: () => void handleExportMarkdown(),
      },
      {
        id: "export-pdf",
        label: "打印 / 导出当前笔记为 PDF",
        icon: "pdf",
        run: handleExportPdf,
      },
      {
        id: "open-settings",
        label: "打开偏好设置（语言 / 排版 / 备份 / Git 同步 / 快捷键）",
        hint: settings.keybindings.openSettings,
        icon: "focus",
        run: () => setSettingsOpen(true),
      },
      {
        id: "ui-zoom-in",
        label: `整体放大界面（当前 ${settings.uiZoom}% → ${stepUiZoom(settings.uiZoom, 10)}%）`,
        hint: "Ctrl+=",
        icon: "focus",
        run: () => {
          const next = stepUiZoom(useDocRunStore.getState().settings.uiZoom, 10);
          useDocRunStore.getState().updateSettings({ uiZoom: next });
          showToast(`界面缩放：${next}%`);
        },
      },
      {
        id: "ui-zoom-out",
        label: `整体缩小界面（当前 ${settings.uiZoom}% → ${stepUiZoom(settings.uiZoom, -10)}%）`,
        hint: "Ctrl+-",
        icon: "focus",
        run: () => {
          const next = stepUiZoom(useDocRunStore.getState().settings.uiZoom, -10);
          useDocRunStore.getState().updateSettings({ uiZoom: next });
          showToast(`界面缩放：${next}%`);
        },
      },
      {
        id: "ui-zoom-reset",
        label: "还原默认界面缩放（100%）",
        hint: "Ctrl+0",
        icon: "focus",
        run: () => {
          useDocRunStore.getState().updateSettings({ uiZoom: UI_ZOOM_DEFAULT });
          showToast("界面缩放：100%（已还原默认）");
        },
      },
      {
        id: "open-local-md",
        label: "打开本地任意 Markdown 文档（原地编辑）",
        hint: "Ctrl+O",
        icon: "new",
        run: () => void handleOpenLocalMarkdown(),
      },
      {
        id: "import-md",
        label: "批量导入 Markdown 文档到当前笔记库",
        hint: "Ctrl+Shift+I",
        icon: "new",
        run: () => void handleImportMarkdownFiles(),
      },
      {
        id: "open-templates",
        label: "从模板库新建或插入笔记模板",
        hint: settings.keybindings.openTemplates,
        icon: "new",
        run: () => setTemplatesOpen(true),
      },
      {
        id: "global-replace",
        label: "跨文档全局查找与替换（支持正则）",
        hint: settings.keybindings.globalReplace,
        icon: "focus",
        run: () => setGlobalReplaceOpen(true),
      },
      {
        id: "history-trash",
        label: "查看文档历史版本与回收站",
        hint: settings.keybindings.openHistory,
        icon: "focus",
        run: () => {
          setHistoryTrashTab("history");
          setHistoryTrashOpen(true);
        },
      },
      {
        id: "toggle-split",
        label: splitMode ? "关闭左右双文档分屏对照" : "开启左右双文档分屏对照",
        hint: settings.keybindings.toggleSplit,
        icon: "mode",
        run: handleToggleSplit,
      },
      {
        id: "text-workbench",
        label: "文本清洗、行排序去重与批量正则替换",
        hint: "Ctrl+Shift+E",
        icon: "focus",
        run: () => {
          setTextWorkbenchTab("lines");
          setTextWorkbenchOpen(true);
        },
      },
      {
        id: "open-encode-decode",
        label: "打开编码与解码弹窗（Base64 与二进制互转）",
        hint: "Ctrl+Shift+B",
        icon: "mode",
        run: () => openEncodeDecodeModal("b64-to-bin"),
      },
      {
        id: "direct-bin-to-b64",
        label: "二进制文件转 Base64（一步直达并插入笔记）",
        icon: "mode",
        run: () => void handleDirectBinaryToBase64(),
      },
      {
        id: "direct-b64-to-bin",
        label: "Base64 转二进制文件（一步另存为）",
        icon: "mode",
        run: () => void handleDirectBase64ToBinary(),
      },
      {
        id: "csv-editor",
        label: "表格数据单元格编辑器（筛选 / 排序 / 统计）",
        hint: "Ctrl+Shift+G",
        icon: "mode",
        run: () => setCsvEditorOpen(true),
      },
      {
        id: "large-file",
        label: "超大文件流式查看与批处理（分块 / 转码 / 拆分合并）",
        hint: "Ctrl+Shift+L",
        icon: "focus",
        run: () => setLargeFileOpen(true),
      },
      {
        id: "diff-compare",
        label: "文档同步对比与逐块合并",
        hint: "Ctrl+Shift+D",
        icon: "mode",
        run: () => setDiffCompareOpen(true),
      },
      {
        id: "macro-studio",
        label: "自动化宏脚本工作室",
        hint: "Ctrl+Shift+M",
        icon: "focus",
        run: () => {
          setDraftMacroCode(null);
          setMacroOpen(true);
        },
      },
      ...savedMacros.map(
        (m): PaletteAction => ({
          id: `run-macro-${m.id}`,
          label: `运行宏：${m.name}（${m.description}）`,
          hint: "宏脚本",
          icon: "focus",
          run: () => {
            const current = editorFlushRef.current?.() ?? latestMarkdownRef.current;
            const res = runJsMacro(m.code, current);
            if (!res.ok) {
              setErrorBanner(`宏「${m.name}」执行失败：${res.error}`);
              return;
            }
            if (res.changed) {
              handleApplyTransformedMarkdown(res.outputText);
            }
            showToast(
              res.logs.length > 0
                ? `宏「${m.name}」：${res.logs[res.logs.length - 1]}`
                : `宏「${m.name}」执行完成 (${res.elapsedMs} ms)`
            );
          },
        })
      ),
      {
        id: "clean-orphan-assets",
        label: "扫描并清理孤儿图片 / 未引用附件（支持同步删除云端）",
        hint: "清理",
        icon: "focus",
        run: () => {
          setSettingsInitialTab("sync");
          setSettingsOpen(true);
          setAutoScanOrphansNonce((n) => n + 1);
        },
      },
      {
        id: "open-web-reader",
        label: "网页链接净化阅读（打开网址输入栏）",
        hint: "网页",
        icon: "reader",
        run: () => {
          setWorkspaceView("reader");
          setReaderJumpTarget({ openUrlBar: true, nonce: Date.now() });
        },
      },
      {
        id: "highlights-hub",
        label: "打开全局高亮与批注汇总中心（一键生成读书笔记）",
        hint: "批注",
        icon: "focus",
        run: () => setHighlightsHubOpen(true),
      },
      {
        id: "ai-workbench-mode",
        label: aiWorkbenchMode
          ? "切回笔记与阅读工作区（保持 AI 后台会话）"
          : "一键切换 AI 工作台模式（Codex 风格 / Antigravity CLI）",
        hint: "Ctrl+Shift+A",
        icon: "focus",
        run: () => toggleAiWorkbenchMode(),
      },
      {
        id: "ai-assistant",
        label: "打开 AI 助手（Antigravity ACP / BYOK）",
        hint: "AI",
        icon: "focus",
        run: () => {
          setAiInitialPrompt(null);
          setAiAssistantOpen(true);
        },
      },
      {
        id: "flashcards-srs",
        label: "打开 FSRS 间隔重复闪卡复习（生词/高亮/问答）",
        hint: "闪卡",
        icon: "focus",
        run: () => setFlashcardsOpen(true),
      },
      {
        id: "calendar-stats",
        label: "打开日记月历与写作/阅读统计热力图",
        hint: "统计",
        icon: "focus",
        run: () => setCalendarStatsOpen(true),
      },
      {
        id: "shortcuts",
        label: "查看全部快捷键一览",
        icon: "keys",
        run: () => setModal("shortcuts"),
      },
      ...APP_THEMES.map(
        (themeOpt): PaletteAction => ({
          id: `theme-${themeOpt.id}`,
          label: `切换配色主题：${themeOpt.name}（${themeOpt.description}）`,
          hint: appTheme === themeOpt.id ? "当前" : undefined,
          icon: "focus",
          run: () => setAppTheme(themeOpt.id),
        })
      ),
      ];
    },
    [
      appTheme,
      editorMode,
      focusMode,
      handleApplyTransformedMarkdown,
      handleDirectBase64ToBinary,
      handleDirectBinaryToBase64,
      handleExportHtml,
      handleExportMarkdown,
      handleExportPdf,
      handleOpenDailyNote,
      handleToggleSplit,
      macroListVersion,
      setAppTheme,
      settings.keybindings,
      settings.uiZoom,
      showReader,
      showToast,
      splitMode,
    ]
  );

  const toggleDirCollapse = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const collectAllDirPaths = useCallback((entries: NoteEntry[]): string[] => {
    const out: string[] = [];
    const walk = (list: NoteEntry[]) => {
      for (const e of list) {
        if (e.is_dir) {
          out.push(e.rel_path);
          walk(e.children);
        }
      }
    };
    walk(entries);
    return out;
  }, []);

  const handleDuplicateNote = useCallback(
    async (relPath: string) => {
      try {
        const content = await readVaultNote(relPath);
        const base = relPath.replace(/\.md$/i, "");
        let target = `${base}-副本.md`;
        try {
          const created = await createVaultNote(target, content);
          target = created.rel_path;
        } catch {
          target = `${base}-副本-${String(Date.now()).slice(-4)}.md`;
          const created = await createVaultNote(target, content);
          target = created.rel_path;
        }
        const snap = await refreshVault();
        setVault(snap);
        await loadNote(target);
        showToast(`已创建副本：${target}`);
      } catch (err) {
        setErrorBanner(`创建副本失败: ${String(err)}`);
      }
    },
    [loadNote, setVault, showToast]
  );

  const openNoteContextMenu = (e: ContextPointEvent, entry: NoteEntry) => {
    e.preventDefault?.();
    e.stopPropagation?.();
    const items: ContextMenuItem[] = [
      {
        id: "tree-open",
        label: "打开笔记",
        icon: <FileText className="h-3.5 w-3.5" />,
        onClick: () => void loadNote(entry.rel_path),
      },
      {
        id: "tree-split",
        label: "在右侧分屏对照打开",
        icon: <Columns2 className="h-3.5 w-3.5" />,
        onClick: () => {
          setSplitMode(true);
          void loadSecondaryNote(entry.rel_path);
        },
      },
      {
        id: "tree-diff",
        label: "与当前笔记差异对比",
        icon: <GitCompare className="h-3.5 w-3.5" />,
        disabled: entry.rel_path === activeNotePath,
        dividerAfter: true,
        onClick: () => {
          setDiffInitialRightPath(entry.rel_path);
          setDiffCompareOpen(true);
        },
      },
      {
        id: "tree-pin",
        label: pinnedNotes.includes(entry.rel_path) ? "取消置顶" : "置顶笔记",
        icon: pinnedNotes.includes(entry.rel_path) ? (
          <PinOff className="h-3.5 w-3.5" />
        ) : (
          <Pin className="h-3.5 w-3.5" />
        ),
        onClick: () => {
          togglePinNote(entry.rel_path);
          showToast(
            pinnedNotes.includes(entry.rel_path)
              ? `已取消置顶：${entry.title}`
              : `已置顶笔记：${entry.title}`
          );
        },
      },
      {
        id: "tree-dup",
        label: "创建笔记副本",
        icon: <Copy className="h-3.5 w-3.5" />,
        onClick: () => void handleDuplicateNote(entry.rel_path),
      },
      {
        id: "tree-rename",
        label: "重命名",
        icon: <Pencil className="h-3.5 w-3.5" />,
        onClick: () => {
          setRenamingPath(entry.rel_path);
          setRenameDraft(entry.title);
        },
      },
      {
        id: "tree-copy-wikilink",
        label: "复制双链引用",
        icon: <Link2 className="h-3.5 w-3.5" />,
        onClick: () => {
          void navigator.clipboard.writeText(`[[${entry.title}]]`);
          showToast(`已复制双链：[[${entry.title}]]`);
        },
      },
      {
        id: "tree-copy-path",
        label: "复制相对路径",
        icon: <Copy className="h-3.5 w-3.5" />,
        dividerAfter: true,
        onClick: () => {
          void navigator.clipboard.writeText(entry.rel_path);
          showToast(`已复制路径：${entry.rel_path}`);
        },
      },
      {
        id: "tree-del",
        label: "移入回收站",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        onClick: () => void handleDeleteNote(entry.rel_path),
      },
    ];
    setAppCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const openFolderContextMenu = (e: ContextPointEvent, entry: NoteEntry) => {
    e.preventDefault?.();
    e.stopPropagation?.();
    const isCollapsed = collapsedDirs.has(entry.rel_path);
    const items: ContextMenuItem[] = [
      {
        id: "dir-new-note",
        label: "在此文件夹新建笔记",
        icon: <FilePlus2 className="h-3.5 w-3.5" />,
        onClick: () => {
          setCreatingMode("note");
          setNewItemName(`${entry.rel_path}/`);
        },
      },
      {
        id: "dir-new-sub",
        label: "在此新建子文件夹",
        icon: <FolderPlus className="h-3.5 w-3.5" />,
        dividerAfter: true,
        onClick: () => {
          setCreatingMode("folder");
          setNewItemName(`${entry.rel_path}/`);
        },
      },
      {
        id: "dir-toggle",
        label: isCollapsed ? "展开文件夹" : "折叠文件夹",
        icon: <Folder className="h-3.5 w-3.5" />,
        onClick: () => toggleDirCollapse(entry.rel_path),
      },
      {
        id: "dir-rename",
        label: "重命名文件夹",
        icon: <Pencil className="h-3.5 w-3.5" />,
        onClick: () => void handleRenameFolder(entry.rel_path),
      },
      {
        id: "dir-copy-path",
        label: "复制文件夹路径",
        icon: <Copy className="h-3.5 w-3.5" />,
        dividerAfter: true,
        onClick: () => {
          void navigator.clipboard.writeText(entry.rel_path);
          showToast(`已复制路径：${entry.rel_path}`);
        },
      },
      {
        id: "dir-delete",
        label: "删除文件夹（笔记移入回收站）",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        onClick: () => void handleDeleteFolder(entry.rel_path),
      },
    ];
    setAppCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const openSidebarBlankContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const allDirs = collectAllDirPaths(vault?.entries ?? []);
    const items: ContextMenuItem[] = [
      {
        id: "sb-new-note",
        label: "新建笔记",
        shortcut: "Ctrl+N",
        icon: <FilePlus2 className="h-3.5 w-3.5" />,
        onClick: () => {
          setCreatingMode("note");
          setNewItemName("");
        },
      },
      {
        id: "sb-open-local-md",
        label: "打开本地 Markdown 文档...",
        shortcut: "Ctrl+O",
        icon: <FolderInput className="h-3.5 w-3.5" />,
        onClick: () => void handleOpenLocalMarkdown(),
      },
      {
        id: "sb-import-md",
        label: "导入 Markdown 到笔记库...",
        shortcut: "Ctrl+Shift+I",
        icon: <FileUp className="h-3.5 w-3.5" />,
        dividerAfter: true,
        onClick: () => void handleImportMarkdownFiles(),
      },
      {
        id: "sb-new-folder",
        label: "新建文件夹",
        icon: <FolderPlus className="h-3.5 w-3.5" />,
        onClick: () => {
          setCreatingMode("folder");
          setNewItemName("");
        },
      },
      {
        id: "sb-daily",
        label: "打开今日学习日记",
        icon: <Calendar className="h-3.5 w-3.5" />,
        onClick: () => void handleOpenDailyNote(),
      },
      {
        id: "sb-tpl",
        label: "从模板新建笔记",
        icon: <LayoutTemplate className="h-3.5 w-3.5" />,
        dividerAfter: true,
        onClick: () => setTemplatesOpen(true),
      },
      {
        id: "sb-expand-all",
        label: "全部展开文件夹",
        disabled: allDirs.length === 0,
        onClick: () => setCollapsedDirs(new Set()),
      },
      {
        id: "sb-collapse-all",
        label: "全部折叠文件夹",
        disabled: allDirs.length === 0,
        dividerAfter: true,
        onClick: () => setCollapsedDirs(new Set(allDirs)),
      },
      {
        id: "sb-refresh",
        label: "刷新目录树",
        icon: <RefreshCw className="h-3.5 w-3.5" />,
        onClick: () => void handleRefreshVault(),
      },
    ];
    setAppCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const openTabContextMenu = (e: React.MouseEvent, tabPath: string) => {
    e.preventDefault();
    e.stopPropagation();
    const tabIdx = openTabs.indexOf(tabPath);
    const isExternal = isExternalNotePath(tabPath);
    const title = getNoteDisplayName(tabPath);
    const items: ContextMenuItem[] = [
      {
        id: "tab-close",
        label: "关闭当前标签",
        onClick: () => void handleCloseTab(tabPath),
      },
      {
        id: "tab-close-others",
        label: "关闭其他标签",
        disabled: openTabs.length <= 1,
        onClick: () => {
          setOpenTabs([tabPath]);
          if (activeNotePath !== tabPath) void loadNote(tabPath);
        },
      },
      {
        id: "tab-close-right",
        label: "关闭右侧标签",
        disabled: tabIdx < 0 || tabIdx >= openTabs.length - 1,
        onClick: () => {
          const kept = openTabs.slice(0, tabIdx + 1);
          setOpenTabs(kept);
          if (activeNotePath && !kept.includes(activeNotePath)) {
            void loadNote(tabPath);
          }
        },
      },
      {
        id: "tab-close-all",
        label: "关闭全部标签",
        dividerAfter: true,
        onClick: () => setOpenTabs([]),
      },
      {
        id: "tab-split",
        label: "在右侧分屏对照打开",
        icon: <Columns2 className="h-3.5 w-3.5" />,
        onClick: () => {
          setSplitMode(true);
          void loadSecondaryNote(tabPath);
        },
      },
      ...(isExternal
        ? [
            {
              id: "tab-import-external",
              label: "导入到当前笔记库",
              icon: <FileUp className="h-3.5 w-3.5" />,
              onClick: () => {
                void (async () => {
                  try {
                    if (tabPath === activeNotePath) {
                      await handleImportActiveExternalToVault();
                    } else {
                      const absPath = unwrapExternalNotePath(tabPath);
                      const fileName = absPath.split(/[\\/]/).pop() || "imported.md";
                      const text = await readLocalTextFile(absPath);
                      const rel = await importMarkdownContentToVault(fileName, text, true);
                      setOpenTabs((prev) => prev.filter((p) => p !== tabPath));
                      showToast(`已导入到当前笔记库：${rel}`);
                    }
                  } catch (err) {
                    setErrorBanner(`导入到笔记库失败: ${String(err)}`);
                  }
                })();
              },
            },
            {
              id: "tab-copy-abs-path",
              label: "复制本地文件路径",
              icon: <Copy className="h-3.5 w-3.5" />,
              onClick: () => {
                const absPath = unwrapExternalNotePath(tabPath);
                void navigator.clipboard.writeText(absPath);
                showToast(`已复制路径：${absPath}`);
              },
            },
          ]
        : [
            {
              id: "tab-diff",
              label: "与当前笔记差异对比",
              icon: <GitCompare className="h-3.5 w-3.5" />,
              disabled: tabPath === activeNotePath,
              onClick: () => {
                setDiffInitialRightPath(tabPath);
                setDiffCompareOpen(true);
              },
            },
            {
              id: "tab-copy-link",
              label: "复制双链引用",
              icon: <Link2 className="h-3.5 w-3.5" />,
              onClick: () => {
                void navigator.clipboard.writeText(`[[${title}]]`);
                showToast(`已复制双链：[[${title}]]`);
              },
            },
          ]),
    ];
    setAppCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const renderTree = (entries: NoteEntry[], depth = 0) => {
    const ordered = [...entries].sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      if (!a.is_dir && !b.is_dir) {
        const aPin = pinnedNotes.includes(a.rel_path);
        const bPin = pinnedNotes.includes(b.rel_path);
        if (aPin !== bPin) return aPin ? -1 : 1;
      }
      return a.title.localeCompare(b.title, "zh-CN");
    });

    return (
    <ul className="space-y-0.5">
      {ordered.map((entry) => {
        const isPinned = !entry.is_dir && pinnedNotes.includes(entry.rel_path);
        return (
        <li key={entry.rel_path}>
          {entry.is_dir ? (
            <div
              onDragOver={(e) => {
                if (!draggedNotePath) return;
                e.preventDefault();
                e.stopPropagation();
                if (dragOverDir !== entry.rel_path) setDragOverDir(entry.rel_path);
              }}
              onDragLeave={() => {
                if (dragOverDir === entry.rel_path) setDragOverDir(null);
              }}
              onDrop={(e) => {
                if (!draggedNotePath) return;
                e.preventDefault();
                e.stopPropagation();
                const moving = draggedNotePath;
                setDraggedNotePath(null);
                setDragOverDir(null);
                void handleMoveNoteToFolder(moving, entry.rel_path);
              }}
            >
              <button
                type="button"
                onClick={() => toggleDirCollapse(entry.rel_path)}
                onContextMenu={(e) => openFolderContextMenu(e, entry)}
                {...createLongPressHandlers((x, y) =>
                  openFolderContextMenu({ clientX: x, clientY: y }, entry)
                )}
                className={`flex w-full items-center gap-1.5 rounded-md px-2 py-2 text-left text-xs font-medium transition lg:py-1 ${
                  dragOverDir === entry.rel_path
                    ? "bg-sky-500/20 text-sky-200 ring-1 ring-sky-500/50"
                    : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
                }`}
                style={{ paddingLeft: `${depth * 12 + 6}px` }}
              >
                <ChevronRight
                  className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 lg:h-3 lg:w-3 ${
                    collapsedDirs.has(entry.rel_path) ? "rotate-0" : "rotate-90"
                  }`}
                />
                <Folder className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                <span className="truncate">{entry.title}</span>
              </button>
              {!collapsedDirs.has(entry.rel_path) &&
                entry.children.length > 0 &&
                renderTree(entry.children, depth + 1)}
            </div>
          ) : renamingPath === entry.rel_path ? (
            <div
              className="py-1 pr-1"
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
            >
              <input
                type="text"
                autoFocus
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => void handleCommitRename(entry.rel_path)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    void handleCommitRename(entry.rel_path);
                  } else if (e.key === "Escape") {
                    setRenamingPath(null);
                  }
                }}
                className="w-full rounded border border-sky-500 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:outline-none"
              />
            </div>
          ) : (
            <div
              draggable
              onDragStart={(e) => {
                setDraggedNotePath(entry.rel_path);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", entry.rel_path);
              }}
              onDragEnd={() => {
                setDraggedNotePath(null);
                setDragOverDir(null);
              }}
              onContextMenu={(e) => openNoteContextMenu(e, entry)}
              {...createLongPressHandlers((x, y) =>
                openNoteContextMenu({ clientX: x, clientY: y }, entry)
              )}
              className={`group flex items-center justify-between rounded-md pr-1 text-sm transition ${
                activeNotePath === entry.rel_path
                  ? "bg-sky-500/15 text-sky-300"
                  : "text-slate-300 hover:bg-slate-800/60"
              }`}
            >
              <button
                type="button"
                onClick={() => void loadNote(entry.rel_path)}
                className="flex min-w-0 flex-1 items-center gap-2 py-2.5 text-left lg:py-1.5"
                style={{ paddingLeft: `${depth * 12 + 8}px` }}
              >
                {isPinned ? (
                  <Pin className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0 opacity-75" />
                )}
                <span className="truncate text-sm lg:text-xs">{entry.title}</span>
              </button>
              <div className="hidden items-center gap-0.5 group-hover:flex">
                <button
                  type="button"
                  onClick={() => togglePinNote(entry.rel_path)}
                  className={`rounded p-1 hover:bg-slate-800 ${
                    isPinned ? "text-amber-400" : "text-slate-500 hover:text-amber-300"
                  }`}
                  title={isPinned ? "取消置顶" : "置顶笔记"}
                >
                  <Pin className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRenamingPath(entry.rel_path);
                    setRenameDraft(entry.title);
                  }}
                  className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-sky-300"
                  title="重命名笔记"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteNote(entry.rel_path)}
                  className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                  title="删除笔记"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
        </li>
        );
      })}
    </ul>
    );
  };

  const activeToolchainGuide = toolchainModalLang
    ? getToolchainGuide(toolchainModalLang)
    : null;
  const activeToolchainRunner = toolchainModalLang
    ? runners.find((r) => r.id === toolchainModalLang)
    : null;

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      window.setTimeout(() => setCopiedCmd(null), 1500);
    } catch {
      // ignore
    }
  };

  const cloudSyncProvider = settings.syncProvider;
  const cloudSyncLabel =
    cloudSyncProvider === "baidu"
      ? "百度网盘"
      : cloudSyncProvider === "webdav"
        ? "WebDAV"
        : cloudSyncProvider === "s3"
          ? "S3 / R2"
          : cloudSyncProvider === "git"
            ? "Git 仓库"
            : undefined;

  // Hydrate encrypted app-local credential store & migrate legacy plaintext localStorage secrets
  useEffect(() => {
    void hydrateAndMigrateSecrets().then(() => {
      setCloudSyncCheckNonce((n) => n + 1);
    });
  }, []);

  const refreshSyncConflicts = useCallback(async () => {
    try {
      const list = await vaultListSyncConflicts();
      setSyncConflicts(list);
    } catch {
      // ignore before vault loads
    }
  }, []);

  useEffect(() => {
    if (vault?.root) {
      void refreshSyncConflicts();
    }
  }, [vault?.root, refreshSyncConflicts]);

  const cloudSyncConfigured = useMemo(() => {
    void cloudSyncCheckNonce;
    if (cloudSyncProvider === "none") return false;
    if (cloudSyncProvider === "git") return true;
    if (typeof localStorage === "undefined") return false;
    try {
      if (cloudSyncProvider === "baidu") {
        const baiduRaw = localStorage.getItem("docrun_baidu_pan_config_v1");
        const tokenFromStore = getCachedSecret(SECRET_KEYS.BAIDU_ACCESS_TOKEN);
        if (tokenFromStore) return true;
        if (baiduRaw) {
          const b = JSON.parse(baiduRaw) as Partial<BaiduPanConfig>;
          return Boolean(b.access_token?.trim());
        }
        return false;
      }
      if (cloudSyncProvider === "webdav") {
        const webdavRaw = localStorage.getItem("docrun_webdav_config_v1");
        if (webdavRaw) {
          const w = JSON.parse(webdavRaw) as Partial<WebDavConfig>;
          return Boolean(w.endpoint_url?.trim());
        }
        return false;
      }
      if (cloudSyncProvider === "s3") {
        const s3Raw = localStorage.getItem("docrun_s3_backup_config_v1");
        if (s3Raw) {
          const s = JSON.parse(s3Raw) as Partial<S3BackupConfig>;
          const secret =
            getCachedSecret(SECRET_KEYS.S3_SECRET_KEY) ||
            s.secret_access_key?.trim();
          return Boolean(
            s.endpoint_url?.trim() &&
              s.bucket?.trim() &&
              s.access_key_id?.trim() &&
              secret
          );
        }
        return false;
      }
    } catch {
      // ignore
    }
    return false;
  }, [cloudSyncCheckNonce, cloudSyncProvider]);

  const cloudSyncBusyRef = useRef(false);
  const [userSaveSyncNonce, setUserSaveSyncNonce] = useState(0);
  const [autoScanOrphansNonce, setAutoScanOrphansNonce] = useState(0);
  const autoSyncOpenedRootRef = useRef<string | null>(null);

  const reloadVaultAfterSync = useCallback(async () => {
    const snap = await refreshVault();
    setVault(snap);
    void refreshKnowledgeMeta();
    void refreshSidebarBooks();
    void refreshSidebarRss();
    setBooksRefreshNonce((n) => n + 1);
    setRssRefreshNonce((n) => n + 1);

    const existingPaths = new Set(flattenNotes(snap.entries).map((n) => n.relPath));
    setOpenTabs((prev) =>
      prev.filter((p) => isExternalNotePath(p) || existingPaths.has(p))
    );
    if (
      secondaryNoteRef.current &&
      !isExternalNotePath(secondaryNoteRef.current) &&
      !existingPaths.has(secondaryNoteRef.current)
    ) {
      setSecondaryNotePath(null);
      setSecondaryMarkdown("");
      setSecondarySeedMarkdown("");
    }

    const cur = activeNoteRef.current;
    if (cur && !isExternalNotePath(cur)) {
      if (existingPaths.has(cur)) {
        // Avoid overwriting unsaved typing during background auto-sync
        if (saveStateRef.current !== "dirty") {
          try {
            const disk = await readVaultNote(cur);
            if (disk !== latestMarkdownRef.current) {
              applyExternalMarkdown(disk);
              setSaveState("saved");
            }
          } catch {
            // ignore transient read error
          }
        }
      } else {
        // Active note was deleted on another device and moved safely to Trash:
        // cancel pending auto-save and switch cleanly so the deleted file is never resurrected.
        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        const first = findFirstNote(snap.entries);
        if (first) {
          try {
            const content = await readVaultNote(first);
            setActiveNotePath(first);
            setOpenTabs((prev) => (prev.includes(first) ? prev : [first, ...prev]));
            applyExternalMarkdown(content);
            setSaveState("saved");
          } catch {
            setActiveNotePath(null);
            applyExternalMarkdown("");
            setSaveState("saved");
          }
        } else {
          setActiveNotePath(null);
          applyExternalMarkdown("");
          setSaveState("saved");
        }
      }
    }
  }, [
    setVault,
    refreshKnowledgeMeta,
    refreshSidebarBooks,
    refreshSidebarRss,
    applyExternalMarkdown,
    setActiveNotePath,
  ]);

  const runCloudSync = useCallback(
    async (opts?: { silent?: boolean }) => {
      const silent = Boolean(opts?.silent);
      if (cloudSyncBusyRef.current) return;
      if (cloudSyncProvider === "none" || typeof localStorage === "undefined") {
        if (!silent) {
          setSettingsInitialTab("sync");
          setSettingsOpen(true);
        }
        return;
      }

      if (cloudSyncProvider === "baidu") {
        let baiduCfg: BaiduPanConfig | null = null;
        try {
          const bRaw = localStorage.getItem("docrun_baidu_pan_config_v1");
          const parsed = bRaw ? (JSON.parse(bRaw) as Partial<BaiduPanConfig>) : {};
          const accessToken =
            getCachedSecret(SECRET_KEYS.BAIDU_ACCESS_TOKEN) ||
            parsed.access_token?.trim() ||
            "";
          if (accessToken) {
            baiduCfg = {
              oauth_relay_url: parsed.oauth_relay_url ?? "https://docrun.ink/oauth/baidu",
              app_key: parsed.app_key ?? "",
              secret_key:
                getCachedSecret(SECRET_KEYS.BAIDU_SECRET_KEY) ||
                parsed.secret_key ||
                "",
              access_token: accessToken,
              refresh_token:
                getCachedSecret(SECRET_KEYS.BAIDU_REFRESH_TOKEN) ||
                parsed.refresh_token ||
                "",
              expires_at_unix: parsed.expires_at_unix ?? 0,
              remote_root: parsed.remote_root?.trim() || "/apps/docrun/Vault",
              sync_ebook_files: Boolean(parsed.sync_ebook_files),
              conflict_strategy: settings.syncConflictStrategy,
              auto_clean_orphans: settings.autoCleanOrphansOnSync,
              e2ee_passphrase:
                getCachedSecret(SECRET_KEYS.SYNC_E2EE_PASSPHRASE) || undefined,
            };
          }
        } catch {
          // ignore
        }
        if (!baiduCfg) {
          if (!silent) {
            setSettingsInitialTab("sync");
            setSettingsOpen(true);
          }
          return;
        }
        cloudSyncBusyRef.current = true;
        setCloudSyncBusy(true);
        try {
          if (saveStateRef.current === "dirty") await flushSave();
          const report = await vaultBaiduSync(baiduCfg);
          if (report.refreshed_token) {
            const newAccess = report.refreshed_token.access_token;
            const newRefresh =
              report.refreshed_token.refresh_token || baiduCfg.refresh_token;
            void saveSecret(SECRET_KEYS.BAIDU_ACCESS_TOKEN, newAccess);
            void saveSecret(SECRET_KEYS.BAIDU_REFRESH_TOKEN, newRefresh);
            const next = {
              ...baiduCfg,
              secret_key: isTauriRuntime() ? "" : baiduCfg.secret_key,
              access_token: isTauriRuntime() ? "" : newAccess,
              refresh_token: isTauriRuntime() ? "" : newRefresh,
              expires_at_unix: report.refreshed_token.expires_at_unix,
            };
            localStorage.setItem("docrun_baidu_pan_config_v1", JSON.stringify(next));
          }
          const localMutated =
            report.downloaded > 0 ||
            report.conflicts > 0 ||
            (report.deleted_local ?? 0) > 0;
          if (localMutated) {
            await reloadVaultAfterSync();
          }
          void refreshSyncConflicts();
          const anyChanged =
            localMutated ||
            report.uploaded > 0 ||
            (report.deleted_remote ?? 0) > 0;
          if (!silent || anyChanged) {
            showToast(report.summary);
          }
        } catch (err) {
          if (!silent) {
            setErrorBanner(`百度网盘同步失败：${String(err)}`);
          } else {
            showToast(`自动同步失败：${String(err)}`);
          }
        } finally {
          cloudSyncBusyRef.current = false;
          setCloudSyncBusy(false);
        }
        return;
      }

      if (cloudSyncProvider === "webdav") {
        let webdavCfg: WebDavConfig | null = null;
        try {
          const wRaw = localStorage.getItem("docrun_webdav_config_v1");
          if (wRaw) {
            const parsed = JSON.parse(wRaw) as Partial<WebDavConfig>;
            if (parsed.endpoint_url?.trim()) {
              webdavCfg = {
                endpoint_url: parsed.endpoint_url ?? "",
                username: parsed.username ?? "",
                password:
                  getCachedSecret(SECRET_KEYS.WEBDAV_PASSWORD) ||
                  parsed.password ||
                  "",
                remote_root: parsed.remote_root?.trim() || "DocRunVault",
                sync_ebook_files: Boolean(parsed.sync_ebook_files),
                conflict_strategy: settings.syncConflictStrategy,
                auto_clean_orphans: settings.autoCleanOrphansOnSync,
                e2ee_passphrase:
                  getCachedSecret(SECRET_KEYS.SYNC_E2EE_PASSPHRASE) || undefined,
              };
            }
          }
        } catch {
          // ignore
        }
        if (!webdavCfg) {
          if (!silent) {
            setSettingsInitialTab("sync");
            setSettingsOpen(true);
          }
          return;
        }
        cloudSyncBusyRef.current = true;
        setCloudSyncBusy(true);
        try {
          if (saveStateRef.current === "dirty") await flushSave();
          const report = await vaultWebdavSync(webdavCfg);
          const localMutated =
            report.downloaded > 0 ||
            report.conflicts > 0 ||
            (report.deleted_local ?? 0) > 0;
          if (localMutated) {
            await reloadVaultAfterSync();
          }
          void refreshSyncConflicts();
          const anyChanged =
            localMutated ||
            report.uploaded > 0 ||
            (report.deleted_remote ?? 0) > 0;
          if (!silent || anyChanged) {
            showToast(report.summary);
          }
        } catch (err) {
          if (!silent) {
            setErrorBanner(`WebDAV 同步失败：${String(err)}`);
          } else {
            showToast(`自动同步失败：${String(err)}`);
          }
        } finally {
          cloudSyncBusyRef.current = false;
          setCloudSyncBusy(false);
        }
        return;
      }

      if (cloudSyncProvider === "s3") {
        let s3Cfg: S3BackupConfig | null = null;
        try {
          const sRaw = localStorage.getItem("docrun_s3_backup_config_v1");
          if (sRaw) {
            const parsed = JSON.parse(sRaw) as Partial<S3BackupConfig>;
            const secretKey =
              getCachedSecret(SECRET_KEYS.S3_SECRET_KEY) ||
              parsed.secret_access_key?.trim() ||
              "";
            if (
              parsed.endpoint_url?.trim() &&
              parsed.bucket?.trim() &&
              parsed.access_key_id?.trim() &&
              secretKey
            ) {
              s3Cfg = {
                endpoint_url: parsed.endpoint_url.trim(),
                region: parsed.region?.trim() || "auto",
                bucket: parsed.bucket.trim(),
                access_key_id: parsed.access_key_id.trim(),
                secret_access_key: secretKey,
                prefix: parsed.prefix ?? "DocRunBackups",
                force_path_style:
                  typeof parsed.force_path_style === "boolean"
                    ? parsed.force_path_style
                    : true,
                sync_ebook_files: Boolean(parsed.sync_ebook_files),
                conflict_strategy: settings.syncConflictStrategy,
                auto_clean_orphans: settings.autoCleanOrphansOnSync,
                e2ee_passphrase:
                  getCachedSecret(SECRET_KEYS.SYNC_E2EE_PASSPHRASE) || undefined,
              };
            }
          }
        } catch {
          // ignore
        }
        if (!s3Cfg) {
          if (!silent) {
            setSettingsInitialTab("sync");
            setSettingsOpen(true);
          }
          return;
        }
        cloudSyncBusyRef.current = true;
        setCloudSyncBusy(true);
        try {
          if (saveStateRef.current === "dirty") await flushSave();
          const report = await vaultS3Sync(
            s3Cfg,
            settings.s3SyncPrefix || "DocRunVault"
          );
          const localMutated =
            report.downloaded > 0 ||
            report.conflicts > 0 ||
            (report.deleted_local ?? 0) > 0;
          if (localMutated) {
            await reloadVaultAfterSync();
          }
          void refreshSyncConflicts();
          const anyChanged =
            localMutated ||
            report.uploaded > 0 ||
            (report.deleted_remote ?? 0) > 0;
          if (!silent || anyChanged) {
            showToast(report.summary);
          }
        } catch (err) {
          if (!silent) {
            setErrorBanner(`S3 同步失败：${String(err)}`);
          } else {
            showToast(`自动同步失败：${String(err)}`);
          }
        } finally {
          cloudSyncBusyRef.current = false;
          setCloudSyncBusy(false);
        }
        return;
      }

      if (cloudSyncProvider === "git") {
        cloudSyncBusyRef.current = true;
        setCloudSyncBusy(true);
        try {
          if (saveStateRef.current === "dirty") await flushSave();
          const st = await vaultGitStatus();
          if (!st.git_available || !st.is_repo) {
            if (!silent) {
              setSettingsInitialTab("sync");
              setSettingsOpen(true);
            }
            return;
          }
          const res = await vaultGitSync({
            commitMessage: "docs: sync notes from DocRun",
            doPull: Boolean(st.remote_url),
            doPush: Boolean(st.remote_url),
          });
          if (st.remote_url && res.ok) {
            await reloadVaultAfterSync();
          }
          if (!silent) {
            showToast(res.summary);
          }
        } catch (err) {
          if (!silent) {
            setErrorBanner(`Git 同步失败：${String(err)}`);
          }
        } finally {
          cloudSyncBusyRef.current = false;
          setCloudSyncBusy(false);
        }
      }
    },
    [
      cloudSyncProvider,
      settings.syncConflictStrategy,
      settings.autoCleanOrphansOnSync,
      settings.s3SyncPrefix,
      flushSave,
      reloadVaultAfterSync,
      showToast,
    ]
  );

  const handleQuickCloudSync = useCallback(async () => {
    await runCloudSync({ silent: false });
  }, [runCloudSync]);

  // Auto-sync 1: silently pull/sync once shortly after opening a Vault
  useEffect(() => {
    if (!vault?.root || !cloudSyncConfigured || !settings.autoSyncOnOpen) return;
    if (autoSyncOpenedRootRef.current === vault.root) return;
    autoSyncOpenedRootRef.current = vault.root;
    const timer = window.setTimeout(() => {
      void runCloudSync({ silent: true });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [vault?.root, cloudSyncConfigured, settings.autoSyncOnOpen, runCloudSync]);

  // Auto-sync 2: debounced silent sync 15s after saving an edited note
  useEffect(() => {
    if (
      userSaveSyncNonce === 0 ||
      !vault?.root ||
      !cloudSyncConfigured ||
      !settings.autoSyncAfterSave
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (saveStateRef.current !== "dirty") {
        void runCloudSync({ silent: true });
      }
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [
    userSaveSyncNonce,
    vault?.root,
    cloudSyncConfigured,
    settings.autoSyncAfterSave,
    runCloudSync,
  ]);

  // Auto-sync 3: periodic background sync timer
  useEffect(() => {
    if (
      !vault?.root ||
      !cloudSyncConfigured ||
      settings.autoSyncIntervalMins <= 0
    ) {
      return;
    }
    const intervalMs = Math.max(1, settings.autoSyncIntervalMins) * 60_000;
    const timer = window.setInterval(() => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      if (saveStateRef.current === "dirty") return;
      void runCloudSync({ silent: true });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    vault?.root,
    cloudSyncConfigured,
    settings.autoSyncIntervalMins,
    runCloudSync,
  ]);

  // Prevent Android WebView / mobile browsers from ever leaving the root document panned off-screen
  // after soft-keyboard dismissal or focus auto-scroll (only inner containers should scroll).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const resetRootScroll = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      if (document.documentElement.scrollTop !== 0 || document.documentElement.scrollLeft !== 0) {
        document.documentElement.scrollTop = 0;
        document.documentElement.scrollLeft = 0;
      }
      if (document.body.scrollTop !== 0 || document.body.scrollLeft !== 0) {
        document.body.scrollTop = 0;
        document.body.scrollLeft = 0;
      }
    };
    window.addEventListener("scroll", resetRootScroll, { passive: true });
    window.addEventListener("focusout", resetRootScroll, { passive: true });
    const vv = window.visualViewport;
    vv?.addEventListener("resize", resetRootScroll);
    vv?.addEventListener("scroll", resetRootScroll);
    return () => {
      window.removeEventListener("scroll", resetRootScroll);
      window.removeEventListener("focusout", resetRootScroll);
      vv?.removeEventListener("resize", resetRootScroll);
      vv?.removeEventListener("scroll", resetRootScroll);
    };
  }, []);

  const dockDraggedFloatingTabBack = useCallback(
    async (payload: { sourceWinId: string; threadId: string; title?: string }) => {
      try {
        const raw = await aiWbLoadState();
        const parsed = parsePersistedWorkbenchState(raw);
        const nextFloats = removeThreadFromFloatingWindow(
          parsed.floatingChats ?? [],
          payload.sourceWinId,
          payload.threadId
        );
        await aiWbPatchState({ floatingChats: nextFloats }).catch(() => {});
        if (!nextFloats.some((w) => w.id === payload.sourceWinId)) {
          await aiWbCloseFloatingWindow(payload.sourceWinId).catch(() => {});
        }
        setAiWorkbenchMounted(true);
        setAiWorkbenchMode(true);
        await aiWbDockThreadToMain(payload.threadId, payload.sourceWinId).catch(
          () => {}
        );
        showToast(
          payload.title
            ? `已将「${payload.title}」停靠回主窗口`
            : "已将悬浮会话停靠回主窗口"
        );
      } catch {
        // ignore
      }
    },
    [showToast]
  );

  return (
    <div
      onDragEnter={(e) => {
        const hasFloat =
          Boolean(incomingFloatDragRef.current?.active) ||
          e.dataTransfer.types.includes("application/x-docrun-ai-float");
        if (!hasFloat) return;
        e.preventDefault();
        floatDockDragDepthRef.current += 1;
        setFloatDockHover(true);
      }}
      onDragOver={(e) => {
        const hasFloat =
          Boolean(incomingFloatDragRef.current?.active) ||
          e.dataTransfer.types.includes("application/x-docrun-ai-float");
        if (!hasFloat) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (!floatDockHover) setFloatDockHover(true);
      }}
      onDragLeave={() => {
        if (!floatDockHover) return;
        floatDockDragDepthRef.current = Math.max(
          0,
          floatDockDragDepthRef.current - 1
        );
        if (floatDockDragDepthRef.current === 0) {
          setFloatDockHover(false);
        }
      }}
      onDrop={(e) => {
        const rawCustom = e.dataTransfer.getData("application/x-docrun-ai-float");
        const rawText = e.dataTransfer.getData("text/plain");
        const fallback = incomingFloatDragRef.current;
        let payload: { sourceWinId?: string; threadId?: string; title?: string } | null =
          null;
        if (rawCustom) {
          try {
            payload = JSON.parse(rawCustom);
          } catch {
            payload = null;
          }
        } else if (rawText?.startsWith("docrun-ai-float:")) {
          try {
            payload = JSON.parse(rawText.slice("docrun-ai-float:".length));
          } catch {
            payload = null;
          }
        } else if (fallback?.active) {
          payload = fallback;
        }
        if (!payload?.sourceWinId || !payload?.threadId) return;
        e.preventDefault();
        e.stopPropagation();
        floatDockDragDepthRef.current = 0;
        setFloatDockHover(false);
        setIncomingFloatDrag(null);
        void emitFloatingDragState({ active: false });
        void dockDraggedFloatingTabBack({
          sourceWinId: payload.sourceWinId,
          threadId: payload.threadId,
          title: payload.title,
        });
      }}
      className={`docrun-app-shell fixed inset-0 flex h-full w-full flex-col overflow-hidden bg-slate-950 text-slate-100 ring-1 ring-inset ring-slate-800/80 ${
        isTauriRuntime() && !isMobilePlatform() && !windowMaximized
          ? "rounded-2xl"
          : "rounded-none"
      }`}
    >
      {/* Drop overlay when dragging a floating chat tab back into the main DocRun window */}
      {floatDockHover && (
        <div className="pointer-events-none fixed inset-0 z-[9998] flex items-center justify-center border-2 border-sky-400 bg-sky-500/12 backdrop-blur-[1px]">
          <div className="rounded-2xl border border-sky-400/70 bg-slate-950/92 px-5 py-3 text-sm font-medium text-sky-200 shadow-2xl">
            松开将
            {incomingFloatDrag?.title
              ? `「${incomingFloatDrag.title}」`
              : "悬浮会话"}
            停靠回 DocRun 主界面
          </div>
        </div>
      )}
      {/* Custom Frameless TitleBar with Top-Left Menu */}
      <TitleBar
        status={status}
        activeNotePath={
          activeNotePath ? unwrapExternalNotePath(activeNotePath) : null
        }
        saveState={saveState}
        editorMode={editorMode}
        showSidebar={showSidebar}
        showReader={showReader}
        splitMode={splitMode}
        focusMode={focusMode}
        appTheme={appTheme}
        mobileHidden={!isDesktopApp && mobileImmersiveBook && mobileTab === "books"}
        fullscreenHidden={mobileFullscreen}
        editorModeToggleClassName={
          workspaceView === "reader"
            ? "hidden"
            : isDesktopApp
              ? "flex"
              : "hidden lg:flex"
        }
        onNewNote={() => {
          setShowSidebar(true);
          setMobileTab("files");
          setCreatingMode("note");
        }}
        onOpenLocalMarkdown={() => void handleOpenLocalMarkdown()}
        onImportMarkdown={() => void handleImportMarkdownFiles()}
        onOpenDailyNote={() => void handleOpenDailyNote()}
        onOpenTemplates={() => setTemplatesOpen(true)}
        onImportEbook={() => {
          void (async () => {
            try {
              const book = await pickAndImportBookToShelf();
              if (!book) return;
              setShowReader(true);
              setMobileTab("books");
              setReaderJumpTarget({
                importedBook: book,
                nonce: Date.now(),
              });
              showToast(
                book.already_existed
                  ? `《${book.title}》已在书架中，已直接续读`
                  : `已加入书架并打开《${book.title}》（${book.format} · ${book.chapter_count} 章）`
              );
            } catch (err) {
              setErrorBanner(`导入电子书失败: ${String(err)}`);
            }
          })();
        }}
        onOpenVault={() => void handlePickVault()}
        onRefreshVault={() => void handleRefreshVault()}
        onSave={() => void flushSave()}
        onToggleSidebar={() => setShowSidebar((prev) => !prev)}
        onToggleReader={() => setShowReader((prev) => !prev)}
        onToggleSplit={handleToggleSplit}
        onToggleFocusMode={() => {
          if (focusMode) {
            setShowSidebar(true);
          } else {
            setShowSidebar(false);
            setShowReader(false);
          }
        }}
        onChangeEditorMode={switchEditorMode}
        onChangeTheme={setAppTheme}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenGlobalReplace={() => setGlobalReplaceOpen(true)}
        onOpenHistoryTrash={(tab = "history") => {
          setHistoryTrashTab(tab);
          setHistoryTrashOpen(true);
        }}
        onOpenSettings={() => {
          setSettingsInitialTab("general");
          setSettingsOpen(true);
        }}
        cloudSyncConfigured={cloudSyncConfigured}
        cloudSyncBusy={cloudSyncBusy}
        cloudSyncLabel={cloudSyncLabel}
        onCloudSync={() => void handleQuickCloudSync()}
        onOpenTextWorkbench={() => {
          setTextWorkbenchTab("lines");
          setTextWorkbenchOpen(true);
        }}
        onOpenEncodeDecode={() => openEncodeDecodeModal("b64-to-bin")}
        onOpenCsvEditor={() => setCsvEditorOpen(true)}
        onOpenLargeFile={() => setLargeFileOpen(true)}
        onOpenDiffCompare={() => setDiffCompareOpen(true)}
        onOpenMacros={() => {
          setDraftMacroCode(null);
          setMacroOpen(true);
        }}
        onOpenGraph={() => setGraphOpen(true)}
        onOpenCompanion={() => setCompanionOpen(true)}
        remoteHostPeerCount={remoteHostStatus?.connected_clients.length ?? 0}
        remoteClientConnected={Boolean(remoteClientStatus?.connected)}
        onOpenRemoteAiWorkbench={
          isMobilePlatform(status?.sandbox?.platform) ||
          Boolean(remoteClientStatus?.connected)
            ? () => {
                if (remoteClientStatus?.connected) {
                  setRemoteWorkbenchOpen(true);
                } else {
                  setCompanionOpen(true);
                }
              }
            : undefined
        }
        onOpenHighlightsHub={() => setHighlightsHubOpen(true)}
        onOpenWebReader={() => {
          setWorkspaceView("reader");
          setReaderJumpTarget({ openUrlBar: true, nonce: Date.now() });
        }}
        onOpenFlashcards={() => setFlashcardsOpen(true)}
        onOpenAiAssistant={() => {
          setAiInitialPrompt(null);
          setAiAssistantOpen(true);
        }}
        aiWorkbenchMode={aiWorkbenchMode}
        onToggleAiWorkbenchMode={toggleAiWorkbenchMode}
        onOpenCalendarStats={() => setCalendarStatsOpen(true)}
        onExportHtml={() => void handleExportHtml()}
        onExportMarkdown={() => void handleExportMarkdown()}
        onExportPdf={handleExportPdf}
        onOpenShortcuts={() => setModal("shortcuts")}
        onOpenAbout={() => setModal("about")}
      />

      {errorBanner && (
        <div className="docrun-no-print flex items-center justify-between border-b border-rose-500/30 bg-rose-500/15 px-4 py-1.5 text-xs text-rose-200">
          <span>{errorBanner}</span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="underline"
          >
            关闭
          </button>
        </div>
      )}

      {syncConflicts.length > 0 && (
        <div className="docrun-no-print flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-1.5 text-xs text-amber-200">
          <span>
            检测到 <strong>{syncConflicts.length}</strong> 个云同步冲突副本（例如{" "}
            <code className="font-mono text-[11px]">{syncConflicts[0].conflict_rel_path}</code>）
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                const pair = syncConflicts[0];
                if (!pair) return;
                if (pair.original_exists) {
                  await loadNote(pair.original_rel_path);
                }
                setDiffInitialRightPath(pair.conflict_rel_path);
                setDiffConflictInfo({
                  conflictRelPath: pair.conflict_rel_path,
                  originalRelPath: pair.original_rel_path,
                });
                setDiffCompareOpen(true);
              }}
              className="rounded-md bg-amber-500 px-2.5 py-0.5 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
            >
              一键对比合并
            </button>
            <button
              type="button"
              onClick={() => setSyncConflicts([])}
              className="text-amber-300/80 hover:underline"
            >
              稍后提醒
            </button>
          </div>
        </div>
      )}

      {toast && (
        <div className="docrun-no-print docrun-popover docrun-toast-in fixed bottom-16 right-4 z-50 rounded-xl border border-emerald-500/40 px-3.5 py-2 text-xs text-emerald-200 shadow-lg backdrop-blur lg:bottom-8 lg:right-5">
          {toast}
        </div>
      )}

      {/* Codex-Style Full-Window AI Workbench Mode (kept mounted once opened so background agents keep running) */}
      {aiWorkbenchMounted && (
        <Suspense
          fallback={
            aiWorkbenchMode ? (
              <div className="flex flex-1 items-center justify-center bg-slate-950 text-xs text-slate-400">
                正在载入 AI 工作台…
              </div>
            ) : null
          }
        >
          <AiWorkbenchView
            visible={aiWorkbenchMode}
            vaultNotes={allNotes}
            activeNotePath={activeNotePath}
            activeNoteMarkdown={editorFlushRef.current?.() ?? markdown}
            onInsertToNote={(md) => {
              handleAppendToNote(md);
              showToast("已插入到当前笔记");
            }}
            onCreateNote={(title, content) =>
              void handleCreateNoteFromText(title, content)
            }
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* Main Responsive Workspace */}
      <main
        className={`relative min-h-0 flex-1 overflow-hidden ${
          aiWorkbenchMode ? "hidden" : "flex"
        }`}
      >
        {/* Transparent pointer shield while dragging split dividers (prevents iframe/editor stealing mousemove) */}
        {draggingPane && (
          <div className="fixed inset-0 z-50 cursor-col-resize select-none" />
        )}

        {/* Left Sidebar: Vault Files, Tags, Outline & Toolchains (smooth slide/collapse on non-E-Ink themes) */}
        <aside
          style={
            {
              "--dr-sidebar-w": showSidebar ? `${sidebarWidth}px` : "0px",
            } as React.CSSProperties
          }
          aria-hidden={isDesktopApp ? !showSidebar : mobileTab !== "files" && !showSidebar}
          className={`docrun-no-print docrun-sidebar ${
            draggingPane === "sidebar" ? "" : "docrun-sidebar-anim"
          } ${
            mobileFullscreen
              ? "hidden"
              : isDesktopApp
                ? "flex w-[var(--dr-sidebar-w)]"
                : mobileTab === "files"
                  ? "flex w-full lg:w-[var(--dr-sidebar-w)]"
                  : "hidden lg:flex lg:w-[var(--dr-sidebar-w)]"
          } shrink-0 flex-col overflow-hidden bg-slate-900/75 ${
            showSidebar
              ? "border-r border-slate-800/80 opacity-100"
              : isDesktopApp
                ? "pointer-events-none border-r-0 opacity-0"
                : "border-r border-slate-800/80 opacity-100 lg:pointer-events-none lg:border-r-0 lg:opacity-0"
          }`}
        >
          {/* Vault Header + Actions (Clean 2-button mobile header + ⋯ tray, spacious 2-row header on desktop so Vault name never truncates to 1 letter) */}
          <div
            className={`relative flex border-b border-slate-800/80 px-3 py-2 ${
              isDesktopApp
                ? "flex-col items-stretch gap-1.5"
                : "items-center justify-between lg:flex-col lg:items-stretch lg:gap-1.5"
            }`}
          >
            <div className="flex min-w-0 items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold">
                <FolderTree
                  className={`shrink-0 text-sky-400 ${
                    isDesktopApp ? "h-3.5 w-3.5" : "h-4 w-4 lg:h-3.5 lg:w-3.5"
                  }`}
                />
                <span
                  className={`truncate ${isDesktopApp ? "text-xs" : "text-sm lg:text-xs"}`}
                  title={vault?.root}
                >
                  {vault?.name ?? "Vault"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleRefreshVault()}
                className="hidden shrink-0 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 lg:inline-flex"
                title="刷新目录与索引"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex items-center gap-1 lg:justify-between lg:gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setSidebarTab("files");
                  setCreatingMode((m) => (m === "note" ? null : "note"));
                }}
                className={
                  isDesktopApp
                    ? "inline-flex items-center rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                    : "inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-300 ring-1 ring-sky-500/30 hover:bg-sky-500/25 lg:min-h-0 lg:rounded lg:bg-transparent lg:p-1 lg:text-slate-400 lg:ring-0 lg:hover:bg-slate-800 lg:hover:text-slate-100"
                }
                title="新建 Markdown 笔记"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                {!isDesktopApp && <span className="lg:hidden">新建</span>}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSidebarTab("files");
                  setCreatingMode((m) => (m === "folder" ? null : "folder"));
                }}
                className={`${isDesktopApp ? "inline-flex" : "hidden lg:inline-flex"} rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100`}
                title="新建子文件夹"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleOpenLocalMarkdown()}
                className={`${isDesktopApp ? "inline-flex" : "hidden lg:inline-flex"} rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300`}
                title="打开本地 Markdown 文档（原地编辑）"
              >
                <FolderInput className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleImportMarkdownFiles()}
                className={`${isDesktopApp ? "inline-flex" : "hidden lg:inline-flex"} rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-emerald-300`}
                title="导入 Markdown 文档到当前笔记库"
              >
                <FileUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setTemplatesOpen(true)}
                className={`${isDesktopApp ? "inline-flex" : "hidden lg:inline-flex"} rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300`}
                title="从模板库新建笔记"
              >
                <LayoutTemplate className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setHistoryTrashTab("trash");
                  setHistoryTrashOpen(true);
                }}
                className={`${isDesktopApp ? "inline-flex" : "hidden lg:inline-flex"} rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100`}
                title="文档版本历史与回收站"
              >
                <History className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleOpenDailyNote()}
                className={`${isDesktopApp ? "inline-flex" : "hidden lg:inline-flex"} rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-amber-300`}
                title="打开/新建今日学习日记"
              >
                <Calendar className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setGraphOpen(true)}
                className={`${isDesktopApp ? "inline-flex" : "hidden lg:inline-flex"} rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300`}
                title="查看双链知识图谱"
              >
                <Network className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handlePickVault()}
                className={`${isDesktopApp ? "inline-flex" : "hidden lg:inline-flex"} rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100`}
                title="打开其他本地文件夹"
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>

              {/* Phone ⋯ actions menu for secondary vault operations */}
              {!isDesktopApp && (
              <div className="relative lg:hidden">
                <button
                  type="button"
                  onClick={() => setMobileVaultMoreOpen((v) => !v)}
                  className={`inline-flex min-h-[34px] items-center justify-center rounded-lg border px-2 py-1 ${
                    mobileVaultMoreOpen
                      ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                      : "border-slate-800 bg-slate-950/70 text-slate-300"
                  }`}
                  title="更多笔记库操作"
                >
                  <Ellipsis className="h-4 w-4" />
                </button>
                {mobileVaultMoreOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-30"
                      onClick={() => setMobileVaultMoreOpen(false)}
                    />
                    <div className="docrun-popover absolute right-0 top-full z-40 mt-1.5 w-48 rounded-xl border border-slate-700/80 p-1.5 text-xs shadow-xl">
                      {[
                        {
                          label: "新建文件夹",
                          icon: <FolderPlus className="h-3.5 w-3.5 text-sky-400" />,
                          onClick: () => setCreatingMode("folder"),
                        },
                        {
                          label: "今日学习日记",
                          icon: <Calendar className="h-3.5 w-3.5 text-amber-400" />,
                          onClick: () => void handleOpenDailyNote(),
                        },
                        {
                          label: "从模板新建",
                          icon: <LayoutTemplate className="h-3.5 w-3.5 text-sky-400" />,
                          onClick: () => setTemplatesOpen(true),
                        },
                        {
                          label: "打开本地 Markdown",
                          icon: <FolderInput className="h-3.5 w-3.5 text-sky-300" />,
                          onClick: () => void handleOpenLocalMarkdown(),
                        },
                        {
                          label: "导入 Markdown 文件",
                          icon: <FileUp className="h-3.5 w-3.5 text-emerald-400" />,
                          onClick: () => void handleImportMarkdownFiles(),
                        },
                        {
                          label: "历史版本与回收站",
                          icon: <History className="h-3.5 w-3.5 text-slate-400" />,
                          onClick: () => {
                            setHistoryTrashTab("trash");
                            setHistoryTrashOpen(true);
                          },
                        },
                        {
                          label: "刷新目录与索引",
                          icon: <RefreshCw className="h-3.5 w-3.5 text-slate-400" />,
                          onClick: () => void handleRefreshVault(),
                        },
                      ].map((item) => (
                        <button
                          key={item.label}
                          type="button"
                          onClick={() => {
                            setMobileVaultMoreOpen(false);
                            item.onClick();
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-slate-200 active:bg-sky-500/20"
                        >
                          {item.icon}
                          <span>{item.label}</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              )}
            </div>
          </div>

          {/* Sidebar Mode Switcher: Desktop only (mobile has dedicated 书架 / RSS tabs on bottom bar) */}
          <div
            className={`${
              isDesktopApp ? "flex" : "hidden lg:flex"
            } items-center gap-1 border-b border-slate-800/80 px-2 py-1.5`}
          >
            <button
              type="button"
              onClick={() => {
                setSidebarTab("files");
                setWorkspaceView("editor");
              }}
              className={`flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium transition ${
                sidebarTab === "files"
                  ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/30"
                  : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
              }`}
            >
              <FolderTree className="h-3.5 w-3.5 shrink-0" />
              <span>笔记</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSidebarTab("books");
                setWorkspaceView("reader");
                setReaderJumpTarget({ openBooksPanel: true, nonce: Date.now() });
                void refreshSidebarBooks();
              }}
              className={`flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium transition ${
                sidebarTab === "books"
                  ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/30"
                  : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0" />
              <span>书架</span>
              {sidebarBooks.length > 0 && (
                <span className="rounded-full bg-slate-800/90 px-1 py-0.2 text-[10px] leading-tight text-slate-300">
                  {sidebarBooks.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setSidebarTab("rss");
                setWorkspaceView("reader");
                setReaderJumpTarget({ openRssPanel: {}, nonce: Date.now() });
                void refreshSidebarRss();
              }}
              className={`flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium transition ${
                sidebarTab === "rss"
                  ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/30"
                  : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
              }`}
            >
              <Rss className="h-3.5 w-3.5 shrink-0" />
              <span>RSS</span>
              {sidebarRssUnreadCount > 0 && (
                <span className="rounded-full bg-amber-500/25 px-1 py-0.2 text-[10px] leading-tight text-amber-200">
                  {sidebarRssUnreadCount > 99 ? "99+" : sidebarRssUnreadCount}
                </span>
              )}
            </button>
          </div>

          {effectiveSidebarTab === "rss" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              {/* Quick Subscribe + Actions */}
              <div className="space-y-1.5 border-b border-slate-800/70 px-2.5 py-2">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSidebarRssSubscribe();
                  }}
                  className="flex items-center gap-1"
                >
                  <input
                    type="text"
                    value={sidebarRssUrl}
                    onChange={(e) => setSidebarRssUrl(e.target.value)}
                    placeholder="输入 RSS 或网站地址..."
                    className="min-w-0 flex-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500/60 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={sidebarRssBusy || !sidebarRssUrl.trim()}
                    className="inline-flex shrink-0 items-center justify-center rounded-md bg-amber-500/20 p-1.5 text-amber-300 ring-1 ring-amber-500/30 transition hover:bg-amber-500/30 disabled:opacity-40"
                    title="添加订阅"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </form>

                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={sidebarRssBusy}
                      onClick={() => void handleSidebarRssRefresh()}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-slate-300 transition hover:bg-slate-800 disabled:opacity-50"
                      title="刷新订阅"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${sidebarRssBusy ? "animate-spin" : ""}`}
                      />
                      <span>刷新</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSidebarRssUnreadOnly((v) => !v)}
                      className={`rounded-md px-1.5 py-1 text-[11px] transition ${
                        sidebarRssUnreadOnly
                          ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/30"
                          : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                      }`}
                    >
                      未读
                    </button>
                    {sidebarRssUnreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleSidebarRssMarkAllRead()}
                        className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                        title="全部标记已读"
                      >
                        <CheckCheck className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleOpenRssPresetsFromSidebar}
                    className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-1 text-[11px] font-medium text-amber-300 ring-1 ring-amber-500/25 transition hover:bg-amber-500/25"
                    title="在右侧打开精选订阅源与 OPML 导入"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>精选源</span>
                  </button>
                </div>
              </div>

              {/* Subscribed Feed Filter Chips */}
              {sidebarRss.feeds.length > 0 && (
                <div className="flex flex-wrap gap-1 border-b border-slate-800/60 px-2.5 py-1.5 max-h-24 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => setSidebarRssFeedId("all")}
                    className={`rounded-full px-2 py-0.5 text-[11px] transition ${
                      sidebarRssFeedId === "all"
                        ? "bg-amber-500/25 text-amber-200 ring-1 ring-amber-500/40"
                        : "bg-slate-800/70 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    全部 ({sidebarRss.items.length})
                  </button>
                  {sidebarRss.feeds.map((feed) => {
                    const unread = sidebarRss.items.filter(
                      (i) => i.feed_id === feed.id && !i.is_read
                    ).length;
                    const selected = sidebarRssFeedId === feed.id;
                    return (
                      <div
                        key={feed.id}
                        className={`group inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition ${
                          selected
                            ? "bg-amber-500/25 text-amber-200 ring-1 ring-amber-500/40"
                            : "bg-slate-800/70 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSidebarRssFeedId(feed.id)}
                          className="max-w-[130px] truncate text-left"
                          title={feed.title}
                        >
                          {feed.title}
                          {unread > 0 ? ` (${unread})` : ""}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleSidebarRssUnsubscribe(feed.id, feed.title);
                          }}
                          className="hidden rounded-full p-0.5 text-slate-400 hover:text-rose-300 group-hover:inline-flex"
                          title="取消订阅"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* RSS Articles List */}
              <div
                onWheel={(e) => {
                  if (!isEinkUi || sidebarRssTotalPages <= 1 || Math.abs(e.deltaY) < 12)
                    return;
                  const now = Date.now();
                  if (now - sidebarWheelCooldownRef.current < 150) return;
                  sidebarWheelCooldownRef.current = now;
                  setSidebarRssPage((p) =>
                    Math.max(
                      0,
                      Math.min(
                        sidebarRssTotalPages - 1,
                        p + (e.deltaY > 0 ? 1 : -1)
                      )
                    )
                  );
                }}
                className={`min-h-0 flex-1 px-2 py-2 ${
                  isEinkUi ? "overflow-hidden" : "overflow-y-auto"
                }`}
              >
                {sidebarRss.feeds.length === 0 ? (
                  <div className="flex flex-col items-center justify-center px-3 py-10 text-center">
                    <Rss className="mb-2 h-7 w-7 text-amber-400/50" />
                    <p className="text-xs font-medium text-slate-300">暂无 RSS 订阅</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                      在上方输入订阅地址，或一键挑选 {CURATED_RSS_PRESETS.length} 个中英文精选 RSS 源。
                    </p>
                    <button
                      type="button"
                      onClick={handleOpenRssPresetsFromSidebar}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-300 ring-1 ring-amber-500/30 transition hover:bg-amber-500/25"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>浏览精选订阅源</span>
                    </button>
                  </div>
                ) : visibleSidebarRssItems.length === 0 ? (
                  <div className="px-3 py-8 text-center text-xs text-slate-500">
                    {sidebarRssUnreadOnly
                      ? "当前没有未读文章"
                      : "暂无文章，点击上方「刷新」拉取最新内容"}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {(isEinkUi
                      ? visibleSidebarRssItems.slice(
                          sidebarRssPage * sidebarRssPageSize,
                          (sidebarRssPage + 1) * sidebarRssPageSize
                        )
                      : visibleSidebarRssItems.slice(0, 150)
                    ).map((item) => {
                      const isActive = item.id === activeRssItemId && showReader;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleOpenRssItemFromSidebar(item)}
                          className={`block w-full rounded-lg border px-2.5 py-2 text-left transition ${
                            isActive
                              ? "border-amber-500/45 bg-amber-500/15"
                              : "border-slate-800/80 bg-slate-900/45 hover:border-slate-700 hover:bg-slate-800/50"
                          }`}
                        >
                          <div className="flex items-start gap-1.5">
                            {!item.is_read && (
                              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                            )}
                            <div
                              className={`line-clamp-2 text-xs leading-snug ${
                                item.is_read
                                  ? "font-normal text-slate-400"
                                  : "font-medium text-slate-100"
                              }`}
                            >
                              {item.title}
                            </div>
                          </div>
                          <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-slate-500">
                            <span className="truncate">{item.feed_title}</span>
                            <span className="shrink-0">
                              {formatRssRelativeTime(item.published_unix)}
                            </span>
                          </div>
                          {item.summary && (
                            <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                              {item.summary}
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              {isEinkUi && visibleSidebarRssItems.length > sidebarRssPageSize && (
                <div className="flex shrink-0 items-center justify-between border-t border-slate-800 px-2 py-1.5 text-[11px] text-slate-200">
                  <button
                    type="button"
                    disabled={sidebarRssPage <= 0}
                    onClick={() => setSidebarRssPage((p) => Math.max(0, p - 1))}
                    className="inline-flex items-center gap-0.5 rounded border border-slate-700 px-2 py-0.5 disabled:opacity-35"
                  >
                    <ChevronLeft className="h-3 w-3" />
                    <span>上页</span>
                  </button>
                  <span className="font-mono text-[10px]">
                    {sidebarRssPage + 1}/{sidebarRssTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={sidebarRssPage >= sidebarRssTotalPages - 1}
                    onClick={() =>
                      setSidebarRssPage((p) =>
                        Math.min(sidebarRssTotalPages - 1, p + 1)
                      )
                    }
                    className="inline-flex items-center gap-0.5 rounded border border-slate-700 px-2 py-0.5 disabled:opacity-35"
                  >
                    <span>下页</span>
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>
          ) : effectiveSidebarTab === "books" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between border-b border-slate-800/70 px-2.5 py-2">
                <button
                  type="button"
                  disabled={sidebarBooksBusy}
                  onClick={() => void handleImportBookFromSidebar()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 transition hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <BookPlus className="h-3.5 w-3.5" />
                  <span>{sidebarBooksBusy ? "正在导入..." : "导入 EPUB / AZW3"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void refreshSidebarBooks()}
                  className="ml-1.5 rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                  title="刷新书架"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>

              <div
                onWheel={(e) => {
                  if (!isEinkUi || sidebarBooksTotalPages <= 1 || Math.abs(e.deltaY) < 12)
                    return;
                  const now = Date.now();
                  if (now - sidebarWheelCooldownRef.current < 150) return;
                  sidebarWheelCooldownRef.current = now;
                  setSidebarBooksPage((p) =>
                    Math.max(
                      0,
                      Math.min(
                        sidebarBooksTotalPages - 1,
                        p + (e.deltaY > 0 ? 1 : -1)
                      )
                    )
                  );
                }}
                className={`min-h-0 flex-1 px-2 py-2 ${
                  isEinkUi ? "overflow-hidden" : "overflow-y-auto"
                }`}
              >
                {sidebarBooks.length === 0 ? (
                  <div className="flex flex-col items-center justify-center px-3 py-10 text-center">
                    <BookOpen className="mb-2 h-7 w-7 text-emerald-400/50" />
                    <p className="text-xs font-medium text-slate-300">书架还是空的</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                      导入 EPUB、AZW3 或 MOBI 电子书，点击即可在右侧直接原版阅读。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {(isEinkUi
                      ? sidebarBooks.slice(
                          sidebarBooksPage * sidebarBooksPageSize,
                          (sidebarBooksPage + 1) * sidebarBooksPageSize
                        )
                      : sidebarBooks
                    ).map((book) => {
                      const isActive = book.id === activeBookId && showReader;
                      const overallPct =
                        book.chapter_count > 0
                          ? Math.min(
                              100,
                              Math.round(
                                ((book.current_chapter + book.current_progress) /
                                  book.chapter_count) *
                                  100
                              )
                            )
                          : 0;
                      return (
                        <div
                          key={book.id}
                          className={`group relative flex items-center gap-2.5 rounded-lg border p-2 transition ${
                            isActive
                              ? "border-sky-500/45 bg-sky-500/15"
                              : "border-slate-800/80 bg-slate-900/45 hover:border-slate-700 hover:bg-slate-800/50"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleOpenBookFromSidebar(book)}
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            <div className="h-12 w-9 shrink-0 overflow-hidden rounded bg-slate-950 ring-1 ring-slate-800/80">
                              {book.cover_data_url ? (
                                <img
                                  src={book.cover_data_url}
                                  alt={book.title}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-slate-800 to-slate-950 font-mono text-[9px] font-semibold text-sky-300">
                                  {book.format}
                                </div>
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs font-medium text-slate-100">
                                {book.title}
                              </div>
                              <div className="mt-0.5 truncate text-[10px] text-slate-400">
                                {book.author ? `${book.author} · ` : ""}
                                第 {book.current_chapter + 1}/{book.chapter_count} 章
                              </div>
                              <div className="mt-1.5 flex items-center gap-1.5">
                                <div className="h-1 flex-1 overflow-hidden rounded-full bg-slate-800">
                                  <div
                                    className="h-full rounded-full bg-sky-400 transition-all"
                                    style={{ width: `${overallPct}%` }}
                                  />
                                </div>
                                <span className="shrink-0 font-mono text-[10px] text-slate-500">
                                  {overallPct}%
                                </span>
                              </div>
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteBookFromSidebar(book);
                            }}
                            className="shrink-0 rounded p-1 text-slate-500 opacity-0 transition hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100"
                            title="移出书架"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              {isEinkUi && sidebarBooks.length > sidebarBooksPageSize && (
                <div className="flex shrink-0 items-center justify-between border-t border-slate-800 px-2 py-1.5 text-[11px] text-slate-200">
                  <button
                    type="button"
                    disabled={sidebarBooksPage <= 0}
                    onClick={() => setSidebarBooksPage((p) => Math.max(0, p - 1))}
                    className="inline-flex items-center gap-0.5 rounded border border-slate-700 px-2 py-0.5 disabled:opacity-35"
                  >
                    <ChevronLeft className="h-3 w-3" />
                    <span>上页</span>
                  </button>
                  <span className="font-mono text-[10px]">
                    {sidebarBooksPage + 1}/{sidebarBooksTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={sidebarBooksPage >= sidebarBooksTotalPages - 1}
                    onClick={() =>
                      setSidebarBooksPage((p) =>
                        Math.min(sidebarBooksTotalPages - 1, p + 1)
                      )
                    }
                    className="inline-flex items-center gap-0.5 rounded border border-slate-700 px-2 py-0.5 disabled:opacity-35"
                  >
                    <span>下页</span>
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              {creatingMode && (
                <div className="border-b border-slate-800/80 bg-slate-900/80 p-2.5">
                  <input
                    type="text"
                    autoFocus
                    value={newItemName}
                    onChange={(e) => setNewItemName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Enter") void handleCreateItemSubmit();
                      if (e.key === "Escape") {
                        setCreatingMode(null);
                        setNewItemName("");
                      }
                    }}
                    placeholder={
                      creatingMode === "folder"
                        ? "输入文件夹名 (如 notes/rust)..."
                        : "输入笔记名 (如 notes/算法)..."
                    }
                    className="w-full rounded-md border border-sky-500/50 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 focus:outline-none"
                  />
                </div>
              )}

              {/* Active Tag Filter Banner */}
              {selectedTag && (
                <div className="flex items-center justify-between border-b border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
                  <span className="truncate">筛选标签：#{selectedTag}</span>
                  <button
                    type="button"
                    onClick={() => setSelectedTag(null)}
                    className="rounded p-0.5 hover:bg-amber-500/20"
                    title="清除标签筛选"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}

              {/* File Tree */}
              <div
                className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
                onContextMenu={openSidebarBlankContextMenu}
              >
                {visibleEntries.length > 0 ? (
                  renderTree(visibleEntries)
                ) : (
                  <p className="px-2 py-4 text-center text-xs text-slate-500">
                    {selectedTag
                      ? `没有包含 #${selectedTag} 的笔记`
                      : "当前文件夹暂无 .md 笔记，点击右上角新建"}
                  </p>
                )}
              </div>

              {/* Vault Tags (Desktop only to keep mobile note list calm & spacious) */}
              {tags.length > 0 && (
                <div
                  className={`${
                    isDesktopApp ? "block" : "hidden lg:block"
                  } max-h-28 overflow-y-auto border-t border-slate-800/80 px-3 py-2`}
                >
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <Hash className="h-3.5 w-3.5 text-amber-400" />
                    <span>标签 ({tags.length})</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {tags.map((t) => (
                      <button
                        key={t.tag}
                        type="button"
                        onClick={() =>
                          setSelectedTag((prev) => (prev === t.tag ? null : t.tag))
                        }
                        className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition ${
                          selectedTag === t.tag
                            ? "border-amber-400/50 bg-amber-500/20 text-amber-200"
                            : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:text-slate-100"
                        }`}
                      >
                        <span>#{t.tag}</span>
                        <span className="text-[10px] text-slate-500">{t.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Document Outline (Desktop only) */}
              {outline.length > 0 && (
                <div
                  className={`${
                    isDesktopApp ? "block" : "hidden lg:block"
                  } max-h-48 overflow-y-auto border-t border-slate-800/80 px-3 py-2`}
                >
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <ListTree className="h-3.5 w-3.5" />
                    <span>大纲</span>
                  </div>
                  <ul className="space-y-0.5 text-xs">
                    {outline.map((h) => (
                      <li key={`${h.index}-${h.text}`}>
                        <button
                          type="button"
                          title={h.text}
                          onClick={() => {
                            switchEditorMode("wysiwyg");
                            setMobileTab("editor");
                            setScrollToHeading(h.index);
                            window.setTimeout(() => setScrollToHeading(null), 150);
                          }}
                          className="block w-full truncate rounded px-1.5 py-1 text-left text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
                          style={{ paddingLeft: `${(h.level - 1) * 10 + 6}px` }}
                        >
                          {h.text}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </aside>

        {/* Resizable Drag Divider: Sidebar <-> Main Workspace (Desktop) */}
        {showSidebar && !mobileFullscreen && (
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖动调整侧边栏宽度（双击恢复默认）"
            onMouseDown={(e) => {
              e.preventDefault();
              setDraggingPane("sidebar");
            }}
            onDoubleClick={() => {
              setSidebarWidth(256);
              if (typeof localStorage !== "undefined") {
                localStorage.setItem("docrun_sidebar_width_v1", "256");
              }
            }}
            className={`docrun-no-print group relative z-20 -mx-[3px] ${
              isDesktopApp ? "flex" : "hidden lg:flex"
            } w-[6px] shrink-0 cursor-col-resize items-center justify-center`}
          >
            <div
              className={`h-full w-[2px] transition-colors ${
                draggingPane === "sidebar"
                  ? "bg-sky-400"
                  : "bg-transparent group-hover:bg-sky-400/75"
              }`}
            />
          </div>
        )}

        {/* Main Workspace Container: Editor + Resizable Reader */}
        <div ref={mainAreaRef} className="flex min-w-0 flex-1 overflow-hidden">
        {/* Center Pane: Multi-Tab Bar + Dual-Mode Standard Markdown Editor */}
        <section
          className={`docrun-print-target ${
            fullscreenPane === "reader"
              ? "hidden"
              : fullscreenPane === "editor"
                ? "flex"
                : isDesktopApp
                  ? workspaceView === "reader"
                    ? "hidden"
                    : "flex"
                  : mobileTab === "editor"
                    ? workspaceView === "reader"
                      ? "flex lg:hidden"
                      : "flex"
                    : workspaceView === "reader"
                      ? "hidden"
                      : "hidden lg:flex"
          } min-w-0 flex-1 flex-col overflow-hidden`}
        >
          {/* Mobile Back-to-Notes Bar (< lg only, never on desktop app) */}
          {!isDesktopApp && !mobileFullscreen && (
          <div className="docrun-no-print flex items-center justify-between border-b border-slate-800/80 bg-slate-900/70 px-2.5 py-1.5 text-xs lg:hidden">
            <button
              type="button"
              onClick={() => setMobileTab("files")}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-300 active:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>全部笔记</span>
            </button>
            <span className="min-w-0 truncate px-2 font-medium text-slate-200">
              {activeNotePath ? getNoteDisplayName(activeNotePath) : "未打开笔记"}
            </span>
            <button
              type="button"
              onClick={() =>
                switchEditorMode(editorMode === "wysiwyg" ? "source" : "wysiwyg")
              }
              className="shrink-0 rounded-md border border-slate-800 px-2 py-0.5 text-[11px] text-slate-300"
            >
              {editorMode === "wysiwyg" ? "源码" : "渲染"}
            </button>
          </div>
          )}

          {/* External Local Markdown File Banner (with 1-click Import to Vault) */}
          {!mobileFullscreen && activeNotePath && isExternalNotePath(activeNotePath) && (
            <div className="docrun-no-print flex items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
              <div className="flex min-w-0 items-center gap-1.5">
                <FolderInput className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="shrink-0 font-medium">本地外部文件</span>
                <span
                  className="min-w-0 truncate font-mono text-[10px] opacity-80"
                  title={unwrapExternalNotePath(activeNotePath)}
                >
                  {unwrapExternalNotePath(activeNotePath)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleImportActiveExternalToVault()}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-0.5 font-medium text-emerald-300 ring-1 ring-emerald-500/35 hover:bg-emerald-500/30"
              >
                <FileUp className="h-3 w-3" />
                <span>导入到笔记库</span>
              </button>
            </div>
          )}

          {/* Open Note Tabs Bar (Desktop only — mobile switches notes via the Files tab) */}
          {!mobileFullscreen && openTabs.length > 0 && (
            <div
              className={`docrun-no-print ${
                isDesktopApp ? "flex" : "hidden lg:flex"
              } min-h-[34px] shrink-0 items-end gap-0.5 overflow-x-auto border-b border-slate-800/80 bg-slate-900/75 px-2 pt-1`}
            >
              {openTabs.map((tabPath) => {
                const isActive = tabPath === activeNotePath;
                const isExt = isExternalNotePath(tabPath);
                const label = getNoteDisplayName(tabPath);
                return (
                  <div
                    key={tabPath}
                    onContextMenu={(e) => openTabContextMenu(e, tabPath)}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        void handleCloseTab(tabPath);
                      }
                    }}
                    className={`group flex max-w-[180px] shrink-0 items-center gap-1.5 rounded-t-lg border border-b-0 px-2.5 text-xs transition ${
                      isActive
                        ? "-mb-px border-slate-800 bg-slate-950 pb-1.5 pt-1 font-medium text-sky-300"
                        : "border-transparent bg-transparent py-1 text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void loadNote(tabPath)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left"
                      title={unwrapExternalNotePath(tabPath)}
                    >
                      {isExt ? (
                        <FolderInput className="h-3 w-3 shrink-0 text-amber-400" />
                      ) : (
                        <FileText className="h-3 w-3 shrink-0 opacity-70" />
                      )}
                      <span className="truncate">{label}</span>
                      {isActive && saveState === "dirty" && (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleCloseTab(tabPath);
                      }}
                      className="rounded p-0.5 text-slate-500 opacity-60 hover:bg-slate-800 hover:text-slate-100 group-hover:opacity-100"
                      title="关闭标签页"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {activeNotePath ? (
            <div
              className={
                splitMode
                  ? "grid min-h-0 flex-1 grid-cols-1 divide-y divide-slate-800/80 xl:grid-cols-2 xl:divide-x xl:divide-y-0"
                  : "flex min-h-0 flex-1 flex-col"
              }
            >
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <MarkdownEditor
                  noteKey={activeNotePath}
                  markdown={
                    editorMode === "source" ? markdown : editorSeedMarkdown
                  }
                  mode={editorMode}
                  onChange={handleEditorChange}
                  onMarkDirty={handleMarkDirty}
                  registerFlush={registerEditorFlush}
                  registerSelectionActions={registerEditorSelection}
                  scrollToHeadingIndex={scrollToHeading}
                  availableNotes={allNotes}
                  backlinks={backlinks}
                  onOpenReaderBacklink={handleOpenReaderBacklink}
                  onOpenWikilink={handleOpenWikilink}
                  onOpenNotePath={loadNote}
                  onToggleEditorMode={toggleEditorMode}
                  onOpenTextWorkbench={() => {
                    setTextWorkbenchTab("lines");
                    setTextWorkbenchOpen(true);
                  }}
                  onOpenBinaryBase64={() => openEncodeDecodeModal("b64-to-bin")}
                  onOpenCsvEditor={() => setCsvEditorOpen(true)}
                  onOpenDiffCompare={() => {
                    setDiffInitialRightPath(null);
                    setDiffCompareOpen(true);
                  }}
                  onOpenMacros={() => {
                    setDraftMacroCode(null);
                    setMacroOpen(true);
                  }}
                  onAskAi={(prompt) => {
                    setAiInitialPrompt(prompt);
                    setAiAssistantOpen(true);
                  }}
                  onLookupText={(txt) => setLookupQuery(txt)}
                  onShowToast={showToast}
                  onOpenPdfAttachment={(meta) => void handleOpenPdfAttachment(meta)}
                  fullscreenReading={fullscreenPane === "editor"}
                  onToggleFullscreenReading={toggleEditorFullscreen}
                />
              </div>

              {splitMode && (
                <div className="docrun-no-print flex min-h-0 flex-1 flex-col overflow-hidden">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/75 px-3 py-1 text-xs">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        分屏对照
                      </span>
                      <select
                        value={secondaryNotePath ?? ""}
                        onChange={(e) => {
                          if (e.target.value) {
                            void loadSecondaryNote(e.target.value);
                          }
                        }}
                        className="min-w-0 max-w-[220px] truncate rounded border border-slate-700/80 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-200 focus:border-sky-500 focus:outline-none"
                      >
                        {allNotes.map((n) => (
                          <option key={n.relPath} value={n.relPath}>
                            {n.relPath}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSplitMode(false)}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      title="关闭分屏"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {secondaryNotePath ? (
                    <MarkdownEditor
                      noteKey={`split:${secondaryNotePath}`}
                      markdown={
                        editorMode === "source"
                          ? secondaryMarkdown
                          : secondarySeedMarkdown
                      }
                      mode={editorMode}
                      onChange={handleSecondaryEditorChange}
                      availableNotes={allNotes}
                      onOpenReaderBacklink={handleOpenReaderBacklink}
                      onOpenWikilink={handleOpenWikilink}
                      onOpenNotePath={(p) => void loadSecondaryNote(p)}
                      onShowToast={showToast}
                      onOpenPdfAttachment={(meta) => void handleOpenPdfAttachment(meta)}
                    />
                  ) : (
                    <div className="flex flex-1 items-center justify-center text-xs text-slate-500">
                      选择一篇笔记进行左右对照编辑
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-slate-500">
              <FileText className="h-10 w-10 opacity-40" />
              <p className="text-sm">选择或新建一篇标准 Markdown 笔记开始写作</p>
            </div>
          )}
        </section>

        {/* Single-Pane Clean Reader / RSS View (mutually exclusive with Markdown Editor) */}
        <aside
          className={`docrun-no-print ${
            fullscreenPane === "editor"
              ? "hidden"
              : fullscreenPane === "reader"
                ? "flex"
                : isDesktopApp
                  ? showReader
                    ? "flex"
                    : "hidden"
                  : mobileTab === "books" || mobileTab === "rss"
                    ? showReader
                      ? "flex"
                      : "flex lg:hidden"
                    : showReader
                      ? "hidden lg:flex"
                      : "hidden"
          } min-h-0 w-full flex-1 flex-col overflow-hidden`}
        >
          <ReaderPane
            vaultRoot={vault?.root ?? null}
            onAppendToNote={handleAppendToNote}
            onClipArticleToVault={handleClipArticleToVault}
            jumpTarget={readerJumpTarget}
            isFullWidth
            mobileSection={
              isDesktopApp
                ? undefined
                : mobileTab === "books"
                  ? "books"
                  : mobileTab === "rss"
                    ? "rss"
                    : undefined
            }
            onMobileImmersiveChange={setMobileImmersiveBook}
            mobileFullscreen={fullscreenPane === "reader"}
            onToggleMobileFullscreen={toggleReaderFullscreen}
            onExitMobileFullscreen={exitReaderFullscreen}
            booksRefreshNonce={booksRefreshNonce}
            onBooksChange={(list, curId) => {
              setSidebarBooks(list);
              setActiveBookId(curId);
            }}
            rssRefreshNonce={rssRefreshNonce}
            onRssChange={setSidebarRss}
            onNotify={showToast}
            onOpenHighlightsHub={() => setHighlightsHubOpen(true)}
            onLookupText={(txt) => setLookupQuery(txt)}
            onSpeakText={(txt, label) => ttsController.speak(txt, label)}
            onAskAi={(prompt) => {
              setAiInitialPrompt(prompt);
              setAiAssistantOpen(true);
            }}
          />
        </aside>
        </div>

        {/* Docked Right AI Sidebar Resize Handle (Desktop) */}
        {aiAssistantOpen && !mobileFullscreen && (
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖动调整右侧 AI 侧边栏宽度（双击恢复默认）"
            onMouseDown={(e) => {
              e.preventDefault();
              setDraggingPane("ai");
            }}
            onDoubleClick={() => {
              setAiPanelWidth(400);
              if (typeof localStorage !== "undefined") {
                localStorage.setItem("docrun_ai_panel_w_v1", "400");
              }
            }}
            className={`docrun-no-print group relative z-20 -mx-[4px] ${
              isDesktopApp ? "flex" : "hidden lg:flex"
            } w-[8px] shrink-0 cursor-col-resize items-center justify-center`}
          >
            <div
              className={`h-full w-[2px] transition-colors ${
                draggingPane === "ai"
                  ? "bg-sky-400"
                  : "bg-slate-800/80 group-hover:bg-sky-400/80"
              }`}
            />
          </div>
        )}

        {/* Docked Right AI Assistant Sidebar (Desktop: docked side panel; Mobile: slide-over drawer) */}
        {aiAssistantOpen && (
          <div
            style={
              { "--dr-ai-w": `${aiPanelWidth}px` } as React.CSSProperties
            }
            className={`docrun-no-print flex flex-col border-l border-slate-800/80 bg-slate-900 ${
              isDesktopApp
                ? "static z-auto h-full w-[var(--dr-ai-w)] max-w-none shrink-0 shadow-none"
                : "fixed inset-y-0 right-0 z-40 w-full max-w-md shadow-2xl lg:static lg:z-auto lg:h-full lg:w-[var(--dr-ai-w)] lg:max-w-none lg:shrink-0 lg:shadow-none"
            }`}
          >
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center text-xs text-slate-400">
                  正在载入 AI 侧边栏…
                </div>
              }
            >
              <AiAssistantModal
                open={aiAssistantOpen}
                docked
                initialPrompt={aiInitialPrompt}
                activeNotePath={activeNotePath}
                activeNoteMarkdown={editorFlushRef.current?.() ?? markdown}
                onClose={() => setAiAssistantOpen(false)}
                onInsertToNote={handleAppendToNote}
                onCreateNote={(title, content) =>
                  void handleCreateNoteFromText(title, content)
                }
                onShowToast={showToast}
              />
            </Suspense>
          </div>
        )}
      </main>

      {/* Desktop Bottom Status Bar */}
      {!mobileFullscreen && !aiWorkbenchMode && settings.showStatusBar && (
        <StatusBar
          docStats={docStats}
          backlinksCount={backlinks.length}
          cloudSyncConfigured={cloudSyncConfigured}
          cloudSyncBusy={cloudSyncBusy}
          cloudSyncLabel={cloudSyncLabel}
          onCloudSync={() => void handleQuickCloudSync()}
          onOpenAbout={() => setModal("about")}
        />
      )}

      {/* Global Command Palette & Full-Text Search (Ctrl+K / Ctrl+P) */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        notes={allNotes}
        tags={tags}
        actions={paletteActions}
        onSelectNote={(relPath) => void loadNote(relPath)}
        onSelectTag={(tag) => {
          setShowSidebar(true);
          setMobileTab("files");
          setSelectedTag(tag);
        }}
      />

      {/* Settings Center Modal (`Ctrl+,`) */}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            initialTab={settingsInitialTab}
            autoScanOrphansNonce={autoScanOrphansNonce}
            onClose={() => {
              setSettingsOpen(false);
              setCloudSyncCheckNonce((n) => n + 1);
            }}
            onBeforeSync={async () => {
              if (saveStateRef.current === "dirty") {
                await flushSave();
              }
            }}
            onTriggerCloudSync={handleQuickCloudSync}
            onInspectToolchain={(langId) => setToolchainModalLang(langId)}
            onVaultRestored={reloadVaultAfterSync}
            onOpenCompanion={() => setCompanionOpen(true)}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* Note Templates Modal (`Ctrl+Shift+T`) */}
      {templatesOpen && (
        <Suspense fallback={null}>
          <TemplatesModal
            open={templatesOpen}
            vaultEntries={vault?.entries ?? []}
            activeNoteTitle={activeNotePath ? activeNoteTitle : null}
            activeMarkdown={markdown}
            onClose={() => setTemplatesOpen(false)}
            onCreateFromTemplate={async (relPath, content) => {
              try {
                if (saveStateRef.current === "dirty") await flushSave();
                let target = relPath;
                try {
                  const created = await createVaultNote(target, content);
                  target = created.rel_path;
                } catch {
                  const suffix = String(Date.now()).slice(-4);
                  target = relPath.replace(/\.md$/i, `-${suffix}.md`);
                  const created = await createVaultNote(target, content);
                  target = created.rel_path;
                }
                const snap = await refreshVault();
                setVault(snap);
                await loadNote(target);
                showToast(`已从模板新建：${target}`);
              } catch (err) {
                setErrorBanner(`从模板新建失败: ${String(err)}`);
              }
            }}
            onInsertIntoActive={(content) => handleAppendToNote(content)}
            onSaveAsTemplate={async (tplName, content) => {
              try {
                const safe = tplName.replace(/[\\/:*?"<>|]+/g, "-") || "custom";
                const rel = `templates/${safe}.md`;
                await writeVaultNote(rel, content);
                const snap = await refreshVault();
                setVault(snap);
                showToast(`已保存为自定义模板：${rel}`);
              } catch (err) {
                setErrorBanner(`保存模板失败: ${String(err)}`);
              }
            }}
          />
        </Suspense>
      )}

      {/* Version History & Trash Modal (`Ctrl+Shift+Y`) */}
      {historyTrashOpen && (
        <Suspense fallback={null}>
          <HistoryTrashModal
            open={historyTrashOpen}
            initialTab={historyTrashTab}
            activeNotePath={activeNotePath}
            currentMarkdown={markdown}
            onClose={() => setHistoryTrashOpen(false)}
            onRestoreNoteContent={(content) => {
              setEditorSeedMarkdown(content);
              handleEditorChange(content);
            }}
            onTrashRestored={async (restoredRelPath) => {
              const snap = await refreshVault();
              setVault(snap);
              await loadNote(restoredRelPath);
            }}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* Vault Global Search & Replace Modal (`Ctrl+Shift+H`) */}
      {globalReplaceOpen && (
        <Suspense fallback={null}>
          <GlobalReplaceModal
            open={globalReplaceOpen}
            onClose={() => setGlobalReplaceOpen(false)}
            onOpenNote={(relPath) => void loadNote(relPath)}
            onReplaced={async (report) => {
              const snap = await refreshVault();
              setVault(snap);
              void refreshKnowledgeMeta();
              if (activeNoteRef.current) {
                try {
                  const disk = await readVaultNote(activeNoteRef.current);
                  applyExternalMarkdown(disk);
                  setSaveState("saved");
                } catch {
                  // ignore
                }
              }
              showToast(
                `全局替换完成：共更新 ${report.files_affected} 篇笔记（${report.total_matches} 处）`
              );
            }}
          />
        </Suspense>
      )}

      {/* Dedicated Encode / Decode & Binary <-> Base64 Popup Window */}
      {encodeDecodeOpen && (
        <Suspense fallback={null}>
          <EncodeDecodeModal
            open={encodeDecodeOpen}
            initialTab={encodeDecodeTab}
            initialSelectedText={encodeDecodeSelectedText}
            fullDocumentText={editorFlushRef.current?.() ?? markdown}
            onClose={() => setEncodeDecodeOpen(false)}
            onInsertAtCursor={(txt) => {
              if (editorSelectionRef.current) {
                editorSelectionRef.current.insertAtCursor(txt);
              } else {
                const cur = editorFlushRef.current?.() ?? latestMarkdownRef.current;
                handleApplyTransformedMarkdown(cur ? `${cur}\n${txt}` : txt);
              }
            }}
            onReplaceSelectionOrDoc={(txt, hadSel) => {
              if (hadSel && editorSelectionRef.current?.replaceSelection(txt)) {
                return;
              }
              handleApplyTransformedMarkdown(txt);
            }}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* EmEditor Text Cleaning, Line Ops, Encoding & Batch Replace Workbench */}
      {textWorkbenchOpen && (
        <Suspense fallback={null}>
          <TextWorkbenchModal
            open={textWorkbenchOpen}
            initialTab={textWorkbenchTab}
            initialText={editorFlushRef.current?.() ?? markdown}
            onClose={() => setTextWorkbenchOpen(false)}
            onApplyToNote={handleApplyTransformedMarkdown}
            onCreateNoteFromText={(title, content) =>
              void handleCreateNoteFromText(title, content)
            }
            onSendRecordedMacro={(code) => {
              setTextWorkbenchOpen(false);
              setDraftMacroCode(code);
              setMacroOpen(true);
            }}
          />
        </Suspense>
      )}

      {/* EmEditor CSV / TSV Cell Editor */}
      {csvEditorOpen && (
        <Suspense fallback={null}>
          <CsvEditorModal
            open={csvEditorOpen}
            initialMarkdown={editorFlushRef.current?.() ?? markdown}
            onClose={() => setCsvEditorOpen(false)}
            onInsertIntoNote={(snippet) => handleAppendToNote(snippet)}
            onCreateNoteFromText={(title, content) =>
              void handleCreateNoteFromText(title, content)
            }
          />
        </Suspense>
      )}

      {/* EmEditor Large File Stream Controller */}
      {largeFileOpen && (
        <Suspense fallback={null}>
          <LargeFileModal
            open={largeFileOpen}
            onClose={() => setLargeFileOpen(false)}
            onCreateNoteFromText={(title, content) =>
              void handleCreateNoteFromText(title, content)
            }
          />
        </Suspense>
      )}

      {/* EmEditor Side-by-Side Diff Compare & Sync Conflict Merge */}
      {diffCompareOpen && (
        <Suspense fallback={null}>
          <DiffCompareModal
            open={diffCompareOpen}
            activeNotePath={activeNotePath}
            initialRightNotePath={diffInitialRightPath}
            conflictInfo={diffConflictInfo}
            currentText={editorFlushRef.current?.() ?? markdown}
            vaultNotes={allNotes}
            onClose={() => {
              setDiffCompareOpen(false);
              setDiffInitialRightPath(null);
              setDiffConflictInfo(null);
            }}
            onApplyLeftText={handleApplyTransformedMarkdown}
            onResolveConflict={async (
              resolvedText,
              conflictRelPath,
              originalRelPath
            ) => {
              try {
                await writeVaultNote(originalRelPath, resolvedText);
                await deleteVaultNote(conflictRelPath);
                const snap = await refreshVault();
                setVault(snap);
                await loadNote(originalRelPath);
                setDiffCompareOpen(false);
                setDiffInitialRightPath(null);
                setDiffConflictInfo(null);
                await refreshSyncConflicts();
                showToast(`已解决冲突并清理副本：${originalRelPath}`);
              } catch (err) {
                setErrorBanner(`解决冲突失败：${String(err)}`);
              }
            }}
          />
        </Suspense>
      )}

      {/* Global Highlights & Annotations Hub Modal */}
      {highlightsHubOpen && (
        <Suspense fallback={null}>
          <HighlightsHubModal
            open={highlightsHubOpen}
            onClose={() => setHighlightsHubOpen(false)}
            onJumpToSource={(item: UnifiedHighlightItem) => {
              setWorkspaceView("reader");
              if (item.source_kind === "ebook") {
                setMobileTab("books");
                setReaderJumpTarget({
                  openBookById: {
                    bookId: item.source_id,
                    chapterIndex: item.chapter_index ?? 0,
                  },
                  nonce: Date.now(),
                });
              } else {
                void readerLoadArticle(item.source_id)
                  .then((loaded) => {
                    setReaderJumpTarget({
                      importedArticle: loaded,
                      nonce: Date.now(),
                    });
                  })
                  .catch(() => {
                    if (item.source_url) {
                      setReaderJumpTarget({
                        url: item.source_url,
                        nonce: Date.now(),
                      });
                    }
                  });
              }
            }}
            onAppendToNote={handleAppendToNote}
            onNoteSynced={async (relPath, created, count) => {
              const snap = await refreshVault();
              setVault(snap);
              void refreshKnowledgeMeta();
              await loadNote(relPath);
              showToast(
                `${created ? "已生成" : "已增量更新"}读书笔记 ${relPath}（共 ${count} 条批注）`
              );
            }}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* FSRS Spaced Repetition Flashcards Modal */}
      {flashcardsOpen && (
        <Suspense fallback={null}>
          <FlashcardsModal
            open={flashcardsOpen}
            activeNotePath={activeNotePath}
            activeNoteMarkdown={markdown}
            onClose={() => setFlashcardsOpen(false)}
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* Daily Notes Calendar & Writing/Reading Activity Heatmap */}
      {calendarStatsOpen && (
        <Suspense fallback={null}>
          <CalendarStatsModal
            open={calendarStatsOpen}
            onClose={() => setCalendarStatsOpen(false)}
            onOpenOrCreateDailyNote={async (dateYmd, existingPath) => {
              try {
                if (existingPath) {
                  await loadNote(existingPath);
                  return;
                }
                const target = `Daily/${dateYmd}.md`;
                try {
                  await readVaultNote(target);
                  await loadNote(target);
                } catch {
                  const seed = `---\ndate: ${dateYmd}\ntags: [daily]\n---\n\n# ${dateYmd} 日记\n\n## 今日重点\n\n- \n\n## 阅读与思考\n\n`;
                  await writeVaultNote(target, seed);
                  const snap = await refreshVault();
                  setVault(snap);
                  await loadNote(target);
                  showToast(`已新建日记：${target}`);
                }
              } catch (err) {
                setErrorBanner(`打开日记失败：${String(err)}`);
              }
            }}
          />
        </Suspense>
      )}

      {/* Floating TTS Read-Aloud Player & Dictionary Lookup Popover */}
      <TtsPlayerBar />
      <LookupPopover
        query={lookupQuery}
        onClose={() => setLookupQuery(null)}
        onSaveToVocabulary={async (entryMarkdown, word) => {
          try {
            const vocabPath = "Vocabulary.md";
            let cur = "";
            try {
              cur = await readVaultNote(vocabPath);
            } catch {
              cur = "# 生词本 (Vocabulary)\n\n> 来自 DocRun 阅读器划词查词与翻译收藏。\n";
            }
            await writeVaultNote(vocabPath, `${cur.trimEnd()}\n${entryMarkdown}`);
            const snap = await refreshVault();
            setVault(snap);
            showToast(`已加入生词本 Vocabulary.md：${word}`);
          } catch (err) {
            showToast(`加入生词本失败：${String(err)}`);
          }
        }}
        onInsertToNote={(md) => {
          handleAppendToNote(md);
          showToast("已插入翻译到当前笔记");
        }}
        onAskAi={(prompt) => {
          setAiInitialPrompt(prompt);
          setAiAssistantOpen(true);
        }}
      />

      {/* EmEditor JavaScript Macro Studio */}
      {macroOpen && (
        <Suspense fallback={null}>
          <MacroModal
            open={macroOpen}
            initialText={editorFlushRef.current?.() ?? markdown}
            draftMacroCode={draftMacroCode}
            onClose={() => setMacroOpen(false)}
            onApplyToNote={handleApplyTransformedMarkdown}
            onMacrosChanged={() => setMacroListVersion((v) => v + 1)}
          />
        </Suspense>
      )}

      {/* Interactive Vault Knowledge Graph Modal */}
      {graphOpen && (
        <Suspense fallback={null}>
          <KnowledgeGraphModal
            open={graphOpen}
            activeNotePath={activeNotePath}
            onClose={() => setGraphOpen(false)}
            onSelectNote={(relPath) => void loadNote(relPath)}
            onSelectTag={(tag) => {
              setShowSidebar(true);
              setMobileTab("files");
              setSelectedTag(tag);
            }}
          />
        </Suspense>
      )}

      {/* LAN Desktop Companion & 5G Remote Link Modal */}
      {companionOpen && (
        <Suspense fallback={null}>
          <CompanionModal
            open={companionOpen}
            onClose={() => setCompanionOpen(false)}
            initialPairUri={pendingPairUri}
            onConsumeInitialPairUri={() => setPendingPairUri(null)}
            onOpenRemoteAiWorkbench={() => setRemoteWorkbenchOpen(true)}
            onCompanionChanged={() => {
              void fetchAppStatus().then(setStatus);
              void fetchRunners().then(setRunners);
            }}
          />
        </Suspense>
      )}

      {/* Mobile / Remote Controller AI Workbench */}
      {remoteWorkbenchOpen && (
        <Suspense fallback={null}>
          <MobileRemoteWorkbench
            visible={remoteWorkbenchOpen}
            clientStatus={remoteClientStatus}
            vaultNotes={allNotes}
            activeNotePath={activeNotePath}
            activeNoteMarkdown={editorFlushRef.current?.() ?? markdown}
            onExit={() => setRemoteWorkbenchOpen(false)}
            onOpenCompanion={() => setCompanionOpen(true)}
            onInsertToNote={(md) => {
              handleAppendToNote(md);
              showToast("已插入到当前笔记");
            }}
            onCreateNote={(title, content) =>
              void handleCreateNoteFromText(title, content)
            }
            onShowToast={showToast}
          />
        </Suspense>
      )}

      {/* Desktop Global Security Approval Toast/Modal when a new phone requests pairing */}
      {remotePairAlert && (
        <div className="fixed bottom-5 right-5 z-[80] w-[360px] max-w-[calc(100vw-2rem)] rounded-2xl border border-amber-500/60 bg-slate-900/95 p-4 text-slate-100 shadow-2xl backdrop-blur-md">
          <div className="text-xs font-semibold text-amber-300">
            📱 新设备请求远程绑定：{remotePairAlert.device_name}
          </div>
          <div className="mt-1 text-[11px] leading-relaxed text-slate-300">
            请核对手机端显示的安全校验码一致后再允许（绑定后该手机可远程操控本机 CLI）：
          </div>
          <div className="mt-2 inline-block rounded-lg border border-amber-400/45 bg-slate-950 px-3.5 py-1.5 font-mono text-lg font-bold tracking-[0.28em] text-amber-300">
            {remotePairAlert.sas_code}
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const reqId = remotePairAlert.request_id;
                setRemotePairAlert(null);
                void remoteLinkHostRespondApproval(reqId, true)
                  .then((st) => {
                    setRemoteHostStatus(st);
                    showToast("已允许新设备绑定远程联机");
                  })
                  .catch((err) => showToast(`审批失败: ${String(err)}`));
              }}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              允许绑定
            </button>
            <button
              type="button"
              onClick={() => {
                const reqId = remotePairAlert.request_id;
                setRemotePairAlert(null);
                void remoteLinkHostRespondApproval(reqId, false)
                  .then(setRemoteHostStatus)
                  .catch(() => {});
              }}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
            >
              拒绝
            </button>
          </div>
        </div>
      )}

      {/* Toolchain Install Guide & Shortcuts / About Modals */}
      <HelpAndToolchainModals
        activeToolchainGuide={activeToolchainGuide}
        activeToolchainRunner={activeToolchainRunner}
        copiedCmd={copiedCmd}
        onCopyCommand={(cmd) => void copyCommand(cmd)}
        onRefreshRunners={setRunners}
        onCloseToolchain={() => setToolchainModalLang(null)}
        modal={modal}
        onCloseModal={() => setModal(null)}
        status={status}
        availableUpdate={availableUpdate}
        onShowToast={showToast}
      />

      {/* Auto-Detected New Release Update Modal */}
      <UpdateAvailableModal
        info={updateModalOpen ? availableUpdate : null}
        onClose={dismissUpdateModal}
        onShowToast={showToast}
      />

      {/* Full-Window Drag-and-Drop Overlay for .md / .txt / .epub / .azw3 */}
      {dragDropActive && (
        <div className="pointer-events-none fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/75 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-2.5 rounded-2xl border-2 border-dashed border-sky-400 bg-slate-900/95 px-8 py-6 text-center shadow-2xl">
            <FileUp className="h-9 w-9 text-sky-400" />
            <div className="text-sm font-semibold text-slate-100">
              松开即可打开或导入文档
            </div>
            <div className="text-xs text-slate-400">
              支持拖入本地 Markdown（.md / .markdown / .txt）与电子书/漫画/PDF（.epub / .azw3 / .mobi / .cbz / .pdf）
            </div>
          </div>
        </div>
      )}

      {/* Global Sidebar & Tab Context Menu */}
      <ContextMenu menu={appCtxMenu} onClose={() => setAppCtxMenu(null)} />

      {/* Mobile Bottom Tab Bar (< 1024px, never on desktop app or AI workbench): 笔记 · 书架 · 订阅 */}
      {!isDesktopApp &&
        !aiWorkbenchMode &&
        !mobileFullscreen &&
        !(mobileImmersiveBook && mobileTab === "books") &&
        !(mobileKeyboardOpen && mobileTab === "editor") && (
        <nav className="docrun-no-print grid min-h-14 shrink-0 grid-cols-3 border-t border-slate-800 bg-slate-900 pb-[env(safe-area-inset-bottom)] lg:hidden">
          <button
            type="button"
            onClick={() =>
              setMobileTab((cur) => (cur === "editor" ? "files" : "files"))
            }
            className={`flex min-h-14 flex-col items-center justify-center gap-1 py-1.5 text-xs ${
              mobileTab === "files" || mobileTab === "editor"
                ? "text-sky-400"
                : "text-slate-400"
            }`}
          >
            <FileText className="h-4 w-4" />
            <span
              className={
                mobileTab === "files" || mobileTab === "editor"
                  ? "font-medium"
                  : ""
              }
            >
              {t("mobile.files")}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setMobileTab("books")}
            className={`flex flex-col items-center justify-center gap-1 text-xs ${
              mobileTab === "books" ? "text-sky-400" : "text-slate-400"
            }`}
          >
            <BookOpen className="h-4 w-4" />
            <span className={mobileTab === "books" ? "font-medium" : ""}>
              {t("mobile.books")}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setMobileTab("rss")}
            className={`flex flex-col items-center justify-center gap-1 text-xs ${
              mobileTab === "rss" ? "text-sky-400" : "text-slate-400"
            }`}
          >
            <Rss className="h-4 w-4" />
            <span className={mobileTab === "rss" ? "font-medium" : ""}>
              {t("mobile.rss")}
            </span>
          </button>
        </nav>
      )}

      {/* Global Interactive Image Lightbox (Markdown notes, charts, previews) */}
      <ImageLightbox
        src={globalLightboxImage?.src ?? null}
        alt={globalLightboxImage?.alt}
        onClose={() => setGlobalLightboxImage(null)}
      />
    </div>
  );
}

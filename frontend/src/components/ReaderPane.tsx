import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bookmark,
  BookOpen,
  BookPlus,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  FileDown,
  Globe,
  Highlighter,
  Image,
  Languages,
  Link2,
  ListTree,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Minus,
  Pencil,
  Plus,
  Quote,
  RefreshCw,
  Rss,
  Search,
  ShieldAlert,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import {
  clearDoubleTapArtifacts,
  createDoubleTapTracker,
  isDoubleTapExcludedTarget,
  isDoubleTapFullscreenContext,
} from "../lib/doubleTap";
import {
  ebookListBooks,
  isTauriRuntime,
  onAndroidHardwarePageTurn,
  onAndroidReaderPush,
  openExternalUrl,
  pickAndImportBookToShelf,
  readerAddHighlight,
  readerDeleteArticle,
  readerDeleteHighlight,
  readerFetchImageBlobUrl,
  readerFetchUrl,
  readerListArticles,
  readerLoadArticle,
  readerLocalizeImages,
  readerOpenWebview,
  readerPruneUnannotatedArticles,
  readerSaveArticle,
  readerUpdateHighlightNote,
  readerWebviewCapture,
  readerWebviewFetch,
  rssExportOpml,
  rssImportOpml,
  rssListState,
  rssMarkRead,
  rssRefreshAll,
  rssRefreshFeed,
  rssSetStarred,
  rssSubscribe,
  rssUnsubscribe,
  rssUpdateFeed,
  type EbookBookMeta,
  type HighlightAnnotation,
  type LoadedArticle,
  type RssItem,
  type RssState,
  type SavedArticle,
} from "../lib/ipc";
import ContextMenu, {
  type ContextMenuItem,
  type ContextMenuState,
} from "./ContextMenu";
import EinkSidePageButtons, { EinkNavModeToggle } from "./EinkSidePageButtons";

const EbookReaderView = lazy(() => import("./EbookReaderView"));
import {
  clipArticleToMarkdown,
  detectVerificationChallenge,
  extractArticleHeadings,
  extractArticleImageUrls,
  extractCleanArticle,
  formatQuoteMarkdown,
  isLikelyFrameBlockedHost,
  makeArticleSlug,
  segmentArticleHtml,
} from "../lib/reader";
import { useDocRunStore } from "../store/docrunStore";
import {
  APP_THEMES,
  isEinkEdition,
  THEME_BY_ID,
  type AppTheme,
} from "../lib/themes";
import {
  RSS_PRESET_TAGS,
  fetchRemoteRssPresets,
  getCachedRssPresets,
  isDocRunRssBridgeUrl,
  type RssPresetItem,
} from "../lib/rssPresets";
import { useFitPager } from "../lib/useFitPager";
import { BackPriority, useBackHandler } from "../lib/backStack";
import { useIsCompactLayout } from "../lib/useCompactLayout";
import ReaderCodeCard from "./ReaderCodeCard";

type ReaderTheme = AppTheme;

interface SelectionPopup {
  quote: string;
  prefix: string;
  suffix: string;
  x: number;
  y: number;
  overlappingHighlightIds: string[];
}

export interface ReaderJumpTarget {
  articleId?: string;
  highlightId?: string;
  url?: string;
  importedArticle?: LoadedArticle;
  importedBook?: EbookBookMeta;
  openBookById?: { bookId: string; chapterIndex?: number | null };
  rssItem?: RssItem;
  openRssPanel?: { showPresets?: boolean };
  nonce: number;
}

interface ReaderPaneProps {
  vaultRoot: string | null;
  onAppendToNote: (markdownSnippet: string) => void;
  onClipArticleToVault?: (
    relPath: string,
    markdown: string,
    imageStats?: { savedCount: number; failedCount: number }
  ) => Promise<void>;
  jumpTarget: ReaderJumpTarget | null;
  isFullWidth?: boolean;
  onToggleFullWidth?: () => void;
  mobileSection?: "books" | "rss";
  onMobileImmersiveChange?: (immersive: boolean) => void;
  mobileFullscreen?: boolean;
  onToggleMobileFullscreen?: () => void;
  onExitMobileFullscreen?: () => void;
  booksRefreshNonce?: number;
  onBooksChange?: (books: EbookBookMeta[], activeBookId: string | null) => void;
  rssRefreshNonce?: number;
  onRssChange?: (state: RssState) => void;
  onNotify?: (message: string) => void;
  onOpenHighlightsHub?: () => void;
  onLookupText?: (text: string) => void;
  onSpeakText?: (text: string, label: string) => void;
  onAskAi?: (prompt: string) => void;
}

const PROGRESS_STORAGE_PREFIX = "docrun_reader_progress_v1:";
const TRANSIENT_ARTICLE_PREFIX = "transient:";

function isTransientArticleId(id: string | null | undefined): boolean {
  return Boolean(id && id.startsWith(TRANSIENT_ARTICLE_PREFIX));
}

function makeTransientArticle(params: {
  sourceUrl: string;
  title: string;
  byline?: string | null;
  siteName?: string | null;
  html: string;
}): LoadedArticle {
  return {
    meta: {
      id: `${TRANSIENT_ARTICLE_PREFIX}${params.sourceUrl}`,
      source_url: params.sourceUrl,
      title: params.title,
      byline: params.byline ?? null,
      site_name: params.siteName ?? null,
      saved_at_unix: Math.floor(Date.now() / 1000),
      html_rel_path: "",
    },
    html: params.html,
    highlights: [],
  };
}

function normalizeRssUrlKey(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function formatRssTime(unixSec: number): string {
  if (!unixSec) return "";
  const nowSec = Math.floor(Date.now() / 1000);
  const diff = nowSec - unixSec;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
  try {
    const d = new Date(unixSec * 1000);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  } catch {
    return "";
  }
}

const ReaderPane = memo(function ReaderPane({
  vaultRoot,
  onAppendToNote,
  onClipArticleToVault,
  jumpTarget,
  isFullWidth = false,
  onToggleFullWidth,
  mobileSection,
  onMobileImmersiveChange,
  mobileFullscreen = false,
  onToggleMobileFullscreen,
  onExitMobileFullscreen,
  booksRefreshNonce = 0,
  onBooksChange,
  rssRefreshNonce = 0,
  onRssChange,
  onNotify,
  onOpenHighlightsHub,
  onLookupText,
  onSpeakText,
  onAskAi,
}: ReaderPaneProps) {
  const [ebookJumpChapter, setEbookJumpChapter] = useState<number | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [clipping, setClipping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clippedNotice, setClippedNotice] = useState(false);

  const [savedList, setSavedList] = useState<SavedArticle[]>([]);
  const savedListRef = useRef<SavedArticle[]>(savedList);
  savedListRef.current = savedList;
  const [pruningSaved, setPruningSaved] = useState(false);
  const [article, setArticle] = useState<LoadedArticle | null>(null);
  const [panelView, setPanelView] = useState<
    "article" | "webpage" | "library" | "books" | "rss" | "highlights" | "toc"
  >("article");

  // Native E-Book Bookshelf state (non-destructive direct reading)
  const [books, setBooks] = useState<EbookBookMeta[]>([]);
  const [activeBook, setActiveBook] = useState<EbookBookMeta | null>(null);

  // RSS Subscription state
  const [rssState, setRssState] = useState<RssState>({ feeds: [], items: [] });
  const [rssUrlInput, setRssUrlInput] = useState("");
  const [rssBusy, setRssBusy] = useState(false);
  const [rssSubscribingUrl, setRssSubscribingUrl] = useState<string | null>(null);
  const [selectedFeedId, setSelectedFeedId] = useState<string>("all");
  const [rssUnreadOnly, setRssUnreadOnly] = useState(false);
  const [rssStarredOnly, setRssStarredOnly] = useState(false);
  const [rssSearchQuery, setRssSearchQuery] = useState("");
  const [rssShowPresets, setRssShowPresets] = useState(false);
  const [rssPresets, setRssPresets] = useState<RssPresetItem[]>(() =>
    getCachedRssPresets()
  );
  const [rssPresetsSyncing, setRssPresetsSyncing] = useState(false);
  const [rssPresetsNotice, setRssPresetsNotice] = useState<string | null>(null);
  const [rssPresetLang, setRssPresetLang] = useState<"all" | "zh" | "en">("all");
  const [rssPresetTag, setRssPresetTag] = useState<string>("全部");
  const [rssPresetQuery, setRssPresetQuery] = useState("");
  const [rssPresetLimit, setRssPresetLimit] = useState(40);
  const [mobileUrlOpen, setMobileUrlOpen] = useState(false);
  // Phone RSS header: secondary actions live in a ⋯ menu; subscribe input on demand.
  const [rssMoreOpen, setRssMoreOpen] = useState(false);
  const [rssAddOpen, setRssAddOpen] = useState(false);
  const [webpageState, setWebpageState] = useState<{
    url: string;
    reason: string | null;
    frameBlocked: boolean;
    forceIframe?: boolean;
  } | null>(null);

  // SimpRead-style reading typography & scroll progress (follows global theme by default, still overridable)
  const appTheme = useDocRunStore((s) => s.appTheme);
  const lineHeight = useDocRunStore((s) => s.settings.lineHeight);
  const [theme, setTheme] = useState<ReaderTheme>(appTheme);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setTheme(appTheme);
  }, [appTheme]);
  useEffect(() => {
    if (!themeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        themeMenuRef.current &&
        !themeMenuRef.current.contains(e.target as Node)
      ) {
        setThemeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setThemeMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [themeMenuOpen]);
  const [fontSize, setFontSize] = useState(15);
  const uiZoom = useDocRunStore((s) => s.settings.uiZoom);
  const rssAutoRefreshOnOpen = useDocRunStore(
    (s) => s.settings.rssAutoRefreshOnOpen
  );
  const rssAutoRefreshMins = useDocRunStore((s) => s.settings.rssAutoRefreshMins);
  const updateSettings = useDocRunStore((s) => s.updateSettings);
  const [editingFeedId, setEditingFeedId] = useState<string | null>(null);
  const [editFeedTitle, setEditFeedTitle] = useState("");
  const [editFeedCategory, setEditFeedCategory] = useState("");
  const rssRefreshInFlightRef = useRef(false);
  const lastRssAutoRefreshAtRef = useRef(0);
  const didStartupRssRefreshVaultRef = useRef<string | null>(null);
  const isEinkTheme = theme === "eink" || isEinkEdition();
  const einkNavMode = useDocRunStore((s) => s.settings.einkNavMode);
  const isEink = isEinkTheme && einkNavMode === "paginated";
  const [einkViewportSize, setEinkViewportSize] = useState<{
    w: number;
    h: number;
  }>({ w: 600, h: 640 });
  const [einkPage, setEinkPage] = useState(0);
  const [einkTotalPages, setEinkTotalPages] = useState(1);
  const einkPageRef = useRef(0);
  einkPageRef.current = einkPage;
  const einkTotalPagesRef = useRef(1);
  einkTotalPagesRef.current = einkTotalPages;
  const einkTouchRef = useRef<{ x: number; y: number } | null>(null);
  const einkWheelCooldownRef = useRef<number>(0);
  const einkPendingRestoreRef = useRef<number | null>(null);
  const articleDoubleTapRef = useRef(createDoubleTapTracker());
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const progressLabelRef = useRef<HTMLSpanElement | null>(null);
  const scrollSaveTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  const [selectionPopup, setSelectionPopup] = useState<SelectionPopup | null>(
    null
  );
  const [popupNoteMode, setPopupNoteMode] = useState(false);
  const [popupNoteDraft, setPopupNoteDraft] = useState("");
  const [activeHighlightPopup, setActiveHighlightPopup] = useState<{
    highlight: HighlightAnnotation;
    x: number;
    y: number;
  } | null>(null);
  const [activeHlEditing, setActiveHlEditing] = useState(false);
  const [activeHlNoteDraft, setActiveHlNoteDraft] = useState("");
  const activeHlPopupRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActiveHighlightPopup(null);
    setActiveHlEditing(false);
    setSelectionPopup(null);
  }, [article?.meta.id, panelView]);

  useEffect(() => {
    if (!activeHighlightPopup) return;
    const onDown = (e: MouseEvent) => {
      if (
        activeHlPopupRef.current &&
        activeHlPopupRef.current.contains(e.target as Node)
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("mark[data-highlight-id]")) return;
      setActiveHighlightPopup(null);
      setActiveHlEditing(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveHighlightPopup(null);
        setActiveHlEditing(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [activeHighlightPopup]);
  const [readerCtxMenu, setReaderCtxMenu] = useState<ContextMenuState | null>(
    null
  );

  // Inline editing of an existing highlight's note
  const [editingHlId, setEditingHlId] = useState<string | null>(null);
  const [editingHlNote, setEditingHlNote] = useState("");

  // Navigation history for in-reader link browsing (e.g. docs/interview index sites)
  const [navHistory, setNavHistory] = useState<string[]>([]);
  const [navIndex, setNavIndex] = useState(-1);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const articleBodyRef = useRef<HTMLDivElement | null>(null);
  const imageCacheRef = useRef<Map<string, string>>(new Map());

  const refreshSavedList = useCallback(async () => {
    try {
      const items = await readerListArticles();
      setSavedList(items);
    } catch {
      // ignore before vault opens
    }
  }, []);

  const refreshBooksList = useCallback(async () => {
    try {
      const list = await ebookListBooks();
      setBooks(list);
      setActiveBook((prev) => {
        if (!prev) return null;
        return list.find((b) => b.id === prev.id) ?? null;
      });
    } catch {
      // ignore before vault opens
    }
  }, []);

  const refreshRssList = useCallback(async () => {
    try {
      const st = await rssListState();
      setRssState(st);
      return st;
    } catch {
      // ignore before vault opens
      return null;
    }
  }, []);

  const runBackgroundRssRefresh = useCallback(async () => {
    if (rssRefreshInFlightRef.current) return;
    rssRefreshInFlightRef.current = true;
    lastRssAutoRefreshAtRef.current = Date.now();
    setRssBusy(true);
    try {
      const next = await rssRefreshAll();
      setRssState(next);
    } catch {
      // Silent failure on background/startup refresh so offline reading is never disrupted
    } finally {
      rssRefreshInFlightRef.current = false;
      setRssBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!vaultRoot) return;
    setActiveBook(null);
    void refreshSavedList();
    void refreshBooksList();
    let startupTimer: number | null = null;
    let cancelled = false;
    void refreshRssList().then((st) => {
      if (cancelled || !st || st.feeds.length === 0) return;
      if (
        rssAutoRefreshOnOpen &&
        didStartupRssRefreshVaultRef.current !== vaultRoot
      ) {
        didStartupRssRefreshVaultRef.current = vaultRoot;
        startupTimer = window.setTimeout(() => {
          void runBackgroundRssRefresh();
        }, 600);
      }
    });
    return () => {
      cancelled = true;
      if (startupTimer !== null) window.clearTimeout(startupTimer);
    };
  }, [
    vaultRoot,
    rssAutoRefreshOnOpen,
    refreshSavedList,
    refreshBooksList,
    refreshRssList,
    runBackgroundRssRefresh,
  ]);

  useEffect(() => {
    if (!vaultRoot || booksRefreshNonce <= 0) return;
    void refreshBooksList();
  }, [vaultRoot, booksRefreshNonce, refreshBooksList]);

  useEffect(() => {
    if (!vaultRoot || rssRefreshNonce <= 0) return;
    void refreshRssList();
  }, [vaultRoot, rssRefreshNonce, refreshRssList]);

  // Scheduled background RSS auto-refresh + resume/foreground catch-up
  useEffect(() => {
    if (!vaultRoot || rssAutoRefreshMins <= 0 || rssState.feeds.length === 0) {
      return;
    }
    const intervalMs = Math.max(5, rssAutoRefreshMins) * 60 * 1000;
    const maybeRefreshIfDue = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastRssAutoRefreshAtRef.current >= intervalMs) {
        void runBackgroundRssRefresh();
      }
    };
    const timer = window.setInterval(maybeRefreshIfDue, Math.min(intervalMs, 60_000));
    document.addEventListener("visibilitychange", maybeRefreshIfDue);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", maybeRefreshIfDue);
    };
  }, [
    vaultRoot,
    rssAutoRefreshMins,
    rssState.feeds.length,
    runBackgroundRssRefresh,
  ]);

  // Catch-up refresh when user switches to the RSS panel after the interval has elapsed
  useEffect(() => {
    if (
      panelView !== "rss" ||
      !vaultRoot ||
      rssAutoRefreshMins <= 0 ||
      rssState.feeds.length === 0
    ) {
      return;
    }
    const intervalMs = Math.max(5, rssAutoRefreshMins) * 60 * 1000;
    if (
      lastRssAutoRefreshAtRef.current > 0 &&
      Date.now() - lastRssAutoRefreshAtRef.current >= intervalMs
    ) {
      void runBackgroundRssRefresh();
    }
  }, [
    panelView,
    vaultRoot,
    rssAutoRefreshMins,
    rssState.feeds.length,
    runBackgroundRssRefresh,
  ]);

  const onBooksChangeRef = useRef(onBooksChange);
  onBooksChangeRef.current = onBooksChange;
  useEffect(() => {
    onBooksChangeRef.current?.(books, activeBook?.id ?? null);
  }, [books, activeBook?.id]);

  const onRssChangeRef = useRef(onRssChange);
  onRssChangeRef.current = onRssChange;
  useEffect(() => {
    onRssChangeRef.current?.(rssState);
  }, [rssState]);

  // Sync ReaderPane view cleanly with Mobile 3-tab shell ("books" vs "rss")
  useEffect(() => {
    if (!mobileSection) return;
    if (typeof window !== "undefined" && window.innerWidth >= 1024) return;
    if (mobileSection === "books") {
      setPanelView("books");
      setMobileUrlOpen(false);
    } else if (mobileSection === "rss") {
      setPanelView((cur) => (cur === "article" || cur === "webpage" ? cur : "rss"));
    }
  }, [mobileSection]);

  // Notify App.tsx when a book is actively open so mobile enters clean fullscreen reading
  const onMobileImmersiveRef = useRef(onMobileImmersiveChange);
  onMobileImmersiveRef.current = onMobileImmersiveChange;
  useEffect(() => {
    onMobileImmersiveRef.current?.(panelView === "books" && activeBook !== null);
  }, [panelView, activeBook]);

  // Automatically leave fullscreen reading when returning to any list/drawer view (bookshelf, RSS list, library, etc.)
  const onExitMobileFullscreenRef = useRef(onExitMobileFullscreen);
  onExitMobileFullscreenRef.current = onExitMobileFullscreen;
  useEffect(() => {
    const inReadableView =
      (panelView === "books" && activeBook !== null) ||
      (panelView === "article" && article !== null) ||
      (panelView === "webpage" && webpageState !== null);
    if (!inReadableView) {
      onExitMobileFullscreenRef.current?.();
    }
  }, [panelView, activeBook, article, webpageState]);

  const updateProgressDom = (pct: number) => {
    if (progressBarRef.current) {
      progressBarRef.current.style.transform = `scaleX(${Math.max(0, Math.min(1, pct / 100))})`;
    }
    if (progressLabelRef.current) {
      progressLabelRef.current.textContent = `${pct}%`;
    }
  };

  const saveArticleProgressRatio = useCallback(
    (articleId: string, ratio: number) => {
      const clamped = Math.min(1, Math.max(0, ratio));
      updateProgressDom(Math.round(clamped * 100));
      if (scrollSaveTimerRef.current !== null) {
        window.clearTimeout(scrollSaveTimerRef.current);
      }
      scrollSaveTimerRef.current = window.setTimeout(() => {
        try {
          localStorage.setItem(
            `${PROGRESS_STORAGE_PREFIX}${articleId}`,
            clamped.toFixed(4)
          );
        } catch {
          // ignore storage errors
        }
      }, 300);
    },
    []
  );

  const goToEinkArticlePage = useCallback(
    (nextPageIdx: number) => {
      const total = Math.max(1, einkTotalPagesRef.current);
      const clamped = Math.max(0, Math.min(total - 1, nextPageIdx));
      setEinkPage(clamped);
      einkPageRef.current = clamped;
      if (article) {
        const ratio = total <= 1 ? 0 : clamped / (total - 1);
        saveArticleProgressRatio(article.meta.id, ratio);
      }
    },
    [article, saveArticleProgressRatio]
  );

  const turnEinkArticlePage = useCallback(
    (delta: number) => {
      goToEinkArticlePage(einkPageRef.current + delta);
    },
    [goToEinkArticlePage]
  );

  const recomputeEinkArticlePages = useCallback(() => {
    if (!isEink || panelView !== "article") return;
    const viewport = scrollContainerRef.current;
    const body = articleBodyRef.current;
    if (!viewport || !body) return;
    const stride = Math.max(220, viewport.clientWidth);
    const total = Math.max(
      1,
      Math.ceil((body.scrollWidth - 8) / Math.max(1, stride))
    );
    einkTotalPagesRef.current = total;
    setEinkTotalPages(total);
    if (einkPendingRestoreRef.current !== null) {
      const ratio = einkPendingRestoreRef.current;
      einkPendingRestoreRef.current = null;
      const targetPage =
        total <= 1 ? 0 : Math.min(total - 1, Math.max(0, Math.round(ratio * (total - 1))));
      setEinkPage(targetPage);
      einkPageRef.current = targetPage;
      updateProgressDom(total <= 1 ? 0 : Math.round((targetPage / (total - 1)) * 100));
    } else if (einkPageRef.current >= total) {
      const clamped = Math.max(0, total - 1);
      setEinkPage(clamped);
      einkPageRef.current = clamped;
      updateProgressDom(total <= 1 ? 0 : Math.round((clamped / (total - 1)) * 100));
    }
  }, [isEink, panelView]);

  // Measure E-Ink paginated article viewport size cleanly on resize
  useEffect(() => {
    if (!isEink || panelView !== "article" || !article) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setEinkViewportSize((prev) =>
          prev.w === el.clientWidth && prev.h === el.clientHeight
            ? prev
            : { w: el.clientWidth, h: el.clientHeight }
        );
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isEink, panelView, article?.meta.id]);

  // Recalculate total E-Ink pages whenever article content, typography, or viewport changes
  useEffect(() => {
    if (!isEink || panelView !== "article" || !article) return;
    const raf1 = window.requestAnimationFrame(() => {
      recomputeEinkArticlePages();
    });
    const t1 = window.setTimeout(recomputeEinkArticlePages, 120);
    const t2 = window.setTimeout(recomputeEinkArticlePages, 420);
    return () => {
      window.cancelAnimationFrame(raf1);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [
    isEink,
    panelView,
    article?.meta.id,
    fontSize,
    lineHeight,
    uiZoom,
    einkViewportSize.w,
    einkViewportSize.h,
    recomputeEinkArticlePages,
  ]);

  // Keyboard page-turning in E-Ink RSS / Web Article view (zero animation)
  useEffect(() => {
    if (!isEink || panelView !== "article" || !article) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (
        tag === "input" ||
        tag === "textarea" ||
        (e.target as HTMLElement | null)?.isContentEditable
      ) {
        return;
      }
      if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        turnEinkArticlePage(1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        turnEinkArticlePage(-1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isEink, panelView, article, turnEinkArticlePage]);

  // Hardware volume-key page jump in SimpRead article view (zero-ghosting E-Ink reading)
  useEffect(() => {
    if (panelView !== "article" || !article) return;
    return onAndroidHardwarePageTurn((delta) => {
      if (isEink) {
        turnEinkArticlePage(delta);
        return;
      }
      const el = scrollContainerRef.current;
      if (!el) return;
      const step = Math.max(120, Math.round(el.clientHeight * 0.85));
      el.scrollTop += delta * step;
    });
  }, [panelView, article, isEink, turnEinkArticlePage]);

  // Restore saved reading position (scroll or E-Ink page) when switching articles
  useEffect(() => {
    if (!article || panelView !== "article") return;
    const key = `${PROGRESS_STORAGE_PREFIX}${article.meta.id}`;
    const savedRatio = Number(localStorage.getItem(key) || "0");
    if (isEink) {
      setEinkPage(0);
      einkPageRef.current = 0;
      einkPendingRestoreRef.current =
        savedRatio > 0 && savedRatio <= 1 ? savedRatio : 0;
      return;
    }
    window.setTimeout(() => {
      const el = scrollContainerRef.current;
      if (!el) return;
      const maxScroll = el.scrollHeight - el.clientHeight;
      if (maxScroll > 0 && savedRatio > 0 && savedRatio <= 1) {
        el.scrollTop = savedRatio * maxScroll;
        updateProgressDom(Math.round(savedRatio * 100));
      } else {
        updateProgressDom(0);
      }
    }, 80);
  }, [article?.meta.id, panelView, isEink]);

  const handleArticleScroll = () => {
    if (isEink) return;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = scrollContainerRef.current;
      if (!el || !article) return;
      const maxScroll = el.scrollHeight - el.clientHeight;
      const ratio =
        maxScroll > 0
          ? Math.min(1, Math.max(0, el.scrollTop / maxScroll))
          : 0;
      saveArticleProgressRatio(article.meta.id, ratio);
    });
  };

  const scrollToHighlight = useCallback((highlightId: string) => {
    window.setTimeout(() => {
      const container = articleBodyRef.current;
      if (!container) return;
      const mark = container.querySelector(
        `mark[data-highlight-id="${CSS.escape(highlightId)}"]`
      );
      if (mark) {
        mark.scrollIntoView({ behavior: "smooth", block: "center" });
        mark.classList.add("docrun-hl-pulse");
        window.setTimeout(() => mark.classList.remove("docrun-hl-pulse"), 1800);
      }
    }, 120);
  }, []);

  const scrollToHeadingIndex = useCallback((headingIndex: number) => {
    setPanelView("article");
    window.setTimeout(() => {
      const container = articleBodyRef.current;
      if (!container) return;
      const headings = container.querySelectorAll(
        ".docrun-reader-prose h1, .docrun-reader-prose h2, .docrun-reader-prose h3"
      );
      const target = headings[headingIndex];
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 80);
  }, []);

  // Respond to bi-directional backlink clicks or web URL opens from the Markdown editor
  useEffect(() => {
    if (!jumpTarget) return;
    void (async () => {
      try {
        setError(null);
        if (jumpTarget.openBookById) {
          const latestBooks = books.length > 0 ? books : await ebookListBooks();
          const found = latestBooks.find(
            (b) => b.id === jumpTarget.openBookById!.bookId
          );
          if (found) {
            setBooks(latestBooks);
            setActiveBook(found);
            setEbookJumpChapter(jumpTarget.openBookById.chapterIndex ?? null);
            setPanelView("books");
          }
          return;
        }
        if (jumpTarget.importedBook) {
          setActiveBook(jumpTarget.importedBook);
          setPanelView("books");
          void refreshBooksList();
          return;
        }
        if (jumpTarget.rssItem) {
          await handleRssOpenItem(jumpTarget.rssItem);
          return;
        }
        if (jumpTarget.openRssPanel) {
          setPanelView("rss");
          if (jumpTarget.openRssPanel.showPresets) {
            setRssShowPresets(true);
          }
          void refreshRssList();
          return;
        }
        if (jumpTarget.importedArticle) {
          setArticle(jumpTarget.importedArticle);
          setUrlInput(jumpTarget.importedArticle.meta.source_url);
          setPanelView("article");
          void refreshSavedList();
          return;
        }
        if (jumpTarget.url) {
          await handleFetchUrl(jumpTarget.url);
          return;
        }
        if (
          jumpTarget.articleId &&
          (!article || article.meta.id !== jumpTarget.articleId)
        ) {
          const loaded = await readerLoadArticle(jumpTarget.articleId);
          setArticle(loaded);
          setUrlInput(loaded.meta.source_url);
        }
        setPanelView("article");
        if (jumpTarget.highlightId) {
          scrollToHighlight(jumpTarget.highlightId);
        }
      } catch (err) {
        setError(`无法打开目标文章: ${String(err)}`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTarget]);

  const segments = useMemo(() => {
    if (!article) return [];
    return segmentArticleHtml(article.html, article.highlights);
  }, [article]);

  const headings = useMemo(() => {
    if (!article) return [];
    return extractArticleHeadings(article.html);
  }, [article]);

  // Proxy remote article images via Rust reqwest cache to bypass anti-hotlink / CORS
  useEffect(() => {
    if (!article || panelView !== "article" || !articleBodyRef.current) return;
    const imgs = articleBodyRef.current.querySelectorAll("img");
    imgs.forEach((img) => {
      const src = img.getAttribute("src") ?? "";
      if (!src.startsWith("http://") && !src.startsWith("https://")) return;
      const cached = imageCacheRef.current.get(src);
      if (cached) {
        img.src = cached;
        return;
      }
      void readerFetchImageBlobUrl(src, article.meta.source_url).then((blobUrl) => {
        if (blobUrl) {
          imageCacheRef.current.set(src, blobUrl);
          img.src = blobUrl;
          if (isEink) {
            img.addEventListener("load", () => recomputeEinkArticlePages(), {
              once: true,
            });
            window.setTimeout(recomputeEinkArticlePages, 80);
          }
        }
      });
    });
  }, [article, panelView, segments, isEink, recomputeEinkArticlePages]);

  const pushNavHistory = useCallback(
    (url: string) => {
      setNavHistory((prev) => {
        const base = prev.slice(0, navIndex + 1);
        if (base[base.length - 1] === url) return base;
        const next = [...base, url];
        setNavIndex(next.length - 1);
        return next;
      });
    },
    [navIndex]
  );

  const switchToNormalWebpage = useCallback(
    (
      url: string,
      reason: string | null,
      frameBlocked: boolean,
      pushHistory: boolean,
      alreadyOpenedWindow = false
    ) => {
      const blocked = frameBlocked || isLikelyFrameBlockedHost(url);
      setWebpageState({
        url,
        reason,
        frameBlocked: blocked,
        forceIframe: false,
      });
      setUrlInput(url);
      setPanelView("webpage");
      if (pushHistory) {
        pushNavHistory(url);
      }
      if (blocked && isTauriRuntime() && !alreadyOpenedWindow) {
        void readerOpenWebview(url).catch(() => {});
      }
    },
    [pushNavHistory]
  );

  const ensureArticlePersisted = async (
    target: LoadedArticle
  ): Promise<LoadedArticle> => {
    if (!isTransientArticleId(target.meta.id)) {
      return target;
    }
    const saved = await readerSaveArticle({
      sourceUrl: target.meta.source_url,
      title: target.meta.title,
      byline: target.meta.byline ?? null,
      siteName: target.meta.site_name ?? null,
      cleanedHtml: target.html,
    });
    setArticle(saved);
    await refreshSavedList();
    return saved;
  };

  const handleToggleSaveArticle = async () => {
    if (!article) return;
    setError(null);
    try {
      if (isTransientArticleId(article.meta.id)) {
        await ensureArticlePersisted(article);
        onNotify?.("已加入稍后读");
      } else {
        if (
          article.highlights.length > 0 &&
          typeof window !== "undefined" &&
          !window.confirm(
            `该文章包含 ${article.highlights.length} 条高亮批注，移出稍后读将同时清除本文批注，确定移出吗？`
          )
        ) {
          return;
        }
        await readerDeleteArticle(article.meta.id);
        setArticle(
          makeTransientArticle({
            sourceUrl: article.meta.source_url,
            title: article.meta.title,
            byline: article.meta.byline,
            siteName: article.meta.site_name,
            html: article.html,
          })
        );
        await refreshSavedList();
        onNotify?.("已从稍后读移除");
      }
    } catch (err) {
      setError(`更新稍后读失败: ${String(err)}`);
    }
  };

  const handlePruneUnannotated = async () => {
    if (pruningSaved || savedList.length === 0) return;
    setPruningSaved(true);
    setError(null);
    try {
      const removed = await readerPruneUnannotatedArticles();
      await refreshSavedList();
      if (article && !isTransientArticleId(article.meta.id) && article.highlights.length === 0) {
        setArticle(
          makeTransientArticle({
            sourceUrl: article.meta.source_url,
            title: article.meta.title,
            byline: article.meta.byline,
            siteName: article.meta.site_name,
            html: article.html,
          })
        );
      }
      onNotify?.(
        removed > 0
          ? `已清理 ${removed} 篇无批注缓存文章`
          : "所有文章均包含批注，无需清理"
      );
    } catch (err) {
      setError(`清理缓存失败: ${String(err)}`);
    } finally {
      setPruningSaved(false);
    }
  };

  const saveAndOpenExtracted = async (
    finalUrl: string,
    rawHtml: string,
    frameBlocked: boolean,
    pushHistory: boolean
  ) => {
    const clean = extractCleanArticle(rawHtml, finalUrl);
    const existing = savedListRef.current.find((s) => s.source_url === finalUrl);
    if (existing) {
      const saved = await readerSaveArticle({
        sourceUrl: finalUrl,
        title: clean.title,
        byline: clean.byline,
        siteName: clean.siteName,
        cleanedHtml: clean.html,
      });
      setArticle(saved);
      await refreshSavedList();
    } else {
      setArticle(
        makeTransientArticle({
          sourceUrl: finalUrl,
          title: clean.title,
          byline: clean.byline,
          siteName: clean.siteName,
          html: clean.html,
        })
      );
    }
    setWebpageState({
      url: finalUrl,
      reason: null,
      frameBlocked: frameBlocked || isLikelyFrameBlockedHost(finalUrl),
      forceIframe: false,
    });
    setUrlInput(finalUrl);
    setPanelView("article");
    if (pushHistory) {
      pushNavHistory(finalUrl);
    }
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  };

  /**
   * Headless-first fallback via hidden native WebView (Chrome UA):
   * - No verification -> silently extracts rendered DOM into SimpRead clean reader!
   * - Verification detected -> Rust pops open the visible window ("有验证就打开头")!
   */
  const tryHeadlessWebviewFallback = async (
    targetUrl: string,
    fallbackReason: string | null,
    frameBlocked: boolean,
    pushHistory: boolean
  ) => {
    if (!isTauriRuntime()) {
      switchToNormalWebpage(targetUrl, fallbackReason, frameBlocked, pushHistory);
      return;
    }
    const wv = await readerWebviewFetch(targetUrl);
    if (wv.status === "extracted" && wv.html.trim()) {
      const wvClean = extractCleanArticle(wv.html, wv.final_url);
      const wvText = wvClean.html
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const postCheck = detectVerificationChallenge({
        requestedUrl: targetUrl,
        finalUrl: wv.final_url,
        rawHtml: wv.html,
        cleanedText: wvText,
      });
      if (!postCheck.detected && wvText.length >= 60) {
        await saveAndOpenExtracted(
          wv.final_url,
          wv.html,
          frameBlocked,
          pushHistory
        );
        return;
      }
      // Still looks like verification after rendering -> pop visible window
      switchToNormalWebpage(
        postCheck.fallbackUrl,
        postCheck.reason ?? fallbackReason,
        true,
        pushHistory,
        false
      );
      return;
    }

    // Rust already revealed the visible window for user verification
    switchToNormalWebpage(
      wv.final_url || targetUrl,
      wv.reason ?? fallbackReason,
      true,
      pushHistory,
      true
    );
  };

  const handleCaptureFromWebview = async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    setError(null);
    try {
      const wv = await readerWebviewCapture();
      if (wv.status === "extracted" && wv.html.trim()) {
        await saveAndOpenExtracted(wv.final_url, wv.html, true, true);
      } else {
        setWebpageState((prev) => ({
          url: wv.final_url || prev?.url || urlInput,
          reason: wv.reason ?? "浏览窗口仍在验证页，请完成验证后再点击提取",
          frameBlocked: true,
          forceIframe: false,
        }));
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  // Receive 1-tap extracted DOM pushed from Android native in-app verification overlay
  const saveAndOpenExtractedRef = useRef(saveAndOpenExtracted);
  saveAndOpenExtractedRef.current = saveAndOpenExtracted;
  useEffect(() => {
    return onAndroidReaderPush((wv) => {
      if (wv.status === "extracted" && wv.html.trim()) {
        setLoading(true);
        setError(null);
        void saveAndOpenExtractedRef
          .current(wv.final_url, wv.html, true, true)
          .catch((err) => setError(String(err)))
          .finally(() => setLoading(false));
      }
    });
  }, []);

  const handleFetchUrl = async (rawUrl?: string, pushHistory = true) => {
    const target = (rawUrl ?? urlInput).trim();
    if (!target) return;
    const normalized = /^https?:\/\//i.test(target)
      ? target
      : `https://${target}`;

    setLoading(true);
    setError(null);
    setSelectionPopup(null);
    setPopupNoteMode(false);
    try {
      const page = await readerFetchUrl(normalized);
      const rawCheck = detectVerificationChallenge({
        requestedUrl: normalized,
        finalUrl: page.final_url,
        rawHtml: page.html,
        statusCode: page.status_code,
      });
      if (rawCheck.detected) {
        // Already confirmed as a verification / Cloudflare / CAPTCHA gate:
        // open the visible native WebView immediately (0ms hidden wait, real full viewport)
        // instead of stalling 6-12s in a hidden WebView.
        switchToNormalWebpage(
          rawCheck.fallbackUrl,
          rawCheck.reason,
          true,
          pushHistory,
          false
        );
        return;
      }

      const clean = extractCleanArticle(page.html, page.final_url);
      const cleanPlainText = clean.html
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const cleanCheck = detectVerificationChallenge({
        requestedUrl: normalized,
        finalUrl: page.final_url,
        rawHtml: page.html,
        cleanedText: cleanPlainText,
        statusCode: page.status_code,
      });
      if (cleanCheck.detected) {
        switchToNormalWebpage(
          cleanCheck.fallbackUrl,
          cleanCheck.reason,
          true,
          pushHistory,
          false
        );
        return;
      }
      if (cleanPlainText.length < 100) {
        await tryHeadlessWebviewFallback(
          page.final_url,
          "该页面依赖浏览器渲染，已尝试无头加载",
          Boolean(page.frame_blocked),
          pushHistory
        );
        return;
      }

      await saveAndOpenExtracted(
        page.final_url,
        page.html,
        Boolean(page.frame_blocked),
        pushHistory
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleNavBack = () => {
    if (navIndex <= 0) return;
    const nextIdx = navIndex - 1;
    const targetUrl = navHistory[nextIdx];
    if (!targetUrl) return;
    setNavIndex(nextIdx);
    void handleFetchUrl(targetUrl, false);
  };

  const handleNavForward = () => {
    if (navIndex < 0 || navIndex >= navHistory.length - 1) return;
    const nextIdx = navIndex + 1;
    const targetUrl = navHistory[nextIdx];
    if (!targetUrl) return;
    setNavIndex(nextIdx);
    void handleFetchUrl(targetUrl, false);
  };

  // Intercept ALL link clicks inside the rendered Reader article so clicking links
  // NEVER navigates/hijacks the full Tauri app window.
  const handleArticleClick = (e: React.MouseEvent<HTMLElement>) => {
    const targetEl = e.target as HTMLElement | null;

    // 1. Clicking an existing highlight <mark> opens inline inspector (edit / quote / delete)
    const markEl = targetEl?.closest?.("mark[data-highlight-id]") as HTMLElement | null;
    if (markEl && article) {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        const hlId = markEl.getAttribute("data-highlight-id");
        const hl = hlId ? article.highlights.find((h) => h.id === hlId) : null;
        if (hl) {
          e.preventDefault();
          e.stopPropagation();
          const rect = markEl.getBoundingClientRect();
          setSelectionPopup(null);
          setPopupNoteMode(false);
          setActiveHlEditing(false);
          setActiveHlNoteDraft(hl.note ?? "");
          setActiveHighlightPopup({
            highlight: hl,
            x: Math.min(Math.max(rect.left + rect.width / 2, 160), window.innerWidth - 160),
            y: Math.max(rect.top - 52, 56),
          });
          return;
        }
      }
    }

    const anchor = targetEl?.closest("a");
    if (!anchor) return;
    const href = anchor.getAttribute("href")?.trim();
    if (!href) return;

    e.preventDefault();
    e.stopPropagation();

    // 1. Same-page anchor (`#section`)
    if (href.startsWith("#")) {
      const targetId = decodeURIComponent(href.slice(1));
      const container = articleBodyRef.current;
      if (container && targetId) {
        const el = container.querySelector(`[id="${CSS.escape(targetId)}"]`);
        el?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      return;
    }

    // 2. Check if it's an anchor on the exact same article URL
    if (article) {
      try {
        const cur = new URL(article.meta.source_url);
        const dest = new URL(href, cur);
        if (
          dest.origin === cur.origin &&
          dest.pathname === cur.pathname &&
          dest.hash
        ) {
          const targetId = decodeURIComponent(dest.hash.slice(1));
          const el = articleBodyRef.current?.querySelector(
            `[id="${CSS.escape(targetId)}"]`
          );
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "start" });
            return;
          }
        }
      } catch {
        // continue to standard link handling
      }
    }

    // 3. Ctrl/Cmd/Shift + Click opens in system browser; normal click opens inside Reader Pane!
    if (/^https?:\/\//i.test(href)) {
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        void openExternalUrl(href).catch((err) => setError(String(err)));
      } else {
        void handleFetchUrl(href, true);
      }
    }
  };

  const handleClipToVault = async () => {
    if (!article || !onClipArticleToVault || clipping) return;
    setClipping(true);
    setError(null);
    try {
      const { clippingsDir, autoLocalizeImages } =
        useDocRunStore.getState().settings;
      const cleanClipDir =
        clippingsDir.replace(/^\/+|\/+$/g, "") || "clippings";
      const slug = makeArticleSlug(article.meta.title);
      const imageUrls = extractArticleImageUrls(article.html);
      const targetDirRel = `${cleanClipDir}/assets/${slug}`;

      let imagePathMap: Record<string, string> = {};
      let savedCount = 0;
      let failedCount = 0;

      if (autoLocalizeImages && imageUrls.length > 0) {
        const res = await readerLocalizeImages({
          targetDirRel,
          imageUrls,
          refererUrl: article.meta.source_url,
        });
        failedCount = res.failed;
        for (const [remoteUrl, filename] of Object.entries(res.saved)) {
          imagePathMap[remoteUrl] = `assets/${slug}/${filename}`;
          savedCount += 1;
        }
      }

      const { markdown } = clipArticleToMarkdown(article, imagePathMap);
      const relPath = `${cleanClipDir}/${slug}.md`;
      await onClipArticleToVault(relPath, markdown, {
        savedCount,
        failedCount,
      });
      setClippedNotice(true);
      window.setTimeout(() => setClippedNotice(false), 2000);
    } catch (err) {
      setError(`整理到本地失败: ${String(err)}`);
    } finally {
      setClipping(false);
    }
  };

  const handleOpenSaved = async (articleId: string) => {
    setLoading(true);
    setError(null);
    try {
      const loaded = await readerLoadArticle(articleId);
      setArticle(loaded);
      setWebpageState({
        url: loaded.meta.source_url,
        reason: null,
        frameBlocked: isLikelyFrameBlockedHost(loaded.meta.source_url),
        forceIframe: false,
      });
      setUrlInput(loaded.meta.source_url);
      setPanelView("article");
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteSaved = async (articleId: string) => {
    await readerDeleteArticle(articleId);
    if (article?.meta.id === articleId) {
      setArticle(null);
    }
    await refreshSavedList();
  };

  // Detect text selection in prose to pop up SimpRead highlight / note / quote-to-note bar
  const handleProseMouseUp = () => {
    if (!article || panelView !== "article") return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (!popupNoteMode) setSelectionPopup(null);
      return;
    }
    const text = sel.toString().trim();
    if (text.length < 2) {
      setSelectionPopup(null);
      return;
    }

    const range = sel.getRangeAt(0);
    const containerEl = articleBodyRef.current;
    if (!containerEl || !containerEl.contains(range.commonAncestorContainer)) {
      setSelectionPopup(null);
      return;
    }
    const anchorEl =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as HTMLElement)
        : range.commonAncestorContainer.parentElement;
    if (anchorEl?.closest(".cm-editor")) {
      setSelectionPopup(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    const fullText = range.startContainer.textContent ?? "";
    const startIdx = Math.max(0, range.startOffset - 24);
    const prefix = fullText.slice(startIdx, range.startOffset);
    const suffix = fullText.slice(
      range.endOffset,
      Math.min(fullText.length, range.endOffset + 24)
    );

    // Detect any existing highlights overlapping the user's selection so they can delete directly
    const overlapSet = new Set<string>();
    const startMark = (
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as HTMLElement)
        : range.startContainer.parentElement
    )?.closest?.("mark[data-highlight-id]");
    const endMark = (
      range.endContainer.nodeType === Node.ELEMENT_NODE
        ? (range.endContainer as HTMLElement)
        : range.endContainer.parentElement
    )?.closest?.("mark[data-highlight-id]");
    for (const m of [startMark, endMark]) {
      const id = m?.getAttribute("data-highlight-id");
      if (id) overlapSet.add(id);
    }
    containerEl
      .querySelectorAll("mark[data-highlight-id]")
      .forEach((m) => {
        try {
          if (range.intersectsNode(m)) {
            const id = m.getAttribute("data-highlight-id");
            if (id) overlapSet.add(id);
          }
        } catch {
          // ignore range edge case
        }
      });
    // Also catch any stacked duplicate highlights sharing the same exact quote
    for (const h of article.highlights) {
      const q = h.exact_quote.trim();
      if (q && (q === text || text.includes(q))) {
        overlapSet.add(h.id);
      }
    }

    setActiveHighlightPopup(null);
    setActiveHlEditing(false);
    setPopupNoteMode(false);
    setPopupNoteDraft("");
    setSelectionPopup({
      quote: text,
      prefix,
      suffix,
      x: Math.min(Math.max(rect.left + rect.width / 2, 130), window.innerWidth - 150),
      y: Math.max(rect.top - 46, 52),
      overlappingHighlightIds: Array.from(overlapSet),
    });
  };

  const upsertArticleHighlight = (hl: HighlightAnnotation) => {
    setArticle((prev) => {
      if (!prev) return prev;
      const exists = prev.highlights.some((h) => h.id === hl.id);
      return {
        ...prev,
        highlights: exists
          ? prev.highlights.map((h) => (h.id === hl.id ? hl : h))
          : [...prev.highlights, hl],
      };
    });
  };

  const handleCreateHighlight = async (
    color: string,
    alsoQuoteToNote: boolean,
    noteText?: string
  ) => {
    if (!article || !selectionPopup) return;
    const cleanNote = noteText?.trim() || null;
    try {
      const persisted = await ensureArticlePersisted(article);
      const hl = await readerAddHighlight({
        articleId: persisted.meta.id,
        exactQuote: selectionPopup.quote,
        prefix: selectionPopup.prefix,
        suffix: selectionPopup.suffix,
        color,
        note: cleanNote,
      });
      upsertArticleHighlight(hl);
      if (alsoQuoteToNote) {
        const baseQuote = formatQuoteMarkdown({
          quote: selectionPopup.quote,
          articleTitle: persisted.meta.title,
          sourceUrl: persisted.meta.source_url,
          articleId: persisted.meta.id,
          highlightId: hl.id,
        });
        const fullMd = cleanNote
          ? `${baseQuote}\n**批注想法**：${cleanNote}\n`
          : baseQuote;
        onAppendToNote(fullMd);
      }
      window.getSelection()?.removeAllRanges();
      setSelectionPopup(null);
      setPopupNoteMode(false);
      setPopupNoteDraft("");
    } catch (err) {
      setError(`保存高亮失败: ${String(err)}`);
    }
  };

  const handleSaveEditedHighlightNote = async (
    highlightId: string,
    overrideNote?: string
  ) => {
    if (!article) return;
    const noteToSave = overrideNote !== undefined ? overrideNote : editingHlNote;
    try {
      const updated = await readerUpdateHighlightNote(
        article.meta.id,
        highlightId,
        noteToSave
      );
      setArticle((prev) =>
        prev
          ? {
              ...prev,
              highlights: prev.highlights.map((h) =>
                h.id === highlightId ? updated : h
              ),
            }
          : prev
      );
      setActiveHighlightPopup((prev) =>
        prev && prev.highlight.id === highlightId
          ? { ...prev, highlight: updated }
          : prev
      );
      setEditingHlId(null);
      setEditingHlNote("");
      setActiveHlEditing(false);
      onNotify?.("已保存批注想法");
    } catch (err) {
      setError(`更新批注失败: ${String(err)}`);
    }
  };

  const handleRemoveHighlights = async (highlightIds: string[]) => {
    if (!article || highlightIds.length === 0) return;
    const idSet = new Set(highlightIds);
    // Also remove any legacy stacked duplicates sharing the exact same quote
    const targetQuotes = new Set(
      article.highlights
        .filter((h) => idSet.has(h.id))
        .map((h) => h.exact_quote.trim())
        .filter(Boolean)
    );
    for (const h of article.highlights) {
      if (targetQuotes.has(h.exact_quote.trim())) {
        idSet.add(h.id);
      }
    }
    const allIds = Array.from(idSet);
    try {
      for (const hid of allIds) {
        await readerDeleteHighlight(article.meta.id, hid);
      }
      setArticle((prev) =>
        prev
          ? {
              ...prev,
              highlights: prev.highlights.filter((h) => !idSet.has(h.id)),
            }
          : prev
      );
      if (activeHighlightPopup && idSet.has(activeHighlightPopup.highlight.id)) {
        setActiveHighlightPopup(null);
        setActiveHlEditing(false);
      }
      window.getSelection()?.removeAllRanges();
      setSelectionPopup(null);
      setPopupNoteMode(false);
      onNotify?.("已删除高亮批注");
    } catch (err) {
      setError(`删除批注失败: ${String(err)}`);
    }
  };

  const handleRemoveHighlight = async (highlightId: string) => {
    await handleRemoveHighlights([highlightId]);
  };

  const handleImportEbook = async () => {
    setLoading(true);
    setError(null);
    try {
      const book = await pickAndImportBookToShelf();
      if (!book) return;
      await refreshBooksList();
      setActiveBook(book);
      setPanelView("books");
      onNotify?.(
        book.already_existed
          ? `《${book.title}》已在书架中，已直接续读`
          : `已加入书架：《${book.title}》`
      );
    } catch (err) {
      setError(`导入电子书失败: ${String(err)}`);
    } finally {
      setLoading(false);
    }
  };

  const totalRssUnread = useMemo(
    () => rssState.feeds.reduce((acc, f) => acc + f.unread_count, 0),
    [rssState.feeds]
  );

  const visibleRssItems = useMemo(() => {
    const q = rssSearchQuery.trim().toLowerCase();
    return rssState.items.filter((item) => {
      if (selectedFeedId !== "all" && item.feed_id !== selectedFeedId) {
        return false;
      }
      if (rssUnreadOnly && item.is_read) return false;
      if (rssStarredOnly && !item.is_starred) return false;
      if (
        q &&
        !item.title.toLowerCase().includes(q) &&
        !item.summary.toLowerCase().includes(q) &&
        !item.feed_title.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [rssState.items, selectedFeedId, rssUnreadOnly, rssStarredOnly, rssSearchQuery]);

  const subscribedRssUrlSet = useMemo(() => {
    const s = new Set<string>();
    for (const f of rssState.feeds) {
      s.add(normalizeRssUrlKey(f.url));
    }
    return s;
  }, [rssState.feeds]);

  // Background-sync latest curated RSS catalog from https://docrun.ink/rss/presets.json when viewing presets
  useEffect(() => {
    if (panelView !== "rss") return;
    if (!rssShowPresets && rssState.feeds.length > 0) return;
    let cancelled = false;
    void fetchRemoteRssPresets(false).then((res) => {
      if (!cancelled && res.fromRemote && res.items.length > 0) {
        setRssPresets(res.items);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [panelView, rssShowPresets, rssState.feeds.length]);

  const handleSyncRemotePresets = useCallback(async () => {
    if (rssPresetsSyncing) return;
    setRssPresetsSyncing(true);
    setRssPresetsNotice(null);
    try {
      const res = await fetchRemoteRssPresets(true);
      if (res.fromRemote && res.items.length > 0) {
        setRssPresets(res.items);
        setError(null);
        setRssPresetsNotice(
          `已从 docrun.ink 同步最新推荐目录（共 ${res.items.length} 个源）`
        );
      } else {
        setError("暂无法连接 docrun.ink 推荐源目录，已保留本地内置目录");
      }
    } finally {
      setRssPresetsSyncing(false);
    }
  }, [rssPresetsSyncing]);

  const filteredRssPresets = useMemo(() => {
    const q = rssPresetQuery.trim().toLowerCase();
    return rssPresets.filter((p) => {
      if (rssPresetLang !== "all" && p.lang !== rssPresetLang) return false;
      if (rssPresetTag === "全网热榜") {
        if (!isDocRunRssBridgeUrl(p.url)) return false;
      } else if (rssPresetTag !== "全部" && p.tag !== rssPresetTag) {
        return false;
      }
      if (
        q &&
        !p.title.toLowerCase().includes(q) &&
        !p.url.toLowerCase().includes(q) &&
        !p.tag.toLowerCase().includes(q) &&
        !(p.subtag && p.subtag.toLowerCase().includes(q))
      ) {
        return false;
      }
      return true;
    });
  }, [rssPresets, rssPresetLang, rssPresetTag, rssPresetQuery]);

  // Content-aware E-Ink pagination: page size follows how many cards actually fit
  // (screen size, UI zoom, wrapped titles) instead of a fixed count that clipped items.
  const rssViewportRef = useRef<HTMLDivElement | null>(null);
  const libraryViewportRef = useRef<HTMLDivElement | null>(null);
  const rssPager = useFitPager(
    visibleRssItems.length,
    isEink,
    rssViewportRef,
    `${selectedFeedId ?? "all"}|${rssUnreadOnly}|${rssStarredOnly}|${rssSearchQuery}`,
    uiZoom
  );
  const presetPager = useFitPager(
    filteredRssPresets.length,
    isEink,
    rssViewportRef,
    `${rssPresetLang}|${rssPresetTag}|${rssPresetQuery}`,
    uiZoom
  );
  const libraryPager = useFitPager(
    savedList.length,
    isEink,
    libraryViewportRef,
    "library",
    uiZoom
  );

  // Android back gesture: article -> article list, close catalog / URL bar first.
  const isCompactLayout = useIsCompactLayout();
  useBackHandler(
    isCompactLayout &&
      (panelView === "article" || panelView === "webpage") &&
      Boolean(article || webpageState),
    () => setPanelView("rss"),
    BackPriority.Content
  );
  useBackHandler(
    panelView === "rss" && rssShowPresets && rssState.feeds.length > 0,
    () => setRssShowPresets(false),
    BackPriority.Panel
  );
  useBackHandler(
    isCompactLayout && mobileUrlOpen,
    () => setMobileUrlOpen(false),
    BackPriority.Panel
  );
  useBackHandler(
    rssMoreOpen,
    () => setRssMoreOpen(false),
    BackPriority.Overlay
  );
  useBackHandler(
    isCompactLayout && rssAddOpen && rssState.feeds.length > 0,
    () => setRssAddOpen(false),
    BackPriority.Panel
  );

  const handleRssSubscribe = async (rawUrl?: string) => {
    const target = (rawUrl ?? rssUrlInput).trim();
    if (!target) return;
    const normalized = /^https?:\/\//i.test(target)
      ? target
      : `https://${target}`;
    setRssBusy(true);
    setRssSubscribingUrl(normalized);
    setError(null);
    try {
      const next = await rssSubscribe(normalized);
      setRssState(next);
      if (!rawUrl) setRssUrlInput("");
    } catch (err) {
      setError(`订阅失败: ${String(err)}`);
    } finally {
      setRssBusy(false);
      setRssSubscribingUrl(null);
    }
  };

  const handleRssRefresh = async () => {
    if (rssRefreshInFlightRef.current) return;
    rssRefreshInFlightRef.current = true;
    lastRssAutoRefreshAtRef.current = Date.now();
    setRssBusy(true);
    setError(null);
    try {
      const next =
        selectedFeedId !== "all"
          ? await rssRefreshFeed(selectedFeedId)
          : await rssRefreshAll();
      setRssState(next);
    } catch (err) {
      setError(`刷新订阅失败: ${String(err)}`);
    } finally {
      rssRefreshInFlightRef.current = false;
      setRssBusy(false);
    }
  };

  const rssScheduleLabel =
    rssAutoRefreshMins <= 0
      ? "手动"
      : rssAutoRefreshMins >= 60 && rssAutoRefreshMins % 60 === 0
        ? `每${rssAutoRefreshMins / 60}小时`
        : `每${rssAutoRefreshMins}分`;

  const handleCycleRssSchedule = () => {
    const steps = [15, 30, 60, 180, 0];
    const idx = steps.indexOf(rssAutoRefreshMins);
    const next = steps[(idx + 1) % steps.length];
    updateSettings({ rssAutoRefreshMins: next });
    const label =
      next === 0
        ? "关闭定时（仅手动）"
        : next >= 60 && next % 60 === 0
          ? `每 ${next / 60} 小时`
          : `每 ${next} 分钟`;
    onNotify?.(
      `RSS 定时刷新计划：${label}${rssAutoRefreshOnOpen ? " · 打开时自动刷新" : ""}`
    );
  };

  const handleRssUnsubscribe = async (feedId: string) => {
    try {
      const next = await rssUnsubscribe(feedId);
      setRssState(next);
      if (selectedFeedId === feedId) setSelectedFeedId("all");
    } catch (err) {
      setError(`取消订阅失败: ${String(err)}`);
    }
  };

  const handleRssOpenItem = async (item: RssItem, forceFetchFull = false) => {
    // Mark read optimistically & persist
    if (!item.is_read) {
      void rssMarkRead({ itemId: item.id, read: true })
        .then(setRssState)
        .catch(() => {});
    }

    const rawHtml = item.content_html?.trim() ?? "";
    const plainLen = rawHtml
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim().length;

    if (!forceFetchFull && rawHtml && plainLen >= 220) {
      setLoading(true);
      setError(null);
      try {
        const targetUrl = item.link || `rss://${item.id}`;
        const existing = savedListRef.current.find(
          (s) => s.source_url === targetUrl
        );
        if (existing) {
          const loaded = await readerLoadArticle(existing.id);
          setArticle(loaded);
        } else {
          const clean = extractCleanArticle(
            `<!doctype html><html><head><title>${item.title}</title></head><body><article><h1>${item.title}</h1>${rawHtml}</article></body></html>`,
            item.link || "https://docrun.ink/rss"
          );
          setArticle(
            makeTransientArticle({
              sourceUrl: targetUrl,
              title: item.title,
              byline: item.author ?? item.feed_title,
              siteName: item.feed_title,
              html: clean.html || rawHtml,
            })
          );
        }
        setWebpageState({
          url: targetUrl,
          reason: null,
          frameBlocked: isLikelyFrameBlockedHost(targetUrl),
          forceIframe: false,
        });
        setUrlInput(item.link);
        setPanelView("article");
        return;
      } catch (err) {
        setError(`渲染订阅正文失败: ${String(err)}`);
      } finally {
        setLoading(false);
      }
      return;
    }

    if (item.link) {
      await handleFetchUrl(item.link, true);
    }
  };

  const handleRssImportOpmlFile = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".opml,.xml,text/xml,application/xml,text/x-opml";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setRssBusy(true);
      setError(null);
      try {
        const xml = await file.text();
        const next = await rssImportOpml(xml);
        setRssState(next);
      } catch (err) {
        setError(`导入 OPML 失败: ${String(err)}`);
      } finally {
        setRssBusy(false);
      }
    };
    input.click();
  };

  const handleRssExportOpmlFile = async () => {
    try {
      const xml = await rssExportOpml();
      if (!xml) return;
      const blob = new Blob([xml], { type: "application/xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "docrun-rss-subscriptions.opml";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(`导出 OPML 失败: ${String(err)}`);
    }
  };

  const t = THEME_BY_ID[theme].reader;
  const activeReaderTheme = THEME_BY_ID[theme];

  return (
    <div className="relative flex h-full flex-col bg-slate-950">
      {/* URL Fetch Bar + In-Reader Back/Forward (Desktop always visible; Mobile hidden unless opened) */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setMobileUrlOpen(false);
          void handleFetchUrl();
        }}
        className={`${
          mobileFullscreen
            ? "hidden"
            : mobileUrlOpen
              ? "flex"
              : "hidden lg:flex"
        } items-center gap-1 border-b border-slate-800/80 bg-slate-900/75 px-2.5 py-2`}
      >
        <button
          type="button"
          onClick={handleNavBack}
          disabled={navIndex <= 0 || loading}
          className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
          title="阅读器后退"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleNavForward}
          disabled={navIndex < 0 || navIndex >= navHistory.length - 1 || loading}
          className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
          title="阅读器前进"
        >
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <BookOpen className="ml-0.5 h-4 w-4 shrink-0 text-sky-400" />
        <input
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder="输入网页链接回车阅读，支持博客、技术文档与公众号..."
          className="min-w-0 flex-1 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading}
          className="flex shrink-0 items-center gap-1 rounded-md bg-sky-500/20 px-2.5 py-1 text-xs font-medium text-sky-300 ring-1 ring-sky-500/30 transition hover:bg-sky-500/30 disabled:opacity-50"
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <span>阅读</span>
          )}
        </button>
      </form>

      {/* Desktop Controls Bar (hidden on mobile < lg to eliminate multi-row toolbar clutter) */}
      <div
        className={`${
          mobileFullscreen ? "hidden" : "hidden lg:flex"
        } flex-wrap items-center justify-between gap-1.5 border-b border-slate-800/70 bg-slate-950 px-3 py-1.5 text-[11px] text-slate-400`}
      >
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() =>
              setPanelView((v) => {
                if (v === "books") {
                  if (activeBook) {
                    setActiveBook(null);
                    return "books";
                  }
                  return "article";
                }
                return "books";
              })
            }
            className={`flex items-center gap-1 rounded px-2 py-0.5 transition ${
              panelView === "books"
                ? "bg-emerald-500/20 text-emerald-300"
                : "hover:bg-slate-800 hover:text-slate-200"
            }`}
            title="原生电子书架（EPUB / AZW3 / MOBI / PDF / TXT / CBZ 原版直读）"
          >
            <BookOpen className="h-3 w-3 text-emerald-400" />
            <span>书架 ({books.length})</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setPanelView((v) => (v === "rss" ? "article" : "rss"))
            }
            className={`flex items-center gap-1 rounded px-2 py-0.5 transition ${
              panelView === "rss"
                ? "bg-sky-500/20 text-sky-300"
                : "hover:bg-slate-800 hover:text-slate-200"
            }`}
            title="RSS / Atom 订阅阅读"
          >
            <Rss className="h-3 w-3 text-amber-400" />
            <span>订阅</span>
            {totalRssUnread > 0 && (
              <span className="rounded-full bg-amber-500/20 px-1.5 text-[10px] font-medium text-amber-300">
                {totalRssUnread > 99 ? "99+" : totalRssUnread}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() =>
              setPanelView((v) => (v === "library" ? "article" : "library"))
            }
            className={`flex items-center gap-1 rounded px-2 py-0.5 transition ${
              panelView === "library"
                ? "bg-sky-500/20 text-sky-300"
                : "hover:bg-slate-800 hover:text-slate-200"
            }`}
            title="稍后读收藏夹（仅保存主动收藏或已批注的网页文章）"
          >
            <Bookmark className="h-3 w-3" />
            <span>稍后读 ({savedList.length})</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => void handleImportEbook()}
            className="flex items-center gap-1 rounded px-2 py-0.5 text-emerald-400 transition hover:bg-emerald-500/15 disabled:opacity-50"
            title="导入本地 EPUB / AZW3 / MOBI / PDF 电子书"
          >
            <BookPlus className="h-3 w-3" />
            <span>导入图书</span>
          </button>

          {onOpenHighlightsHub && (
            <button
              type="button"
              onClick={onOpenHighlightsHub}
              className="flex items-center gap-1 rounded px-2 py-0.5 text-amber-300 transition hover:bg-amber-500/15"
              title="打开全局高亮与批注汇总中心（一键生成读书笔记）"
            >
              <Highlighter className="h-3 w-3" />
              <span>批注汇总</span>
            </button>
          )}

          {onSpeakText && article && panelView === "article" && (
            <button
              type="button"
              onClick={() => {
                const div = document.createElement("div");
                div.innerHTML = article.html;
                const plain = (div.textContent ?? "").replace(/\s+/g, " ").trim();
                if (plain) onSpeakText(plain, article.meta.title);
              }}
              className="flex items-center gap-1 rounded px-2 py-0.5 text-sky-300 transition hover:bg-sky-500/15"
              title="语音朗读当前文章 (TTS)"
            >
              <Volume2 className="h-3 w-3" />
              <span>朗读</span>
            </button>
          )}

          {(article || webpageState) && (
            <button
              type="button"
              onClick={() => {
                if (panelView === "webpage") {
                  if (article) {
                    setPanelView("article");
                  } else if (webpageState) {
                    void handleFetchUrl(webpageState.url, false);
                  }
                } else {
                  const targetUrl =
                    webpageState?.url || article?.meta.source_url;
                  if (targetUrl) {
                    const blocked = isLikelyFrameBlockedHost(targetUrl);
                    setWebpageState((prev) =>
                      prev && prev.url === targetUrl
                        ? prev
                        : {
                            url: targetUrl,
                            reason: null,
                            frameBlocked: blocked,
                            forceIframe: false,
                          }
                    );
                    setPanelView("webpage");
                    if (blocked && isTauriRuntime()) {
                      void readerOpenWebview(targetUrl).catch(() => {});
                    }
                  }
                }
              }}
              className={`flex items-center gap-1 rounded px-2 py-0.5 transition ${
                panelView === "webpage"
                  ? "bg-sky-500/20 text-sky-300"
                  : "hover:bg-slate-800 hover:text-slate-200"
              }`}
              title={
                panelView === "webpage"
                  ? "返回简洁阅读模式"
                  : "切换到正常原网页展示"
              }
            >
              <Globe className="h-3 w-3" />
              <span>原网页</span>
            </button>
          )}

          {article && (
            <>
              <button
                type="button"
                onClick={() => void handleToggleSaveArticle()}
                className={`flex items-center gap-1 rounded px-2 py-0.5 transition ${
                  !isTransientArticleId(article.meta.id)
                    ? "bg-sky-500/20 text-sky-300"
                    : "hover:bg-slate-800 hover:text-slate-200"
                }`}
                title={
                  !isTransientArticleId(article.meta.id)
                    ? "已保存在稍后读（点击移出）"
                    : "收藏到稍后读离线阅读"
                }
              >
                <Bookmark
                  className={`h-3 w-3 ${
                    !isTransientArticleId(article.meta.id) ? "fill-current" : ""
                  }`}
                />
                <span>
                  {!isTransientArticleId(article.meta.id) ? "已收藏" : "稍后读"}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  setPanelView((v) =>
                    v === "highlights" ? "article" : "highlights"
                  )
                }
                className={`flex items-center gap-1 rounded px-2 py-0.5 transition ${
                  panelView === "highlights"
                    ? "bg-amber-500/20 text-amber-300"
                    : "hover:bg-slate-800 hover:text-slate-200"
                }`}
                title="当前文章高亮与想法批注"
              >
                <Highlighter className="h-3 w-3" />
                <span>批注 ({article.highlights.length})</span>
              </button>

              {headings.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setPanelView((v) => (v === "toc" ? "article" : "toc"))
                  }
                  className={`flex items-center gap-1 rounded px-2 py-0.5 transition ${
                    panelView === "toc"
                      ? "bg-sky-500/20 text-sky-300"
                      : "hover:bg-slate-800 hover:text-slate-200"
                  }`}
                  title="阅读器文章大纲"
                >
                  <ListTree className="h-3 w-3" />
                  <span>目录</span>
                </button>
              )}

              {onClipArticleToVault && (
                <button
                  type="button"
                  disabled={clipping}
                  onClick={() => void handleClipToVault()}
                  className="flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-60"
                  title="一键整理到本地 Vault（自动将文章图片下载缓存到 clippings/assets/，随笔记目录一起同步）"
                >
                  {clipping ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      <span>缓存图片中...</span>
                    </>
                  ) : clippedNotice ? (
                    <>
                      <Check className="h-3 w-3" />
                      <span>已整理到本地</span>
                    </>
                  ) : (
                    <>
                      <FileDown className="h-3 w-3" />
                      <span>整理到本地</span>
                    </>
                  )}
                </button>
              )}
            </>
          )}
        </div>

        {/* Reading Theme, Progress & Font Size */}
        <div className="flex items-center gap-1">
          {isEinkTheme && <EinkNavModeToggle compact />}
          {article && panelView === "article" && (
            <span
              ref={progressLabelRef}
              className="mr-1 font-mono text-[10px] text-slate-500"
            >
              0%
            </span>
          )}
          <div ref={themeMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setThemeMenuOpen((v) => !v)}
              title={`切换阅读器纸面主题（当前：${activeReaderTheme.name}）`}
              className={`inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11px] transition ${
                themeMenuOpen
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                  : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
              }`}
            >
              <span
                className="relative inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-full border border-slate-500/60"
                style={{ backgroundColor: activeReaderTheme.swatchBg }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: activeReaderTheme.swatchAccent }}
                />
              </span>
              <span>{activeReaderTheme.shortName}</span>
            </button>

            {themeMenuOpen && (
              <div className="docrun-popover absolute right-0 top-full z-50 mt-1.5 w-56 rounded-xl border border-slate-700/80 p-2 backdrop-blur">
                <div className="mb-1.5 px-1 text-[10px] font-medium text-slate-500">
                  阅读器纸面主题
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {APP_THEMES.map((item) => {
                    const active = theme === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setTheme(item.id);
                          setThemeMenuOpen(false);
                        }}
                        className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-left text-[11px] transition ${
                          active
                            ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                            : "border-transparent text-slate-300 hover:bg-slate-800/70 hover:text-slate-100"
                        }`}
                        title={item.description}
                      >
                        <span
                          className="relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-slate-500/60"
                          style={{ backgroundColor: item.swatchBg }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: item.swatchAccent }}
                          />
                        </span>
                        <span className="truncate">{item.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <span className="mx-1 h-3.5 w-px bg-slate-800" />

          <button
            type="button"
            onClick={() => setFontSize((s) => Math.max(13, s - 1))}
            className="rounded px-1.5 py-0.5 hover:bg-slate-800 hover:text-slate-200"
            title="缩小字号"
          >
            A-
          </button>
          <button
            type="button"
            onClick={() => setFontSize((s) => Math.min(20, s + 1))}
            className="rounded px-1.5 py-0.5 hover:bg-slate-800 hover:text-slate-200"
            title="放大字号"
          >
            A+
          </button>

          {onToggleFullWidth && (
            <>
              <span className="mx-1 hidden h-3.5 w-px bg-slate-800 lg:inline-block" />
              <button
                type="button"
                onClick={onToggleFullWidth}
                className={`hidden items-center gap-1 rounded px-1.5 py-0.5 transition lg:inline-flex ${
                  isFullWidth
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
                title={isFullWidth ? "恢复笔记与阅读器分屏" : "全宽专注阅读"}
              >
                {isFullWidth ? (
                  <Minimize2 className="h-3 w-3" />
                ) : (
                  <Maximize2 className="h-3 w-3" />
                )}
                <span>{isFullWidth ? "分屏" : "全宽"}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Clean Single-Row Mobile Article Bar (< lg only, when reading an RSS/web article) */}
      {!mobileFullscreen &&
        (panelView === "article" || panelView === "webpage") &&
        (article || webpageState) && (
        <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-slate-800/80 bg-slate-900/80 px-2.5 py-1.5 text-[11px] text-slate-300 lg:hidden">
          <button
            type="button"
            onClick={() => setPanelView("rss")}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-800 px-2 py-1 text-slate-300"
          >
            <ArrowLeft className="h-3 w-3" />
            <span>返回</span>
          </button>
          <div className="flex items-center gap-1">
            {isEinkTheme && <EinkNavModeToggle compact />}
            <button
              type="button"
              onClick={() => setFontSize((f) => Math.max(12, f - 1))}
              className="rounded border border-slate-800 px-2 py-0.5 text-slate-300"
            >
              A-
            </button>
            <button
              type="button"
              onClick={() => setFontSize((f) => Math.min(24, f + 1))}
              className="rounded border border-slate-800 px-2 py-0.5 text-slate-300"
            >
              A+
            </button>
            {article && (
              <button
                type="button"
                onClick={() => void handleToggleSaveArticle()}
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 ${
                  !isTransientArticleId(article.meta.id)
                    ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                    : "border-slate-800 text-slate-300"
                }`}
                title={
                  !isTransientArticleId(article.meta.id)
                    ? "已保存在稍后读（点击移出）"
                    : "收藏到稍后读"
                }
              >
                <Bookmark
                  className={`h-3 w-3 ${
                    !isTransientArticleId(article.meta.id) ? "fill-current" : ""
                  }`}
                />
                <span>
                  {!isTransientArticleId(article.meta.id) ? "已收藏" : "稍后读"}
                </span>
              </button>
            )}
            {article && onClipArticleToVault && (
              <button
                type="button"
                disabled={clipping}
                onClick={() => void handleClipToVault()}
                className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-emerald-300"
              >
                <FileDown className="h-3 w-3" />
                <span>{clippedNotice ? "已剪藏" : "剪藏"}</span>
              </button>
            )}
            {article?.meta.source_url && /^https?:\/\//i.test(article.meta.source_url) && (
              <button
                type="button"
                onClick={() => void openExternalUrl(article.meta.source_url)}
                className="rounded border border-slate-800 p-1 text-slate-300"
                title="浏览器打开原文"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Reading Progress Bar */}
      {!mobileFullscreen && article && panelView === "article" && (
        <div className="h-0.5 w-full shrink-0 overflow-hidden bg-slate-800/70">
          <div
            ref={progressBarRef}
            className="h-full w-full origin-left bg-sky-400"
            style={{ transform: "scaleX(0)" }}
          />
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-500/15 px-3 py-1.5 text-xs text-rose-200">
          <span className="truncate">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="ml-2 shrink-0 underline"
          >
            关闭
          </button>
        </div>
      )}

      {/* Main Reader Content Area */}
      {panelView === "books" ? (
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center bg-slate-950 text-xs text-slate-400">
              正在加载电子书阅读器...
            </div>
          }
        >
          <EbookReaderView
            books={books}
            activeBook={activeBook}
            theme={theme}
            fontSize={fontSize}
            lineHeight={lineHeight}
            loading={loading}
            onSelectBook={setActiveBook}
            onFontSizeChange={setFontSize}
            onBookProgressUpdated={(prog) => {
              setBooks((prev) =>
                prev.map((b) =>
                  b.id === prog.book_id
                    ? {
                        ...b,
                        current_chapter: prog.current_chapter,
                        current_progress: prog.current_progress,
                        last_read_unix: prog.last_read_unix,
                        reading_secs: prog.reading_secs ?? b.reading_secs,
                      }
                    : b
                )
              );
              setActiveBook((prev) =>
                prev && prev.id === prog.book_id
                  ? {
                      ...prev,
                      current_chapter: prog.current_chapter,
                      current_progress: prog.current_progress,
                      last_read_unix: prog.last_read_unix,
                      reading_secs: prog.reading_secs ?? prev.reading_secs,
                    }
                  : prev
              );
            }}
            onRefreshBooks={refreshBooksList}
            onImportBook={handleImportEbook}
            onAppendQuoteToNote={onAppendToNote}
            onLookupText={onLookupText}
            onSpeakText={onSpeakText}
            jumpToChapter={ebookJumpChapter}
            fullscreenReading={mobileFullscreen}
            onToggleFullscreenReading={onToggleMobileFullscreen}
          />
        </Suspense>
      ) : panelView === "rss" ? (
        <div className="docrun-view-enter flex min-h-0 flex-1 flex-col bg-slate-950">
          {/* Add RSS Feed Bar + Actions */}
          <div className="shrink-0 space-y-2 border-b border-slate-800/80 bg-slate-900/60 p-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleRssSubscribe();
              }}
              className={`${
                rssAddOpen || rssState.feeds.length === 0 ? "flex" : "hidden"
              } items-center gap-1.5 lg:flex`}
            >
              <input
                type="text"
                value={rssUrlInput}
                onChange={(e) => setRssUrlInput(e.target.value)}
                placeholder="输入 RSS / Atom 链接，或直接粘贴博客首页..."
                className="min-w-0 flex-1 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none"
              />
              <button
                type="submit"
                disabled={rssBusy || !rssUrlInput.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-sky-500/20 px-2.5 py-1.5 text-xs font-medium text-sky-300 ring-1 ring-sky-500/30 transition hover:bg-sky-500/30 disabled:opacity-40"
              >
                {rssBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                <span>订阅</span>
              </button>
            </form>

            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={rssBusy || rssState.feeds.length === 0}
                  onClick={() => void handleRssRefresh()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300 disabled:opacity-40"
                >
                  <RefreshCw className={`h-3 w-3 ${rssBusy ? "animate-spin" : ""}`} />
                  <span>{rssBusy ? "刷新中" : "刷新"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleCycleRssSchedule}
                  className={`hidden items-center gap-1 rounded-md border px-2 py-1 transition lg:inline-flex ${
                    rssAutoRefreshMins > 0
                      ? "border-sky-500/35 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
                      : "border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200"
                  }`}
                  title={`点击切换 RSS 定时刷新频率（当前：${rssScheduleLabel}${rssAutoRefreshOnOpen ? "，打开应用时自动刷新" : ""}）`}
                >
                  <Clock className="h-3 w-3" />
                  <span>{rssScheduleLabel}</span>
                </button>
                <button
                  type="button"
                  disabled={totalRssUnread === 0}
                  onClick={() =>
                    void rssMarkRead({
                      feedId: selectedFeedId === "all" ? undefined : selectedFeedId,
                      read: true,
                    })
                      .then(setRssState)
                      .catch((e) => setError(String(e)))
                  }
                  className="hidden items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40 lg:inline-flex"
                >
                  <CheckCheck className="h-3 w-3" />
                  <span>全部已读</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRssUnreadOnly((v) => !v)}
                  className={`rounded-md border px-2 py-1 transition ${
                    rssUnreadOnly
                      ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                      : "border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  仅看未读
                </button>
                <button
                  type="button"
                  onClick={() => setRssStarredOnly((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 transition ${
                    rssStarredOnly
                      ? "border-amber-500/45 bg-amber-500/15 text-amber-300"
                      : "border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200"
                  }`}
                  title="仅查看已星标收藏的文章"
                >
                  <Star className={`h-3 w-3 ${rssStarredOnly ? "fill-amber-400 text-amber-400" : ""}`} />
                  <span>收藏</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRssShowPresets((v) => !v)}
                  className={`hidden items-center gap-1 rounded-md border px-2 py-1 transition lg:inline-flex ${
                    rssShowPresets || rssState.feeds.length === 0
                      ? "border-sky-500/45 bg-sky-500/15 text-sky-300"
                      : "border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200"
                  }`}
                  title="浏览内置热门 RSS 推荐目录"
                >
                  <Rss className="h-3 w-3" />
                  <span>推荐源 ({rssPresets.length})</span>
                </button>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={rssBusy}
                  onClick={handleRssImportOpmlFile}
                  className="hidden items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-slate-400 transition hover:text-slate-200 lg:inline-flex"
                  title="导入 OPML 订阅列表"
                >
                  <Upload className="h-3 w-3" />
                  <span>导入 OPML</span>
                </button>
                {rssState.feeds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleRssExportOpmlFile()}
                    className="hidden items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-slate-400 transition hover:text-slate-200 lg:inline-flex"
                    title="导出 OPML 备份"
                  >
                    <Download className="h-3 w-3" />
                    <span>导出</span>
                  </button>
                )}

                {/* Phone-only ⋯ menu for secondary RSS actions */}
                <div className="relative lg:hidden">
                  <button
                    type="button"
                    onClick={() => setRssMoreOpen((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 ${
                      rssMoreOpen
                        ? "border-sky-500/45 bg-sky-500/15 text-sky-300"
                        : "border-slate-800 bg-slate-950/70 text-slate-300"
                    }`}
                    aria-haspopup="menu"
                    aria-expanded={rssMoreOpen}
                    title="更多操作"
                  >
                    <Ellipsis className="h-3.5 w-3.5" />
                    <span>更多</span>
                  </button>
                  {rssMoreOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-40"
                        onClick={() => setRssMoreOpen(false)}
                      />
                      <div
                        role="menu"
                        className="docrun-popover docrun-menu-pop absolute right-0 top-full z-50 mt-1 w-56 rounded-xl border border-slate-700/80 p-1.5 text-xs"
                      >
                        {(
                          [
                            {
                              key: "add",
                              icon: <Plus className="h-3.5 w-3.5 text-sky-400" />,
                              label: rssAddOpen ? "收起添加订阅" : "添加订阅源",
                              onClick: () => setRssAddOpen((v) => !v),
                            },
                            {
                              key: "presets",
                              icon: <Rss className="h-3.5 w-3.5 text-sky-400" />,
                              label: `${rssShowPresets ? "收起" : "浏览"}推荐源 (${rssPresets.length})`,
                              onClick: () => setRssShowPresets((v) => !v),
                            },
                            {
                              key: "web",
                              icon: <Globe className="h-3.5 w-3.5 text-sky-400" />,
                              label: mobileUrlOpen ? "收起网页链接栏" : "读网页（输入链接净化阅读）",
                              onClick: () => setMobileUrlOpen((v) => !v),
                            },
                            {
                              key: "read-all",
                              icon: <CheckCheck className="h-3.5 w-3.5 text-emerald-400" />,
                              label: "全部标为已读",
                              disabled: totalRssUnread === 0,
                              onClick: () =>
                                void rssMarkRead({
                                  feedId:
                                    selectedFeedId === "all" ? undefined : selectedFeedId,
                                  read: true,
                                })
                                  .then(setRssState)
                                  .catch((e) => setError(String(e))),
                            },
                            {
                              key: "schedule",
                              icon: <Clock className="h-3.5 w-3.5 text-sky-400" />,
                              label: `定时刷新：${rssScheduleLabel}（点此切换）`,
                              onClick: handleCycleRssSchedule,
                            },
                            {
                              key: "startup-refresh",
                              icon: <RefreshCw className="h-3.5 w-3.5 text-emerald-400" />,
                              label: `打开时自动刷新：${rssAutoRefreshOnOpen ? "已开启" : "已关闭"}`,
                              onClick: () => {
                                const next = !rssAutoRefreshOnOpen;
                                updateSettings({ rssAutoRefreshOnOpen: next });
                                onNotify?.(
                                  next
                                    ? "已开启：打开软件时自动刷新 RSS"
                                    : "已关闭：打开软件时不自动刷新 RSS"
                                );
                              },
                            },
                            {
                              key: "import",
                              icon: <Upload className="h-3.5 w-3.5 text-slate-400" />,
                              label: "导入 OPML 订阅列表",
                              disabled: rssBusy,
                              onClick: () => void handleRssImportOpmlFile(),
                            },
                            ...(rssState.feeds.length > 0
                              ? [
                                  {
                                    key: "export",
                                    icon: <Download className="h-3.5 w-3.5 text-slate-400" />,
                                    label: "导出 OPML 备份",
                                    disabled: false,
                                    onClick: () => void handleRssExportOpmlFile(),
                                  },
                                ]
                              : []),
                          ] as Array<{
                            key: string;
                            icon: ReactNode;
                            label: string;
                            disabled?: boolean;
                            onClick: () => void;
                          }>
                        ).map((entry) => (
                          <button
                            key={entry.key}
                            type="button"
                            role="menuitem"
                            disabled={entry.disabled}
                            onClick={() => {
                              setRssMoreOpen(false);
                              entry.onClick();
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-slate-200 active:bg-sky-500/20 disabled:opacity-40"
                          >
                            {entry.icon}
                            <span>{entry.label}</span>
                          </button>
                        ))}
                        {isEinkTheme && (
                          <div className="mt-1 flex items-center justify-between border-t border-slate-800 px-2.5 pt-2 pb-1 text-slate-400">
                            <span>水墨浏览方式</span>
                            <EinkNavModeToggle compact />
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* RSS Article Search Input (when feeds exist and not browsing presets) */}
            {rssState.feeds.length > 0 && !rssShowPresets && (
              <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1">
                <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                <input
                  type="text"
                  value={rssSearchQuery}
                  onChange={(e) => setRssSearchQuery(e.target.value)}
                  placeholder="搜索已订阅文章标题、摘要或来源..."
                  className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
                />
                {rssSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setRssSearchQuery("")}
                    className="rounded p-0.5 text-slate-400 hover:text-slate-200"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}

            {/* Subscribed Feed Filter Chips */}
            {rssState.feeds.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSelectedFeedId("all")}
                  className={`shrink-0 rounded-full border px-2.5 py-0.5 transition ${
                    selectedFeedId === "all"
                      ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                      : "border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  全部 ({rssState.feeds.length})
                </button>
                {rssState.feeds.map((feed) => (
                  <div
                    key={feed.id}
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full border pl-2.5 pr-1 py-0.5 transition ${
                      selectedFeedId === feed.id
                        ? "border-sky-500/50 bg-sky-500/20 text-sky-200"
                        : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedFeedId(feed.id)}
                      className="inline-flex items-center gap-1"
                      title={feed.last_error ?? feed.url}
                    >
                      <span className="max-w-[120px] truncate">{feed.title}</span>
                      {feed.unread_count > 0 && (
                        <span className="rounded-full bg-amber-500/25 px-1 text-[10px] text-amber-300">
                          {feed.unread_count}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingFeedId(feed.id);
                        setEditFeedTitle(feed.title);
                        setEditFeedCategory(feed.category ?? "");
                      }}
                      className="rounded-full p-0.5 text-slate-500 hover:bg-sky-500/20 hover:text-sky-300"
                      title="编辑订阅名称与分组"
                    >
                      <Pencil className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRssUnsubscribe(feed.id)}
                      className="rounded-full p-0.5 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                      title="取消订阅"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Inline RSS Feed Rename & Category Editor */}
            {editingFeedId && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void rssUpdateFeed({
                    feedId: editingFeedId,
                    title: editFeedTitle.trim() || undefined,
                    category: editFeedCategory.trim() || null,
                    updateCategory: true,
                  })
                    .then((next) => {
                      setRssState(next);
                      setEditingFeedId(null);
                      onNotify?.("已更新订阅源信息");
                    })
                    .catch((err) => setError(`更新订阅失败: ${String(err)}`));
                }}
                className="flex flex-wrap items-center gap-1.5 rounded-lg border border-sky-500/35 bg-slate-950/90 p-2 text-xs"
              >
                <input
                  type="text"
                  value={editFeedTitle}
                  onChange={(e) => setEditFeedTitle(e.target.value)}
                  placeholder="订阅源名称"
                  className="min-w-[120px] flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
                <input
                  type="text"
                  value={editFeedCategory}
                  onChange={(e) => setEditFeedCategory(e.target.value)}
                  placeholder="分组（如：科技 / 博客，留空则无分组）"
                  className="min-w-[120px] flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setEditingFeedId(null)}
                  className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200"
                >
                  取消
                </button>
              </form>
            )}
          </div>

          {/* RSS Items / Curated Top-RSS-List Catalog */}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            ref={rssViewportRef}
            onWheel={(e) => {
              if (!isEink || Math.abs(e.deltaY) < 12) return;
              const now = Date.now();
              if (now - einkWheelCooldownRef.current < 150) return;
              einkWheelCooldownRef.current = now;
              const step = e.deltaY > 0 ? 1 : -1;
              if (rssState.feeds.length === 0 || rssShowPresets) {
                presetPager.step(step);
              } else {
                rssPager.step(step);
              }
            }}
            className={`min-h-0 flex-1 ${
              isEink
                ? `overflow-hidden py-3 ${
                    (rssState.feeds.length === 0 || rssShowPresets
                      ? filteredRssPresets.length > 1
                      : visibleRssItems.length > 1)
                      ? "px-3 sm:px-10"
                      : "px-3"
                  }`
                : "overflow-y-auto p-3"
            }`}
          >
            {rssState.feeds.length === 0 || rssShowPresets ? (
              <div className="mx-auto max-w-xl space-y-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-200">
                      精选 RSS 推荐目录（共 {rssPresets.length} 个）
                    </h3>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      内置 docrun.ink 官方热榜 RSS 桥与中英文精选源，支持在线同步目录与一键订阅。
                    </p>
                    {rssPresetsNotice && (
                      <p className="mt-1 text-[11px] text-emerald-400">
                        {rssPresetsNotice}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={rssPresetsSyncing}
                      onClick={() => void handleSyncRemotePresets()}
                      title="从 https://docrun.ink/rss/presets.json 拉取最新推荐目录"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-sky-500/40 hover:text-sky-300 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${rssPresetsSyncing ? "animate-spin" : ""}`}
                      />
                      <span>{rssPresetsSyncing ? "同步中" : "更新目录"}</span>
                    </button>
                    {rssState.feeds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setRssShowPresets(false)}
                        className="rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
                      >
                        返回文章列表
                      </button>
                    )}
                  </div>
                </div>

                {/* Search + Language & Category Filter */}
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={rssPresetQuery}
                      onChange={(e) => {
                        setRssPresetQuery(e.target.value);
                        setRssPresetLimit(40);
                      }}
                      placeholder={`搜索 ${rssPresets.length} 个中英文推荐源（名称、分类或网址）...`}
                      className="min-w-0 flex-1 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-sky-500/60 focus:outline-none"
                    />
                    <div className="inline-flex shrink-0 rounded-lg border border-slate-800 bg-slate-900/70 p-0.5 text-[11px]">
                      {(
                        [
                          ["all", "全部"],
                          ["zh", "中文"],
                          ["en", "EN"],
                        ] as const
                      ).map(([code, label]) => (
                        <button
                          key={code}
                          type="button"
                          onClick={() => {
                            setRssPresetLang(code);
                            setRssPresetLimit(40);
                          }}
                          className={`rounded-md px-2 py-1 transition ${
                            rssPresetLang === code
                              ? "bg-sky-500/20 font-medium text-sky-300"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-[11px]">
                    {RSS_PRESET_TAGS.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => {
                          setRssPresetTag(tag);
                          setRssPresetLimit(40);
                        }}
                        className={`rounded-full border px-2.5 py-0.5 transition ${
                          rssPresetTag === tag
                            ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                            : "border-slate-800 bg-slate-900/50 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {tag}
                      </button>
                    ))}
                    <span className="ml-auto text-[10px] text-slate-500">
                      匹配 {filteredRssPresets.length} 项
                    </span>
                  </div>
                </div>

                <div ref={presetPager.listRef} className="space-y-1.5">
                  {(isEink
                    ? filteredRssPresets.slice(presetPager.start, presetPager.end)
                    : filteredRssPresets.slice(0, rssPresetLimit)
                  ).map((preset, idx) => {
                    const isSubscribed = subscribedRssUrlSet.has(
                      normalizeRssUrlKey(preset.url)
                    );
                    const isThisBusy =
                      rssSubscribingUrl !== null &&
                      normalizeRssUrlKey(rssSubscribingUrl) ===
                        normalizeRssUrlKey(preset.url);
                    return (
                      <div
                        key={preset.url}
                        {...presetPager.itemProps(idx)}
                        className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-slate-900/50 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                            <span className="truncate">{preset.title}</span>
                            {isDocRunRssBridgeUrl(preset.url) && (
                              <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9px] font-medium text-sky-300 ring-1 ring-sky-500/25">
                                docrun.ink
                              </span>
                            )}
                            <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                              {preset.subtag ?? preset.tag}
                            </span>
                            {preset.lang === "en" && (
                              <span className="shrink-0 rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-slate-400">
                                EN
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                            {preset.url}
                          </div>
                        </div>
                        {isSubscribed ? (
                          <span className="shrink-0 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
                            已订阅
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={rssBusy}
                            onClick={() => void handleRssSubscribe(preset.url)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-300 ring-1 ring-sky-500/30 transition hover:bg-sky-500/30 disabled:opacity-40"
                          >
                            {isThisBusy && (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            )}
                            <span>{isThisBusy ? "订阅中" : "订阅"}</span>
                          </button>
                        )}
                      </div>
                    );
                  })}

                  {filteredRssPresets.length === 0 && (
                    <div className="py-10 text-center text-xs text-slate-500">
                      未找到匹配的推荐订阅源，可以直接在上方输入任意 RSS 地址订阅
                    </div>
                  )}

                  {!isEink && filteredRssPresets.length > rssPresetLimit && (
                    <div className="flex justify-center pt-2">
                      <button
                        type="button"
                        onClick={() => setRssPresetLimit((n) => n + 50)}
                        className="rounded-lg border border-slate-800 bg-slate-900/70 px-4 py-1.5 text-xs text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300"
                      >
                        加载更多（剩余 {filteredRssPresets.length - rssPresetLimit} 个）
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : visibleRssItems.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                {rssUnreadOnly ? "当前没有未读文章" : "暂无订阅文章，点击上方「刷新」拉取最新更新"}
              </div>
            ) : (
              <div ref={rssPager.listRef} className="space-y-2">
                {(isEink
                  ? visibleRssItems.slice(rssPager.start, rssPager.end)
                  : visibleRssItems
                ).map((item, idx) => (
                  <div
                    key={item.id}
                    {...rssPager.itemProps(idx)}
                    className={`group rounded-xl border p-3 transition ${
                      item.is_read
                        ? "border-slate-800/60 bg-slate-900/25 opacity-75 hover:opacity-100"
                        : "border-slate-800 bg-slate-900/65 hover:border-sky-500/40"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void handleRssOpenItem(item, false)}
                      className="block w-full text-left"
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-slate-500">
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          {!item.is_read && (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
                          )}
                          <span className="truncate font-medium text-sky-400/90">
                            {item.feed_title}
                          </span>
                          {item.author && (
                            <span className="truncate">· {item.author}</span>
                          )}
                        </span>
                        <span className="shrink-0">
                          {formatRssTime(item.published_unix)}
                        </span>
                      </div>
                      <div
                        className={`text-xs leading-snug ${
                          item.is_read
                            ? "font-normal text-slate-400"
                            : "font-semibold text-slate-100"
                        }`}
                      >
                        {item.title}
                      </div>
                      {item.summary && (
                        <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                          {item.summary}
                        </p>
                      )}
                    </button>
                    <div className="mt-2 flex items-center justify-end gap-2 text-[10px]">
                      <button
                        type="button"
                        onClick={() =>
                          void rssSetStarred(item.id, !item.is_starred)
                            .then(setRssState)
                            .catch(() => {})
                        }
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                          item.is_starred
                            ? "text-amber-300 hover:bg-amber-500/15"
                            : "text-slate-400 hover:bg-slate-800 hover:text-amber-300"
                        }`}
                        title={item.is_starred ? "取消星标收藏" : "星标收藏以便稍后阅读"}
                      >
                        <Star
                          className={`h-3 w-3 ${
                            item.is_starred ? "fill-amber-400 text-amber-400" : ""
                          }`}
                        />
                        <span>{item.is_starred ? "已收藏" : "收藏"}</span>
                      </button>
                      {item.link && (
                        <button
                          type="button"
                          onClick={() => void handleRssOpenItem(item, true)}
                          className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                        >
                          抓取完整原文
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void rssMarkRead({
                            itemId: item.id,
                            read: !item.is_read,
                          })
                            .then(setRssState)
                            .catch(() => {})
                        }
                        className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                      >
                        {item.is_read ? "标为未读" : "标为已读"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          {isEink &&
            (rssState.feeds.length === 0 || rssShowPresets
              ? presetPager.paged
              : rssPager.paged) && (
              <EinkSidePageButtons
                canPrev={
                  rssState.feeds.length === 0 || rssShowPresets
                    ? presetPager.canPrev
                    : rssPager.canPrev
                }
                canNext={
                  rssState.feeds.length === 0 || rssShowPresets
                    ? presetPager.canNext
                    : rssPager.canNext
                }
                onPrev={() => {
                  if (rssState.feeds.length === 0 || rssShowPresets) {
                    presetPager.prev();
                  } else {
                    rssPager.prev();
                  }
                }}
                onNext={() => {
                  if (rssState.feeds.length === 0 || rssShowPresets) {
                    presetPager.next();
                  } else {
                    rssPager.next();
                  }
                }}
              />
            )}
          </div>
          {isEink &&
            (rssState.feeds.length === 0 || rssShowPresets
              ? filteredRssPresets.length > 0
              : visibleRssItems.length > 0) && (
              <div className="flex shrink-0 items-center justify-between border-t border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-200">
                {rssState.feeds.length === 0 || rssShowPresets ? (
                  <>
                    <button
                      type="button"
                      disabled={!presetPager.canPrev}
                      onClick={presetPager.prev}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      <span>上一页</span>
                    </button>
                    <span className="font-mono text-[11px]">
                      第 {presetPager.page + 1} / {presetPager.totalPages} 页 · 共{" "}
                      {filteredRssPresets.length} 个
                    </span>
                    <button
                      type="button"
                      disabled={!presetPager.canNext}
                      onClick={presetPager.next}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
                    >
                      <span>下一页</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={!rssPager.canPrev}
                      onClick={rssPager.prev}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      <span>上一页</span>
                    </button>
                    <span className="font-mono text-[11px]">
                      第 {rssPager.page + 1} / {rssPager.totalPages} 页 · 共{" "}
                      {visibleRssItems.length} 篇
                    </span>
                    <button
                      type="button"
                      disabled={!rssPager.canNext}
                      onClick={rssPager.next}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
                    >
                      <span>下一页</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            )}
        </div>
      ) : panelView === "webpage" && webpageState ? (
        <div className="flex min-h-0 flex-1 flex-col bg-slate-950">
          {/* Fallback / Normal Webpage Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/75 px-3 py-1.5 text-[11px]">
            <div className="flex min-w-0 items-center gap-1.5 text-slate-300">
              {webpageState.reason ? (
                <>
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span className="truncate" title={webpageState.reason}>
                    {webpageState.reason}
                  </span>
                </>
              ) : (
                <>
                  <Globe className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span className="truncate font-mono text-slate-400">
                    {webpageState.url}
                  </span>
                </>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {isTauriRuntime() && (
                <button
                  type="button"
                  onClick={() => void handleCaptureFromWebview()}
                  disabled={loading}
                  className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-50"
                  title="在内置浏览窗口完成验证或加载后，一键提取正文到简洁阅读器"
                >
                  <FileDown className="h-3 w-3" />
                  <span>提取窗口正文</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleFetchUrl(webpageState.url, false)}
                disabled={loading}
                className="inline-flex items-center gap-1 rounded border border-slate-700/80 px-2 py-0.5 text-slate-300 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
                title="重新尝试无头抓取并提取为简洁阅读视图"
              >
                <RefreshCw className="h-3 w-3" />
                <span>重试抓取</span>
              </button>
              {isTauriRuntime() && (
                <button
                  type="button"
                  onClick={() =>
                    void readerOpenWebview(webpageState.url).catch((err) =>
                      setError(String(err))
                    )
                  }
                  className="inline-flex items-center gap-1 rounded border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-sky-300 transition hover:bg-sky-500/25"
                  title="在内置独立浏览器窗口打开（不受 iframe 限制）"
                >
                  <AppWindow className="h-3 w-3" />
                  <span>内置窗口</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  void openExternalUrl(webpageState.url).catch((err) =>
                    setError(String(err))
                  )
                }
                className="inline-flex items-center gap-1 rounded border border-slate-700/80 px-2 py-0.5 text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
                title="在系统默认浏览器中打开"
              >
                <ExternalLink className="h-3 w-3" />
                <span>外部浏览器</span>
              </button>
            </div>
          </div>

          {!webpageState.frameBlocked || webpageState.forceIframe ? (
            <iframe
              key={webpageState.url}
              src={webpageState.url}
              title="正常网页浏览"
              className="min-h-0 w-full flex-1 border-0 bg-white"
              referrerPolicy="no-referrer-when-downgrade"
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
                <Globe className="h-6 w-6" />
              </div>
              <div className="max-w-sm space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-100">
                  已切换到正常页面模式
                </h3>
                <p className="text-xs leading-relaxed text-slate-400">
                  {isTauriRuntime()
                    ? "该页面触发了站点验证或禁嵌限制，已立即打开内置浏览窗口。在窗口完成验证看到正文后，点击下方「提取窗口正文」即可导入阅读器；若 Cloudflare 等站点严格限制内置 WebView 无法通过验证，请直接点「用系统浏览器打开」。"
                    : "该站点禁止内嵌（X-Frame-Options / CSP），请点击下方按钮在浏览器标签页中直接打开正常网页。"}
                </p>
                <p className="truncate font-mono text-[11px] text-slate-500">
                  {webpageState.url}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={() => void handleCaptureFromWebview()}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-3.5 py-2 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/35 transition hover:bg-emerald-500/30 disabled:opacity-50"
                  >
                    <FileDown className="h-3.5 w-3.5" />
                    <span>提取窗口正文到阅读器</span>
                  </button>
                )}
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={() =>
                      void readerOpenWebview(webpageState.url).catch((err) =>
                        setError(String(err))
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 px-3.5 py-2 text-xs font-medium text-sky-300 ring-1 ring-sky-500/35 transition hover:bg-sky-500/30"
                  >
                    <AppWindow className="h-3.5 w-3.5" />
                    <span>置顶 / 重开浏览窗口</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void openExternalUrl(webpageState.url).catch((err) =>
                      setError(String(err))
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-200 transition hover:bg-slate-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>用系统浏览器打开</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setWebpageState((prev) =>
                      prev ? { ...prev, forceIframe: true } : prev
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
                >
                  仍尝试页内嵌入
                </button>
              </div>
            </div>
          )}
        </div>
      ) : panelView === "library" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            ref={libraryViewportRef}
            onWheel={(e) => {
              if (!isEink || !libraryPager.paged || Math.abs(e.deltaY) < 12)
                return;
              const now = Date.now();
              if (now - einkWheelCooldownRef.current < 150) return;
              einkWheelCooldownRef.current = now;
              libraryPager.step(e.deltaY > 0 ? 1 : -1);
            }}
            className={`min-h-0 flex-1 p-4 ${
              isEink ? "overflow-hidden" : "overflow-y-auto"
            }`}
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-xs font-semibold tracking-wider text-slate-300">
                  稍后读收藏夹
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  仅保存主动点「稍后读」或添加过高亮批注的网页文章，普通浏览 RSS 不会自动堆入此处。
                </p>
              </div>
              {savedList.length > 0 && (
                <button
                  type="button"
                  disabled={pruningSaved}
                  onClick={() => void handlePruneUnannotated()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900/70 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
                  title="一键清理没有高亮批注的旧缓存文章（保留含批注的文章）"
                >
                  {pruningSaved ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Trash2 className="h-3 w-3" />
                  )}
                  <span>清理无批注缓存</span>
                </button>
              )}
            </div>
            {savedList.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">
                暂无稍后读文章。阅读网页或 RSS 时点击「稍后读」或划词高亮后，文章会自动收藏到这里。
              </p>
            ) : (
              <ul ref={libraryPager.listRef} className="space-y-2">
                {(isEink
                  ? savedList.slice(libraryPager.start, libraryPager.end)
                  : savedList
                ).map((item, idx) => (
                  <li
                    key={item.id}
                    {...libraryPager.itemProps(idx)}
                    className="group flex items-start justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 p-3 transition hover:border-slate-700"
                  >
                    <button
                      type="button"
                      onClick={() => void handleOpenSaved(item.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-xs font-medium text-slate-100">
                        {item.title}
                      </div>
                      <div className="mt-1 flex items-center gap-2 truncate font-mono text-[11px] text-slate-500">
                        {item.site_name && (
                          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-sans text-[10px] text-slate-400">
                            {item.site_name}
                          </span>
                        )}
                        <span className="truncate">{item.source_url}</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSaved(item.id)}
                      className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                      title="移出稍后读"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {isEink && savedList.length > 0 && (
            <div className="flex shrink-0 items-center justify-between border-t border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-200">
              <button
                type="button"
                disabled={!libraryPager.canPrev}
                onClick={libraryPager.prev}
                className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>上一页</span>
              </button>
              <span className="font-mono text-[11px]">
                第 {libraryPager.page + 1} / {libraryPager.totalPages} 页
              </span>
              <button
                type="button"
                disabled={!libraryPager.canNext}
                onClick={libraryPager.next}
                className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
              >
                <span>下一页</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      ) : panelView === "toc" && article ? (
        <div className="flex-1 overflow-y-auto p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
            文章目录大纲 ({headings.length})
          </h3>
          <ul className="space-y-1 text-xs">
            {headings.map((h) => (
              <li key={`${h.index}-${h.text}`}>
                <button
                  type="button"
                  onClick={() => scrollToHeadingIndex(h.index)}
                  className="block w-full truncate rounded-md px-2 py-1.5 text-left text-slate-300 hover:bg-slate-800 hover:text-sky-300"
                  style={{ paddingLeft: `${(h.level - 1) * 14 + 8}px` }}
                >
                  {h.text}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : panelView === "highlights" && article ? (
        <div className="flex-1 overflow-y-auto p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
            本文高亮与想法批注 ({article.highlights.length})
          </h3>
          {article.highlights.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              在文章中划选任意文字即可添加高亮、写下想法批注或一键摘录到左侧笔记。
            </p>
          ) : (
            <ul className="space-y-2.5">
              {article.highlights.map((hl) => (
                <li
                  key={hl.id}
                  className="rounded-lg border border-slate-800 bg-slate-900/75 p-3 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setPanelView("article");
                      scrollToHighlight(hl.id);
                    }}
                    className="block w-full text-left leading-relaxed text-slate-200 hover:text-sky-300"
                  >
                    “{hl.exact_quote}”
                  </button>

                  {editingHlId === hl.id ? (
                    <div className="mt-2 space-y-1.5">
                      <textarea
                        rows={2}
                        autoFocus
                        value={editingHlNote}
                        onChange={(e) => setEditingHlNote(e.target.value)}
                        placeholder="写下你对这段话的理解或疑问..."
                        className="w-full rounded border border-sky-500/50 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:outline-none"
                      />
                      <div className="flex justify-end gap-1.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setEditingHlId(null)}
                          className="rounded px-2 py-0.5 text-slate-400 hover:bg-slate-800"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleSaveEditedHighlightNote(hl.id)
                          }
                          className="rounded bg-sky-500/20 px-2 py-0.5 text-sky-300 hover:bg-sky-500/30"
                        >
                          保存想法
                        </button>
                      </div>
                    </div>
                  ) : hl.note ? (
                    <div className="mt-2 rounded-md border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-200">
                      想法：{hl.note}
                    </div>
                  ) : null}

                  <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingHlId(hl.id);
                          setEditingHlNote(hl.note ?? "");
                        }}
                        className="text-amber-300 hover:underline"
                      >
                        {hl.note ? "编辑想法" : "+ 写想法"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const base = formatQuoteMarkdown({
                            quote: hl.exact_quote,
                            articleTitle: article.meta.title,
                            sourceUrl: article.meta.source_url,
                            articleId: article.meta.id,
                            highlightId: hl.id,
                          });
                          onAppendToNote(
                            hl.note ? `${base}\n**批注想法**：${hl.note}\n` : base
                          );
                        }}
                        className="text-sky-400 hover:underline"
                      >
                        摘录进笔记
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRemoveHighlight(hl.id)}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      删除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : article ? (
        <div className={`flex min-h-0 flex-1 flex-col ${t.bg} ${t.text}`}>
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          ref={scrollContainerRef}
          data-reader-theme={theme}
          onScroll={() => {
            articleDoubleTapRef.current.reset();
            handleArticleScroll();
          }}
          onWheel={(e) => {
            if (!isEink) return;
            if (Math.abs(e.deltaY) < 10 && Math.abs(e.deltaX) < 10) return;
            const now = Date.now();
            if (now - einkWheelCooldownRef.current < 150) return;
            einkWheelCooldownRef.current = now;
            const delta =
              Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
            turnEinkArticlePage(delta > 0 ? 1 : -1);
          }}
          onTouchStart={(e) => {
            if (!isEink || e.touches.length !== 1) return;
            einkTouchRef.current = {
              x: e.touches[0].clientX,
              y: e.touches[0].clientY,
            };
          }}
          onTouchEnd={(e) => {
            if (!isEink || !einkTouchRef.current || e.changedTouches.length !== 1) {
              einkTouchRef.current = null;
              return;
            }
            const dx = e.changedTouches[0].clientX - einkTouchRef.current.x;
            const dy = e.changedTouches[0].clientY - einkTouchRef.current.y;
            einkTouchRef.current = null;
            if (Math.abs(dx) > 40 && Math.abs(dy) < 60) {
              articleDoubleTapRef.current.reset();
              turnEinkArticlePage(dx < 0 ? 1 : -1);
            }
          }}
          onClick={(e) => {
            if (isDoubleTapExcludedTarget(e.target)) return;
            if (isEink) {
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
              if (relX < 0.3) {
                const sel = window.getSelection()?.toString().trim();
                if (!sel) {
                  articleDoubleTapRef.current.reset();
                  turnEinkArticlePage(-1);
                }
                return;
              }
              if (relX > 0.7) {
                const sel = window.getSelection()?.toString().trim();
                if (!sel) {
                  articleDoubleTapRef.current.reset();
                  turnEinkArticlePage(1);
                }
                return;
              }
            }
            if (!onToggleMobileFullscreen) return;
            if (!isDoubleTapFullscreenContext()) return;
            const pending = articleDoubleTapRef.current.isPending();
            const sel = window.getSelection()?.toString().trim();
            if (!pending && sel) {
              articleDoubleTapRef.current.reset();
              return;
            }
            if (articleDoubleTapRef.current.recordTap(e.clientX, e.clientY)) {
              e.preventDefault();
              setSelectionPopup(null);
              setPopupNoteMode(false);
              clearDoubleTapArtifacts();
              onToggleMobileFullscreen();
            }
          }}
          style={
            isEink
              ? { touchAction: "manipulation" }
              : undefined
          }
          className={`docrun-scroll-canvas min-h-0 flex-1 ${
            isEink
              ? "overflow-hidden p-0"
              : "overflow-y-auto px-5 py-6 transition-colors"
          } ${t.bg} ${t.text}`}
          onMouseUp={handleProseMouseUp}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setSelectionPopup(null);
            setActiveHighlightPopup(null);

            const target = e.target as HTMLElement | null;
            const selText = window.getSelection()?.toString().trim() ?? "";
            const markEl = target?.closest?.(
              "mark[data-highlight-id]"
            ) as HTMLElement | null;
            const clickedHlId = markEl?.getAttribute("data-highlight-id") ?? null;
            const clickedHl = clickedHlId
              ? article.highlights.find((h) => h.id === clickedHlId) ?? null
              : null;
            const anchorEl = target?.closest?.("a") as HTMLAnchorElement | null;
            const linkHref = anchorEl?.getAttribute("href")?.trim() ?? "";
            const imgEl = target?.closest?.("img") as HTMLImageElement | null;
            const imgSrc =
              imgEl?.getAttribute("data-orig-src")?.trim() ||
              imgEl?.getAttribute("src")?.trim() ||
              "";

            const items: ContextMenuItem[] = [];

            if (clickedHl) {
              items.push(
                {
                  id: "edit-clicked-hl",
                  label: clickedHl.note ? "编辑此批注想法" : "为此高亮添加批注想法",
                  icon: <MessageSquarePlus className="h-3.5 w-3.5" />,
                  onClick: () => {
                    const rect = markEl!.getBoundingClientRect();
                    setActiveHlNoteDraft(clickedHl.note ?? "");
                    setActiveHlEditing(true);
                    setActiveHighlightPopup({
                      highlight: clickedHl,
                      x: Math.min(
                        Math.max(rect.left + rect.width / 2, 160),
                        window.innerWidth - 160
                      ),
                      y: Math.max(rect.top - 52, 56),
                    });
                  },
                },
                {
                  id: "delete-clicked-hl",
                  label: "删除此高亮 / 批注",
                  icon: <Trash2 className="h-3.5 w-3.5" />,
                  danger: true,
                  dividerAfter: true,
                  onClick: () => void handleRemoveHighlight(clickedHl.id),
                }
              );
            }

            if (selText) {
              const saveHighlightQuick = (
                color: "amber" | "emerald" | "sky" | "rose",
                alsoQuote: boolean
              ) => {
                void ensureArticlePersisted(article)
                  .then((persisted) =>
                    readerAddHighlight({
                      articleId: persisted.meta.id,
                      exactQuote: selText,
                      prefix: "",
                      suffix: "",
                      color,
                    }).then((hl) => ({ persisted, hl }))
                  )
                  .then(({ persisted, hl }) => {
                    upsertArticleHighlight(hl);
                    if (alsoQuote) {
                      onAppendToNote(
                        formatQuoteMarkdown({
                          quote: selText,
                          articleTitle: persisted.meta.title,
                          sourceUrl: persisted.meta.source_url,
                          articleId: persisted.meta.id,
                          highlightId: hl.id,
                        })
                      );
                    }
                  })
                  .catch((err) => setError(`高亮保存失败: ${String(err)}`));
              };

              items.push(
                {
                  id: "copy-sel",
                  label: "复制选中文字",
                  shortcut: "Ctrl+C",
                  icon: <Copy className="h-3.5 w-3.5" />,
                  onClick: () => void navigator.clipboard?.writeText(selText),
                },
                {
                  id: "quote-sel",
                  label: "摘录并引用到当前笔记",
                  icon: <Quote className="h-3.5 w-3.5" />,
                  onClick: () => saveHighlightQuick("amber", true),
                },
                {
                  id: "highlight-sel",
                  label: "高亮标记选中文字",
                  icon: <Highlighter className="h-3.5 w-3.5" />,
                  dividerAfter: true,
                  children: [
                    {
                      id: "hl-amber",
                      label: "琥珀黄高亮",
                      onClick: () => saveHighlightQuick("amber", false),
                    },
                    {
                      id: "hl-emerald",
                      label: "翡翠绿高亮",
                      onClick: () => saveHighlightQuick("emerald", false),
                    },
                    {
                      id: "hl-sky",
                      label: "晴空蓝高亮",
                      onClick: () => saveHighlightQuick("sky", false),
                    },
                    {
                      id: "hl-rose",
                      label: "玫瑰粉高亮",
                      onClick: () => saveHighlightQuick("rose", false),
                    },
                  ],
                }
              );
            }

            if (linkHref && /^https?:\/\//i.test(linkHref)) {
              items.push(
                {
                  id: "open-link-reader",
                  label: "在阅读器中打开链接",
                  icon: <BookOpen className="h-3.5 w-3.5" />,
                  onClick: () => void handleFetchUrl(linkHref, true),
                },
                {
                  id: "open-link-browser",
                  label: "在系统浏览器打开链接",
                  icon: <ExternalLink className="h-3.5 w-3.5" />,
                  onClick: () => void openExternalUrl(linkHref),
                },
                {
                  id: "copy-link",
                  label: "复制链接地址",
                  icon: <Link2 className="h-3.5 w-3.5" />,
                  dividerAfter: true,
                  onClick: () => void navigator.clipboard?.writeText(linkHref),
                }
              );
            }

            if (imgSrc && !imgSrc.startsWith("blob:")) {
              items.push(
                {
                  id: "copy-img-url",
                  label: "复制图片地址",
                  icon: <Image className="h-3.5 w-3.5" />,
                  onClick: () => void navigator.clipboard?.writeText(imgSrc),
                },
                {
                  id: "insert-img-note",
                  label: "插入图片到当前笔记",
                  icon: <Quote className="h-3.5 w-3.5" />,
                  dividerAfter: true,
                  onClick: () =>
                    onAppendToNote(
                      `\n![${imgEl?.alt?.trim() || article.meta.title}](${imgSrc})\n`
                    ),
                }
              );
            }

            if (onClipArticleToVault) {
              items.push({
                id: "clip-article",
                label: "剪藏全文为 Markdown 笔记",
                icon: <FileDown className="h-3.5 w-3.5" />,
                onClick: () => void handleClipToVault(),
              });
            }

            if (article.meta.source_url && /^https?:\/\//i.test(article.meta.source_url)) {
              items.push(
                {
                  id: "open-src-browser",
                  label: "在浏览器打开原文",
                  icon: <ExternalLink className="h-3.5 w-3.5" />,
                  onClick: () => void openExternalUrl(article.meta.source_url),
                },
                {
                  id: "copy-src-url",
                  label: "复制原文链接",
                  icon: <Link2 className="h-3.5 w-3.5" />,
                  dividerAfter: true,
                  onClick: () =>
                    void navigator.clipboard?.writeText(article.meta.source_url),
                }
              );
            }

            items.push(
              {
                id: "font-inc",
                label: `增大正文字号 (${Math.min(24, fontSize + 1)}px)`,
                icon: <Plus className="h-3.5 w-3.5" />,
                disabled: fontSize >= 24,
                onClick: () => setFontSize((f) => Math.min(24, f + 1)),
              },
              {
                id: "font-dec",
                label: `减小正文字号 (${Math.max(12, fontSize - 1)}px)`,
                icon: <Minus className="h-3.5 w-3.5" />,
                disabled: fontSize <= 12,
                dividerAfter: true,
                onClick: () => setFontSize((f) => Math.max(12, f - 1)),
              }
            );

            if (onToggleFullWidth) {
              items.push({
                id: "toggle-full",
                label: isFullWidth ? "退出全宽（恢复分屏）" : "全宽沉浸阅读",
                icon: isFullWidth ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                ),
                onClick: onToggleFullWidth,
              });
            }

            items.push({
              id: "scroll-top",
              label: isEink ? "回到第一页" : "返回文章顶部",
              icon: <ArrowUp className="h-3.5 w-3.5" />,
              onClick: () => {
                if (isEink) {
                  goToEinkArticlePage(0);
                } else {
                  scrollContainerRef.current?.scrollTo({
                    top: 0,
                    behavior: isEinkTheme ? "auto" : "smooth",
                  });
                }
              },
            });

            setReaderCtxMenu({ x: e.clientX, y: e.clientY, items });
          }}
        >
          {(() => {
            const padX = einkViewportSize.w < 480 ? 38 : 48;
            const padY = 18;
            const colW = Math.max(220, einkViewportSize.w - padX * 2);
            const colH = Math.max(220, einkViewportSize.h - padY * 2);
            const colGap = padX * 2;
            const stride = colW + colGap;
            const einkStyle = isEink
              ? ({
                  height: `${colH}px`,
                  margin: `${padY}px 0`,
                  padding: `0 ${padX}px`,
                  boxSizing: "border-box",
                  columnWidth: `${colW}px`,
                  columnGap: `${colGap}px`,
                  columnFill: "auto",
                  transform: `translate3d(${-einkPage * stride}px, 0, 0)`,
                  "--docrun-eink-img-max-h": `${Math.max(180, colH - 48)}px`,
                } as CSSProperties)
              : undefined;
            return (
          <article
            ref={articleBodyRef}
            onClick={handleArticleClick}
            style={einkStyle}
            className={
              isEink
                ? "docrun-eink-paginated-article max-w-none"
                : "mx-auto max-w-prose"
            }
          >
            {/* Article Header */}
            <header className={`mb-5 border-b pb-4 ${t.border}`}>
              <h1 className="text-xl font-bold leading-snug">
                {article.meta.title}
              </h1>
              <div
                className={`mt-2 flex flex-wrap items-center gap-2 text-xs ${t.muted}`}
              >
                {article.meta.site_name && <span>{article.meta.site_name}</span>}
                {article.meta.byline && <span>· {article.meta.byline}</span>}
                <button
                  type="button"
                  onClick={() =>
                    void openExternalUrl(article.meta.source_url).catch((err) =>
                      setError(String(err))
                    )
                  }
                  className="inline-flex items-center gap-1 hover:underline"
                  title="在系统默认浏览器中打开原网页（点击正文链接则直接在阅读器内跳转）"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>浏览器打开原文</span>
                </button>
              </div>
            </header>

            {/* Alternating Sanitized Prose + In-Place Runnable Code Cards (memoized so popup state never re-renders prose) */}
            <ReaderSegmentsBody
              articleId={article.meta.id}
              fontSize={fontSize}
              segments={segments}
              onAppendToNote={onAppendToNote}
            />
          </article>
            );
          })()}
        </div>
        {isEink && !mobileFullscreen && (
          <EinkSidePageButtons
            canPrev={einkPage > 0}
            canNext={einkPage < einkTotalPages - 1}
            onPrev={() => turnEinkArticlePage(-1)}
            onNext={() => turnEinkArticlePage(1)}
          />
        )}
        </div>
        {isEink && !mobileFullscreen && (
          <div className="flex shrink-0 items-center justify-between border-t border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-200">
            <button
              type="button"
              disabled={einkPage <= 0}
              onClick={() => turnEinkArticlePage(-1)}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>上一页</span>
            </button>
            <button
              type="button"
              onClick={() => goToEinkArticlePage(0)}
              className="font-mono text-[11px] text-slate-300"
              title="点击回到第 1 页（支持左右点击、方向键、滚轮与音量键翻页）"
            >
              第 {einkPage + 1} / {einkTotalPages} 页 ·{" "}
              {einkTotalPages <= 1
                ? 100
                : Math.round((einkPage / (einkTotalPages - 1)) * 100)}
              %
            </button>
            <button
              type="button"
              disabled={einkPage >= einkTotalPages - 1}
              onClick={() => turnEinkArticlePage(1)}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
            >
              <span>下一页</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-500/30">
            <Bookmark className="h-6 w-6" />
          </div>
          <div className="max-w-sm space-y-1.5">
            <h3 className="text-sm font-semibold text-slate-100">
              DocRun 沉浸阅读空间
            </h3>
            <p className="text-xs leading-relaxed text-slate-400">
              集网页正文净化、原生电子书直读与 RSS 订阅于一体，支持划词高亮批注、一键剪藏入库，还能在文档中原地试跑代码。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setPanelView("books")}
              className="flex items-center gap-1.5 rounded-lg bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 transition hover:bg-emerald-500/25"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>打开电子书架</span>
            </button>
            <button
              type="button"
              onClick={() => setPanelView("rss")}
              className="flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-300 ring-1 ring-amber-500/30 transition hover:bg-amber-500/25"
            >
              <Rss className="h-3.5 w-3.5" />
              <span>浏览 RSS 订阅</span>
            </button>
          </div>
        </div>
      )}

      {/* Floating Highlight, Note & Quote-to-Note Selection Bar (Bottom Dock on Phone, Clamped Floating on Desktop) */}
      {selectionPopup && (() => {
        const isNarrow =
          typeof window !== "undefined" && window.innerWidth < 640;
        const clampedX =
          typeof window !== "undefined"
            ? Math.max(168, Math.min(window.innerWidth - 168, selectionPopup.x))
            : selectionPopup.x;
        const clampedY =
          typeof window !== "undefined"
            ? Math.max(60, Math.min(window.innerHeight - 130, selectionPopup.y))
            : selectionPopup.y;
        return (
        <div
          className={`docrun-popover docrun-menu-pop fixed z-50 rounded-2xl border border-slate-700 px-3 py-2 backdrop-blur ${
            isNarrow
              ? "inset-x-2 bottom-20 mx-auto max-w-lg shadow-xl"
              : "-translate-x-1/2 px-2.5 py-1.5"
          }`}
          style={isNarrow ? undefined : { left: clampedX, top: clampedY }}
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).tagName !== "INPUT") {
              e.preventDefault();
            }
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5 sm:justify-start">
            <div className="flex items-center gap-2 sm:gap-1.5">
            {(
              [
                ["amber", "bg-amber-400", "琥珀黄高亮"],
                ["sky", "bg-sky-400", THEME_BY_ID[theme].highlightSkyLabel],
                ["emerald", "bg-emerald-400", "翡翠绿高亮"],
                ["rose", "bg-rose-400", "玫瑰粉高亮"],
              ] as const
            ).map(([color, dot, title]) => (
              <button
                key={color}
                type="button"
                onClick={() => void handleCreateHighlight(color, false)}
                title={title}
                className={`h-5 w-5 rounded-full sm:h-4 sm:w-4 ${dot} transition hover:scale-110`}
              />
            ))}
            </div>

            <span className="mx-0.5 hidden h-3.5 w-px bg-slate-700 sm:inline-block" />

            <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPopupNoteMode((v) => !v)}
              className="flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-300 transition hover:bg-amber-500/25 sm:px-2 sm:py-0.5"
            >
              <MessageSquarePlus className="h-3 w-3" />
              <span>写批注</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCreateHighlight("amber", true)}
              className="flex items-center gap-1 rounded-full bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-300 transition hover:bg-sky-500/30 sm:px-2 sm:py-0.5"
            >
              <Quote className="h-3 w-3" />
              <span>摘录进笔记</span>
            </button>

            {onLookupText && (
              <button
                type="button"
                onClick={() => {
                  onLookupText(selectionPopup.quote);
                  setSelectionPopup(null);
                }}
                className="flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/25 sm:px-2 sm:py-0.5"
                title="划词查词与翻译"
              >
                <Languages className="h-3 w-3" />
                <span>翻译</span>
              </button>
            )}

            {onAskAi && (
              <button
                type="button"
                onClick={() => {
                  onAskAi(`请帮我清晰解释以下摘录内容，并结合上下文提炼重点：\n\n> ${selectionPopup.quote}`);
                  setSelectionPopup(null);
                }}
                className="flex items-center gap-1 rounded-full bg-violet-500/20 px-2.5 py-1 text-[11px] font-medium text-violet-200 transition hover:bg-violet-500/30 sm:px-2 sm:py-0.5"
                title="让 AI 助手解释选中内容"
              >
                <Sparkles className="h-3 w-3" />
                <span>AI 问</span>
              </button>
            )}

            {selectionPopup.overlappingHighlightIds.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  void handleRemoveHighlights(
                    selectionPopup.overlappingHighlightIds
                  )
                }
                className="flex items-center gap-1 rounded-full bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-300 transition hover:bg-rose-500/30 sm:px-2 sm:py-0.5"
                title="删除选中区域的高亮与批注"
              >
                <Trash2 className="h-3 w-3" />
                <span>删除批注</span>
              </button>
            )}
            {isNarrow && (
              <button
                type="button"
                onClick={() => {
                  setPopupNoteMode(false);
                  setSelectionPopup(null);
                }}
                className="rounded-full p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            </div>
          </div>

          {popupNoteMode && (
            <div className="mt-2 flex items-center gap-1.5 border-t border-slate-800 pt-2">
              <input
                type="text"
                autoFocus
                value={popupNoteDraft}
                onChange={(e) => setPopupNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    void handleCreateHighlight("amber", false, popupNoteDraft);
                  } else if (e.key === "Escape") {
                    setPopupNoteMode(false);
                    setSelectionPopup(null);
                  }
                }}
                placeholder="输入批注想法，回车保存..."
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none sm:w-52 sm:flex-none"
              />
              <button
                type="button"
                onClick={() =>
                  void handleCreateHighlight("amber", true, popupNoteDraft)
                }
                className="shrink-0 rounded bg-sky-500/25 px-2.5 py-1 text-[11px] text-sky-200 hover:bg-sky-500/35"
              >
                保存并摘录
              </button>
            </div>
          )}
        </div>
        );
      })()}

      {/* Direct Click Popover for Existing Highlights (Inspect / Change Color / Edit Note / Delete) */}
      {activeHighlightPopup && article && (() => {
        const hl = activeHighlightPopup.highlight;
        const isNarrow =
          typeof window !== "undefined" && window.innerWidth < 640;
        const clampedX =
          typeof window !== "undefined"
            ? Math.max(176, Math.min(window.innerWidth - 176, activeHighlightPopup.x))
            : activeHighlightPopup.x;
        const clampedY =
          typeof window !== "undefined"
            ? Math.max(60, Math.min(window.innerHeight - 170, activeHighlightPopup.y))
            : activeHighlightPopup.y;
        return (
          <div
            ref={activeHlPopupRef}
            className={`docrun-popover docrun-menu-pop fixed z-50 rounded-2xl border border-slate-700 px-3 py-2 text-xs backdrop-blur ${
              isNarrow
                ? "inset-x-2 bottom-20 mx-auto max-w-lg shadow-xl"
                : "-translate-x-1/2 min-w-[260px] max-w-[340px]"
            }`}
            style={isNarrow ? undefined : { left: clampedX, top: clampedY }}
          >
            {hl.note && !activeHlEditing && (
              <div className="mb-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-200">
                批注：{hl.note}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    ["amber", "bg-amber-400", "琥珀黄"],
                    ["sky", "bg-sky-400", "晴空蓝"],
                    ["emerald", "bg-emerald-400", "翡翠绿"],
                    ["rose", "bg-rose-400", "玫瑰粉"],
                  ] as const
                ).map(([color, dot, label]) => (
                  <button
                    key={color}
                    type="button"
                    title={`换色：${label}`}
                    onClick={() => {
                      void readerAddHighlight({
                        articleId: article.meta.id,
                        exactQuote: hl.exact_quote,
                        prefix: hl.prefix,
                        suffix: hl.suffix,
                        color,
                        note: hl.note ?? null,
                      })
                        .then((updated) => {
                          upsertArticleHighlight(updated);
                          setActiveHighlightPopup((prev) =>
                            prev ? { ...prev, highlight: updated } : prev
                          );
                        })
                        .catch((err) => setError(`更新高亮颜色失败: ${String(err)}`));
                    }}
                    className={`h-4 w-4 rounded-full ${dot} transition hover:scale-110 ${
                      hl.color === color ? "ring-2 ring-white/80 ring-offset-1 ring-offset-slate-900" : ""
                    }`}
                  />
                ))}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveHlNoteDraft(hl.note ?? "");
                    setActiveHlEditing((v) => !v);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 hover:bg-amber-500/25"
                >
                  <MessageSquarePlus className="h-3 w-3" />
                  <span>{hl.note ? "编辑" : "批注"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const base = formatQuoteMarkdown({
                      quote: hl.exact_quote,
                      articleTitle: article.meta.title,
                      sourceUrl: article.meta.source_url,
                      articleId: article.meta.id,
                      highlightId: hl.id,
                    });
                    onAppendToNote(
                      hl.note ? `${base}\n**批注想法**：${hl.note}\n` : base
                    );
                    setActiveHighlightPopup(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25"
                >
                  <Quote className="h-3 w-3" />
                  <span>摘录</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRemoveHighlight(hl.id)}
                  className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 px-2 py-0.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/30"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>删除</span>
                </button>
              </div>
            </div>

            {activeHlEditing && (
              <div className="mt-2 flex items-center gap-1.5 border-t border-slate-800 pt-2">
                <input
                  type="text"
                  autoFocus
                  value={activeHlNoteDraft}
                  onChange={(e) => setActiveHlNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") {
                      void handleSaveEditedHighlightNote(hl.id, activeHlNoteDraft);
                    } else if (e.key === "Escape") {
                      setActiveHlEditing(false);
                    }
                  }}
                  placeholder="输入批注想法，回车保存..."
                  className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() =>
                    void handleSaveEditedHighlightNote(hl.id, activeHlNoteDraft)
                  }
                  className="shrink-0 rounded bg-sky-500/25 px-2.5 py-1 text-[11px] text-sky-200 hover:bg-sky-500/35"
                >
                  保存
                </button>
              </div>
            )}
          </div>
        );
      })()}

      <ContextMenu
        menu={readerCtxMenu}
        onClose={() => setReaderCtxMenu(null)}
      />
    </div>
  );
});

export default ReaderPane;

const ReaderSegmentsBody = memo(function ReaderSegmentsBody({
  articleId,
  fontSize,
  segments,
  onAppendToNote,
}: {
  articleId: string;
  fontSize: number;
  segments: ReturnType<typeof segmentArticleHtml>;
  onAppendToNote: (markdownSnippet: string) => void;
}) {
  return (
    <div style={{ fontSize: `${fontSize / 16}rem` }}>
      {segments.map((seg) =>
        seg.type === "html" ? (
          <div
            key={seg.key}
            className="docrun-reader-prose"
            dangerouslySetInnerHTML={{ __html: seg.html }}
          />
        ) : (
          <ReaderCodeCard
            key={`${articleId}-${seg.key}`}
            initialLanguage={seg.language}
            initialCode={seg.code}
            onCloneToNote={onAppendToNote}
          />
        )
      )}
    </div>
  );
});

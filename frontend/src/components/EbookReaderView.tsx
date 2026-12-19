import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  BookOpen,
  BookPlus,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  ListTree,
  Loader2,
  Pause,
  Play,
  Quote,
  ScrollText,
  Trash2,
  X,
} from "lucide-react";
import {
  ebookDeleteBook,
  ebookGetChapter,
  ebookUpdateProgress,
  onAndroidHardwarePageTurn,
  openExternalUrl,
  type EbookBookMeta,
  type EbookChapterPayload,
  type EbookProgressState,
} from "../lib/ipc";
import {
  isEinkEdition,
  isNoMotionMode,
  THEME_BY_ID,
  type AppTheme,
} from "../lib/themes";
import ContextMenu, {
  type ContextMenuItem,
  type ContextMenuState,
} from "./ContextMenu";
import EinkSidePageButtons, { EinkNavModeToggle } from "./EinkSidePageButtons";
import { useDocRunStore } from "../store/docrunStore";

type EbookReadMode = "scroll" | "paginated";

interface EbookReaderViewProps {
  books: EbookBookMeta[];
  activeBook: EbookBookMeta | null;
  theme: AppTheme;
  fontSize: number;
  lineHeight: number;
  loading?: boolean;
  onSelectBook: (book: EbookBookMeta | null) => void;
  onFontSizeChange?: (nextSize: number) => void;
  onBookProgressUpdated: (progress: EbookProgressState) => void;
  onRefreshBooks: () => Promise<void>;
  onImportBook: () => Promise<void>;
  onAppendQuoteToNote: (markdownSnippet: string) => void;
}

const THEME_BOOK_COLORS: Record<
  AppTheme,
  { bg: string; fg: string; muted: string; accent: string; border: string }
> = {
  light: {
    bg: "#ffffff",
    fg: "#1e293b",
    muted: "#64748b",
    accent: "#0284c7",
    border: "#e2e8f0",
  },
  eink: {
    bg: "#ffffff",
    fg: "#000000",
    muted: "#222222",
    accent: "#000000",
    border: "#111111",
  },
  sepia: {
    bg: "#fbf6ec",
    fg: "#3b2f22",
    muted: "#73614c",
    accent: "#a4491d",
    border: "#dfd2bc",
  },
  matcha: {
    bg: "#f2f7f0",
    fg: "#1f2e22",
    muted: "#556b58",
    accent: "#2a8252",
    border: "#cddfce",
  },
  rose: {
    bg: "#faf4ed",
    fg: "#393352",
    muted: "#736d8a",
    accent: "#b4506e",
    border: "#e2d6cf",
  },
  dark: {
    bg: "#090f1d",
    fg: "#e2e8f0",
    muted: "#94a3b8",
    accent: "#38bdf8",
    border: "#1e293b",
  },
  nord: {
    bg: "#242933",
    fg: "#d8dee9",
    muted: "#9aa7bf",
    accent: "#88c0d0",
    border: "#3b4252",
  },
  forest: {
    bg: "#232a2e",
    fg: "#d3c6aa",
    muted: "#859289",
    accent: "#a7c080",
    border: "#3d484d",
  },
  espresso: {
    bg: "#1c1816",
    fg: "#e3d5be",
    muted: "#a89984",
    accent: "#e08e45",
    border: "#38302a",
  },
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Scope original EPUB CSS cleanly inside Shadow DOM:
 * - Maps `html` / `body` selectors to `.ebook-body` so original indents/typography apply cleanly.
 * - Neutralizes fixed-layout traps (`overflow: hidden`, `overflow-y: hidden`, `position: fixed`, `@font-face` res:///) that break scrolling.
 */
function scopeBookCssForShadow(rawCss: string): string {
  return rawCss
    .replace(/@page\b[^{]*\{[^}]*\}/gi, "")
    .replace(/@font-face\s*\{[^}]*res:\/\/\/[^}]*\}/gi, "")
    .replace(/(^|[},;\s])(html|body)(?=[\s.{:#,[])/gim, "$1.ebook-body")
    .replace(/overflow(?:-[xy])?\s*:\s*hidden\b/gi, "overflow: visible")
    .replace(/position\s*:\s*fixed\b/gi, "position: static");
}

function buildShadowBookStyles(params: {
  chapter: EbookChapterPayload;
  theme: AppTheme;
  fontSize: number;
  lineHeight: number;
  readMode: EbookReadMode;
  viewportWidth: number;
  viewportHeight: number;
}): string {
  const {
    chapter,
    theme,
    fontSize,
    lineHeight,
    readMode,
    viewportWidth,
    viewportHeight,
  } = params;
  const pal = THEME_BOOK_COLORS[theme] ?? THEME_BOOK_COLORS.light;
  const isDark = THEME_BY_ID[theme]?.group === "dark";
  const noMotion = theme === "eink" || isEinkEdition();
  const origCss = chapter.styles.map(scopeBookCssForShadow).join("\n");

  const padX = noMotion
    ? viewportWidth < 480
      ? 38
      : 48
    : viewportWidth < 480
      ? 20
      : 32;
  const colW = Math.max(240, viewportWidth - padX * 2);
  const colH = Math.max(240, viewportHeight - 40);

  const layoutCss =
    readMode === "paginated"
      ? `
:host {
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
  color-scheme: ${isDark ? "dark" : "light"};
}
.ebook-body {
  display: block !important;
  position: static !important;
  height: ${colH}px !important;
  margin: 20px 0 !important;
  padding: 0 ${padX}px !important;
  box-sizing: border-box !important;
  column-width: ${colW}px !important;
  column-gap: ${padX * 2}px !important;
  column-fill: auto !important;
  transition: ${noMotion ? "none !important" : "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)"};
  will-change: ${noMotion ? "auto" : "transform"};
  background-color: transparent !important;
  color: ${pal.fg} !important;
  font-size: ${fontSize / 16}rem !important;
  line-height: ${lineHeight} !important;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Serif CJK SC", "Microsoft YaHei", serif;
  -webkit-font-smoothing: antialiased;
  word-break: break-word;
  overflow-wrap: break-word;
}
.ebook-body img,
.ebook-body svg {
  max-height: ${Math.max(180, colH - 40)}px !important;
  max-width: 100% !important;
  height: auto !important;
  object-fit: contain;
  break-inside: avoid;
}
`
      : `
:host {
  display: block;
  width: 100%;
  color-scheme: ${isDark ? "dark" : "light"};
}
.ebook-body {
  display: block !important;
  position: static !important;
  height: auto !important;
  max-height: none !important;
  overflow: visible !important;
  max-width: 780px;
  margin: 0 auto !important;
  padding: 20px 20px 28px !important;
  box-sizing: border-box !important;
  background-color: transparent !important;
  color: ${pal.fg} !important;
  font-size: ${fontSize / 16}rem !important;
  line-height: ${lineHeight} !important;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Serif CJK SC", "Microsoft YaHei", serif;
  -webkit-font-smoothing: antialiased;
  word-break: break-word;
  overflow-wrap: break-word;
}
.ebook-body img,
.ebook-body svg {
  max-width: 100% !important;
  height: auto !important;
}
`;

  return `
${origCss}
${layoutCss}
${
  isDark
    ? `
.ebook-body,
.ebook-body p,
.ebook-body div,
.ebook-body span,
.ebook-body li,
.ebook-body td,
.ebook-body th,
.ebook-body blockquote,
.ebook-body h1,
.ebook-body h2,
.ebook-body h3,
.ebook-body h4,
.ebook-body h5,
.ebook-body h6 {
  color: inherit !important;
  background-color: transparent !important;
}
`
    : ""
}
.ebook-body a {
  color: ${pal.accent} !important;
  text-decoration: none;
}
.ebook-body a:hover {
  text-decoration: underline;
}
.ebook-body pre,
.ebook-body code {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.9em;
  border-radius: 6px;
}
.ebook-body pre {
  padding: 12px;
  overflow-x: auto;
  border: 1px solid ${pal.border};
}
.ebook-body table {
  border-collapse: collapse;
  max-width: 100%;
  margin: 12px 0;
  display: block;
  overflow-x: auto;
}
.ebook-body th,
.ebook-body td {
  border: 1px solid ${pal.border};
  padding: 6px 10px;
}
.ebook-body blockquote {
  border-left: 3px solid ${pal.accent};
  padding-left: 14px;
  margin-left: 0;
  color: ${pal.muted} !important;
}
.ebook-body hr {
  border: none;
  border-top: 1px solid ${pal.border};
  margin: 20px 0;
}
${
  noMotion
    ? `
*, *::before, *::after {
  animation: none !important;
  animation-duration: 0s !important;
  transition: none !important;
  transition-duration: 0s !important;
  box-shadow: none !important;
  scroll-behavior: auto !important;
  will-change: auto !important;
}
`
    : ""
}
`;
}

interface EbookScrollChapterBlockProps {
  chapter: EbookChapterPayload;
  theme: AppTheme;
  fontSize: number;
  lineHeight: number;
  showDivider: boolean;
  onRegisterBlock: (
    chapterIndex: number,
    refs: { wrapper: HTMLDivElement; host: HTMLDivElement } | null
  ) => void;
  onInternalHref: (ebookHref: string) => void;
  onChapterContextMenu: (
    x: number,
    y: number,
    chapterTitle: string,
    selectedText: string
  ) => void;
}

/**
 * Isolated Shadow DOM block for a single chapter in continuous scroll mode.
 * Memoized so appending/prepending neighboring chapters NEVER re-renders or
 * disrupts the DOM/scroll position of already-mounted chapters!
 */
const EbookScrollChapterBlock = memo(function EbookScrollChapterBlock({
  chapter,
  theme,
  fontSize,
  lineHeight,
  showDivider,
  onRegisterBlock,
  onInternalHref,
  onChapterContextMenu,
}: EbookScrollChapterBlockProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const styleElRef = useRef<HTMLStyleElement | null>(null);
  const onInternalHrefRef = useRef(onInternalHref);
  onInternalHrefRef.current = onInternalHref;
  const onChapterContextMenuRef = useRef(onChapterContextMenu);
  onChapterContextMenuRef.current = onChapterContextMenu;

  const pal = THEME_BOOK_COLORS[theme] ?? THEME_BOOK_COLORS.light;

  // Register live DOM references with parent for scroll tracking & Shadow DOM selection capture
  useEffect(() => {
    const wrapper = wrapperRef.current;
    const host = hostRef.current;
    if (!wrapper || !host) return;
    onRegisterBlock(chapter.chapter_index, { wrapper, host });
    return () => {
      onRegisterBlock(chapter.chapter_index, null);
    };
  }, [chapter.chapter_index, onRegisterBlock]);

  // Mount chapter HTML once into its isolated ShadowRoot
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });

    shadow.innerHTML = "";
    const styleEl = document.createElement("style");
    styleEl.textContent = buildShadowBookStyles({
      chapter,
      theme,
      fontSize,
      lineHeight,
      readMode: "scroll",
      viewportWidth: 780,
      viewportHeight: 800,
    });
    const bodyEl = document.createElement("div");
    bodyEl.className = "ebook-body";
    bodyEl.innerHTML = chapter.html;

    shadow.appendChild(styleEl);
    shadow.appendChild(bodyEl);
    styleElRef.current = styleEl;

    const onShadowClick = (e: Event) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a");
      if (!anchor) return;
      const ebookHref = anchor.getAttribute("data-ebook-href");
      const rawHref = anchor.getAttribute("href") ?? "";
      if (ebookHref) {
        e.preventDefault();
        onInternalHrefRef.current(ebookHref);
        return;
      }
      if (rawHref.startsWith("#")) {
        e.preventDefault();
        const id = rawHref.slice(1);
        shadow.getElementById(id)?.scrollIntoView({
          behavior: isNoMotionMode() ? "auto" : "smooth",
          block: "start",
        });
        return;
      }
      if (rawHref.startsWith("http://") || rawHref.startsWith("https://")) {
        e.preventDefault();
        void openExternalUrl(rawHref);
      }
    };
    shadow.addEventListener("click", onShadowClick);

    const onShadowContextMenu = (e: Event) => {
      const me = e as MouseEvent;
      me.preventDefault();
      me.stopPropagation();
      const sRoot = shadow as ShadowRoot & {
        getSelection?: () => Selection | null;
      };
      const sel =
        sRoot.getSelection?.()?.toString().trim() ||
        window.getSelection()?.toString().trim() ||
        "";
      onChapterContextMenuRef.current(
        me.clientX,
        me.clientY,
        chapter.title,
        sel.slice(0, 1200)
      );
    };
    shadow.addEventListener("contextmenu", onShadowContextMenu);

    return () => {
      shadow.removeEventListener("click", onShadowClick);
      shadow.removeEventListener("contextmenu", onShadowContextMenu);
      styleElRef.current = null;
    };
    // Intentionally rebuild HTML ONLY when the chapter content itself changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapter.book_id, chapter.chapter_index, chapter.html]);

  // Patch ONLY the <style> element on theme/typography changes — zero scroll reset!
  useEffect(() => {
    const styleEl = styleElRef.current;
    if (!styleEl) return;
    styleEl.textContent = buildShadowBookStyles({
      chapter,
      theme,
      fontSize,
      lineHeight,
      readMode: "scroll",
      viewportWidth: 780,
      viewportHeight: 800,
    });
  }, [chapter, theme, fontSize, lineHeight]);

  return (
    <section
      ref={wrapperRef}
      data-chapter-index={chapter.chapter_index}
      className="w-full"
    >
      {showDivider && (
        <div
          className="mx-auto flex max-w-[780px] items-center gap-3 px-5 pt-6 pb-1 text-[11px]"
          style={{ color: pal.muted }}
        >
          <span
            className="h-px flex-1 opacity-60"
            style={{ backgroundColor: pal.border }}
          />
          <span className="max-w-[70%] truncate font-medium">
            第 {chapter.chapter_index + 1} 章 · {chapter.title}
          </span>
          <span
            className="h-px flex-1 opacity-60"
            style={{ backgroundColor: pal.border }}
          />
        </div>
      )}
      <div ref={hostRef} className="w-full" />
    </section>
  );
});

export default function EbookReaderView({
  books,
  activeBook,
  theme,
  fontSize,
  lineHeight,
  loading = false,
  onSelectBook,
  onFontSizeChange,
  onBookProgressUpdated,
  onRefreshBooks,
  onImportBook,
  onAppendQuoteToNote,
}: EbookReaderViewProps) {
  // Continuous stream of mounted chapters (in scroll mode: sliding contiguous window; in paginated mode: 1 chapter)
  const [loadedChapters, setLoadedChapters] = useState<EbookChapterPayload[]>(
    []
  );
  const [activeChapterIdx, setActiveChapterIdx] = useState<number>(0);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [loadingMoreNext, setLoadingMoreNext] = useState(false);
  const [loadingMorePrev, setLoadingMorePrev] = useState(false);
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const isEink = theme === "eink" || isEinkEdition();
  const einkNavMode = useDocRunStore((s) => s.settings.einkNavMode);
  const uiZoom = useDocRunStore((s) => s.settings.uiZoom);
  const einkPaginated = isEink && einkNavMode === "paginated";
  const [shelfPage, setShelfPage] = useState(0);
  const wheelCooldownRef = useRef<number>(0);
  const [readMode, setReadMode] = useState<EbookReadMode>(() => {
    if (theme === "eink" || isEinkEdition()) {
      return useDocRunStore.getState().settings.einkNavMode;
    }
    if (typeof localStorage === "undefined") return "scroll";
    const saved = localStorage.getItem("docrun_ebook_mode_v1");
    if (saved === "paginated") return "paginated";
    if (saved === "scroll") return "scroll";
    return "scroll";
  });
  const [autoScrollOn, setAutoScrollOn] = useState(false);
  const [autoScrollSpeed, setAutoScrollSpeed] = useState<number>(() => {
    if (typeof localStorage === "undefined") return 48;
    const saved = Number(localStorage.getItem("docrun_ebook_autoscroll_px"));
    return Number.isFinite(saved) && saved >= 15 && saved <= 240 ? saved : 48;
  });
  const [pageInfo, setPageInfo] = useState<{ page: number; total: number }>({
    page: 1,
    total: 1,
  });
  const [scrollPct, setScrollPct] = useState(0);
  const [selectedQuote, setSelectedQuote] = useState("");
  const [ebookCtxMenu, setEbookCtxMenu] = useState<ContextMenuState | null>(
    null
  );
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
    w: 640,
    h: 720,
  });

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const paginatedHostRef = useRef<HTMLDivElement | null>(null);
  const chapterBlocksRef = useRef<
    Map<number, { wrapper: HTMLDivElement; host: HTMLDivElement }>
  >(new Map());
  const progressTimerRef = useRef<number | null>(null);
  const prefetchTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const pageTouchRef = useRef<{ x: number; y: number } | null>(null);
  const currentPageRef = useRef<number>(0);
  const totalPagesRef = useRef<number>(1);
  const loadSeqRef = useRef<number>(0);
  const extendingNextRef = useRef<boolean>(false);
  const extendingPrevRef = useRef<boolean>(false);
  const userHasScrolledRef = useRef<boolean>(false);
  const pendingScrollRestoreRef = useRef<{
    chapterIndex: number;
    ratio: number;
    anchor: string | null;
  } | null>(null);
  const pendingScrollAnchorRef = useRef<
    | { type: "prepend"; prevScrollHeight: number; prevScrollTop: number }
    | { type: "trim-top"; removedHeight: number; prevScrollTop: number }
    | null
  >(null);

  const chapterCacheRef = useRef<Map<string, EbookChapterPayload>>(new Map());
  const prefetchInFlightRef = useRef<Set<string>>(new Set());
  const activeBookRef = useRef<EbookBookMeta | null>(activeBook);
  activeBookRef.current = activeBook;
  const loadedChaptersRef = useRef<EbookChapterPayload[]>(loadedChapters);
  loadedChaptersRef.current = loadedChapters;
  const activeChapterIdxRef = useRef<number>(activeChapterIdx);
  activeChapterIdxRef.current = activeChapterIdx;
  const readModeRef = useRef<EbookReadMode>(readMode);
  readModeRef.current = readMode;
  const onBookProgressUpdatedRef = useRef(onBookProgressUpdated);
  onBookProgressUpdatedRef.current = onBookProgressUpdated;
  const activeBookId = activeBook?.id ?? null;

  const activeChapter = useMemo(() => {
    return (
      loadedChapters.find((c) => c.chapter_index === activeChapterIdx) ??
      loadedChapters[0] ??
      null
    );
  }, [loadedChapters, activeChapterIdx]);

  const putChapterCache = useCallback(
    (key: string, payload: EbookChapterPayload) => {
      const cache = chapterCacheRef.current;
      if (cache.has(key)) {
        cache.delete(key);
      }
      cache.set(key, payload);
      // Keep an LRU window of 16 recent/prefetched chapters in memory
      while (cache.size > 16) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    },
    []
  );

  const getOrFetchChapter = useCallback(
    async (bookId: string, chapterIndex: number): Promise<EbookChapterPayload> => {
      const key = `${bookId}:${chapterIndex}`;
      const cached = chapterCacheRef.current.get(key);
      if (cached) {
        putChapterCache(key, cached);
        return cached;
      }
      const payload = await ebookGetChapter(bookId, chapterIndex);
      putChapterCache(key, payload);
      return payload;
    },
    [putChapterCache]
  );

  const prefetchChapter = useCallback(
    (bookId: string, chapterIndex: number, chapterCount: number) => {
      if (chapterIndex < 0 || chapterIndex >= chapterCount) return;
      const key = `${bookId}:${chapterIndex}`;
      if (
        chapterCacheRef.current.has(key) ||
        prefetchInFlightRef.current.has(key)
      ) {
        return;
      }
      prefetchInFlightRef.current.add(key);
      void ebookGetChapter(bookId, chapterIndex)
        .then((payload) => {
          putChapterCache(key, payload);
        })
        .catch(() => {})
        .finally(() => {
          prefetchInFlightRef.current.delete(key);
        });
    },
    [putChapterCache]
  );

  // In E-Ink mode, follow the global [翻页 | 滑动] setting while always disabling auto-scroll animation
  useEffect(() => {
    if (isEink) {
      setReadMode(einkNavMode);
      setAutoScrollOn(false);
    }
  }, [isEink, einkNavMode]);

  useEffect(() => {
    if (!isEink && typeof localStorage !== "undefined") {
      localStorage.setItem("docrun_ebook_mode_v1", readMode);
    }
    if (readMode !== "scroll") {
      setAutoScrollOn(false);
    }
  }, [readMode, isEink]);

  const einkShelfPageSize = 6;
  const shelfTotalPages = Math.max(
    1,
    Math.ceil(books.length / einkShelfPageSize)
  );
  useEffect(() => {
    setShelfPage((p) => Math.min(p, Math.max(0, shelfTotalPages - 1)));
  }, [shelfTotalPages]);

  useEffect(() => {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(
        "docrun_ebook_autoscroll_px",
        String(autoScrollSpeed)
      );
    }
  }, [autoScrollSpeed]);

  const scheduleProgressSave = useCallback(
    (bookId: string, chapterIndex: number, ratio: number) => {
      const clamped = Math.max(0, Math.min(1, ratio));
      if (progressTimerRef.current) {
        window.clearTimeout(progressTimerRef.current);
      }
      progressTimerRef.current = window.setTimeout(() => {
        void ebookUpdateProgress(bookId, chapterIndex, clamped)
          .then((prog) => onBookProgressUpdatedRef.current(prog))
          .catch(() => {});
      }, 600);
    },
    []
  );

  const registerScrollBlock = useCallback(
    (
      chapterIndex: number,
      refs: { wrapper: HTMLDivElement; host: HTMLDivElement } | null
    ) => {
      if (refs) {
        chapterBlocksRef.current.set(chapterIndex, refs);
      } else {
        chapterBlocksRef.current.delete(chapterIndex);
      }
    },
    []
  );

  // Jump cleanly to a specific chapter (initial book open, TOC click, Prev/Next button, or mode switch)
  const loadChapter = useCallback(
    async (
      book: EbookBookMeta,
      chapterIndex: number,
      restoreRatio = 0,
      anchor: string | null = null
    ) => {
      const clamped = Math.max(
        0,
        Math.min(book.chapter_count - 1, chapterIndex)
      );
      const seq = ++loadSeqRef.current;
      const cacheKey = `${book.id}:${clamped}`;

      setChapterError(null);
      setSelectedQuote("");
      setScrollPct(Math.round(restoreRatio * 100));
      currentPageRef.current = 0;
      totalPagesRef.current = 1;
      setPageInfo({ page: 1, total: 1 });
      extendingNextRef.current = false;
      extendingPrevRef.current = false;
      userHasScrolledRef.current = false;

      const scheduleNeighborPrefetch = () => {
        if (prefetchTimerRef.current) {
          window.clearTimeout(prefetchTimerRef.current);
        }
        prefetchTimerRef.current = window.setTimeout(() => {
          prefetchChapter(book.id, clamped + 1, book.chapter_count);
          prefetchChapter(book.id, clamped + 2, book.chapter_count);
          if (clamped > 0) {
            prefetchChapter(book.id, clamped - 1, book.chapter_count);
          }
        }, 50);
      };

      const cached = chapterCacheRef.current.get(cacheKey);
      if (cached) {
        putChapterCache(cacheKey, cached);
        pendingScrollRestoreRef.current = {
          chapterIndex: clamped,
          ratio: restoreRatio,
          anchor,
        };
        setChapterLoading(false);
        setActiveChapterIdx(clamped);
        setLoadedChapters([cached]);
        void ebookUpdateProgress(book.id, clamped, restoreRatio)
          .then((prog) => onBookProgressUpdatedRef.current(prog))
          .catch(() => {});
        scheduleNeighborPrefetch();
        return;
      }

      setChapterLoading(true);
      try {
        const payload = await getOrFetchChapter(book.id, clamped);
        if (loadSeqRef.current !== seq) return;
        pendingScrollRestoreRef.current = {
          chapterIndex: clamped,
          ratio: restoreRatio,
          anchor,
        };
        setActiveChapterIdx(clamped);
        setLoadedChapters([payload]);
        void ebookUpdateProgress(book.id, clamped, restoreRatio)
          .then((prog) => onBookProgressUpdatedRef.current(prog))
          .catch(() => {});
        scheduleNeighborPrefetch();
      } catch (err) {
        if (loadSeqRef.current !== seq) return;
        setChapterError(`加载章节失败: ${String(err)}`);
      } finally {
        if (loadSeqRef.current === seq) {
          setChapterLoading(false);
        }
      }
    },
    [getOrFetchChapter, prefetchChapter, putChapterCache]
  );

  // Seamlessly append the next chapter in scroll mode when approaching bottom
  const appendNextChapter = useCallback(async () => {
    const book = activeBookRef.current;
    const list = loadedChaptersRef.current;
    if (!book || readModeRef.current !== "scroll" || list.length === 0) return;
    if (extendingNextRef.current) return;

    const lastIdx = list[list.length - 1].chapter_index;
    const nextIdx = lastIdx + 1;
    if (nextIdx >= book.chapter_count) return;

    const seq = loadSeqRef.current;
    extendingNextRef.current = true;
    const cacheKey = `${book.id}:${nextIdx}`;
    const isHit = chapterCacheRef.current.has(cacheKey);
    if (!isHit) setLoadingMoreNext(true);

    try {
      const payload = await getOrFetchChapter(book.id, nextIdx);
      if (loadSeqRef.current !== seq || readModeRef.current !== "scroll") return;

      setLoadedChapters((prev) => {
        if (prev.some((c) => c.chapter_index === payload.chapter_index)) {
          return prev;
        }
        let nextList = [...prev, payload];
        // Keep DOM light during long reading sessions (trim oldest top chapter with scroll compensation)
        const scroller = scrollContainerRef.current;
        if (
          nextList.length > 10 &&
          scroller &&
          activeChapterIdxRef.current - nextList[0].chapter_index >= 4
        ) {
          const firstIdx = nextList[0].chapter_index;
          const firstBlock = chapterBlocksRef.current.get(firstIdx);
          if (firstBlock) {
            const removedHeight = firstBlock.wrapper.offsetHeight;
            if (removedHeight > 0) {
              pendingScrollAnchorRef.current = {
                type: "trim-top",
                removedHeight,
                prevScrollTop: scroller.scrollTop,
              };
              nextList = nextList.slice(1);
            }
          }
        }
        return nextList;
      });

      // Quietly prefetch the chapter after this one
      prefetchChapter(book.id, nextIdx + 1, book.chapter_count);
    } catch {
      // Non-fatal: user can still retry by scrolling or clicking footer
    } finally {
      extendingNextRef.current = false;
      setLoadingMoreNext(false);
    }
  }, [getOrFetchChapter, prefetchChapter]);

  // Seamlessly prepend the previous chapter in scroll mode while pinning exact reading position
  const prependPrevChapter = useCallback(async () => {
    const book = activeBookRef.current;
    const list = loadedChaptersRef.current;
    const scroller = scrollContainerRef.current;
    if (
      !book ||
      !scroller ||
      readModeRef.current !== "scroll" ||
      list.length === 0
    ) {
      return;
    }
    if (extendingPrevRef.current) return;

    const firstIdx = list[0].chapter_index;
    const prevIdx = firstIdx - 1;
    if (prevIdx < 0) return;

    const seq = loadSeqRef.current;
    extendingPrevRef.current = true;
    const cacheKey = `${book.id}:${prevIdx}`;
    const isHit = chapterCacheRef.current.has(cacheKey);
    if (!isHit) setLoadingMorePrev(true);

    try {
      const payload = await getOrFetchChapter(book.id, prevIdx);
      if (loadSeqRef.current !== seq || readModeRef.current !== "scroll") return;

      const curScroller = scrollContainerRef.current;
      if (curScroller) {
        pendingScrollAnchorRef.current = {
          type: "prepend",
          prevScrollHeight: curScroller.scrollHeight,
          prevScrollTop: curScroller.scrollTop,
        };
      }

      setLoadedChapters((prev) => {
        if (prev.some((c) => c.chapter_index === payload.chapter_index)) {
          return prev;
        }
        const nextList = [payload, ...prev];
        // Trim far-below chapters if window gets large (no scroll jump needed when trimming tail)
        return nextList.length > 10 ? nextList.slice(0, 10) : nextList;
      });

      if (prevIdx > 0) {
        prefetchChapter(book.id, prevIdx - 1, book.chapter_count);
      }
    } catch {
      // Ignore transient failure
    } finally {
      extendingPrevRef.current = false;
      setLoadingMorePrev(false);
    }
  }, [getOrFetchChapter, prefetchChapter]);

  // Maintain zero-jump scroll position when prepending or top-trimming chapters
  useLayoutEffect(() => {
    const anchor = pendingScrollAnchorRef.current;
    const scroller = scrollContainerRef.current;
    if (!anchor || !scroller || readMode !== "scroll") return;
    pendingScrollAnchorRef.current = null;

    if (anchor.type === "prepend") {
      const delta = scroller.scrollHeight - anchor.prevScrollHeight;
      if (delta > 0) {
        scroller.scrollTop = anchor.prevScrollTop + delta;
      }
    } else if (anchor.type === "trim-top") {
      scroller.scrollTop = Math.max(
        0,
        anchor.prevScrollTop - anchor.removedHeight
      );
    }
  }, [loadedChapters, readMode]);

  // Restore scroll position ONCE after jumpToChapter AND auto-fill short chapters below viewport
  useEffect(() => {
    if (readMode !== "scroll" || loadedChapters.length === 0) return;

    const raf = window.requestAnimationFrame(() => {
      const scroller = scrollContainerRef.current;
      if (!scroller) return;

      const restore = pendingScrollRestoreRef.current;
      if (restore) {
        pendingScrollRestoreRef.current = null;
        const block = chapterBlocksRef.current.get(restore.chapterIndex);
        if (restore.anchor && block?.host.shadowRoot) {
          const el = block.host.shadowRoot.getElementById(restore.anchor);
          if (el) {
            el.scrollIntoView({ behavior: "auto", block: "start" });
          } else {
            scroller.scrollTop = 0;
          }
        } else if (restore.ratio > 0.01 && block) {
          const maxScroll = Math.max(
            0,
            block.wrapper.offsetHeight - scroller.clientHeight
          );
          scroller.scrollTop = Math.round(maxScroll * restore.ratio);
        } else {
          scroller.scrollTop = 0;
        }
      }

      // If current loaded content doesn't fill viewport + lookahead buffer (e.g. cover/short chapter),
      // seamlessly append the next chapter right below so you can scroll straight through!
      const distToBottom =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (distToBottom < 900) {
        void appendNextChapter();
      }
    });

    return () => window.cancelAnimationFrame(raf);
  }, [loadedChapters, readMode, appendNextChapter]);

  // Handle internal EPUB links across chapters
  const handleInternalHref = useCallback(
    (ebookHref: string) => {
      const book = activeBookRef.current;
      if (!book) return;
      const [pathPart, frag] = ebookHref.split("#");
      const found = book.toc.find(
        (t) =>
          t.href === pathPart ||
          t.href.endsWith(`/${pathPart}`) ||
          pathPart.endsWith(`/${t.href}`)
      );
      if (!found) return;

      // If target chapter is already mounted in scroll mode, scroll smoothly right to it!
      if (readModeRef.current === "scroll") {
        const mounted = chapterBlocksRef.current.get(found.index);
        if (mounted) {
          if (frag && mounted.host.shadowRoot) {
            const anchorEl = mounted.host.shadowRoot.getElementById(frag);
            if (anchorEl) {
              anchorEl.scrollIntoView({ behavior: "smooth", block: "start" });
              return;
            }
          }
          mounted.wrapper.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
      }
      void loadChapter(book, found.index, 0, frag || null);
    },
    [loadChapter]
  );

  // Evict cached chapters for books removed from the shelf
  useEffect(() => {
    const validIds = new Set(books.map((b) => b.id));
    for (const key of Array.from(chapterCacheRef.current.keys())) {
      const bookId = key.split(":")[0];
      if (!validIds.has(bookId)) {
        chapterCacheRef.current.delete(key);
      }
    }
  }, [books]);

  // Load saved chapter whenever activeBook changes
  useEffect(() => {
    const book = activeBookRef.current;
    setChromeHidden(false);
    if (!activeBookId || !book) {
      if (progressTimerRef.current) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      setLoadedChapters([]);
      setTocOpen(false);
      setSelectedQuote("");
      setAutoScrollOn(false);
      return;
    }
    void loadChapter(
      book,
      book.current_chapter || 0,
      book.current_progress || 0
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBookId]);

  // When switching between scroll <-> paginated, keep the active chapter cleanly synced
  const prevReadModeRef = useRef<EbookReadMode>(readMode);
  useEffect(() => {
    if (prevReadModeRef.current === readMode) return;
    prevReadModeRef.current = readMode;
    const book = activeBookRef.current;
    if (!book) return;
    const targetIdx = activeChapterIdxRef.current;
    const existing = loadedChaptersRef.current.find(
      (c) => c.chapter_index === targetIdx
    );
    if (readMode === "paginated") {
      if (existing) {
        setLoadedChapters([existing]);
      } else {
        void loadChapter(book, targetIdx, 0);
      }
    } else if (existing) {
      pendingScrollRestoreRef.current = {
        chapterIndex: targetIdx,
        ratio: 0,
        anchor: null,
      };
      setLoadedChapters([existing]);
    }
  }, [readMode, loadChapter]);

  // Measure live viewport dimensions ONLY in paginated mode (never resets scroll mode!)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !activeBookId || readMode !== "paginated") return;
    const updateSize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        setViewportSize((prev) =>
          Math.abs(prev.w - w) > 2 || Math.abs(prev.h - h) > 2 ? { w, h } : prev
        );
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeBookId, readMode]);

  // Smooth continuous auto-scroll (automatically flows across chapters!)
  useEffect(() => {
    if (!autoScrollOn || readMode !== "scroll" || !activeBookId) return;
    let rafId = 0;
    let lastTime = performance.now();
    let carry = 0;

    const step = (now: number) => {
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      const scroller = scrollContainerRef.current;
      if (scroller) {
        carry += autoScrollSpeed * dt;
        const px = Math.floor(carry);
        if (px >= 1) {
          carry -= px;
          const maxScroll = scroller.scrollHeight - scroller.clientHeight;
          if (scroller.scrollTop + px < maxScroll) {
            scroller.scrollTop += px;
          } else {
            scroller.scrollTop = maxScroll;
            // If we hit the absolute end of the last chapter, stop auto-scroll
            const book = activeBookRef.current;
            const list = loadedChaptersRef.current;
            const atLastChapter =
              book &&
              list.length > 0 &&
              list[list.length - 1].chapter_index >= book.chapter_count - 1;
            if (atLastChapter && !extendingNextRef.current) {
              setAutoScrollOn(false);
              return;
            }
            void appendNextChapter();
          }
        }
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [autoScrollOn, autoScrollSpeed, readMode, activeBookId, appendNextChapter]);

  const applyPaginatedTransform = useCallback(
    (pageIdx: number, bookId: string, chapterIndex: number) => {
      const host = paginatedHostRef.current;
      const bodyEl = host?.shadowRoot?.querySelector(
        ".ebook-body"
      ) as HTMLElement | null;
      const scroller = scrollContainerRef.current;
      if (!bodyEl || !scroller) return;
      const step = scroller.clientWidth || viewportSize.w;
      const clampedPage = Math.max(
        0,
        Math.min(totalPagesRef.current - 1, pageIdx)
      );
      currentPageRef.current = clampedPage;
      bodyEl.style.transform = `translate3d(${-clampedPage * step}px, 0, 0)`;
      setPageInfo({ page: clampedPage + 1, total: totalPagesRef.current });
      const ratio =
        totalPagesRef.current <= 1
          ? 0
          : clampedPage / (totalPagesRef.current - 1);
      scheduleProgressSave(bookId, chapterIndex, ratio);
    },
    [scheduleProgressSave, viewportSize.w]
  );

  // Paginated-mode Shadow DOM renderer
  useEffect(() => {
    const host = paginatedHostRef.current;
    if (readMode !== "paginated" || !activeBookId || !activeChapter || !host) {
      return;
    }

    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const css = buildShadowBookStyles({
      chapter: activeChapter,
      theme,
      fontSize,
      lineHeight,
      readMode: "paginated",
      viewportWidth: viewportSize.w,
      viewportHeight: viewportSize.h,
    });
    shadow.innerHTML = `<style>${css}</style><div class="ebook-body">${activeChapter.html}</div>`;

    const onShadowClick = (e: Event) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a");
      if (!anchor) return;
      const ebookHref = anchor.getAttribute("data-ebook-href");
      const rawHref = anchor.getAttribute("href") ?? "";
      if (ebookHref) {
        e.preventDefault();
        handleInternalHref(ebookHref);
        return;
      }
      if (rawHref.startsWith("http://") || rawHref.startsWith("https://")) {
        e.preventDefault();
        void openExternalUrl(rawHref);
      }
    };
    shadow.addEventListener("click", onShadowClick);

    const onShadowContextMenu = (e: Event) => {
      const me = e as MouseEvent;
      me.preventDefault();
      me.stopPropagation();
      const sRoot = shadow as ShadowRoot & {
        getSelection?: () => Selection | null;
      };
      const sel =
        sRoot.getSelection?.()?.toString().trim() ||
        window.getSelection()?.toString().trim() ||
        "";
      openEbookContextMenuRef.current(
        me.clientX,
        me.clientY,
        activeChapter.title,
        sel.slice(0, 1200)
      );
    };
    shadow.addEventListener("contextmenu", onShadowContextMenu);

    const restore = pendingScrollRestoreRef.current;
    const restoreRatio =
      restore && restore.chapterIndex === activeChapter.chapter_index
        ? restore.ratio
        : 0;
    pendingScrollRestoreRef.current = null;

    const raf = window.requestAnimationFrame(() => {
      const scroller = scrollContainerRef.current;
      const bodyEl = shadow.querySelector(".ebook-body") as HTMLElement | null;
      if (!scroller || !bodyEl) return;
      bodyEl.style.transform = "translate3d(0, 0, 0)";
      const step = Math.max(1, scroller.clientWidth || viewportSize.w);
      const pages = Math.max(1, Math.round((bodyEl.scrollWidth + 24) / step));
      totalPagesRef.current = pages;
      const startPage =
        restoreRatio > 0
          ? Math.min(pages - 1, Math.round(restoreRatio * (pages - 1)))
          : 0;
      applyPaginatedTransform(
        startPage,
        activeBookId,
        activeChapter.chapter_index
      );
    });

    return () => {
      window.cancelAnimationFrame(raf);
      shadow.removeEventListener("click", onShadowClick);
      shadow.removeEventListener("contextmenu", onShadowContextMenu);
    };
  }, [
    readMode,
    activeBookId,
    activeChapter,
    theme,
    fontSize,
    lineHeight,
    uiZoom,
    viewportSize.w,
    viewportSize.h,
    handleInternalHref,
    applyPaginatedTransform,
  ]);

  // Capture text selection across ALL mounted Shadow DOMs for 1-click quote-to-note
  useEffect(() => {
    if (!activeBookId) return;
    const onSelectionChange = () => {
      let picked = "";
      if (readModeRef.current === "paginated") {
        const shadow = paginatedHostRef.current?.shadowRoot as
          | (ShadowRoot & { getSelection?: () => Selection | null })
          | null;
        picked = shadow?.getSelection?.()?.toString().trim() || "";
      } else {
        for (const { host } of chapterBlocksRef.current.values()) {
          const shadow = host.shadowRoot as
            | (ShadowRoot & { getSelection?: () => Selection | null })
            | null;
          const s = shadow?.getSelection?.()?.toString().trim() || "";
          if (s) {
            picked = s;
            break;
          }
        }
      }
      if (!picked) {
        picked = window.getSelection()?.toString().trim() || "";
      }
      setSelectedQuote(picked.slice(0, 1200));
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [activeBookId]);

  // Handle scroll events in continuous scroll mode:
  // 1) Track active chapter & per-chapter progress live
  // 2) Seamlessly append next chapter when approaching bottom
  // 3) Seamlessly prepend previous chapter when scrolling back to top
  const handleContinuousScroll = useCallback(() => {
    if (readModeRef.current !== "scroll") return;
    if (scrollRafRef.current !== null) return;

    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const scroller = scrollContainerRef.current;
      const book = activeBookRef.current;
      const list = loadedChaptersRef.current;
      if (!scroller || !book || list.length === 0) return;

      if (scroller.scrollTop > 20) {
        userHasScrolledRef.current = true;
      }

      // 1. Determine which mounted chapter currently occupies the reading line
      const scrollerRect = scroller.getBoundingClientRect();
      const readingLineY = scrollerRect.top + Math.min(120, scroller.clientHeight * 0.25);

      let bestIdx = list[0].chapter_index;
      let bestRatio = 0;

      for (const chap of list) {
        const block = chapterBlocksRef.current.get(chap.chapter_index);
        if (!block) continue;
        const rect = block.wrapper.getBoundingClientRect();
        if (rect.top <= readingLineY) {
          bestIdx = chap.chapter_index;
          const scrollableSpan = Math.max(1, rect.height - scroller.clientHeight * 0.4);
          bestRatio = Math.max(
            0,
            Math.min(1, (readingLineY - rect.top) / scrollableSpan)
          );
        } else {
          break;
        }
      }

      if (bestIdx !== activeChapterIdxRef.current) {
        setActiveChapterIdx(bestIdx);
      }
      const pct = Math.min(100, Math.max(0, Math.round(bestRatio * 100)));
      setScrollPct(pct);
      scheduleProgressSave(book.id, bestIdx, bestRatio);

      // 2. Append next chapter when within 950px of bottom
      const distToBottom =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (distToBottom < 950) {
        void appendNextChapter();
      }

      // 3. Prepend previous chapter when user scrolls back near the top
      if (userHasScrolledRef.current && scroller.scrollTop < 120) {
        void prependPrevChapter();
      }
    });
  }, [appendNextChapter, prependPrevChapter, scheduleProgressSave]);

  const handleTurnPage = useCallback(
    (delta: number) => {
      const book = activeBookRef.current;
      const curIdx = activeChapterIdxRef.current;
      if (!book) return;
      if (readModeRef.current === "paginated") {
        const nextPage = currentPageRef.current + delta;
        if (nextPage >= 0 && nextPage < totalPagesRef.current) {
          applyPaginatedTransform(nextPage, book.id, curIdx);
          return;
        }
        const nextChap = curIdx + (delta > 0 ? 1 : -1);
        if (nextChap >= 0 && nextChap < book.chapter_count) {
          void loadChapter(book, nextChap, delta < 0 ? 1 : 0);
        }
        return;
      }
      const next = curIdx + delta;
      if (next >= 0 && next < book.chapter_count) {
        // If already mounted in the continuous stream, smoothly jump straight to it!
        const mounted = chapterBlocksRef.current.get(next);
        if (mounted) {
          mounted.wrapper.scrollIntoView({ behavior: "smooth", block: "start" });
          setActiveChapterIdx(next);
          return;
        }
        void loadChapter(book, next, 0);
      }
    },
    [applyPaginatedTransform, loadChapter]
  );

  const openEbookContextMenu = useCallback(
    (x: number, y: number, chapTitle: string, selText: string) => {
      const book = activeBookRef.current;
      if (!book) return;
      const cur = activeChapterIdxRef.current;
      const quote = selText || selectedQuote;
      const items: ContextMenuItem[] = [];

      if (quote) {
        items.push(
          {
            id: "ebook-copy",
            label: "复制选中文字",
            shortcut: "Ctrl+C",
            icon: <Copy className="h-3.5 w-3.5" />,
            onClick: () => void navigator.clipboard?.writeText(quote),
          },
          {
            id: "ebook-quote",
            label: "摘录书摘到当前笔记",
            icon: <Quote className="h-3.5 w-3.5" />,
            dividerAfter: true,
            onClick: () => {
              const citation = `\n> ${quote.replace(/\n+/g, "\n> ")}\n> —— 《${book.title}》· ${chapTitle || `第 ${cur + 1} 章`}\n`;
              onAppendQuoteToNote(citation);
              setSelectedQuote("");
            },
          }
        );
      }

      items.push(
        {
          id: "ebook-toc",
          label: tocOpen ? "关闭章节目录" : "打开章节目录",
          icon: <ListTree className="h-3.5 w-3.5" />,
          onClick: () => setTocOpen((v) => !v),
        },
        {
          id: "ebook-prev",
          label: readModeRef.current === "paginated" ? "上一页" : "上一章",
          icon: <ChevronLeft className="h-3.5 w-3.5" />,
          disabled: readModeRef.current === "scroll" && cur <= 0,
          onClick: () => handleTurnPage(-1),
        },
        {
          id: "ebook-next",
          label: readModeRef.current === "paginated" ? "下一页" : "下一章",
          icon: <ChevronRight className="h-3.5 w-3.5" />,
          disabled:
            readModeRef.current === "scroll" && cur >= book.chapter_count - 1,
          dividerAfter: !isEink,
          onClick: () => handleTurnPage(1),
        }
      );

      if (!isEink) {
        items.push({
          id: "ebook-mode",
          label:
            readModeRef.current === "scroll"
              ? "切换为左右翻页模式"
              : "切换为跨章连续滚动模式",
          icon:
            readModeRef.current === "scroll" ? (
              <Columns2 className="h-3.5 w-3.5" />
            ) : (
              <ScrollText className="h-3.5 w-3.5" />
            ),
          onClick: () =>
            setReadMode((m) => (m === "scroll" ? "paginated" : "scroll")),
        });
      }

      if (readModeRef.current === "scroll") {
        items.push({
          id: "ebook-autoscroll",
          label: autoScrollOn ? "暂停自动滚屏" : "开启自动滚屏",
          icon: autoScrollOn ? (
            <Pause className="h-3.5 w-3.5" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          ),
          dividerAfter: true,
          onClick: () => setAutoScrollOn((v) => !v),
        });
      }

      items.push({
        id: "ebook-shelf",
        label: "返回电子书架",
        icon: <ArrowLeft className="h-3.5 w-3.5" />,
        onClick: () => onSelectBook(null),
      });

      setEbookCtxMenu({ x, y, items });
    },
    [
      autoScrollOn,
      handleTurnPage,
      onAppendQuoteToNote,
      onSelectBook,
      selectedQuote,
      tocOpen,
    ]
  );

  const openEbookContextMenuRef = useRef(openEbookContextMenu);
  openEbookContextMenuRef.current = openEbookContextMenu;

  // Hardware volume-key / E-Ink physical page-turn button support
  useEffect(() => {
    if (!activeBookId) return;
    return onAndroidHardwarePageTurn((delta) => {
      if (readModeRef.current === "paginated") {
        handleTurnPage(delta);
        return;
      }
      const scroller = scrollContainerRef.current;
      if (!scroller) return;
      const jump = Math.max(120, Math.round(scroller.clientHeight * 0.85));
      scroller.scrollTop += delta * jump;
    });
  }, [activeBookId, handleTurnPage]);

  // Keyboard arrow navigation in paginated mode
  useEffect(() => {
    if (!activeBookId || readMode !== "paginated") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        (e.target as HTMLElement)?.isContentEditable
      ) {
        return;
      }
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        handleTurnPage(1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        handleTurnPage(-1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeBookId, readMode, handleTurnPage]);

  useEffect(() => {
    return () => {
      if (progressTimerRef.current) {
        window.clearTimeout(progressTimerRef.current);
      }
      if (prefetchTimerRef.current) {
        window.clearTimeout(prefetchTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  // --- VIEW 1: BOOKSHELF ---
  if (!activeBook) {
    const displayedBooks = einkPaginated
      ? books.slice(
          shelfPage * einkShelfPageSize,
          (shelfPage + 1) * einkShelfPageSize
        )
      : books;
    return (
      <div className="docrun-view-enter flex min-h-0 flex-1 flex-col bg-slate-950">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/60 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <BookOpen className="h-4 w-4 shrink-0 text-emerald-400" />
            <span className="truncate text-xs font-semibold text-slate-200">
              原生电子书架（{books.length} 本）
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isEink && <EinkNavModeToggle compact />}
            <button
              type="button"
              disabled={loading}
              onClick={() => void onImportBook()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-2.5 py-1 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/35 transition hover:bg-emerald-500/30 disabled:opacity-40"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <BookPlus className="h-3.5 w-3.5" />
              )}
              <span>导入 EPUB / AZW3</span>
            </button>
          </div>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          onWheel={(e) => {
            if (!einkPaginated || shelfTotalPages <= 1) return;
            if (Math.abs(e.deltaY) < 12) return;
            const now = Date.now();
            if (now - wheelCooldownRef.current < 160) return;
            wheelCooldownRef.current = now;
            setShelfPage((p) =>
              Math.max(0, Math.min(shelfTotalPages - 1, p + (e.deltaY > 0 ? 1 : -1)))
            );
          }}
          className={`flex-1 ${
            einkPaginated
              ? `overflow-hidden py-3.5 ${shelfTotalPages > 1 ? "px-10" : "px-3.5"}`
              : "overflow-y-auto p-3.5"
          }`}
        >
          {books.length === 0 ? (
            <div className="mx-auto flex max-w-sm flex-col items-center justify-center py-12 text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <BookOpen className="h-6 w-6" />
              </div>
              <h3 className="text-sm font-semibold text-slate-200">
                原版电子书直读
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                {isEink
                  ? "水墨翻页模式：保留 EPUB / AZW3 / MOBI 原版排版，无动画、无滚动残影，支持点击边缘、音量键与方向键瞬时翻页。"
                  : "直接保留 EPUB / AZW3 / MOBI 原文件与原书 CSS 排版，按章瞬间加载，支持跨章节无缝连续滚动、自动滚屏、左右翻页、进度续读和划词摘录到笔记。"}
              </p>
              <button
                type="button"
                disabled={loading}
                onClick={() => void onImportBook()}
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/20 px-4 py-2 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/40 transition hover:bg-emerald-500/30"
              >
                <BookPlus className="h-4 w-4" />
                <span>选择电子书导入</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-2 xl:grid-cols-3">
              {displayedBooks.map((book) => {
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
                    className="group relative flex flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-slate-900/50 transition hover:border-sky-500/45"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectBook(book)}
                      className="flex flex-1 flex-col text-left"
                    >
                      <div className="relative aspect-[3/4] w-full overflow-hidden bg-slate-950">
                        {book.cover_data_url ? (
                          <img
                            src={book.cover_data_url}
                            alt={book.title}
                            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                          />
                        ) : (
                          <div className="flex h-full w-full flex-col justify-between bg-gradient-to-br from-slate-800 via-slate-900 to-slate-950 p-3">
                            <span className="self-start rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                              {book.format}
                            </span>
                            <div className="line-clamp-4 text-xs font-semibold leading-snug text-slate-100">
                              {book.title}
                            </div>
                            <div className="truncate text-[10px] text-slate-400">
                              {book.author ?? formatFileSize(book.file_size)}
                            </div>
                          </div>
                        )}
                        <span className="absolute left-1.5 top-1.5 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white backdrop-blur-sm">
                          {book.format}
                        </span>
                      </div>
                      <div className="flex flex-1 flex-col justify-between p-2.5">
                        <div>
                          <div className="line-clamp-2 text-xs font-medium leading-snug text-slate-100">
                            {book.title}
                          </div>
                          {book.author && (
                            <div className="mt-0.5 truncate text-[10px] text-slate-400">
                              {book.author}
                            </div>
                          )}
                        </div>
                        <div className="mt-2">
                          <div className="flex items-center justify-between text-[10px] text-slate-500">
                            <span>
                              第 {book.current_chapter + 1}/{book.chapter_count} 章
                            </span>
                            <span>{overallPct}%</span>
                          </div>
                          <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-800">
                            <div
                              className="h-full rounded-full bg-sky-400 transition-all"
                              style={{ width: `${overallPct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        for (const key of Array.from(chapterCacheRef.current.keys())) {
                          if (key.startsWith(`${book.id}:`)) {
                            chapterCacheRef.current.delete(key);
                          }
                        }
                        void ebookDeleteBook(book.id)
                          .then(() => onRefreshBooks())
                          .catch(() => {});
                      }}
                      className="absolute right-1.5 top-1.5 rounded-md bg-black/60 p-1 text-slate-300 opacity-0 backdrop-blur-sm transition hover:bg-rose-500/80 hover:text-white group-hover:opacity-100"
                      title="移出书架"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {einkPaginated && shelfTotalPages > 1 && (
          <EinkSidePageButtons
            canPrev={shelfPage > 0}
            canNext={shelfPage < shelfTotalPages - 1}
            onPrev={() => setShelfPage((p) => Math.max(0, p - 1))}
            onNext={() =>
              setShelfPage((p) => Math.min(shelfTotalPages - 1, p + 1))
            }
          />
        )}
        </div>
        {einkPaginated && books.length > einkShelfPageSize && (
          <div className="flex items-center justify-between border-t border-slate-800 bg-slate-900 px-3.5 py-2 text-xs text-slate-200">
            <button
              type="button"
              disabled={shelfPage <= 0}
              onClick={() => setShelfPage((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>上一页</span>
            </button>
            <span className="font-mono text-[11px]">
              第 {shelfPage + 1} / {shelfTotalPages} 页
            </span>
            <button
              type="button"
              disabled={shelfPage >= shelfTotalPages - 1}
              onClick={() =>
                setShelfPage((p) => Math.min(shelfTotalPages - 1, p + 1))
              }
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
            >
              <span>下一页</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  }

  // --- VIEW 2: NATIVE CHAPTER BOOK READER ---
  const curIdx = activeChapter?.chapter_index ?? activeChapterIdx;
  const firstLoadedIdx = loadedChapters[0]?.chapter_index ?? curIdx;
  const lastLoadedIdx =
    loadedChapters[loadedChapters.length - 1]?.chapter_index ?? curIdx;
  const pal = THEME_BOOK_COLORS[theme] ?? THEME_BOOK_COLORS.light;

  return (
    <div className="docrun-view-enter relative flex min-h-0 flex-1 flex-col bg-slate-950">
      {/* Top Book Control Bar (Tap center on mobile/E-Ink to toggle 100% fullscreen immersive reading) */}
      <div
        className={`${
          chromeHidden ? "hidden lg:flex" : "flex"
        } items-center justify-between gap-1.5 border-b border-slate-800/80 bg-slate-900/80 px-2.5 py-1.5 text-[11px]`}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelectBook(null)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300"
          >
            <ArrowLeft className="h-3 w-3" />
            <span>书架</span>
          </button>
          <button
            type="button"
            onClick={() => setTocOpen((v) => !v)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 transition ${
              tocOpen
                ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-sky-500/40"
            }`}
            title="章节目录"
          >
            <ListTree className="h-3 w-3" />
            <span>目录</span>
          </button>
          <span
            className="min-w-0 truncate font-medium text-slate-200"
            title={`${activeBook.title} · ${activeChapter?.title ?? ""}`}
          >
            {activeChapter?.title || activeBook.title}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {selectedQuote && (
            <button
              type="button"
              onClick={() => {
                const citation = `\n> ${selectedQuote.replace(/\n+/g, "\n> ")}\n> —— 《${activeBook.title}》· ${activeChapter?.title ?? `第 ${curIdx + 1} 章`}\n`;
                onAppendQuoteToNote(citation);
                setSelectedQuote("");
              }}
              className="docrun-menu-pop inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-1 text-emerald-300 ring-1 ring-emerald-500/40 transition hover:bg-emerald-500/30"
              title="将当前选中的书摘插入正在编辑的笔记"
            >
              <Quote className="h-3 w-3" />
              <span>摘录到笔记</span>
            </button>
          )}
          {readMode === "scroll" && !isNoMotionMode() && (
            <div className="flex items-center rounded-md border border-slate-800 bg-slate-950/70 p-0.5">
              <button
                type="button"
                onClick={() => setAutoScrollOn((v) => !v)}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                  autoScrollOn
                    ? "bg-emerald-500/25 text-emerald-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
                title="自动滚屏阅读（支持跨章节无缝连续滚动）"
              >
                {autoScrollOn ? (
                  <Pause className="h-3 w-3" />
                ) : (
                  <Play className="h-3 w-3" />
                )}
                <span>自动</span>
              </button>
              {autoScrollOn && (
                <button
                  type="button"
                  onClick={() =>
                    setAutoScrollSpeed((s) =>
                      s >= 140 ? 28 : s >= 96 ? 140 : s >= 64 ? 96 : s >= 48 ? 64 : 48
                    )
                  }
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] text-emerald-300 hover:bg-slate-800"
                  title="点击切换自动滚屏速度"
                >
                  {autoScrollSpeed <= 32
                    ? "慢"
                    : autoScrollSpeed <= 54
                      ? "1x"
                      : autoScrollSpeed <= 72
                        ? "1.5x"
                        : autoScrollSpeed <= 104
                          ? "2x"
                          : "3x"}
                </button>
              )}
            </div>
          )}
          {onFontSizeChange && (
            <div className="flex items-center rounded-md border border-slate-800 bg-slate-950/70 p-0.5 lg:hidden">
              <button
                type="button"
                onClick={() => onFontSizeChange(Math.max(12, fontSize - 1))}
                className="rounded px-1.5 py-0.5 text-slate-300"
                title="减小字号"
              >
                A-
              </button>
              <button
                type="button"
                onClick={() => onFontSizeChange(Math.min(26, fontSize + 1))}
                className="rounded px-1.5 py-0.5 text-slate-300"
                title="增大字号"
              >
                A+
              </button>
            </div>
          )}
          {isEink ? (
            <EinkNavModeToggle compact />
          ) : (
            <div className="flex items-center rounded-md border border-slate-800 bg-slate-950/70 p-0.5">
              <button
                type="button"
                onClick={() => setReadMode("scroll")}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                  readMode === "scroll"
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
                title="跨章节上下无缝连续滚动阅读"
              >
                <ScrollText className="h-3 w-3" />
                <span>滚动</span>
              </button>
              <button
                type="button"
                onClick={() => setReadMode("paginated")}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                  readMode === "paginated"
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
                title="左右分栏翻页阅读（支持点击边缘、滑动或方向键）"
              >
                <Columns2 className="h-3 w-3" />
                <span>翻页</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {chapterError && (
        <div className="border-b border-rose-500/30 bg-rose-500/15 px-3 py-1.5 text-xs text-rose-200">
          {chapterError}
        </div>
      )}

      {/* Main Original-Style Shadow DOM Book Viewport */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          ref={scrollContainerRef}
          onScroll={handleContinuousScroll}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const sel = window.getSelection()?.toString().trim() ?? "";
            openEbookContextMenu(
              e.clientX,
              e.clientY,
              activeChapter?.title ?? "",
              sel
            );
          }}
          onWheel={(e) => {
            if (readMode === "paginated") {
              if (Math.abs(e.deltaY) < 10 && Math.abs(e.deltaX) < 10) return;
              const now = Date.now();
              if (now - wheelCooldownRef.current < 150) return;
              wheelCooldownRef.current = now;
              const delta =
                Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
              handleTurnPage(delta > 0 ? 1 : -1);
              return;
            }
            // Scrolling up right at top seamlessly pulls in the previous chapter
            if (e.deltaY < 0 && e.currentTarget.scrollTop <= 24) {
              void prependPrevChapter();
            }
          }}
          onTouchStart={(e) => {
            if (autoScrollOn) setAutoScrollOn(false);
            if (e.touches.length === 1) {
              pageTouchRef.current = {
                x: e.touches[0].clientX,
                y: e.touches[0].clientY,
              };
            }
          }}
          onTouchEnd={(e) => {
            if (!pageTouchRef.current || e.changedTouches.length !== 1) {
              pageTouchRef.current = null;
              return;
            }
            const dx = e.changedTouches[0].clientX - pageTouchRef.current.x;
            const dy = e.changedTouches[0].clientY - pageTouchRef.current.y;
            pageTouchRef.current = null;

            if (readMode === "paginated") {
              if (Math.abs(dx) > 42 && Math.abs(dy) < 60) {
                handleTurnPage(dx < 0 ? 1 : -1);
              }
            } else if (dy > 48 && e.currentTarget.scrollTop <= 24) {
              // Pull-down gesture at top of chapter seamlessly loads previous chapter
              void prependPrevChapter();
            }
          }}
          onClick={(e) => {
            if ((e.target as HTMLElement)?.closest?.("button, a")) return;
            if (selectedQuote) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
            if (readMode === "paginated") {
              if (relX < 0.28) {
                handleTurnPage(-1);
              } else if (relX > 0.72) {
                handleTurnPage(1);
              } else if (window.innerWidth < 1024) {
                setChromeHidden((v) => !v);
              }
            } else if (window.innerWidth < 1024) {
              setChromeHidden((v) => !v);
            }
          }}
          style={{
            backgroundColor: pal.bg,
            WebkitOverflowScrolling: isEink ? "auto" : "touch",
            touchAction: einkPaginated
              ? "manipulation"
              : readMode === "scroll"
                ? "pan-y"
                : "pan-x",
          }}
          className={`min-h-0 flex-1 ${
            readMode === "scroll"
              ? "overflow-y-auto overscroll-contain"
              : "overflow-hidden"
          }`}
        >
          {readMode === "scroll" ? (
            <>
              {/* Subtle top pull-in trigger when started mid-book */}
              {firstLoadedIdx > 0 && (
                <div className="mx-auto flex max-w-[780px] justify-center pt-3">
                  <button
                    type="button"
                    disabled={loadingMorePrev}
                    onClick={() => void prependPrevChapter()}
                    className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] transition hover:opacity-90 disabled:opacity-50"
                    style={{
                      borderColor: pal.border,
                      color: pal.muted,
                    }}
                  >
                    {loadingMorePrev ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <ChevronLeft className="h-3 w-3" />
                    )}
                    <span>
                      {loadingMorePrev
                        ? "正在载入上一章..."
                        : `向上加载：${activeBook.toc[firstLoadedIdx - 1]?.title ?? `第 ${firstLoadedIdx} 章`}`}
                    </span>
                  </button>
                </div>
              )}

              {/* Seamless Multi-Chapter Continuous Stream */}
              {loadedChapters.map((chap, idx) => (
                <EbookScrollChapterBlock
                  key={`${chap.book_id}:${chap.chapter_index}`}
                  chapter={chap}
                  theme={theme}
                  fontSize={fontSize}
                  lineHeight={lineHeight}
                  showDivider={idx > 0}
                  onRegisterBlock={registerScrollBlock}
                  onInternalHref={handleInternalHref}
                  onChapterContextMenu={openEbookContextMenu}
                />
              ))}

              {/* Seamless bottom status / auto-append footer */}
              {loadedChapters.length > 0 && (
                <div
                  className="mx-auto flex max-w-[780px] items-center justify-center gap-2 px-5 pb-14 pt-4 text-xs"
                  style={{ color: pal.muted }}
                >
                  {lastLoadedIdx + 1 < activeBook.chapter_count ? (
                    <button
                      type="button"
                      disabled={loadingMoreNext}
                      onClick={() => void appendNextChapter()}
                      className="inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[11px] transition hover:opacity-90"
                      style={{ borderColor: pal.border, color: pal.muted }}
                    >
                      {loadingMoreNext ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                      <span>
                        {loadingMoreNext
                          ? "正在无缝载入下一章..."
                          : `继续下滑自动进入：${activeBook.toc[lastLoadedIdx + 1]?.title ?? `第 ${lastLoadedIdx + 2} 章`}`}
                      </span>
                    </button>
                  ) : (
                    <span className="opacity-70">—— 已读至全书末尾 ——</span>
                  )}
                </div>
              )}
            </>
          ) : (
            <div ref={paginatedHostRef} className="h-full w-full" />
          )}
        </div>

        {/* Dedicated Left/Right Side Page-Turn Buttons for E-Ink Paginated Mode */}
        {einkPaginated && (
          <EinkSidePageButtons
            canPrev={curIdx > 0 || pageInfo.page > 1}
            canNext={
              curIdx < activeBook.chapter_count - 1 ||
              pageInfo.page < pageInfo.total
            }
            onPrev={() => handleTurnPage(-1)}
            onNext={() => handleTurnPage(1)}
          />
        )}

        {/* Non-destructive Loading Overlay */}
        {chapterLoading && (
          <div
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center backdrop-blur-[1px]"
            style={{ backgroundColor: `${pal.bg}cc` }}
          >
            <div className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 bg-slate-900/90 px-3.5 py-2 text-xs text-slate-200 shadow-lg">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
              <span>正在加载章节...</span>
            </div>
          </div>
        )}

        {/* Chapter TOC Slide-Over Drawer */}
        {tocOpen && (
          <div
            className="absolute inset-0 z-30 flex bg-black/45 backdrop-blur-[1px]"
            onClick={() => setTocOpen(false)}
          >
            <div
              className="docrun-popover flex h-full w-72 max-w-[82%] flex-col border-r border-slate-700/80 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-slate-100">
                    {activeBook.title}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    共 {activeBook.chapter_count} 章 · {activeBook.format}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTocOpen(false)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-1.5">
                {activeBook.toc.map((entry) => {
                  const active = entry.index === curIdx;
                  return (
                    <button
                      key={`${entry.index}-${entry.href}`}
                      type="button"
                      onClick={() => {
                        setTocOpen(false);
                        void loadChapter(activeBook, entry.index, 0);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                        active
                          ? "bg-sky-500/20 font-medium text-sky-300"
                          : "text-slate-300 hover:bg-slate-800/70"
                      }`}
                    >
                      <span className="truncate">{entry.title}</span>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500">
                        {entry.index + 1}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Chapter & Page Navigation Footer */}
      <div
        className={`${
          chromeHidden ? "hidden lg:flex" : "flex"
        } items-center justify-between border-t border-slate-800/80 bg-slate-900/85 px-3 py-1.5 text-[11px] text-slate-400`}
      >
        <button
          type="button"
          disabled={chapterLoading || (readMode === "scroll" && curIdx <= 0)}
          onClick={() => handleTurnPage(-1)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-300 transition hover:bg-slate-800 disabled:opacity-35"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          <span>{readMode === "paginated" ? "上一页" : "上一章"}</span>
        </button>

        <button
          type="button"
          onClick={() => setTocOpen((v) => !v)}
          className="rounded-md px-2 py-0.5 font-mono text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
        >
          第 {curIdx + 1} / {activeBook.chapter_count} 章
          {readMode === "paginated" && pageInfo.total > 1
            ? ` · ${pageInfo.page}/${pageInfo.total} 页`
            : readMode === "scroll"
              ? ` · ${scrollPct}%`
              : ""}
        </button>

        <button
          type="button"
          disabled={
            chapterLoading ||
            (readMode === "scroll" && curIdx >= activeBook.chapter_count - 1)
          }
          onClick={() => handleTurnPage(1)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-slate-300 transition hover:bg-slate-800 disabled:opacity-35"
        >
          <span>{readMode === "paginated" ? "下一页" : "下一章"}</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      <ContextMenu
        menu={ebookCtxMenu}
        onClose={() => setEbookCtxMenu(null)}
      />
    </div>
  );
}

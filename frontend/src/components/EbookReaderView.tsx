import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import DOMPurify from "dompurify";
import {
  ArrowLeft,
  ArrowUpDown,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  BookPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Languages,
  ListTree,
  Loader2,
  MessageSquarePlus,
  Pause,
  Pencil,
  Play,
  Quote,
  ScrollText,
  Search,
  SlidersHorizontal,
  Trash2,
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
  ebookAddAnnotation,
  ebookAddBookmark,
  ebookDeleteAnnotation,
  ebookDeleteBook,
  ebookDeleteBookmark,
  ebookGetChapter,
  ebookListAnnotations,
  ebookReadPdfBlobUrl,
  ebookSearchText,
  ebookUpdateAnnotationNote,
  ebookUpdateProgress,
  onAndroidHardwarePageTurn,
  openExternalUrl,
  type EbookAnnotation,
  type EbookAnnotationsState,
  type EbookBookMeta,
  type EbookChapterPayload,
  type EbookProgressState,
  type EbookSearchHit,
} from "../lib/ipc";
import { resolveUiFontStack } from "../lib/settings";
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
import { useFitPager } from "../lib/useFitPager";
import { BackPriority, useBackHandler } from "../lib/backStack";

const PdfReaderView = lazy(() => import("./PdfReaderView"));

type EbookReadMode = "scroll" | "paginated";
type EbookFontOverride = "global" | "serif" | "sans" | "kaiti";
type EbookMarginPreset = "compact" | "normal" | "wide";
type ShelfSortKey = "recent" | "title" | "progress";
type BookDrawerTab = "toc" | "annotations" | "search";

function sanitizeBookChapterHtml(rawHtml: string): string {
  return DOMPurify.sanitize(rawHtml, {
    ADD_TAGS: [
      "svg",
      "image",
      "section",
      "figure",
      "figcaption",
      "ruby",
      "rt",
      "rp",
      "aside",
      "mark",
    ],
    ADD_ATTR: [
      "data-ebook-href",
      "data-ebook-ann-id",
      "xlink:href",
      "viewBox",
      "preserveAspectRatio",
      "epub:type",
    ],
    FORBID_TAGS: [
      "script",
      "iframe",
      "object",
      "embed",
      "applet",
      "base",
      "meta",
      "form",
    ],
    ALLOW_DATA_ATTR: true,
  });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function applyBookHighlightsToElement(
  container: HTMLElement,
  annotations: EbookAnnotation[],
  searchTerm?: string
): void {
  if (annotations.length === 0 && !searchTerm?.trim()) return;

  const markQuote = (needle: string, className: string, attrId?: string) => {
    const clean = needle.trim();
    if (clean.length < 2) return;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const re = new RegExp(escapeRegExp(clean), "i");
    const textNodes: Text[] = [];
    let cur = walker.nextNode();
    while (cur) {
      const parentTag = cur.parentElement?.tagName;
      if (
        parentTag !== "MARK" &&
        parentTag !== "STYLE" &&
        parentTag !== "SCRIPT" &&
        cur.nodeValue &&
        cur.nodeValue.trim().length > 0
      ) {
        textNodes.push(cur as Text);
      }
      cur = walker.nextNode();
    }
    for (const node of textNodes) {
      const val = node.nodeValue ?? "";
      const m = re.exec(val);
      if (!m || m.index < 0) continue;
      const before = val.slice(0, m.index);
      const matched = val.slice(m.index, m.index + m[0].length);
      const after = val.slice(m.index + m[0].length);
      const frag = document.createDocumentFragment();
      if (before) frag.appendChild(document.createTextNode(before));
      const mark = document.createElement("mark");
      mark.className = className;
      if (attrId) mark.setAttribute("data-ebook-ann-id", attrId);
      mark.textContent = matched;
      frag.appendChild(mark);
      if (after) frag.appendChild(document.createTextNode(after));
      node.parentNode?.replaceChild(frag, node);
      break;
    }
  };

  for (const ann of annotations) {
    markQuote(ann.quote, `docrun-book-hl docrun-book-hl-${ann.color || "amber"}`, ann.id);
  }
  if (searchTerm?.trim()) {
    markQuote(searchTerm.trim(), "docrun-book-hl docrun-book-hl-search");
  }
}

function resolveEbookFontFamily(
  override: EbookFontOverride,
  globalStack: string
): string {
  switch (override) {
    case "serif":
      return `"Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", "SimSun", Georgia, serif`;
    case "sans":
      return `"Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
    case "kaiti":
      return `"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "FangSong", serif`;
    case "global":
    default:
      return globalStack;
  }
}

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
  onLookupText?: (text: string) => void;
  onSpeakText?: (text: string, label: string) => void;
  jumpToChapter?: number | null;
  fullscreenReading?: boolean;
  onToggleFullscreenReading?: () => void;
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

function formatReadingTime(secs?: number): string {
  const s = Math.max(0, Math.floor(secs ?? 0));
  if (s < 60) return s > 0 ? "<1分钟" : "";
  const mins = Math.floor(s / 60);
  if (mins < 60) return `已读 ${mins} 分钟`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `已读 ${hrs}h ${remMins}m` : `已读 ${hrs} 小时`;
}

/**
 * Scope original EPUB CSS cleanly inside Shadow DOM:
 * - Maps `html` / `body` selectors to `.ebook-body` so original indents/typography apply cleanly.
 * - Neutralizes fixed-layout traps (`overflow: hidden`, `overflow-y: hidden`, `position: fixed`, `@font-face` res:///) that break scrolling.
 */
function scopeBookCssForShadow(rawCss: string): string {
  return rawCss
    .replace(/<\/style/gi, "")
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
  fontFamily: string;
  marginPreset: EbookMarginPreset;
  readMode: EbookReadMode;
  spreadMode?: boolean;
  viewportWidth: number;
  viewportHeight: number;
}): string {
  const {
    chapter,
    theme,
    fontSize,
    lineHeight,
    fontFamily,
    marginPreset,
    readMode,
    spreadMode = false,
    viewportWidth,
    viewportHeight,
  } = params;
  const pal = THEME_BOOK_COLORS[theme] ?? THEME_BOOK_COLORS.light;
  const isDark = THEME_BY_ID[theme]?.group === "dark";
  const noMotion = theme === "eink";
  const origCss = chapter.styles.map(scopeBookCssForShadow).join("\n");

  const isNarrowPhone = viewportWidth < 640;
  const basePad =
    marginPreset === "compact"
      ? isNarrowPhone
        ? 14
        : 22
      : marginPreset === "wide"
        ? isNarrowPhone
          ? 26
          : 48
        : isNarrowPhone
          ? 18
          : 34;
  // Only reserve extra gutter for E-Ink side buttons on tablet/desktop (>= 640px)
  const padX = noMotion && !isNarrowPhone ? Math.max(basePad, 44) : basePad;
  const twoCol = readMode === "paginated" && spreadMode && viewportWidth >= 900;
  const colW = twoCol
    ? Math.max(240, Math.floor(viewportWidth / 2 - padX * 2))
    : Math.max(220, viewportWidth - padX * 2);
  const colH = Math.max(220, viewportHeight - 36);

  const highlightCss = `
mark.docrun-book-hl {
  border-radius: 3px;
  padding: 0 2px;
  color: inherit;
  cursor: pointer;
}
mark.docrun-book-hl-amber { background: ${isDark ? "rgba(251,191,36,0.28)" : "rgba(251,191,36,0.38)"}; }
mark.docrun-book-hl-sky { background: ${isDark ? "rgba(56,189,248,0.28)" : "rgba(56,189,248,0.32)"}; }
mark.docrun-book-hl-emerald { background: ${isDark ? "rgba(52,211,153,0.28)" : "rgba(52,211,153,0.32)"}; }
mark.docrun-book-hl-rose { background: ${isDark ? "rgba(251,113,133,0.28)" : "rgba(251,113,133,0.32)"}; }
mark.docrun-book-hl-search { background: #fde047; color: #0f172a !important; font-weight: 600; }
`;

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
  margin: 18px 0 !important;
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
  font-family: ${fontFamily};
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
  max-width: ${marginPreset === "wide" ? "660px" : marginPreset === "compact" ? "880px" : "780px"};
  margin: 0 auto !important;
  padding: 18px ${padX}px 28px !important;
  box-sizing: border-box !important;
  background-color: transparent !important;
  color: ${pal.fg} !important;
  font-size: ${fontSize / 16}rem !important;
  line-height: ${lineHeight} !important;
  font-family: ${fontFamily};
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
${highlightCss}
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
  fontFamily: string;
  marginPreset: EbookMarginPreset;
  viewportWidth: number;
  chapterAnnotations: EbookAnnotation[];
  searchHighlight?: string;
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
    selectedText: string,
    clickedAnnId?: string | null
  ) => void;
  onClickBookAnnotation: (annId: string, rect: DOMRect) => void;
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
  fontFamily,
  marginPreset,
  viewportWidth,
  chapterAnnotations,
  searchHighlight,
  showDivider,
  onRegisterBlock,
  onInternalHref,
  onChapterContextMenu,
  onClickBookAnnotation,
}: EbookScrollChapterBlockProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const styleElRef = useRef<HTMLStyleElement | null>(null);
  const onInternalHrefRef = useRef(onInternalHref);
  onInternalHrefRef.current = onInternalHref;
  const onChapterContextMenuRef = useRef(onChapterContextMenu);
  onChapterContextMenuRef.current = onChapterContextMenu;
  const onClickBookAnnotationRef = useRef(onClickBookAnnotation);
  onClickBookAnnotationRef.current = onClickBookAnnotation;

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

  const annSignature = useMemo(
    () =>
      chapterAnnotations.map((a) => `${a.id}:${a.color}:${a.quote}`).join("|"),
    [chapterAnnotations]
  );

  // Mount chapter HTML into its isolated ShadowRoot (sanitized via DOMPurify + saved highlights)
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
      fontFamily,
      marginPreset,
      readMode: "scroll",
      viewportWidth,
      viewportHeight: 800,
    });
    const bodyEl = document.createElement("div");
    bodyEl.className = "ebook-body";
    bodyEl.innerHTML = sanitizeBookChapterHtml(chapter.html);
    applyBookHighlightsToElement(bodyEl, chapterAnnotations, searchHighlight);

    shadow.appendChild(styleEl);
    shadow.appendChild(bodyEl);
    styleElRef.current = styleEl;

    const onShadowClick = (e: Event) => {
      const target = e.target as HTMLElement | null;
      const markEl = target?.closest?.("mark[data-ebook-ann-id]") as HTMLElement | null;
      if (markEl) {
        const sRoot = shadow as ShadowRoot & {
          getSelection?: () => Selection | null;
        };
        const sel =
          sRoot.getSelection?.()?.toString().trim() ||
          window.getSelection()?.toString().trim() ||
          "";
        if (!sel) {
          const annId = markEl.getAttribute("data-ebook-ann-id");
          if (annId) {
            e.preventDefault();
            e.stopPropagation();
            onClickBookAnnotationRef.current(annId, markEl.getBoundingClientRect());
            return;
          }
        }
      }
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
      const target = me.target as HTMLElement | null;
      const clickedAnnId =
        target?.closest?.("mark[data-ebook-ann-id]")?.getAttribute("data-ebook-ann-id") ??
        null;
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
        sel.slice(0, 1200),
        clickedAnnId
      );
    };
    shadow.addEventListener("contextmenu", onShadowContextMenu);

    return () => {
      shadow.removeEventListener("click", onShadowClick);
      shadow.removeEventListener("contextmenu", onShadowContextMenu);
      styleElRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapter.book_id, chapter.chapter_index, chapter.html, annSignature, searchHighlight]);

  // Patch ONLY the <style> element on theme/typography changes — zero scroll reset!
  useEffect(() => {
    const styleEl = styleElRef.current;
    if (!styleEl) return;
    styleEl.textContent = buildShadowBookStyles({
      chapter,
      theme,
      fontSize,
      lineHeight,
      fontFamily,
      marginPreset,
      readMode: "scroll",
      viewportWidth,
      viewportHeight: 800,
    });
  }, [chapter, theme, fontSize, lineHeight, fontFamily, marginPreset, viewportWidth]);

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
  onLookupText,
  onSpeakText,
  jumpToChapter,
  fullscreenReading,
  onToggleFullscreenReading,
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
  const [drawerTab, setDrawerTab] = useState<BookDrawerTab>("toc");
  const [typoSheetOpen, setTypoSheetOpen] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const effectiveChromeHidden = fullscreenReading ?? chromeHidden;
  const doubleTapRef = useRef(createDoubleTapTracker());

  // Bookshelf search & sort
  const [shelfQuery, setShelfQuery] = useState("");
  const [shelfSort, setShelfSort] = useState<ShelfSortKey>("recent");

  // E-book typography preferences (linked to global font by default)
  const appSettings = useDocRunStore((s) => s.settings);
  const [bookFontOverride, setBookFontOverride] = useState<EbookFontOverride>(
    () => {
      if (typeof localStorage === "undefined") return "global";
      const saved = localStorage.getItem("docrun_ebook_font_v1");
      if (
        saved === "global" ||
        saved === "serif" ||
        saved === "sans" ||
        saved === "kaiti"
      ) {
        return saved;
      }
      return "global";
    }
  );
  const [bookMargin, setBookMargin] = useState<EbookMarginPreset>(() => {
    if (typeof localStorage === "undefined") return "normal";
    const saved = localStorage.getItem("docrun_ebook_margin_v1");
    if (saved === "compact" || saved === "normal" || saved === "wide") {
      return saved;
    }
    return "normal";
  });
  const [bookLineHeight, setBookLineHeight] = useState<number>(() => {
    if (typeof localStorage === "undefined") return lineHeight;
    const saved = Number(localStorage.getItem("docrun_ebook_lh_v1"));
    return Number.isFinite(saved) && saved >= 1.3 && saved <= 2.4
      ? saved
      : lineHeight;
  });

  // In-book bookmarks, annotations & full-text search
  const [annotationsState, setAnnotationsState] =
    useState<EbookAnnotationsState>({ bookmarks: [], annotations: [] });
  const [quoteNoteMode, setQuoteNoteMode] = useState(false);
  const [quoteNoteDraft, setQuoteNoteDraft] = useState("");
  const [editingAnnId, setEditingAnnId] = useState<string | null>(null);
  const [editingAnnNote, setEditingAnnNote] = useState("");
  const [bookSearchQuery, setBookSearchQuery] = useState("");
  const [bookSearchHits, setBookSearchHits] = useState<EbookSearchHit[]>([]);
  const [bookSearchBusy, setBookSearchBusy] = useState(false);
  const [activeSearchHighlight, setActiveSearchHighlight] = useState("");
  const [spreadMode, setSpreadMode] = useState<boolean>(() => {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem("docrun_ebook_spread_v1") === "true";
  });
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [sessionReadingSecs, setSessionReadingSecs] = useState(0);

  const resolvedBookFontFamily = useMemo(
    () => resolveEbookFontFamily(bookFontOverride, resolveUiFontStack(appSettings)),
    [bookFontOverride, appSettings]
  );

  const isEink = theme === "eink" || isEinkEdition();
  const einkNavMode = appSettings.einkNavMode;
  const uiZoom = appSettings.uiZoom;
  const einkPaginated = isEink && einkNavMode === "paginated";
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

  // Persist ebook typography preferences
  useEffect(() => {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("docrun_ebook_font_v1", bookFontOverride);
      localStorage.setItem("docrun_ebook_margin_v1", bookMargin);
      localStorage.setItem("docrun_ebook_lh_v1", String(bookLineHeight));
      localStorage.setItem("docrun_ebook_spread_v1", spreadMode ? "true" : "false");
    }
  }, [bookFontOverride, bookMargin, bookLineHeight, spreadMode]);

  // Load PDF Blob URL when opening a PDF document on the bookshelf
  const isPdfBook = activeBook?.format?.toUpperCase() === "PDF";
  useEffect(() => {
    if (!activeBookId || !isPdfBook) {
      setPdfBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setPdfError(null);
      setPdfLoading(false);
      return;
    }
    let cancelled = false;
    let createdUrl: string | null = null;
    setPdfLoading(true);
    setPdfError(null);
    void ebookReadPdfBlobUrl(activeBookId)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        createdUrl = url;
        setPdfBlobUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
      })
      .catch((err) => {
        if (!cancelled) setPdfError(String(err));
      })
      .finally(() => {
        if (!cancelled) setPdfLoading(false);
      });
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [activeBookId, isPdfBook]);

  // Active reading time tracker: increments while book is open & tab visible, flushes every 30s
  useEffect(() => {
    if (!activeBookId) {
      setSessionReadingSecs(0);
      return;
    }
    setSessionReadingSecs(activeBook?.reading_secs ?? 0);
    let pendingSecs = 0;
    const flush = () => {
      if (pendingSecs <= 0) return;
      const delta = pendingSecs;
      pendingSecs = 0;
      const book = activeBookRef.current;
      if (!book) return;
      void ebookUpdateProgress(
        book.id,
        activeChapterIdxRef.current,
        book.current_progress ?? 0,
        delta
      )
        .then((prog) => onBookProgressUpdatedRef.current(prog))
        .catch(() => {});
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        pendingSecs += 1;
        setSessionReadingSecs((prev) => prev + 1);
        if (pendingSecs >= 30) {
          flush();
        }
      }
    }, 1000);
    return () => {
      window.clearInterval(timer);
      flush();
    };
  }, [activeBookId]);

  // Load persisted bookmarks & annotations whenever a book opens
  useEffect(() => {
    if (!activeBookId) {
      setAnnotationsState({ bookmarks: [], annotations: [] });
      setBookSearchQuery("");
      setBookSearchHits([]);
      setActiveSearchHighlight("");
      setTypoSheetOpen(false);
      return;
    }
    let cancelled = false;
    void ebookListAnnotations(activeBookId)
      .then((st) => {
        if (!cancelled) setAnnotationsState(st);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeBookId]);

  const filteredSortedBooks = useMemo(() => {
    const q = shelfQuery.trim().toLowerCase();
    const list = q
      ? books.filter(
          (b) =>
            b.title.toLowerCase().includes(q) ||
            (b.author?.toLowerCase().includes(q) ?? false) ||
            b.format.toLowerCase().includes(q)
        )
      : [...books];
    if (shelfSort === "title") {
      list.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    } else if (shelfSort === "progress") {
      const pct = (b: EbookBookMeta) =>
        b.chapter_count > 0
          ? (b.current_chapter + b.current_progress) / b.chapter_count
          : 0;
      list.sort((a, b) => pct(b) - pct(a));
    } else {
      list.sort(
        (a, b) =>
          (b.last_read_unix || 0) - (a.last_read_unix || 0) ||
          (b.added_at_unix || 0) - (a.added_at_unix || 0)
      );
    }
    return list;
  }, [books, shelfQuery, shelfSort]);

  // Content-aware E-Ink shelf pagination (grid columns, cover size, and UI zoom all vary).
  const shelfViewportRef = useRef<HTMLDivElement | null>(null);
  const shelfPager = useFitPager(
    filteredSortedBooks.length,
    einkPaginated,
    shelfViewportRef,
    `shelf:${shelfQuery}:${shelfSort}`,
    uiZoom
  );

  // Android back gesture: close typography sheet / drawer first, then return from the book to the shelf.
  useBackHandler(
    activeBook !== null && (tocOpen || typoSheetOpen),
    () => {
      setTocOpen(false);
      setTypoSheetOpen(false);
    },
    BackPriority.Panel
  );
  useBackHandler(
    activeBook !== null,
    () => onSelectBook(null),
    BackPriority.Content
  );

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

  // Jump to an external chapter index (e.g. from Global Highlights Hub)
  useEffect(() => {
    if (
      activeBook &&
      !isPdfBook &&
      typeof jumpToChapter === "number" &&
      jumpToChapter >= 0 &&
      jumpToChapter < activeBook.chapter_count &&
      jumpToChapter !== activeChapterIdxRef.current
    ) {
      void loadChapter(activeBook, jumpToChapter, 0, null);
    }
  }, [activeBook, isPdfBook, jumpToChapter, loadChapter]);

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
    if (book.format?.toUpperCase() === "PDF") {
      setLoadedChapters([]);
      setChapterLoading(false);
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
      lineHeight: bookLineHeight,
      fontFamily: resolvedBookFontFamily,
      marginPreset: bookMargin,
      readMode: "paginated",
      spreadMode,
      viewportWidth: viewportSize.w,
      viewportHeight: viewportSize.h,
    });
    shadow.innerHTML = "";
    const styleEl = document.createElement("style");
    styleEl.textContent = css;
    const bodyEl = document.createElement("div");
    bodyEl.className = "ebook-body";
    bodyEl.innerHTML = sanitizeBookChapterHtml(activeChapter.html);
    const chapAnns = annotationsState.annotations.filter(
      (a) => a.chapter_index === activeChapter.chapter_index
    );
    applyBookHighlightsToElement(bodyEl, chapAnns, activeSearchHighlight);
    shadow.appendChild(styleEl);
    shadow.appendChild(bodyEl);

    const onShadowClick = (e: Event) => {
      const target = e.target as HTMLElement | null;
      const markEl = target?.closest?.("mark[data-ebook-ann-id]") as HTMLElement | null;
      if (markEl) {
        const sRoot = shadow as ShadowRoot & {
          getSelection?: () => Selection | null;
        };
        const sel =
          sRoot.getSelection?.()?.toString().trim() ||
          window.getSelection()?.toString().trim() ||
          "";
        if (!sel) {
          const annId = markEl.getAttribute("data-ebook-ann-id");
          if (annId) {
            e.preventDefault();
            e.stopPropagation();
            handleClickBookAnnotationRef.current(annId, markEl.getBoundingClientRect());
            return;
          }
        }
      }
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
      const target = me.target as HTMLElement | null;
      const clickedAnnId =
        target?.closest?.("mark[data-ebook-ann-id]")?.getAttribute("data-ebook-ann-id") ??
        null;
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
        sel.slice(0, 1200),
        clickedAnnId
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
    bookLineHeight,
    resolvedBookFontFamily,
    bookMargin,
    spreadMode,
    annotationsState.annotations,
    activeSearchHighlight,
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

  const [activeBookAnnPopup, setActiveBookAnnPopup] = useState<{
    ann: EbookAnnotation;
    x: number;
    y: number;
  } | null>(null);
  const [activeBookAnnEditing, setActiveBookAnnEditing] = useState(false);
  const [activeBookAnnDraft, setActiveBookAnnDraft] = useState("");
  const activeBookAnnPopupRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActiveBookAnnPopup(null);
    setActiveBookAnnEditing(false);
  }, [activeBookId, activeChapterIdx]);

  useEffect(() => {
    if (!activeBookAnnPopup) return;
    const onDown = (e: MouseEvent) => {
      if (
        activeBookAnnPopupRef.current &&
        activeBookAnnPopupRef.current.contains(e.target as Node)
      ) {
        return;
      }
      setActiveBookAnnPopup(null);
      setActiveBookAnnEditing(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveBookAnnPopup(null);
        setActiveBookAnnEditing(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [activeBookAnnPopup]);

  const handleClickBookAnnotation = useCallback(
    (annId: string, rect: DOMRect) => {
      const ann = annotationsState.annotations.find((a) => a.id === annId);
      if (!ann) return;
      setActiveBookAnnEditing(false);
      setActiveBookAnnDraft(ann.note ?? "");
      setActiveBookAnnPopup({
        ann,
        x: Math.min(Math.max(rect.left + rect.width / 2, 160), window.innerWidth - 160),
        y: Math.max(rect.top - 52, 56),
      });
    },
    [annotationsState.annotations]
  );
  const handleClickBookAnnotationRef = useRef(handleClickBookAnnotation);
  handleClickBookAnnotationRef.current = handleClickBookAnnotation;

  const openEbookContextMenu = useCallback(
    (
      x: number,
      y: number,
      chapTitle: string,
      selText: string,
      clickedAnnId?: string | null
    ) => {
      const book = activeBookRef.current;
      if (!book) return;
      const cur = activeChapterIdxRef.current;
      const quote = selText || selectedQuote;
      const items: ContextMenuItem[] = [];

      if (clickedAnnId) {
        const clickedAnn = annotationsState.annotations.find(
          (a) => a.id === clickedAnnId
        );
        if (clickedAnn) {
          items.push(
            {
              id: "ebook-edit-ann",
              label: clickedAnn.note ? "编辑此批注" : "为此高亮添加批注",
              icon: <Pencil className="h-3.5 w-3.5" />,
              onClick: () => {
                setActiveBookAnnDraft(clickedAnn.note ?? "");
                setActiveBookAnnEditing(true);
                setActiveBookAnnPopup({
                  ann: clickedAnn,
                  x: Math.min(Math.max(x, 160), window.innerWidth - 160),
                  y: Math.max(y - 52, 56),
                });
              },
            },
            {
              id: "ebook-del-ann",
              label: "删除此高亮 / 批注",
              icon: <Trash2 className="h-3.5 w-3.5" />,
              danger: true,
              dividerAfter: true,
              onClick: () => {
                void ebookDeleteAnnotation(book.id, clickedAnn.id)
                  .then((st) => {
                    setAnnotationsState(st);
                    setActiveBookAnnPopup(null);
                  })
                  .catch(() => {});
              },
            }
          );
        }
      }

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
      annotationsState.annotations,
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
      ? filteredSortedBooks.slice(shelfPager.start, shelfPager.end)
      : filteredSortedBooks;
    const cycleShelfSort = () => {
      setShelfSort((prev) =>
        prev === "recent" ? "progress" : prev === "progress" ? "title" : "recent"
      );
    };
    const shelfSortLabel =
      shelfSort === "recent"
        ? "最近阅读"
        : shelfSort === "progress"
          ? "按进度"
          : "按书名";
    return (
      <div className="docrun-view-enter flex min-h-0 flex-1 flex-col bg-slate-950">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/60 px-3 py-2.5 sm:px-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <BookOpen className="h-4 w-4 shrink-0 text-emerald-400" />
            <span className="truncate text-xs font-semibold text-slate-200">
              电子书架（{books.length} 本）
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isEink && <EinkNavModeToggle compact />}
            <button
              type="button"
              disabled={loading}
              onClick={() => void onImportBook()}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-emerald-500/20 px-2.5 py-1 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/35 transition hover:bg-emerald-500/30 disabled:opacity-40"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <BookPlus className="h-3.5 w-3.5" />
              )}
              <span>导入图书</span>
            </button>
          </div>
        </div>

        {/* Bookshelf Search & Sort Bar */}
        {books.length > 0 && (
          <div className="flex items-center gap-2 border-b border-slate-800/70 bg-slate-950/80 px-3 py-2 sm:px-3.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <input
                type="text"
                value={shelfQuery}
                onChange={(e) => setShelfQuery(e.target.value)}
                placeholder="搜索书名、作者或格式..."
                className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
              />
              {shelfQuery && (
                <button
                  type="button"
                  onClick={() => setShelfQuery("")}
                  className="rounded p-0.5 text-slate-400 hover:text-slate-200"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={cycleShelfSort}
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300"
              title="切换书架排序方式"
            >
              <ArrowUpDown className="h-3 w-3" />
              <span>{shelfSortLabel}</span>
            </button>
          </div>
        )}

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          ref={shelfViewportRef}
          onWheel={(e) => {
            if (!einkPaginated || !shelfPager.paged) return;
            if (Math.abs(e.deltaY) < 12) return;
            const now = Date.now();
            if (now - wheelCooldownRef.current < 160) return;
            wheelCooldownRef.current = now;
            shelfPager.step(e.deltaY > 0 ? 1 : -1);
          }}
          className={`min-h-0 flex-1 ${
            einkPaginated
              ? `overflow-hidden py-3 ${filteredSortedBooks.length > 1 ? "px-3 sm:px-10" : "px-3"}`
              : "overflow-y-auto p-3 sm:p-3.5"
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
                  ? "水墨翻页模式：支持 EPUB / AZW3 / MOBI / TXT / CBZ 漫画与 PDF 原版排版，无动画、无滚动残影，支持点击边缘、音量键与方向键瞬时翻页。"
                  : "直接支持 EPUB / AZW3 / MOBI / TXT 自动分章 / CBZ 漫画与 PDF 文档，按章瞬间加载，支持跨章节无缝滚动、宽屏双栏对开、书签批注、书内全文搜索与阅读时长统计。"}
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
          ) : filteredSortedBooks.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              未找到匹配 “{shelfQuery}” 的图书
            </div>
          ) : (
            <div
              ref={shelfPager.listRef}
              className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-2 xl:grid-cols-3"
            >
              {displayedBooks.map((book, idx) => {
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
                    {...shelfPager.itemProps(idx)}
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
                              {book.format === "PDF"
                                ? formatFileSize(book.file_size)
                                : `第 ${book.current_chapter + 1}/${book.chapter_count} 章`}
                            </span>
                            <span>
                              {formatReadingTime(book.reading_secs) || `${overallPct}%`}
                            </span>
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
                        if (!window.confirm(`确定将《${book.title}》移出书架吗？`)) {
                          return;
                        }
                        for (const key of Array.from(chapterCacheRef.current.keys())) {
                          if (key.startsWith(`${book.id}:`)) {
                            chapterCacheRef.current.delete(key);
                          }
                        }
                        void ebookDeleteBook(book.id)
                          .then(() => onRefreshBooks())
                          .catch(() => {});
                      }}
                      className="absolute right-1.5 top-1.5 rounded-md bg-black/60 p-1.5 text-slate-300 opacity-80 backdrop-blur-sm transition hover:bg-rose-500/80 hover:text-white sm:p-1 sm:opacity-0 sm:group-hover:opacity-100"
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
        {einkPaginated && shelfPager.paged && (
          <EinkSidePageButtons
            canPrev={shelfPager.canPrev}
            canNext={shelfPager.canNext}
            onPrev={shelfPager.prev}
            onNext={shelfPager.next}
          />
        )}
        </div>
        {einkPaginated && filteredSortedBooks.length > 0 && (
          <div className="flex shrink-0 items-center justify-between border-t border-slate-800 bg-slate-900 px-3.5 py-2 text-xs text-slate-200">
            <button
              type="button"
              disabled={!shelfPager.canPrev}
              onClick={shelfPager.prev}
              className="inline-flex min-h-[34px] items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>上一页</span>
            </button>
            <span className="font-mono text-[11px]">
              第 {shelfPager.page + 1} / {shelfPager.totalPages} 页
            </span>
            <button
              type="button"
              disabled={!shelfPager.canNext}
              onClick={shelfPager.next}
              className="inline-flex min-h-[34px] items-center gap-1 rounded border border-slate-700 px-3 py-1 font-medium disabled:opacity-35"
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

  const currentProgressRatio =
    readMode === "paginated"
      ? pageInfo.total <= 1
        ? 0
        : (pageInfo.page - 1) / (pageInfo.total - 1)
      : scrollPct / 100;

  const existingBookmarkHere = annotationsState.bookmarks.find(
    (b) =>
      b.chapter_index === curIdx &&
      Math.abs(b.progress - currentProgressRatio) < 0.05
  );

  const handleToggleCurrentBookmark = async () => {
    if (!activeBook) return;
    try {
      if (existingBookmarkHere) {
        const next = await ebookDeleteBookmark(
          activeBook.id,
          existingBookmarkHere.id
        );
        setAnnotationsState(next);
      } else {
        const excerpt =
          selectedQuote ||
          activeChapter?.title ||
          `第 ${curIdx + 1} 章 (${Math.round(currentProgressRatio * 100)}%)`;
        const next = await ebookAddBookmark({
          bookId: activeBook.id,
          chapterIndex: curIdx,
          chapterTitle: activeChapter?.title || `第 ${curIdx + 1} 章`,
          progress: currentProgressRatio,
          excerpt,
        });
        setAnnotationsState(next);
      }
    } catch {
      // ignore
    }
  };

  const handleSaveBookHighlight = async (
    color: "amber" | "sky" | "emerald" | "rose",
    noteText = "",
    alsoQuoteToNote = false
  ) => {
    if (!activeBook || !selectedQuote.trim()) return;
    const quote = selectedQuote.trim();
    const chapTitle = activeChapter?.title || `第 ${curIdx + 1} 章`;
    try {
      const next = await ebookAddAnnotation({
        bookId: activeBook.id,
        chapterIndex: curIdx,
        chapterTitle: chapTitle,
        quote,
        note: noteText.trim(),
        color,
      });
      setAnnotationsState(next);
    } catch {
      // ignore
    }
    if (alsoQuoteToNote) {
      const noteLine = noteText.trim() ? `\n> 批注：${noteText.trim()}` : "";
      const citation = `\n> ${quote.replace(/\n+/g, "\n> ")}${noteLine}\n> —— 《${activeBook.title}》· ${chapTitle}\n`;
      onAppendQuoteToNote(citation);
    }
    setSelectedQuote("");
    setQuoteNoteMode(false);
    setQuoteNoteDraft("");
    window.getSelection()?.removeAllRanges();
  };

  const handleRunBookSearch = async () => {
    if (!activeBook || !bookSearchQuery.trim()) {
      setBookSearchHits([]);
      setActiveSearchHighlight("");
      return;
    }
    setBookSearchBusy(true);
    try {
      const hits = await ebookSearchText(activeBook.id, bookSearchQuery.trim());
      setBookSearchHits(hits);
    } catch {
      setBookSearchHits([]);
    } finally {
      setBookSearchBusy(false);
    }
  };

  const openDrawer = (tab: BookDrawerTab) => {
    setTypoSheetOpen(false);
    setDrawerTab(tab);
    setTocOpen(true);
  };

  const totalBookmarksAndNotes =
    annotationsState.bookmarks.length + annotationsState.annotations.length;

  return (
    <div className="docrun-view-enter relative flex min-h-0 flex-1 flex-col bg-slate-950">
      {/* Top Book Control Bar: Uncluttered on Mobile (Back + Full Title + Bookmark + Search + Aa), Rich on Desktop */}
      <div
        className={`${
          effectiveChromeHidden ? "hidden" : "flex"
        } items-center justify-between gap-1.5 border-b border-slate-800/80 bg-slate-900/85 px-2.5 py-1.5 text-[11px]`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelectBook(null)}
            className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300 lg:min-h-0"
            title="返回书架"
          >
            <ArrowLeft className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
            <span className="hidden sm:inline">书架</span>
          </button>
          <button
            type="button"
            onClick={() =>
              tocOpen && drawerTab === "toc" ? setTocOpen(false) : openDrawer("toc")
            }
            className={`hidden shrink-0 items-center gap-1 rounded-md border px-2 py-1 transition lg:inline-flex ${
              tocOpen && drawerTab === "toc"
                ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-sky-500/40"
            }`}
            title="章节目录"
          >
            <ListTree className="h-3 w-3" />
            <span>目录</span>
          </button>
          <span
            className="min-w-0 flex-1 truncate text-xs font-medium text-slate-200 lg:text-[11px]"
            title={`${activeBook.title} · ${activeChapter?.title ?? ""}`}
          >
            {activeChapter?.title || activeBook.title}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {/* Quick Bookmark Toggle */}
          <button
            type="button"
            onClick={() => void handleToggleCurrentBookmark()}
            className={`inline-flex min-h-[32px] items-center justify-center rounded-md border px-2 py-1 transition lg:min-h-0 ${
              existingBookmarkHere
                ? "border-amber-500/50 bg-amber-500/20 text-amber-300"
                : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-amber-500/40 hover:text-amber-300"
            }`}
            title={existingBookmarkHere ? "移除当前位置书签" : "在此位置添加书签"}
          >
            {existingBookmarkHere ? (
              <BookmarkCheck className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
            ) : (
              <Bookmark className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
            )}
          </button>

          {/* TTS Read-Aloud Current Chapter */}
          {onSpeakText && !isPdfBook && activeChapter && (
            <button
              type="button"
              onClick={() => {
                const div = document.createElement("div");
                div.innerHTML = activeChapter.html;
                const plain = (div.textContent ?? "").replace(/\s+/g, " ").trim();
                if (plain) {
                  onSpeakText(
                    plain,
                    `${activeBook.title} · ${activeChapter.title || `第 ${curIdx + 1} 章`}`
                  );
                }
              }}
              className="inline-flex min-h-[32px] items-center justify-center rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300 lg:min-h-0"
              title="语音朗读本章 (TTS)"
            >
              <Volume2 className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
            </button>
          )}

          {/* In-Book Search */}
          <button
            type="button"
            onClick={() => openDrawer("search")}
            className={`inline-flex min-h-[32px] items-center justify-center rounded-md border px-2 py-1 transition lg:min-h-0 ${
              tocOpen && drawerTab === "search"
                ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
            }`}
            title="书内全文搜索"
          >
            <Search className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
          </button>

          {/* Desktop Annotations shortcut */}
          <button
            type="button"
            onClick={() => openDrawer("annotations")}
            className={`hidden shrink-0 items-center gap-1 rounded-md border px-2 py-1 transition lg:inline-flex ${
              tocOpen && drawerTab === "annotations"
                ? "border-amber-500/50 bg-amber-500/20 text-amber-300"
                : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-amber-500/40"
            }`}
            title="书签与高亮批注"
          >
            <span>批注</span>
            {totalBookmarksAndNotes > 0 && (
              <span className="rounded-full bg-amber-500/25 px-1 font-mono text-[10px] text-amber-300">
                {totalBookmarksAndNotes}
              </span>
            )}
          </button>

          {/* Typography & Reading Mode Sheet Trigger */}
          <button
            type="button"
            onClick={() => {
              setTocOpen(false);
              setTypoSheetOpen((v) => !v);
            }}
            className={`inline-flex min-h-[32px] items-center gap-1 rounded-md border px-2 py-1 font-medium transition lg:min-h-0 ${
              typoSheetOpen
                ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-sky-500/40 hover:text-sky-300"
            }`}
            title="排版、字体、边距与阅读模式设置"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 lg:h-3 lg:w-3" />
            <span>Aa</span>
          </button>

          {/* Desktop Auto-scroll & Scroll/Paginated Direct Toggles */}
          {readMode === "scroll" && !isNoMotionMode() && (
            <div className="hidden items-center rounded-md border border-slate-800 bg-slate-950/70 p-0.5 lg:flex">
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

          <div className="hidden lg:flex">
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
          onScroll={() => {
            doubleTapRef.current.reset();
            handleContinuousScroll();
          }}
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
                doubleTapRef.current.reset();
                handleTurnPage(dx < 0 ? 1 : -1);
              }
            } else if (dy > 48 && e.currentTarget.scrollTop <= 24) {
              doubleTapRef.current.reset();
              void prependPrevChapter();
            }
          }}
          onClick={(e) => {
            // PdfReaderView manages its own double-tap fullscreen handler.
            if (isPdfBook) return;
            if (isDoubleTapExcludedTarget(e.target)) return;
            if (typoSheetOpen) {
              doubleTapRef.current.reset();
              setTypoSheetOpen(false);
              return;
            }
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
            if (readMode === "paginated") {
              if (relX < 0.28) {
                doubleTapRef.current.reset();
                handleTurnPage(-1);
                return;
              }
              if (relX > 0.72) {
                doubleTapRef.current.reset();
                handleTurnPage(1);
                return;
              }
            }
            if (!isDoubleTapFullscreenContext()) return;
            const pending = doubleTapRef.current.isPending();
            const sel = window.getSelection()?.toString().trim();
            if (!pending && (selectedQuote || sel)) {
              doubleTapRef.current.reset();
              return;
            }
            if (doubleTapRef.current.recordTap(e.clientX, e.clientY)) {
              e.preventDefault();
              setSelectedQuote("");
              setQuoteNoteMode(false);
              clearDoubleTapArtifacts();
              if (onToggleFullscreenReading) {
                onToggleFullscreenReading();
              } else {
                setChromeHidden((v) => !v);
              }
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
          {isPdfBook ? (
            <div className="flex h-full w-full flex-col bg-slate-950">
              {pdfLoading ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  <span>正在载入 PDF 文档...</span>
                </div>
              ) : pdfError ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-rose-300">
                  <span>无法加载 PDF：{pdfError}</span>
                </div>
              ) : pdfBlobUrl ? (
                <Suspense
                  fallback={
                    <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
                      <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                      <span>正在加载 PDF.js 原生阅读器...</span>
                    </div>
                  }
                >
                  <PdfReaderView
                    book={activeBook}
                    pdfBlobUrl={pdfBlobUrl}
                    theme={theme}
                    isEink={isEink}
                    sessionReadingSecs={sessionReadingSecs}
                    annotationsState={annotationsState}
                    onAnnotationsChanged={setAnnotationsState}
                    onBookProgressUpdated={onBookProgressUpdated}
                    onAppendQuoteToNote={onAppendQuoteToNote}
                    onLookupText={onLookupText}
                    onSpeakText={onSpeakText}
                    jumpToPage={
                      typeof jumpToChapter === "number" ? jumpToChapter + 1 : null
                    }
                    fullscreenReading={effectiveChromeHidden}
                    onToggleFullscreenReading={
                      onToggleFullscreenReading ??
                      (() => setChromeHidden((v) => !v))
                    }
                  />
                </Suspense>
              ) : null}
            </div>
          ) : readMode === "scroll" ? (
            <>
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

              {loadedChapters.map((chap, idx) => (
                <EbookScrollChapterBlock
                  key={`${chap.book_id}:${chap.chapter_index}`}
                  chapter={chap}
                  theme={theme}
                  fontSize={fontSize}
                  lineHeight={bookLineHeight}
                  fontFamily={resolvedBookFontFamily}
                  marginPreset={bookMargin}
                  viewportWidth={viewportSize.w}
                  chapterAnnotations={annotationsState.annotations.filter(
                    (a) => a.chapter_index === chap.chapter_index
                  )}
                  searchHighlight={activeSearchHighlight}
                  showDivider={idx > 0}
                  onRegisterBlock={registerScrollBlock}
                  onInternalHref={handleInternalHref}
                  onChapterContextMenu={openEbookContextMenu}
                  onClickBookAnnotation={handleClickBookAnnotation}
                />
              ))}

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

        {/* Dedicated Left/Right Side Page-Turn Buttons for E-Ink Paginated Mode (tablet/desktop only) */}
        {einkPaginated && !effectiveChromeHidden && (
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

        {/* Mobile-Safe Bottom Floating Selection Bar (In-Book Highlight / Note / Quote to Markdown) */}
        {selectedQuote && (
          <div className="docrun-popover absolute inset-x-2 bottom-2 z-30 mx-auto max-w-lg rounded-2xl border border-slate-700/90 p-2.5 shadow-xl backdrop-blur">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {(
                  [
                    ["amber", "bg-amber-400", "琥珀黄高亮"],
                    ["sky", "bg-sky-400", "天空蓝高亮"],
                    ["emerald", "bg-emerald-400", "翡翠绿高亮"],
                    ["rose", "bg-rose-400", "玫瑰红高亮"],
                  ] as const
                ).map(([color, dot, label]) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => void handleSaveBookHighlight(color, "", false)}
                    className={`h-6 w-6 rounded-full ${dot} ring-2 ring-transparent transition hover:scale-110 active:ring-white`}
                    title={label}
                  />
                ))}
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setQuoteNoteMode((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500/15 px-2.5 py-1.5 font-medium text-amber-300 ring-1 ring-amber-500/35 hover:bg-amber-500/25"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  <span>写批注</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveBookHighlight("amber", "", true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 px-2.5 py-1.5 font-medium text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"
                >
                  <Quote className="h-3.5 w-3.5" />
                  <span>摘录笔记</span>
                </button>
                {onLookupText && (
                  <button
                    type="button"
                    onClick={() => {
                      onLookupText(selectedQuote);
                      setSelectedQuote("");
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-500/15 px-2.5 py-1.5 font-medium text-sky-300 ring-1 ring-sky-500/35 hover:bg-sky-500/25"
                    title="查词 / 翻译"
                  >
                    <Languages className="h-3.5 w-3.5" />
                    <span>翻译</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedQuote("");
                    setQuoteNoteMode(false);
                    setQuoteNoteDraft("");
                  }}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                  title="取消选择"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            {quoteNoteMode && (
              <div className="mt-2 flex items-center gap-1.5 border-t border-slate-800 pt-2">
                <input
                  type="text"
                  autoFocus
                  value={quoteNoteDraft}
                  onChange={(e) => setQuoteNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") {
                      void handleSaveBookHighlight("amber", quoteNoteDraft, false);
                    } else if (e.key === "Escape") {
                      setQuoteNoteMode(false);
                    }
                  }}
                  placeholder="写下这段书摘的批注想法..."
                  className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() =>
                    void handleSaveBookHighlight("amber", quoteNoteDraft, false)
                  }
                  className="shrink-0 rounded-lg bg-sky-500/20 px-2.5 py-1.5 text-xs font-medium text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/30"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleSaveBookHighlight("amber", quoteNoteDraft, true)
                  }
                  className="shrink-0 rounded-lg bg-emerald-500/20 px-2.5 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"
                >
                  存并摘录
                </button>
              </div>
            )}
          </div>
        )}

        {/* Typography & Layout Bottom Sheet (Mobile-First, Zero Cramping) */}
        {typoSheetOpen && (
          <div
            className={`absolute inset-0 z-30 flex items-end justify-center ${
              isEink ? "bg-transparent" : "bg-black/40"
            }`}
            onClick={() => setTypoSheetOpen(false)}
          >
            <div
              className="docrun-popover w-full max-w-lg rounded-t-2xl border-t border-slate-700/80 p-4 text-xs shadow-2xl sm:mb-4 sm:rounded-2xl sm:border"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-3 flex items-center justify-between">
                <span className="font-semibold text-slate-100">
                  电子书排版与阅读设置
                </span>
                <button
                  type="button"
                  onClick={() => setTypoSheetOpen(false)}
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-3">
                {/* Font size */}
                {onFontSizeChange && (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-slate-400">字号大小</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onFontSizeChange(Math.max(12, fontSize - 1))}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-800"
                      >
                        A-
                      </button>
                      <span className="w-10 text-center font-mono text-slate-200">
                        {fontSize}px
                      </span>
                      <button
                        type="button"
                        onClick={() => onFontSizeChange(Math.min(28, fontSize + 1))}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-800"
                      >
                        A+
                      </button>
                    </div>
                  </div>
                )}

                {/* Line height */}
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">行距</span>
                  <div className="flex items-center gap-1.5">
                    {[1.5, 1.75, 2.0, 2.2].map((lh) => (
                      <button
                        key={lh}
                        type="button"
                        onClick={() => setBookLineHeight(lh)}
                        className={`rounded-lg border px-2.5 py-1 font-mono transition ${
                          Math.abs(bookLineHeight - lh) < 0.05
                            ? "border-sky-500/60 bg-sky-500/20 text-sky-300"
                            : "border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {lh}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Page margins */}
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">页边距</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ["compact", "紧凑"],
                        ["normal", "适中"],
                        ["wide", "宽留白"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setBookMargin(id)}
                        className={`rounded-lg border px-2.5 py-1 transition ${
                          bookMargin === id
                            ? "border-sky-500/60 bg-sky-500/20 text-sky-300"
                            : "border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Font family (defaults to Global Font setting!) */}
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">正文字体</span>
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        ["global", "全局"],
                        ["serif", "宋体"],
                        ["sans", "黑体"],
                        ["kaiti", "楷体"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setBookFontOverride(id)}
                        className={`rounded-lg border px-2 py-1 transition ${
                          bookFontOverride === id
                            ? "border-sky-500/60 bg-sky-500/20 text-sky-300"
                            : "border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Reading Mode + Dual-Column Spread + Auto-scroll */}
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">翻页方式</span>
                  {isEink ? (
                    <EinkNavModeToggle compact />
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setReadMode("scroll")}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 transition ${
                          readMode === "scroll"
                            ? "border-sky-500/60 bg-sky-500/20 text-sky-300"
                            : "border-slate-800 bg-slate-950/70 text-slate-400"
                        }`}
                      >
                        <ScrollText className="h-3.5 w-3.5" />
                        <span>连续滚动</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setReadMode("paginated")}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 transition ${
                          readMode === "paginated"
                            ? "border-sky-500/60 bg-sky-500/20 text-sky-300"
                            : "border-slate-800 bg-slate-950/70 text-slate-400"
                        }`}
                      >
                        <Columns2 className="h-3.5 w-3.5" />
                        <span>左右翻页</span>
                      </button>
                    </div>
                  )}
                </div>

                {readMode === "paginated" && viewportSize.w >= 900 && (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-slate-400">宽屏栏数</span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSpreadMode(false)}
                        className={`rounded-lg border px-2.5 py-1 transition ${
                          !spreadMode
                            ? "border-sky-500/60 bg-sky-500/20 text-sky-300"
                            : "border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        单栏
                      </button>
                      <button
                        type="button"
                        onClick={() => setSpreadMode(true)}
                        className={`rounded-lg border px-2.5 py-1 transition ${
                          spreadMode
                            ? "border-sky-500/60 bg-sky-500/20 text-sky-300"
                            : "border-slate-800 bg-slate-950/70 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        双栏对开
                      </button>
                    </div>
                  </div>
                )}

                {readMode === "scroll" && !isNoMotionMode() && (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-slate-400">自动滚屏</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setAutoScrollOn((v) => !v)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 ${
                          autoScrollOn
                            ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-300"
                            : "border-slate-800 bg-slate-950/70 text-slate-300"
                        }`}
                      >
                        {autoScrollOn ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                        <span>{autoScrollOn ? "暂停" : "开启"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setAutoScrollSpeed((s) =>
                            s >= 140 ? 28 : s >= 96 ? 140 : s >= 64 ? 96 : s >= 48 ? 64 : 48
                          )
                        }
                        className="rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1 font-mono text-slate-300"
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
                    </div>
                  </div>
                )}

                {/* Quick Jump Row */}
                <div className="grid grid-cols-3 gap-2 border-t border-slate-800 pt-3">
                  <button
                    type="button"
                    onClick={() => openDrawer("toc")}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 py-2 text-slate-200 hover:border-sky-500/40"
                  >
                    <ListTree className="h-3.5 w-3.5 text-sky-400" />
                    <span>目录</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openDrawer("annotations")}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 py-2 text-slate-200 hover:border-amber-500/40"
                  >
                    <Bookmark className="h-3.5 w-3.5 text-amber-400" />
                    <span>批注 ({totalBookmarksAndNotes})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openDrawer("search")}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 py-2 text-slate-200 hover:border-emerald-500/40"
                  >
                    <Search className="h-3.5 w-3.5 text-emerald-400" />
                    <span>书内搜索</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Non-destructive Loading Overlay */}
        {chapterLoading && (
          <div
            className={`pointer-events-none absolute inset-0 z-20 flex items-center justify-center ${
              isEink ? "" : "backdrop-blur-[1px]"
            }`}
            style={{ backgroundColor: isEink ? pal.bg : `${pal.bg}cc` }}
          >
            <div className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 bg-slate-900/90 px-3.5 py-2 text-xs text-slate-200 shadow-lg">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
              <span>正在加载章节...</span>
            </div>
          </div>
        )}

        {/* 3-Tab Book Drawer: TOC | Bookmarks & Highlights | In-Book Full-Text Search */}
        {tocOpen && (
          <div
            className={`absolute inset-0 z-30 flex ${
              theme === "eink"
                ? "bg-transparent"
                : "docrun-modal-backdrop bg-black/45 backdrop-blur-[1px]"
            }`}
            onClick={() => setTocOpen(false)}
          >
            <div
              className={`docrun-popover flex h-full w-80 max-w-[88%] flex-col ${
                theme === "eink"
                  ? "border-r-2 border-slate-700 bg-slate-950"
                  : "docrun-drawer-slide-in border-r border-slate-700/80 shadow-2xl"
              }`}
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
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Drawer Tab Switcher */}
              <div className="grid grid-cols-3 gap-1 border-b border-slate-800 bg-slate-900/60 p-1.5 text-[11px]">
                {(
                  [
                    ["toc", "目录"],
                    ["annotations", `批注 (${totalBookmarksAndNotes})`],
                    ["search", "搜索"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setDrawerTab(id)}
                    className={`rounded-md py-1.5 font-medium transition ${
                      drawerTab === id
                        ? "bg-sky-500/20 text-sky-300"
                        : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {drawerTab === "toc" ? (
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
              ) : drawerTab === "annotations" ? (
                <div className="flex-1 space-y-4 overflow-y-auto p-3 text-xs">
                  {/* Bookmarks Section */}
                  <div>
                    <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-slate-400">
                      <span>书签 ({annotationsState.bookmarks.length})</span>
                      <button
                        type="button"
                        onClick={() => void handleToggleCurrentBookmark()}
                        className="text-amber-300 hover:underline"
                      >
                        {existingBookmarkHere ? "移除当前书签" : "+ 标记当前位置"}
                      </button>
                    </div>
                    {annotationsState.bookmarks.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-slate-800 py-3 text-center text-[11px] text-slate-500">
                        暂无书签，点右上角书签图标即可记录阅读位置
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {annotationsState.bookmarks.map((bm) => (
                          <div
                            key={bm.id}
                            className="flex items-start justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setTocOpen(false);
                                void loadChapter(
                                  activeBook,
                                  bm.chapter_index,
                                  bm.progress
                                );
                              }}
                              className="min-w-0 flex-1 text-left"
                            >
                              <div className="truncate font-medium text-amber-200">
                                {bm.chapter_title || `第 ${bm.chapter_index + 1} 章`}
                              </div>
                              <div className="mt-0.5 line-clamp-2 text-[11px] text-slate-400">
                                {bm.excerpt} · {Math.round(bm.progress * 100)}%
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void ebookDeleteBookmark(activeBook.id, bm.id)
                                  .then(setAnnotationsState)
                                  .catch(() => {})
                              }
                              className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                              title="删除书签"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Highlights & Notes Section */}
                  <div>
                    <div className="mb-2 text-[11px] font-semibold text-slate-400">
                      书内高亮与批注 ({annotationsState.annotations.length})
                    </div>
                    {annotationsState.annotations.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-slate-800 py-3 text-center text-[11px] text-slate-500">
                        在正文中选中文字，即可一键划线、写批注或摘录到笔记
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {annotationsState.annotations.map((ann) => (
                          <div
                            key={ann.id}
                            className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setTocOpen(false);
                                void loadChapter(activeBook, ann.chapter_index, 0);
                              }}
                              className="block w-full text-left"
                            >
                              <div className="mb-1 flex items-center gap-1.5 text-[10px] text-slate-500">
                                <span
                                  className={`h-2 w-2 rounded-full ${
                                    ann.color === "sky"
                                      ? "bg-sky-400"
                                      : ann.color === "emerald"
                                        ? "bg-emerald-400"
                                        : ann.color === "rose"
                                          ? "bg-rose-400"
                                          : "bg-amber-400"
                                  }`}
                                />
                                <span className="truncate">
                                  {ann.chapter_title || `第 ${ann.chapter_index + 1} 章`}
                                </span>
                              </div>
                              <div className="line-clamp-3 leading-relaxed text-slate-200">
                                “{ann.quote}”
                              </div>
                            </button>

                            {editingAnnId === ann.id ? (
                              <div className="mt-2 flex items-center gap-1.5">
                                <input
                                  type="text"
                                  autoFocus
                                  value={editingAnnNote}
                                  onChange={(e) => setEditingAnnNote(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing) return;
                                    if (e.key === "Enter") {
                                      void ebookUpdateAnnotationNote(
                                        activeBook.id,
                                        ann.id,
                                        editingAnnNote
                                      )
                                        .then((st) => {
                                          setAnnotationsState(st);
                                          setEditingAnnId(null);
                                        })
                                        .catch(() => {});
                                    } else if (e.key === "Escape") {
                                      setEditingAnnId(null);
                                    }
                                  }}
                                  className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100 focus:border-sky-500 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    void ebookUpdateAnnotationNote(
                                      activeBook.id,
                                      ann.id,
                                      editingAnnNote
                                    )
                                      .then((st) => {
                                        setAnnotationsState(st);
                                        setEditingAnnId(null);
                                      })
                                      .catch(() => {})
                                  }
                                  className="rounded bg-sky-500/20 p-1 text-sky-300"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : (
                              ann.note && (
                                <p className="mt-1.5 rounded bg-slate-950/70 px-2 py-1 text-[11px] text-amber-200/90">
                                  {ann.note}
                                </p>
                              )
                            )}

                            <div className="mt-2 flex items-center justify-end gap-2 text-[10px] text-slate-400">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingAnnId(ann.id);
                                  setEditingAnnNote(ann.note);
                                }}
                                className="inline-flex items-center gap-0.5 hover:text-sky-300"
                              >
                                <Pencil className="h-3 w-3" />
                                <span>批注</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const noteLine = ann.note
                                    ? `\n> 批注：${ann.note}`
                                    : "";
                                  onAppendQuoteToNote(
                                    `\n> ${ann.quote.replace(/\n+/g, "\n> ")}${noteLine}\n> —— 《${activeBook.title}》· ${ann.chapter_title || `第 ${ann.chapter_index + 1} 章`}\n`
                                  );
                                }}
                                className="inline-flex items-center gap-0.5 hover:text-emerald-300"
                              >
                                <Quote className="h-3 w-3" />
                                <span>摘录</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void ebookDeleteAnnotation(activeBook.id, ann.id)
                                    .then(setAnnotationsState)
                                    .catch(() => {})
                                }
                                className="inline-flex items-center gap-0.5 hover:text-rose-400"
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>删除</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                /* In-Book Full-Text Search Tab */
                <div className="flex min-h-0 flex-1 flex-col">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleRunBookSearch();
                    }}
                    className="flex items-center gap-1.5 border-b border-slate-800 p-2.5"
                  >
                    <input
                      type="text"
                      value={bookSearchQuery}
                      onChange={(e) => setBookSearchQuery(e.target.value)}
                      placeholder="输入关键词检索全书章节..."
                      className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={bookSearchBusy || !bookSearchQuery.trim()}
                      className="shrink-0 rounded-lg bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-300 ring-1 ring-sky-500/35 hover:bg-sky-500/30 disabled:opacity-40"
                    >
                      {bookSearchBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        "搜索"
                      )}
                    </button>
                  </form>
                  <div className="flex-1 overflow-y-auto p-2 text-xs">
                    {activeSearchHighlight && (
                      <div className="mb-2 flex items-center justify-between rounded-md bg-amber-500/15 px-2.5 py-1 text-[11px] text-amber-200">
                        <span className="truncate">
                          高亮关键词：{activeSearchHighlight}
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveSearchHighlight("")}
                          className="shrink-0 text-amber-300 underline"
                        >
                          清除
                        </button>
                      </div>
                    )}
                    {bookSearchHits.length === 0 ? (
                      <div className="py-10 text-center text-[11px] text-slate-500">
                        {bookSearchBusy
                          ? "正在扫描全书章节..."
                          : bookSearchQuery.trim()
                            ? "未找到匹配的章节内容，点击「搜索」执行检索"
                            : "支持中英文跨章节全文检索"}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="px-1 text-[10px] text-slate-500">
                          共在 {bookSearchHits.length} 个章节中找到匹配
                        </div>
                        {bookSearchHits.map((hit) => (
                          <button
                            key={hit.chapter_index}
                            type="button"
                            onClick={() => {
                              setActiveSearchHighlight(bookSearchQuery.trim());
                              setTocOpen(false);
                              void loadChapter(activeBook, hit.chapter_index, 0);
                            }}
                            className="block w-full rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-left transition hover:border-sky-500/40"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-medium text-sky-300">
                                {hit.chapter_title || `第 ${hit.chapter_index + 1} 章`}
                              </span>
                              <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                                {hit.match_count} 处
                              </span>
                            </div>
                            <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                              {hit.snippet}
                            </p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Chapter & Page Navigation Footer */}
      <div
        className={`${
          effectiveChromeHidden ? "hidden" : "flex"
        } items-center justify-between border-t border-slate-800/80 bg-slate-900/85 px-2.5 py-1.5 text-[11px] text-slate-400`}
      >
        <button
          type="button"
          disabled={chapterLoading || (readMode === "scroll" && curIdx <= 0)}
          onClick={() => handleTurnPage(-1)}
          className="inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 py-1 text-slate-300 transition hover:bg-slate-800 disabled:opacity-35 lg:min-h-0"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          <span>{readMode === "paginated" ? "上一页" : "上一章"}</span>
        </button>

        <button
          type="button"
          onClick={() => openDrawer("toc")}
          className="inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 py-1 font-mono text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-slate-100 lg:min-h-0"
          title="点击打开章节目录 / 书签 / 搜索"
        >
          <ListTree className="h-3 w-3 text-sky-400 lg:hidden" />
          <span>
            {curIdx + 1}/{activeBook.chapter_count} 章
            {readMode === "paginated" && pageInfo.total > 1
              ? ` · ${pageInfo.page}/${pageInfo.total}`
              : readMode === "scroll"
                ? ` · ${scrollPct}%`
                : ""}
            {formatReadingTime(sessionReadingSecs)
              ? ` · ${formatReadingTime(sessionReadingSecs)}`
              : ""}
          </span>
        </button>

        <button
          type="button"
          disabled={
            chapterLoading ||
            (readMode === "scroll" && curIdx >= activeBook.chapter_count - 1)
          }
          onClick={() => handleTurnPage(1)}
          className="inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 py-1 text-slate-300 transition hover:bg-slate-800 disabled:opacity-35 lg:min-h-0"
        >
          <span>{readMode === "paginated" ? "下一页" : "下一章"}</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {activeBookAnnPopup && activeBook && (() => {
        const ann = activeBookAnnPopup.ann;
        const clampedX =
          typeof window !== "undefined"
            ? Math.max(176, Math.min(window.innerWidth - 176, activeBookAnnPopup.x))
            : activeBookAnnPopup.x;
        const clampedY =
          typeof window !== "undefined"
            ? Math.max(60, Math.min(window.innerHeight - 170, activeBookAnnPopup.y))
            : activeBookAnnPopup.y;
        return (
          <div
            ref={activeBookAnnPopupRef}
            className="docrun-popover docrun-menu-pop fixed z-50 min-w-[230px] max-w-[320px] -translate-x-1/2 rounded-2xl border border-slate-700 px-3 py-2 text-xs backdrop-blur"
            style={{ left: clampedX, top: clampedY }}
          >
            {ann.note && !activeBookAnnEditing && (
              <div className="mb-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-200">
                批注：{ann.note}
              </div>
            )}
            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setActiveBookAnnDraft(ann.note ?? "");
                  setActiveBookAnnEditing((v) => !v);
                }}
                className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-300 hover:bg-amber-500/25"
              >
                <Pencil className="h-3 w-3" />
                <span>{ann.note ? "编辑批注" : "写批注"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const noteLine = ann.note ? `\n> 批注：${ann.note}` : "";
                  onAppendQuoteToNote(
                    `\n> ${ann.quote.replace(/\n+/g, "\n> ")}${noteLine}\n> —— 《${activeBook.title}》· ${ann.chapter_title || `第 ${ann.chapter_index + 1} 章`}\n`
                  );
                  setActiveBookAnnPopup(null);
                }}
                className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25"
              >
                <Quote className="h-3 w-3" />
                <span>摘录</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void ebookDeleteAnnotation(activeBook.id, ann.id)
                    .then((st) => {
                      setAnnotationsState(st);
                      setActiveBookAnnPopup(null);
                      setActiveBookAnnEditing(false);
                    })
                    .catch(() => {});
                }}
                className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 px-2.5 py-0.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/30"
              >
                <Trash2 className="h-3 w-3" />
                <span>删除</span>
              </button>
            </div>
            {activeBookAnnEditing && (
              <div className="mt-2 flex items-center gap-1.5 border-t border-slate-800 pt-2">
                <input
                  type="text"
                  autoFocus
                  value={activeBookAnnDraft}
                  onChange={(e) => setActiveBookAnnDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") {
                      void ebookUpdateAnnotationNote(
                        activeBook.id,
                        ann.id,
                        activeBookAnnDraft
                      )
                        .then((st) => {
                          setAnnotationsState(st);
                          const next = st.annotations.find((a) => a.id === ann.id);
                          setActiveBookAnnPopup((prev) =>
                            prev && next ? { ...prev, ann: next } : null
                          );
                          setActiveBookAnnEditing(false);
                        })
                        .catch(() => {});
                    } else if (e.key === "Escape") {
                      setActiveBookAnnEditing(false);
                    }
                  }}
                  placeholder="输入批注想法，回车保存..."
                  className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    void ebookUpdateAnnotationNote(
                      activeBook.id,
                      ann.id,
                      activeBookAnnDraft
                    )
                      .then((st) => {
                        setAnnotationsState(st);
                        const next = st.annotations.find((a) => a.id === ann.id);
                        setActiveBookAnnPopup((prev) =>
                          prev && next ? { ...prev, ann: next } : null
                        );
                        setActiveBookAnnEditing(false);
                      })
                      .catch(() => {});
                  }}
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
        menu={ebookCtxMenu}
        onClose={() => setEbookCtxMenu(null)}
      />
    </div>
  );
}

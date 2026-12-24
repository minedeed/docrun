import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as pdfjsLib from "pdfjs-dist";
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Highlighter,
  Languages,
  List,
  Loader2,
  MessageSquarePlus,
  Moon,
  Search,
  Send,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  ebookAddAnnotation,
  ebookAddBookmark,
  ebookDeleteBookmark,
  ebookUpdateProgress,
  onAndroidHardwarePageTurn,
  type EbookAnnotation,
  type EbookAnnotationsState,
  type EbookBookMeta,
  type EbookProgressState,
} from "../lib/ipc";
import { THEME_BY_ID, type AppTheme } from "../lib/themes";
import {
  clearDoubleTapArtifacts,
  createDoubleTapTracker,
  isDoubleTapExcludedTarget,
  isDoubleTapFullscreenContext,
} from "../lib/doubleTap";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).href;

interface PdfOutlineItem {
  title: string;
  pageNumber: number | null;
  level: number;
}

interface PdfSearchMatch {
  pageNumber: number;
  snippet: string;
  matchCount: number;
}

interface PdfReaderViewProps {
  book: EbookBookMeta;
  pdfBlobUrl: string;
  theme: AppTheme;
  isEink: boolean;
  sessionReadingSecs: number;
  annotationsState: EbookAnnotationsState;
  onAnnotationsChanged: (next: EbookAnnotationsState) => void;
  onBookProgressUpdated?: (progress: EbookProgressState) => void;
  onAppendQuoteToNote: (markdownSnippet: string) => void;
  onLookupText?: (text: string) => void;
  onSpeakText?: (text: string, label: string) => void;
  jumpToPage?: number | null;
  fullscreenReading?: boolean;
  onToggleFullscreenReading?: () => void;
}

const HL_COLORS = [
  { id: "amber", label: "琥珀黄", bg: "rgba(245, 158, 11, 0.36)", dot: "#f59e0b" },
  { id: "sky", label: "天空蓝", bg: "rgba(56, 189, 248, 0.34)", dot: "#38bdf8" },
  { id: "emerald", label: "翡翠绿", bg: "rgba(16, 185, 129, 0.34)", dot: "#10b981" },
  { id: "rose", label: "玫瑰红", bg: "rgba(244, 63, 94, 0.32)", dot: "#f43f5e" },
] as const;

function highlightBgForColor(color: string): string {
  return HL_COLORS.find((c) => c.id === color)?.bg ?? HL_COLORS[0].bg;
}

export default function PdfReaderView({
  book,
  pdfBlobUrl,
  theme,
  isEink,
  sessionReadingSecs,
  annotationsState,
  onAnnotationsChanged,
  onBookProgressUpdated,
  onAppendQuoteToNote,
  onLookupText,
  onSpeakText,
  jumpToPage,
  fullscreenReading = false,
  onToggleFullscreenReading,
}: PdfReaderViewProps) {
  const doubleTapRef = useRef(createDoubleTapTracker());
  const themeMeta = THEME_BY_ID[theme];
  const isDarkTheme = themeMeta.group === "dark";
  const isWarmTheme = theme === "sepia" || theme === "matcha" || theme === "rose";

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [docLoading, setDocLoading] = useState(true);
  const [docError, setDocError] = useState<string | null>(null);
  const [numPages, setNumPages] = useState(1);
  const [pageNumber, setPageNumber] = useState(() =>
    Math.max(1, (book.current_chapter ?? 0) + 1)
  );
  const [pageInput, setPageInput] = useState(() =>
    String(Math.max(1, (book.current_chapter ?? 0) + 1))
  );
  const [zoomMode, setZoomMode] = useState<"fit-width" | "custom">("fit-width");
  const [scale, setScale] = useState(1.2);
  const [darkInvert, setDarkInvert] = useState(isDarkTheme);
  const [rendering, setRendering] = useState(false);
  const [pageTextCache, setPageTextCache] = useState<string>("");

  // Sidebars & overlays
  const [showOutline, setShowOutline] = useState(false);
  const [outline, setOutline] = useState<PdfOutlineItem[]>([]);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchMatches, setSearchMatches] = useState<PdfSearchMatch[]>([]);

  // Text selection toolbar
  const [selectedText, setSelectedText] = useState("");
  const [noteInputOpen, setNoteInputOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteColor, setNoteColor] = useState<string>("amber");
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const viewportHostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const textLayerInstRef = useRef<pdfjsLib.TextLayer | null>(null);
  const searchCancelRef = useRef(false);
  const [containerWidth, setContainerWidth] = useState(720);

  const flashToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 1800);
  }, []);

  useEffect(() => {
    setDarkInvert(isDarkTheme);
  }, [isDarkTheme]);

  // Track container width for fit-width scaling
  useEffect(() => {
    const el = viewportHostRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 100) setContainerWidth(w);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load PDF document via pdf.js
  useEffect(() => {
    let cancelled = false;
    setDocLoading(true);
    setDocError(null);
    setOutline([]);
    setSearchMatches([]);

    const loadingTask = pdfjsLib.getDocument({
      url: pdfBlobUrl,
      useSystemFonts: true,
    });

    void loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        const restored = Math.min(
          doc.numPages,
          Math.max(1, (book.current_chapter ?? 0) + 1)
        );
        setPageNumber(restored);
        setPageInput(String(restored));

        // Load PDF outline (TOC) in background
        try {
          const rawOutline = await doc.getOutline();
          if (rawOutline && !cancelled) {
            const flat: PdfOutlineItem[] = [];
            const walk = async (
              items: typeof rawOutline,
              level: number
            ) => {
              for (const item of items) {
                let pNum: number | null = null;
                try {
                  const dest =
                    typeof item.dest === "string"
                      ? await doc.getDestination(item.dest)
                      : item.dest;
                  if (Array.isArray(dest) && dest[0]) {
                    const idx = await doc.getPageIndex(dest[0]);
                    pNum = idx + 1;
                  }
                } catch {
                  pNum = null;
                }
                flat.push({
                  title: item.title?.trim() || "未命名目录",
                  pageNumber: pNum,
                  level,
                });
                if (item.items?.length && flat.length < 400) {
                  await walk(item.items, level + 1);
                }
              }
            };
            await walk(rawOutline, 0);
            if (!cancelled) setOutline(flat);
          }
        } catch {
          // Outline optional
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDocError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setDocLoading(false);
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [pdfBlobUrl, book.id]);

  // Jump to external page request (e.g. from annotations / highlights hub)
  useEffect(() => {
    if (typeof jumpToPage === "number" && jumpToPage >= 1 && jumpToPage <= numPages) {
      setPageNumber(jumpToPage);
      setPageInput(String(jumpToPage));
    }
  }, [jumpToPage, numPages]);

  // Persist PDF reading progress
  useEffect(() => {
    if (!pdfDoc || numPages <= 0) return;
    const ratio = Math.min(1, Math.max(0, pageNumber / numPages));
    const timer = window.setTimeout(() => {
      void ebookUpdateProgress(book.id, pageNumber - 1, ratio, 0)
        .then((prog) => onBookProgressUpdated?.(prog))
        .catch(() => {});
    }, 350);
    return () => window.clearTimeout(timer);
  }, [pdfDoc, book.id, pageNumber, numPages, onBookProgressUpdated]);

  const currentPageAnnotations = useMemo(
    () =>
      annotationsState.annotations.filter(
        (a) => a.chapter_index === pageNumber - 1
      ),
    [annotationsState.annotations, pageNumber]
  );

  const isCurrentPageBookmarked = useMemo(
    () =>
      annotationsState.bookmarks.some(
        (b) => b.chapter_index === pageNumber - 1
      ),
    [annotationsState.bookmarks, pageNumber]
  );

  const applyHighlightsToTextLayer = useCallback(
    (container: HTMLElement, anns: EbookAnnotation[], activeQuery: string) => {
      const spans = Array.from(container.querySelectorAll("span"));
      for (const s of spans) {
        s.style.backgroundColor = "";
        s.style.borderRadius = "";
      }
      const normalizedAnns = anns
        .map((a) => ({
          ...a,
          tokens: a.quote
            .trim()
            .toLowerCase()
            .split(/\s+/)
            .filter((t) => t.length >= 2),
          normQuote: a.quote.trim().toLowerCase(),
        }))
        .filter((a) => a.normQuote.length > 0);
      const qLower = activeQuery.trim().toLowerCase();

      for (const span of spans) {
        const txt = (span.textContent ?? "").trim().toLowerCase();
        if (!txt) continue;
        if (qLower && txt.includes(qLower)) {
          span.style.backgroundColor = "rgba(56, 189, 248, 0.35)";
          span.style.borderRadius = "2px";
        }
        for (const a of normalizedAnns) {
          if (
            a.normQuote.includes(txt) &&
            txt.length >= Math.min(4, a.normQuote.length)
          ) {
            span.style.backgroundColor = highlightBgForColor(a.color);
            span.style.borderRadius = "2px";
            span.title = a.note ? `批注：${a.note}` : a.quote;
            break;
          }
          if (txt.includes(a.normQuote)) {
            span.style.backgroundColor = highlightBgForColor(a.color);
            span.style.borderRadius = "2px";
            span.title = a.note ? `批注：${a.note}` : a.quote;
            break;
          }
        }
      }
    },
    []
  );

  // Render active page canvas + TextLayer
  useEffect(() => {
    if (!pdfDoc) return;
    let cancelled = false;
    setRendering(true);
    setSelectedText("");
    setNoteInputOpen(false);

    void pdfDoc
      .getPage(pageNumber)
      .then(async (page) => {
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        const paddingX = containerWidth < 640 ? 16 : 48;
        const fitScale = Math.max(
          0.5,
          Math.min(3.0, (containerWidth - paddingX) / baseViewport.width)
        );
        const effScale = zoomMode === "fit-width" ? fitScale : scale;
        const viewport = page.getViewport({ scale: effScale });
        const dpr = Math.min(window.devicePixelRatio || 1, isEink ? 1.5 : 2);

        const canvas = canvasRef.current;
        const textLayerDiv = textLayerRef.current;
        if (!canvas || !textLayerDiv) return;

        // Cancel prior render
        try {
          renderTaskRef.current?.cancel();
        } catch {
          // ignore
        }
        try {
          textLayerInstRef.current?.cancel();
        } catch {
          // ignore
        }

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const renderTask = page.render({
          canvasContext: ctx,
          canvas,
          viewport,
        });
        renderTaskRef.current = renderTask;

        try {
          await renderTask.promise;
        } catch (err) {
          if (
            err &&
            typeof err === "object" &&
            "name" in err &&
            (err as { name: string }).name === "RenderingCancelledException"
          ) {
            return;
          }
          throw err;
        }

        if (cancelled) return;

        // Build selectable TextLayer
        textLayerDiv.innerHTML = "";
        textLayerDiv.style.width = `${Math.floor(viewport.width)}px`;
        textLayerDiv.style.height = `${Math.floor(viewport.height)}px`;
        textLayerDiv.style.setProperty("--scale-factor", String(viewport.scale));

        const textContent = await page.getTextContent();
        if (cancelled) return;

        const plainText = textContent.items
          .map((it) => ("str" in it ? it.str : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        setPageTextCache(plainText);

        const tl = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
        });
        textLayerInstRef.current = tl;
        await tl.render();
        if (!cancelled) {
          applyHighlightsToTextLayer(
            textLayerDiv,
            currentPageAnnotations,
            searchQuery
          );
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDocError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setRendering(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    pdfDoc,
    pageNumber,
    zoomMode,
    scale,
    containerWidth,
    isEink,
    currentPageAnnotations,
    searchQuery,
    applyHighlightsToTextLayer,
  ]);

  const goToPage = useCallback(
    (next: number) => {
      const clamped = Math.min(numPages, Math.max(1, next));
      setPageNumber(clamped);
      setPageInput(String(clamped));
      if (viewportHostRef.current) {
        viewportHostRef.current.scrollTop = 0;
      }
    },
    [numPages]
  );

  // Keyboard & Android/BOOX hardware volume-key page turning
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        goToPage(pageNumber + 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        goToPage(pageNumber - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    const unsubVol = onAndroidHardwarePageTurn((delta) => {
      goToPage(pageNumber + delta);
    });
    return () => {
      window.removeEventListener("keydown", onKey);
      unsubVol();
    };
  }, [pageNumber, goToPage]);

  // Capture text selection inside TextLayer
  const handleTextMouseUp = () => {
    const sel = window.getSelection()?.toString().replace(/\s+/g, " ").trim() ?? "";
    setSelectedText(sel);
    if (!sel) setNoteInputOpen(false);
  };

  const handleSaveHighlight = async (color: string, note = "") => {
    if (!selectedText) return;
    try {
      const next = await ebookAddAnnotation({
        bookId: book.id,
        chapterIndex: pageNumber - 1,
        chapterTitle: `第 ${pageNumber} 页`,
        quote: selectedText,
        note: note.trim(),
        color,
      });
      onAnnotationsChanged(next);
      setSelectedText("");
      setNoteInputOpen(false);
      setNoteDraft("");
      window.getSelection()?.removeAllRanges();
      flashToast(note.trim() ? "已保存 PDF 高亮与批注" : "已高亮 PDF 选区");
    } catch (err) {
      flashToast(`保存失败：${String(err)}`);
    }
  };

  const handleTogglePageBookmark = async () => {
    try {
      const existing = annotationsState.bookmarks.find(
        (b) => b.chapter_index === pageNumber - 1
      );
      const next = existing
        ? await ebookDeleteBookmark(book.id, existing.id)
        : await ebookAddBookmark({
            bookId: book.id,
            chapterIndex: pageNumber - 1,
            chapterTitle: `第 ${pageNumber} 页`,
            progress: numPages > 0 ? pageNumber / numPages : 0,
            excerpt:
              pageTextCache.slice(0, 120) || `${book.title} · 第 ${pageNumber} 页`,
          });
      onAnnotationsChanged(next);
      flashToast(existing ? "已移除本页书签" : "已添加本页书签");
    } catch (err) {
      flashToast(`书签操作失败：${String(err)}`);
    }
  };

  const handleSearchPdf = async () => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !pdfDoc) {
      setSearchMatches([]);
      return;
    }
    searchCancelRef.current = false;
    setSearchBusy(true);
    setSearchMatches([]);
    const found: PdfSearchMatch[] = [];
    try {
      const limitPages = Math.min(pdfDoc.numPages, 600);
      for (let p = 1; p <= limitPages; p++) {
        if (searchCancelRef.current) break;
        const page = await pdfDoc.getPage(p);
        const tc = await page.getTextContent();
        const text = tc.items
          .map((it) => ("str" in it ? it.str : ""))
          .join(" ")
          .replace(/\s+/g, " ");
        const lower = text.toLowerCase();
        const idx = lower.indexOf(q);
        if (idx >= 0) {
          let count = 0;
          let pos = 0;
          while ((pos = lower.indexOf(q, pos)) !== -1) {
            count++;
            pos += q.length;
          }
          const start = Math.max(0, idx - 32);
          const end = Math.min(text.length, idx + q.length + 52);
          found.push({
            pageNumber: p,
            snippet: (start > 0 ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : ""),
            matchCount: count,
          });
          if (found.length >= 80) break;
        }
      }
      if (!searchCancelRef.current) {
        setSearchMatches(found);
      }
    } finally {
      setSearchBusy(false);
    }
  };

  const canvasFilter = useMemo(() => {
    if (isEink) return "grayscale(1) contrast(1.18)";
    if (darkInvert) return "invert(0.88) hue-rotate(180deg)";
    if (isWarmTheme) return "sepia(0.18) brightness(0.97)";
    return "none";
  }, [isEink, darkInvert, isWarmTheme]);

  return (
    <div className="relative flex h-full w-full flex-col bg-slate-950">
      {/* PDF Native Control Bar (hidden on mobile/Ink fullscreen reading) */}
      {!fullscreenReading && (
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-slate-800/80 bg-slate-900/95 px-2.5 py-1.5 text-[11px] text-slate-300">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setShowOutline((v) => !v);
              setShowSearch(false);
            }}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 transition ${
              showOutline
                ? "bg-sky-500/20 text-sky-300"
                : "hover:bg-slate-800 text-slate-300"
            }`}
            title="PDF 目录"
          >
            <List className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">目录</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowSearch((v) => !v);
              setShowOutline(false);
            }}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 transition ${
              showSearch
                ? "bg-sky-500/20 text-sky-300"
                : "hover:bg-slate-800 text-slate-300"
            }`}
            title="全书搜索"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">搜索</span>
          </button>
          <button
            type="button"
            onClick={() => void handleTogglePageBookmark()}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 transition ${
              isCurrentPageBookmarked
                ? "bg-amber-500/20 text-amber-300"
                : "hover:bg-slate-800 text-slate-300"
            }`}
            title={isCurrentPageBookmarked ? "移除本页书签" : "收藏本页书签"}
          >
            <Bookmark
              className="h-3.5 w-3.5"
              fill={isCurrentPageBookmarked ? "currentColor" : "none"}
            />
          </button>
          {onSpeakText && pageTextCache && (
            <button
              type="button"
              onClick={() =>
                onSpeakText(pageTextCache, `${book.title} · 第 ${pageNumber} 页`)
              }
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-300 transition hover:bg-slate-800 hover:text-sky-300"
              title="朗读本页 (TTS)"
            >
              <Volume2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Page Turn Controls */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={pageNumber <= 1}
            onClick={() => goToPage(pageNumber - 1)}
            className="rounded p-1 hover:bg-slate-800 disabled:opacity-35"
            title="上一页 (←)"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = parseInt(pageInput, 10);
              if (Number.isFinite(parsed)) goToPage(parsed);
            }}
            className="inline-flex items-center gap-1"
          >
            <input
              type="text"
              inputMode="numeric"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => {
                const parsed = parseInt(pageInput, 10);
                if (Number.isFinite(parsed)) goToPage(parsed);
                else setPageInput(String(pageNumber));
              }}
              className="w-11 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-center font-mono text-[11px] text-slate-100 outline-none focus:border-sky-500"
              aria-label="当前页码"
            />
            <span className="font-mono text-slate-500">/ {numPages}</span>
          </form>
          <button
            type="button"
            disabled={pageNumber >= numPages}
            onClick={() => goToPage(pageNumber + 1)}
            className="rounded p-1 hover:bg-slate-800 disabled:opacity-35"
            title="下一页 (→)"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Zoom + Theme Invert + Download */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setZoomMode("custom");
              setScale((s) => Math.max(0.5, Number((s - 0.15).toFixed(2))));
            }}
            className="rounded p-1 hover:bg-slate-800"
            title="缩小"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoomMode((m) => (m === "fit-width" ? "custom" : "fit-width"));
              setScale(1.2);
            }}
            className="rounded border border-slate-700/80 px-1.5 py-0.5 font-mono text-[10px] hover:border-sky-500/40"
            title="切换适宽 / 自定义缩放"
          >
            {zoomMode === "fit-width" ? "适宽" : `${Math.round(scale * 100)}%`}
          </button>
          <button
            type="button"
            onClick={() => {
              setZoomMode("custom");
              setScale((s) => Math.min(3.0, Number((s + 0.15).toFixed(2))));
            }}
            className="rounded p-1 hover:bg-slate-800"
            title="放大"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          {!isEink && (
            <button
              type="button"
              onClick={() => setDarkInvert((v) => !v)}
              className={`rounded p-1 transition ${
                darkInvert
                  ? "bg-sky-500/20 text-sky-300"
                  : "text-slate-400 hover:bg-slate-800"
              }`}
              title="夜间深色反色滤镜"
            >
              <Moon className="h-3.5 w-3.5" />
            </button>
          )}
          <a
            href={pdfBlobUrl}
            download={book.file_name || `${book.title}.pdf`}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            title="下载原版 PDF"
          >
            <Download className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>
      )}

      {/* Main Canvas + Optional Outline/Search Side Panel */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {(showOutline || showSearch) && (
          <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800 bg-slate-900/95 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2 font-medium text-slate-200">
              <span>{showOutline ? "PDF 目录" : "全文搜索"}</span>
              <button
                type="button"
                onClick={() => {
                  searchCancelRef.current = true;
                  setShowOutline(false);
                  setShowSearch(false);
                }}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {showOutline ? (
              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                {outline.length === 0 ? (
                  <p className="p-3 text-center text-[11px] text-slate-500">
                    此 PDF 未内嵌目录书签
                  </p>
                ) : (
                  outline.map((item, idx) => (
                    <button
                      key={`${item.title}-${idx}`}
                      type="button"
                      disabled={!item.pageNumber}
                      onClick={() => {
                        if (item.pageNumber) goToPage(item.pageNumber);
                      }}
                      style={{ paddingLeft: `${8 + Math.min(item.level, 4) * 12}px` }}
                      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <span className="truncate">{item.title}</span>
                      {item.pageNumber && (
                        <span className="shrink-0 font-mono text-[10px] text-slate-500">
                          {item.pageNumber}
                        </span>
                      )}
                    </button>
                  ))
                )}
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col p-2">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSearchPdf();
                  }}
                  className="mb-2 flex gap-1"
                >
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索 PDF 全文..."
                    className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                  <button
                    type="submit"
                    disabled={searchBusy}
                    className="rounded bg-sky-500/20 px-2.5 py-1 text-xs text-sky-300 hover:bg-sky-500/30 disabled:opacity-50"
                  >
                    {searchBusy ? "..." : "搜"}
                  </button>
                </form>
                <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
                  {searchMatches.length === 0 && !searchBusy && searchQuery.trim() && (
                    <p className="py-4 text-center text-[11px] text-slate-500">
                      未找到匹配内容（扫描版图片 PDF 需 OCR 后才可检索文本）
                    </p>
                  )}
                  {searchMatches.map((m) => (
                    <button
                      key={m.pageNumber}
                      type="button"
                      onClick={() => goToPage(m.pageNumber)}
                      className="block w-full rounded-lg border border-slate-800 bg-slate-950/70 p-2 text-left hover:border-sky-500/40"
                    >
                      <div className="mb-0.5 flex items-center justify-between text-[10px] text-sky-400">
                        <span>第 {m.pageNumber} 页</span>
                        <span>{m.matchCount} 处</span>
                      </div>
                      <p className="line-clamp-3 text-[11px] leading-snug text-slate-300">
                        {m.snippet}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}

        {/* Scrollable PDF Page Canvas + Selectable Text Layer */}
        <div
          ref={viewportHostRef}
          onScroll={() => doubleTapRef.current.reset()}
          onMouseUp={handleTextMouseUp}
          onTouchEnd={handleTextMouseUp}
          onClick={(e) => {
            if (!onToggleFullscreenReading) return;
            if (!isDoubleTapFullscreenContext()) return;
            if (isDoubleTapExcludedTarget(e.target)) return;
            const pending = doubleTapRef.current.isPending();
            const sel = window.getSelection()?.toString().trim();
            if (!pending && sel) {
              doubleTapRef.current.reset();
              return;
            }
            if (doubleTapRef.current.recordTap(e.clientX, e.clientY)) {
              e.preventDefault();
              setSelectedText("");
              setNoteInputOpen(false);
              clearDoubleTapArtifacts();
              onToggleFullscreenReading();
            }
          }}
          className="relative min-h-0 flex-1 overflow-auto bg-slate-950/90 p-3 sm:p-6"
        >
          {docLoading ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              <span>正在使用 PDF.js 原生引擎解析文档...</span>
            </div>
          ) : docError ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-rose-300">
              <span>PDF 解析失败：{docError}</span>
            </div>
          ) : (
            <div className="mx-auto flex w-fit flex-col items-center">
              <div className="relative overflow-hidden rounded shadow-2xl ring-1 ring-slate-700/70">
                <canvas
                  ref={canvasRef}
                  style={{ filter: canvasFilter }}
                  className="block bg-white"
                />
                <div
                  ref={textLayerRef}
                  className="docrun-pdf-text-layer absolute inset-0"
                />
                {rendering && (
                  <div className="pointer-events-none absolute right-2 top-2 rounded-full bg-slate-900/80 px-2 py-0.5 text-[10px] text-sky-300">
                    渲染中...
                  </div>
                )}
              </div>

              {/* Quick bottom prev/next buttons for comfortable single-page reading */}
              <div className="mt-4 flex items-center gap-3 text-xs text-slate-400">
                <button
                  type="button"
                  disabled={pageNumber <= 1}
                  onClick={() => goToPage(pageNumber - 1)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 hover:border-sky-500/40 hover:text-slate-100 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>上一页</span>
                </button>
                <span className="font-mono text-[11px]">
                  {pageNumber} / {numPages}
                  {sessionReadingSecs > 60
                    ? ` · ${Math.round(sessionReadingSecs / 60)} 分钟`
                    : ""}
                </span>
                <button
                  type="button"
                  disabled={pageNumber >= numPages}
                  onClick={() => goToPage(pageNumber + 1)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 hover:border-sky-500/40 hover:text-slate-100 disabled:opacity-40"
                >
                  <span>下一页</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Floating Selection Action Bar (Highlight, Note, Quote to Note, Translate, Copy) */}
      {selectedText && (
        <div className="docrun-popover absolute bottom-3 left-1/2 z-30 flex w-[min(94%,34rem)] -translate-x-1/2 flex-col gap-2 rounded-xl border border-slate-700/90 p-2.5 text-xs shadow-2xl backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Highlighter className="h-3.5 w-3.5 text-amber-400" />
              {HL_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => void handleSaveHighlight(c.id)}
                  className="h-5 w-5 rounded-full border border-white/25 transition hover:scale-110"
                  style={{ backgroundColor: c.dot }}
                  title={`高亮：${c.label}`}
                />
              ))}
              <button
                type="button"
                onClick={() => setNoteInputOpen((v) => !v)}
                className="ml-1 inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-1 text-[11px] text-slate-200 hover:border-sky-500/40"
              >
                <MessageSquarePlus className="h-3 w-3 text-sky-400" />
                <span>写批注</span>
              </button>
            </div>
            <div className="flex items-center gap-1">
              {onLookupText && (
                <button
                  type="button"
                  onClick={() => onLookupText(selectedText)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2 py-1 text-[11px] text-slate-200 hover:border-sky-500/40"
                  title="查词 / 翻译"
                >
                  <Languages className="h-3 w-3 text-emerald-400" />
                  <span>翻译</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onAppendQuoteToNote(
                    `\n> ${selectedText}\n> — 《${book.title}》第 ${pageNumber} 页\n`
                  );
                  setSelectedText("");
                  flashToast("已摘录到当前笔记");
                }}
                className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[11px] text-sky-300 hover:bg-sky-500/25"
              >
                <Send className="h-3 w-3" />
                <span>摘录到笔记</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(selectedText);
                  setSelectedText("");
                  flashToast("已复制选中文本");
                }}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                title="复制"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedText("");
                  setNoteInputOpen(false);
                }}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {noteInputOpen && (
            <div className="flex items-center gap-1.5 border-t border-slate-800 pt-2">
              <input
                type="text"
                autoFocus
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSaveHighlight(noteColor, noteDraft);
                  }
                }}
                placeholder="输入批注想法（回车保存）..."
                className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
              />
              <select
                value={noteColor}
                onChange={(e) => setNoteColor(e.target.value)}
                className="rounded-md border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] text-slate-200"
              >
                {HL_COLORS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleSaveHighlight(noteColor, noteDraft)}
                className="rounded-md bg-sky-500 px-2.5 py-1 text-[11px] font-medium text-slate-950 hover:bg-sky-400"
              >
                保存
              </button>
            </div>
          )}
        </div>
      )}

      {toastMsg && (
        <div className="pointer-events-none absolute right-3 top-12 z-30 rounded-lg border border-emerald-500/40 bg-slate-900/95 px-3 py-1.5 text-[11px] text-emerald-300 shadow-lg">
          {toastMsg}
        </div>
      )}
    </div>
  );
}

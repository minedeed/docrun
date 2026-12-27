import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import {
  Check,
  Code2,
  Copy,
  Eye,
  FilePlus2,
  FileText,
  Loader2,
  X,
} from "lucide-react";
import type { LocalFilePreview } from "../../lib/ipc";
import { openExternalUrl } from "../../lib/ipc";
import { openGlobalImageLightbox } from "../ImageLightbox";

interface LocalFilePreviewModalProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  preview: LocalFilePreview | null;
  rawHref: string;
  onClose: () => void;
  onOpenHref?: (href: string) => void;
  onInsertToNote?: (markdown: string) => void;
  onCreateNote?: (title: string, content: string) => void;
}

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const PREVIEW_MARKDOWN_RENDERER = (() => {
  const renderer = new marked.Renderer();
  renderer.code = ({ text, lang }) => {
    const cleanLang = (lang ?? "").trim().split(/\s+/)[0] || "text";
    const escapedCode = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    return [
      `<div class="my-3 overflow-hidden rounded-xl border border-slate-800/90 bg-slate-950/90">`,
      `<div class="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-1.5 text-[10.5px] text-slate-400">`,
      `<span class="font-mono uppercase tracking-wide">${escapeHtmlAttr(cleanLang)}</span>`,
      `<button type="button" data-copy-code="1" class="rounded px-2 py-0.5 text-[10.5px] text-slate-300 transition hover:bg-slate-800 hover:text-sky-300">复制代码</button>`,
      `</div>`,
      `<pre class="m-0 overflow-x-auto bg-transparent p-3 text-xs leading-relaxed"><code class="language-${escapeHtmlAttr(cleanLang)}">${escapedCode}</code></pre>`,
      `</div>`,
    ].join("");
  };
  renderer.link = ({ href, title, tokens }) => {
    const label = renderer.parser.parseInline(tokens);
    const raw = (href ?? "").trim();
    const isExternal = /^https?:\/\//i.test(raw);
    const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : "";
    if (isExternal) {
      return `<a href="${escapeHtmlAttr(raw)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${label}</a>`;
    }
    return `<a href="#local-preview" data-local-href="${escapeHtmlAttr(raw)}"${titleAttr || ' title="Ctrl+点击或点击弹窗预览"'}>${label}</a>`;
  };
  return renderer;
})();

function renderPreviewMarkdown(md: string): string {
  const rawHtml = marked.parse(md, {
    async: false,
    gfm: true,
    breaks: false,
    renderer: PREVIEW_MARKDOWN_RENDERER,
  }) as string;
  const wrapped = rawHtml
    .replace(/<table(\s|>)/g, '<div class="docrun-ai-table-wrap"><table$1')
    .replace(/<\/table>/g, "</table></div>");
  return DOMPurify.sanitize(wrapped, {
    ADD_ATTR: ["data-copy-code", "data-local-href", "target", "rel"],
  });
}

export default function LocalFilePreviewModal({
  open,
  loading,
  error,
  preview,
  rawHref,
  onClose,
  onOpenHref,
  onInsertToNote,
  onCreateNote,
}: LocalFilePreviewModalProps) {
  const [viewMode, setViewMode] = useState<"rendered" | "source">("rendered");
  const [copied, setCopied] = useState(false);
  const highlightLineRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setViewMode(preview?.is_markdown ? "rendered" : "source");
  }, [open, preview?.path, preview?.is_markdown]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !preview || viewMode !== "source" || !preview.line_start) return;
    window.setTimeout(() => {
      highlightLineRef.current?.scrollIntoView({ block: "center" });
    }, 40);
  }, [open, preview, viewMode]);

  const renderedHtml = useMemo(() => {
    if (!preview || !preview.is_markdown || viewMode !== "rendered") return "";
    return renderPreviewMarkdown(preview.content);
  }, [preview, viewMode]);

  const lines = useMemo(() => {
    if (!preview || viewMode !== "source") return [];
    return preview.content.split(/\r?\n/);
  }, [preview, viewMode]);

  const handleCopyAll = useCallback(() => {
    if (!preview?.content) return;
    void navigator.clipboard.writeText(preview.content).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }, [preview?.content]);

  const handleProseClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const copyBtn = target?.closest<HTMLButtonElement>("button[data-copy-code]");
      if (copyBtn) {
        const codeEl = copyBtn
          .closest("div")
          ?.parentElement?.querySelector("pre > code");
        const raw = codeEl?.textContent ?? "";
        if (raw) {
          void navigator.clipboard.writeText(raw).then(() => {
            const prev = copyBtn.textContent;
            copyBtn.textContent = "已复制";
            window.setTimeout(() => {
              copyBtn.textContent = prev || "复制代码";
            }, 1500);
          });
        }
        return;
      }

      const imgEl = target?.closest<HTMLImageElement>("img");
      if (imgEl && imgEl.src) {
        e.preventDefault();
        e.stopPropagation();
        openGlobalImageLightbox({
          src: imgEl.currentSrc || imgEl.src,
          alt: imgEl.alt || "图片预览",
        });
        return;
      }

      const anchor = target?.closest<HTMLAnchorElement>("a");
      if (!anchor) return;
      const localHref = anchor.getAttribute("data-local-href");
      if (localHref) {
        e.preventDefault();
        onOpenHref?.(localHref);
        return;
      }
      const href = anchor.getAttribute("href") ?? "";
      if (/^https?:\/\//i.test(href)) {
        e.preventDefault();
        void openExternalUrl(href);
      }
    },
    [onOpenHref]
  );

  if (!open) return null;

  const title = preview?.file_name || rawHref.split(/[\\/]/).pop() || "文件预览";
  const lineBadge =
    preview?.line_start && preview?.line_end
      ? preview.line_start === preview.line_end
        ? `L${preview.line_start}`
        : `L${preview.line_start}-L${preview.line_end}`
      : preview?.line_start
        ? `L${preview.line_start}`
        : null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/75 p-3 sm:p-6 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900 text-slate-100 shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/70 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <FileText className="h-4 w-4 shrink-0 text-sky-400" />
              <h3 className="truncate text-sm font-semibold text-slate-100">
                {title}
              </h3>
              {lineBadge && (
                <span className="shrink-0 rounded-md bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10.5px] text-sky-300">
                  {lineBadge}
                </span>
              )}
              {preview?.truncated && (
                <span className="shrink-0 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10.5px] text-amber-300">
                  已截断前 512KB
                </span>
              )}
            </div>
            <div
              className="mt-0.5 truncate font-mono text-[11px] text-slate-400"
              title={preview?.path || rawHref}
            >
              {preview?.path || rawHref}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {preview?.is_markdown && (
              <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setViewMode("rendered")}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                    viewMode === "rendered"
                      ? "bg-sky-500/20 text-sky-200"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Eye className="h-3 w-3" />
                  <span>预览</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("source")}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition ${
                    viewMode === "source"
                      ? "bg-sky-500/20 text-sky-200"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Code2 className="h-3 w-3" />
                  <span>源码</span>
                </button>
              </div>
            )}

            {preview && (
              <>
                <button
                  type="button"
                  onClick={handleCopyAll}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-[11.5px] text-slate-200 transition hover:bg-slate-800"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copied ? "已复制" : "复制"}</span>
                </button>
                {onCreateNote && preview.is_markdown && (
                  <button
                    type="button"
                    onClick={() => {
                      const noteTitle = preview.file_name.replace(/\.(md|markdown|mdx)$/i, "");
                      onCreateNote(noteTitle, preview.content);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1.5 text-[11.5px] text-emerald-200 transition hover:bg-emerald-500/25"
                    title="导入到 DocRun 笔记库作为新笔记"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    <span>存为笔记</span>
                  </button>
                )}
                {onInsertToNote && preview.is_markdown && (
                  <button
                    type="button"
                    onClick={() => {
                      onInsertToNote(preview.content);
                      onClose();
                    }}
                    className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 px-2.5 py-1.5 text-[11.5px] text-sky-200 transition hover:bg-sky-500/25"
                    title="插入到当前打开的笔记"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    <span>插入当前笔记</span>
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-800 p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              title="关闭 (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              <span>正在读取文件内容…</span>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs leading-relaxed text-rose-200">
              <div className="font-semibold text-rose-300">无法打开文件预览</div>
              <div className="mt-1 break-all">{error}</div>
            </div>
          ) : preview && viewMode === "rendered" && preview.is_markdown ? (
            <div
              onClick={handleProseClick}
              className="docrun-ai-prose max-w-none"
              dangerouslySetInnerHTML={{ __html: renderedHtml }}
            />
          ) : preview ? (
            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/90 py-2 font-mono text-xs leading-relaxed">
              {lines.map((line, idx) => {
                const ln = idx + 1;
                const isHl =
                  preview.line_start !== null &&
                  preview.line_start !== undefined &&
                  ln >= preview.line_start &&
                  ln <= (preview.line_end ?? preview.line_start);
                return (
                  <div
                    key={ln}
                    ref={ln === preview.line_start ? highlightLineRef : undefined}
                    className={`flex px-3 ${
                      isHl ? "bg-sky-500/18 text-sky-100" : "text-slate-300"
                    }`}
                  >
                    <span className="mr-4 w-10 shrink-0 select-none text-right text-slate-600">
                      {ln}
                    </span>
                    <span className="whitespace-pre">{line || " "}</span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

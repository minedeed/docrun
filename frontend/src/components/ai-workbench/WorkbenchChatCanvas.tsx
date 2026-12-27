import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import {
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  FileDiff,
  FilePlus2,
  FileText,
  FolderGit2,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  PictureInPicture2,
  Plug,
  RefreshCw,
  Rows2,
  Server,
  ShieldAlert,
  Sparkles,
  Terminal,
  Unplug,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import {
  aiWbReadLocalFilePreview,
  openExternalUrl,
  type LocalFilePreview,
  type WorkbenchThreadStatus,
} from "../../lib/ipc";
import LocalFilePreviewModal from "./LocalFilePreviewModal";
import ImageLightbox from "../ImageLightbox";
import type {
  AcpChatTurn,
  AcpPendingPermission,
  AcpToolCallState,
} from "../../lib/acpHelpers";
import {
  formatProjectLocation,
  formatRemoteSshLabel,
  splitMarkdownIntoStableBlocks,
  type AiProject,
  type AiThread,
} from "../../lib/aiWorkbenchHelpers";

interface WorkbenchChatCanvasProps {
  project: AiProject | null;
  thread: AiThread | null;
  status: WorkbenchThreadStatus | null;
  connecting: boolean;
  streaming: boolean;
  pendingPerms: AcpPendingPermission[];
  errorMsg: string | null;
  loadingState?: boolean;
  onRetryLoad?: () => void;
  showInspector: boolean;
  hideHeader?: boolean;
  isMultiPane?: boolean;
  isFocused?: boolean;
  scrollToTurn?: { threadId: string; turnId: string; nonce: number } | null;
  onSplitRight?: () => void;
  onSplitDown?: () => void;
  onPopOutFloat?: () => void;
  onClosePane?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onToggleInspector?: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onQuickPrompt: (prompt: string) => void;
  onRespondPermission: (requestId: string, optionId?: string | null) => void;
  onEnableAutoApproveNow?: () => void;
  onInsertToNote: (markdown: string) => void;
  onCreateNote: (title: string, content: string) => void;
  onSaveMemory?: (content: string) => void;
  onCreateProject?: () => void;
  onAddProject: () => void;
  onAddRemoteProject?: () => void;
}

function escapeHtmlAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const SHARED_MARKDOWN_RENDERER = (() => {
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
    const isMailto = /^mailto:/i.test(raw);
    const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : "";
    if (isExternal || isMailto) {
      return `<a href="${escapeHtmlAttr(raw)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${label}</a>`;
    }
    const localTitle =
      title || "按住 Ctrl+点击 或直接点击以弹窗预览该文件";
    return `<a href="#local-file" data-local-href="${escapeHtmlAttr(raw)}" title="${escapeHtmlAttr(localTitle)}">${label}</a>`;
  };
  return renderer;
})();

function renderSafeMarkdown(md: string): string {
  const rawHtml = marked.parse(md, {
    async: false,
    gfm: true,
    breaks: false,
    renderer: SHARED_MARKDOWN_RENDERER,
  }) as string;
  // Wrap GFM tables in an overflow-x scroll card container so columns never collide
  const wrappedHtml = rawHtml
    .replace(/<table(\s|>)/g, '<div class="docrun-ai-table-wrap"><table$1')
    .replace(/<\/table>/g, "</table></div>");
  return DOMPurify.sanitize(wrappedHtml, {
    ADD_ATTR: ["data-copy-code", "data-local-href", "target", "rel"],
  });
}

function isEinkMotionDisabled(): boolean {
  if (typeof document === "undefined") return false;
  return (
    document.documentElement.dataset.theme === "eink" ||
    document.documentElement.dataset.eink === "true"
  );
}

/**
 * Throttle streaming Markdown updates to ~13fps (every ~75ms) instead of 60fps rAF
 * to avoid burning CPU on repeated marked + DOMPurify passes while keeping output crisp.
 */
function useThrottledStreamValue(
  value: string,
  active: boolean,
  intervalMs = 75
): string {
  const [displayed, setDisplayed] = useState(value);
  const lastEmitAtRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const latestRef = useRef(value);
  latestRef.current = value;

  useEffect(() => {
    if (!active || isEinkMotionDisabled()) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setDisplayed(value);
      lastEmitAtRef.current = Date.now();
      return;
    }

    const now = Date.now();
    const elapsed = now - lastEmitAtRef.current;
    if (elapsed >= intervalMs) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      lastEmitAtRef.current = now;
      setDisplayed(value);
      return;
    }

    if (timerRef.current === null) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        lastEmitAtRef.current = Date.now();
        setDisplayed(latestRef.current);
      }, Math.max(16, intervalMs - elapsed));
    }
  }, [value, active, intervalMs]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return active && !isEinkMotionDisabled() ? displayed : value;
}

const MemoMarkdownBlock = memo(function MemoMarkdownBlock({
  markdown,
}: {
  markdown: string;
}) {
  const html = useMemo(() => renderSafeMarkdown(markdown), [markdown]);
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
});

const MarkdownMessage = memo(function MarkdownMessage({
  content,
  isStreaming = false,
  onOpenLocalLink,
  onOpenImage,
}: {
  content: string;
  isStreaming?: boolean;
  onOpenLocalLink?: (rawHref: string, withCtrl: boolean) => void;
  onOpenImage?: (img: { src: string; alt: string }) => void;
}) {
  const visibleContent = useThrottledStreamValue(content, isStreaming, 75);
  const streamingBlocks = useMemo(
    () => (isStreaming ? splitMarkdownIntoStableBlocks(visibleContent) : null),
    [isStreaming, visibleContent]
  );
  const finalHtml = useMemo(
    () => (isStreaming ? null : renderSafeMarkdown(visibleContent)),
    [isStreaming, visibleContent]
  );

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const btn = target?.closest<HTMLButtonElement>("button[data-copy-code]");
      if (btn) {
        const codeEl = btn
          .closest("div")
          ?.parentElement?.querySelector("pre > code");
        const raw = codeEl?.textContent ?? "";
        if (!raw) return;
        void navigator.clipboard.writeText(raw).then(() => {
          const prev = btn.textContent;
          btn.textContent = "已复制";
          window.setTimeout(() => {
            btn.textContent = prev || "复制代码";
          }, 1500);
        });
        return;
      }

      const imgEl = target?.closest<HTMLImageElement>("img");
      if (imgEl && imgEl.src) {
        e.preventDefault();
        e.stopPropagation();
        onOpenImage?.({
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
        onOpenLocalLink?.(localHref, Boolean(e.ctrlKey || e.metaKey));
        return;
      }
      const href = (anchor.getAttribute("href") ?? "").trim();
      if (/^https?:\/\//i.test(href)) {
        e.preventDefault();
        void openExternalUrl(href);
      } else if (/^file:\/\//i.test(href)) {
        e.preventDefault();
        onOpenLocalLink?.(href, Boolean(e.ctrlKey || e.metaKey));
      }
    },
    [onOpenLocalLink, onOpenImage]
  );

  return (
    <div onClick={handleClick} className="docrun-ai-prose max-w-none">
      {streamingBlocks ? (
        streamingBlocks.map((block, idx) => (
          <MemoMarkdownBlock key={idx} markdown={block} />
        ))
      ) : (
        <div dangerouslySetInnerHTML={{ __html: finalHtml ?? "" }} />
      )}
      {isStreaming && (
        <div className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-sky-400/90">
          <span className="docrun-stream-caret" aria-hidden="true" />
          <span className="text-[10.5px] text-slate-400">正在流式输出…</span>
        </div>
      )}
    </div>
  );
});

const LiveThoughtBox = memo(function LiveThoughtBox({
  thought,
  isActivelyThinking,
}: {
  thought: string;
  isActivelyThinking: boolean;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!isActivelyThinking) return;
    const el = boxRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [thought.length, isActivelyThinking]);

  return (
    <div
      ref={boxRef}
      className={`docrun-ai-expand max-h-56 overflow-y-auto rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
        isActivelyThinking
          ? "border-sky-500/35 bg-sky-950/20 text-slate-300"
          : "border-slate-800/75 bg-slate-900/40 text-slate-400"
      }`}
    >
      {thought}
    </div>
  );
});

function InlineToolRow({ tool }: { tool: AcpToolCallState }) {
  const [open, setOpen] = useState(false);
  const isDone = tool.status === "completed" || tool.status === "done";
  const isFailed = tool.status === "failed" || tool.status === "error";
  const isRunning = !isDone && !isFailed;
  const hasDetails = Boolean(tool.rawInput || tool.outputText || tool.diff);

  return (
    <div className="text-[11px]">
      <button
        type="button"
        onClick={() => hasDetails && setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1 text-left transition hover:bg-slate-800/50"
      >
        {hasDetails ? (
          open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
          )
        ) : (
          <span className="w-3 shrink-0" />
        )}
        {tool.diff ? (
          <FileDiff className="h-3 w-3 shrink-0 text-amber-400" />
        ) : tool.toolKind === "execute" ? (
          <Terminal className="h-3 w-3 shrink-0 text-sky-400" />
        ) : (
          <Wrench className="h-3 w-3 shrink-0 text-slate-400" />
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-slate-300">
          {tool.title || tool.name}
        </span>
        <span
          className={`inline-flex shrink-0 items-center gap-1 text-[10px] ${
            isDone
              ? "text-emerald-400"
              : isFailed
                ? "text-rose-400"
                : "text-sky-400"
          }`}
        >
          {isRunning ? (
            <Loader2 className="h-2.5 w-2.5 animate-spin" />
          ) : isDone ? (
            <CheckCircle2 className="h-2.5 w-2.5" />
          ) : (
            <XCircle className="h-2.5 w-2.5" />
          )}
        </span>
      </button>

      {open && hasDetails && (
        <div className="docrun-ai-expand space-y-1.5 border-t border-slate-800/60 bg-slate-950/60 px-3 py-2 font-mono text-[10.5px]">
          {tool.path && (
            <div className="truncate text-slate-400">路径：{tool.path}</div>
          )}
          {tool.rawInput && (
            <pre className="max-h-28 overflow-auto rounded bg-slate-900 p-2 whitespace-pre-wrap break-all text-slate-300">
              {tool.rawInput}
            </pre>
          )}
          {tool.diff && (
            <div className="space-y-1">
              <div className="text-amber-300">
                Diff（{tool.diff.path || tool.path || "文件"}）
              </div>
              {tool.diff.old_text && (
                <pre className="max-h-28 overflow-auto rounded border border-rose-500/25 bg-rose-950/30 p-2 whitespace-pre-wrap text-rose-200">
                  {tool.diff.old_text}
                </pre>
              )}
              {tool.diff.new_text && (
                <pre className="max-h-28 overflow-auto rounded border border-emerald-500/25 bg-emerald-950/30 p-2 whitespace-pre-wrap text-emerald-200">
                  {tool.diff.new_text}
                </pre>
              )}
            </div>
          )}
          {tool.outputText && (
            <pre className="max-h-36 overflow-auto rounded bg-slate-900 p-2 whitespace-pre-wrap break-words text-slate-300">
              {tool.outputText}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

function summarizeToolCalls(toolCalls: AcpToolCallState[]): string {
  let cmds = 0;
  let edits = 0;
  let files = 0;
  for (const tc of toolCalls) {
    if (tc.diff || tc.toolKind === "edit") edits += 1;
    else if (tc.toolKind === "execute") cmds += 1;
    else files += 1;
  }
  const parts: string[] = [];
  if (files > 0) parts.push(`${files} 文件`);
  if (cmds > 0) parts.push(`${cmds} 命令`);
  if (edits > 0) parts.push(`${edits} 修改`);
  return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
}

const STARTER_CARDS = [
  {
    title: "审查当前 Git 变更",
    desc: "逐文件检查 Diff，发现潜在 Bug 与边界问题",
    prompt:
      "请查看当前工作区的 git status 和 git diff，逐文件做一次严谨的 Code Review，重点指出潜在 Bug 和优化建议。",
  },
  {
    title: "快速读懂项目架构",
    desc: "梳理目录结构、核心入口与模块依赖关系",
    prompt:
      "请浏览当前工作区的目录结构与关键入口文件，用清晰的中文总结整体架构、核心模块职责与技术栈。",
  },
  {
    title: "运行测试并排查问题",
    desc: "自动执行测试套件，定位并修复失败项",
    prompt:
      "请先识别本项目的构建与测试命令并运行一次，如果有失败或警告，分析根因并给出修复方案。",
  },
  {
    title: "规划新功能方案",
    desc: "先调研代码，给出分步实施计划再动手",
    prompt:
      "我想在这个项目里做一个新功能。请先简要分析现有代码的扩展点和约定，然后询问我要实现的具体需求。",
  },
];

interface ChatTurnItemProps {
  turn: AcpChatTurn;
  isStreamingTurn: boolean;
  isHighlighted: boolean;
  isCopied: boolean;
  thoughtOverride: boolean | undefined;
  toolsOpen: boolean;
  agentName: string;
  activeModelLabel: string | null;
  threadTitle: string;
  hasSaveMemory: boolean;
  onToggleThought: (turnId: string, nextOpen: boolean) => void;
  onToggleTools: (turnId: string) => void;
  onCopy: (turnId: string, text: string) => void;
  onOpenLightbox: (img: { src: string; alt: string }) => void;
  onOpenLocalLink: (rawHref: string, withCtrl: boolean) => void;
  onSaveMemory?: (content: string) => void;
  onInsertToNote: (markdown: string) => void;
  onCreateNote: (title: string, content: string) => void;
}

const ChatTurnItem = memo(function ChatTurnItem({
  turn,
  isStreamingTurn,
  isHighlighted,
  isCopied,
  thoughtOverride,
  toolsOpen,
  agentName,
  activeModelLabel,
  threadTitle,
  hasSaveMemory,
  onToggleThought,
  onToggleTools,
  onCopy,
  onOpenLightbox,
  onOpenLocalLink,
  onSaveMemory,
  onInsertToNote,
  onCreateNote,
}: ChatTurnItemProps) {
  if (turn.role === "user") {
    return (
      <div
        data-turn-id={turn.id}
        className="docrun-ai-msg-in flex justify-end"
      >
        <div
          className={`max-w-[80%] rounded-[18px] rounded-br-[5px] border border-sky-500/30 bg-sky-500/14 px-4 py-2.5 text-[14px] leading-relaxed text-slate-100 ${
            isHighlighted ? "docrun-ai-msg-highlight" : ""
          }`}
        >
          {turn.noteAttached && (
            <div className="mb-1.5 inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
              <FileText className="h-3 w-3" />
              <span>{turn.noteAttached}</span>
            </div>
          )}
          {turn.images && turn.images.length > 0 && (
            <div className={`flex flex-wrap gap-2 ${turn.content ? "mb-2" : ""}`}>
              {turn.images.map((img) =>
                img.dataUrl ? (
                  <button
                    key={img.id}
                    type="button"
                    onClick={() =>
                      onOpenLightbox({
                        src: img.dataUrl,
                        alt: img.name,
                      })
                    }
                    className="group/img relative overflow-hidden rounded-xl border border-sky-400/25 bg-slate-950/60 transition hover:border-sky-400/60"
                    title={`${img.name} · 点击查看大图`}
                  >
                    <img
                      src={img.dataUrl}
                      alt={img.name}
                      className="max-h-44 max-w-[220px] cursor-zoom-in object-cover"
                    />
                  </button>
                ) : (
                  <div
                    key={img.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/25 bg-slate-950/50 px-2.5 py-1.5 text-[11px] text-slate-300"
                    title="历史图片原图保留在电脑端，远程预览已省略以节省流量"
                  >
                    <ImageIcon className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                    <span className="max-w-[180px] truncate">{img.name}</span>
                    <span className="text-[10px] text-slate-500">· 电脑原图</span>
                  </div>
                )
              )}
            </div>
          )}
          {turn.content && (
            <div className="whitespace-pre-wrap break-words">{turn.content}</div>
          )}
        </div>
      </div>
    );
  }

  const tools = turn.toolCalls ?? [];
  const runningTool = tools.find(
    (tc) =>
      tc.status !== "completed" &&
      tc.status !== "done" &&
      tc.status !== "failed" &&
      tc.status !== "error"
  );
  const failedCount = tools.filter(
    (tc) => tc.status === "failed" || tc.status === "error"
  ).length;
  const isActivelyThinking =
    isStreamingTurn && Boolean(turn.thought) && !turn.content;
  // Auto-expand live thinking preview while waiting for answer text so the UI never feels frozen;
  // automatically collapses once final reply starts streaming unless explicitly toggled by user.
  const thoughtOpen =
    thoughtOverride !== undefined ? thoughtOverride : isActivelyThinking;

  return (
    <article
      data-turn-id={turn.id}
      className={`group/turn docrun-ai-msg-in rounded-xl transition ${
        isHighlighted ? "docrun-ai-msg-highlight p-2 -mx-2" : ""
      }`}
    >
      {/* Editorial Role Anchor */}
      <div className="mb-2 flex items-center gap-2 text-xs">
        <span
          className={`inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[7px] text-[11px] font-bold ring-1 ${
            isStreamingTurn
              ? "bg-sky-500/20 text-sky-300 ring-sky-400/50"
              : "bg-sky-500/12 text-sky-400 ring-sky-500/25"
          }`}
        >
          {isStreamingTurn ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            "A"
          )}
        </span>
        <span className="font-semibold text-slate-200">{agentName}</span>
        {activeModelLabel && (
          <span className="text-[11px] text-slate-500">
            · {activeModelLabel}
          </span>
        )}
        {isStreamingTurn && (
          <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-sky-500/12 px-2 py-0.5 text-[10px] font-medium text-sky-300">
            {isActivelyThinking ? "思考中" : runningTool ? "执行工具" : "生成中"}
          </span>
        )}
      </div>

      {/* Compact Single-Row Hairline Activity Pills (Thought + Collapsed Tool Steps) */}
      {(turn.thought || tools.length > 0) && (
        <div className="mb-2.5 space-y-1.5">
          <div className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden">
            {turn.thought && (
              <button
                type="button"
                onClick={() => onToggleThought(turn.id, !thoughtOpen)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition ${
                  thoughtOpen
                    ? "border-sky-500/40 bg-sky-500/10 text-sky-200"
                    : "border-slate-800/80 bg-slate-900/45 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400 ${
                    isActivelyThinking ? "animate-pulse" : ""
                  }`}
                />
                <span>
                  {isActivelyThinking ? "正在思考" : "思考"} ·{" "}
                  {turn.thought.length}字
                </span>
                {thoughtOpen ? (
                  <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />
                )}
              </button>
            )}

            {tools.length > 0 && (
              <button
                type="button"
                onClick={() => onToggleTools(turn.id)}
                className={`inline-flex min-w-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition ${
                  runningTool
                    ? "border-sky-500/40 bg-sky-500/10 text-sky-200"
                    : toolsOpen
                      ? "border-slate-700 bg-slate-900 text-slate-200"
                      : "border-slate-800/80 bg-slate-900/45 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                }`}
              >
                {runningTool ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
                ) : failedCount > 0 ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400" />
                ) : (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                )}
                <span className="min-w-0 truncate">
                  {runningTool
                    ? `执行中：${runningTool.title || runningTool.name} (${tools.length}步)`
                    : `已完成 ${tools.length} 步${summarizeToolCalls(tools)}${
                        failedCount > 0 ? ` · ${failedCount} 失败` : ""
                      }`}
                </span>
                {toolsOpen ? (
                  <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />
                )}
              </button>
            )}
          </div>

          {turn.thought && thoughtOpen && (
            <LiveThoughtBox
              thought={turn.thought}
              isActivelyThinking={isActivelyThinking}
            />
          )}

          {tools.length > 0 && toolsOpen && (
            <div className="docrun-ai-expand max-h-60 divide-y divide-slate-800/55 overflow-y-auto rounded-xl border border-slate-800/75 bg-slate-900/40">
              {tools.map((tc, i) => (
                <InlineToolRow key={`${tc.toolCallId}-${i}`} tool={tc} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Editorial Prose Body — directly on canvas, zero heavy outer wireframe box */}
      <div
        className={isStreamingTurn ? "docrun-stream-bar rounded-lg pt-1.5" : ""}
      >
        {turn.content ? (
          <MarkdownMessage
            content={turn.content}
            isStreaming={isStreamingTurn}
            onOpenLocalLink={onOpenLocalLink}
            onOpenImage={onOpenLightbox}
          />
        ) : isStreamingTurn ? (
          <div className="flex items-center gap-2.5 py-1 text-xs text-slate-400">
            <span className="docrun-typing-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span>
              {runningTool
                ? `正在执行「${runningTool.title || runningTool.name}」…`
                : turn.thought
                  ? "正在深度思考中，马上生成回复…"
                  : "已发送给模型，正在等待首字响应…"}
            </span>
          </div>
        ) : null}
      </div>

      {/* Subtle Ghost Action Bar (no clumsy horizontal divider line; reveals crisply on hover) */}
      {turn.content && !isStreamingTurn && (
        <div className="mt-2.5 flex flex-wrap items-center gap-0.5 text-[11.5px] text-slate-400 opacity-55 transition-opacity group-hover/turn:opacity-100">
          <button
            type="button"
            onClick={() => onCopy(turn.id, turn.content)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-slate-800/70 hover:text-slate-100"
          >
            {isCopied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{isCopied ? "已复制" : "复制"}</span>
          </button>
          {hasSaveMemory && onSaveMemory && (
            <button
              type="button"
              onClick={() => {
                const firstLine =
                  turn.content
                    .split(/\r?\n/)
                    .map((l) => l.trim())
                    .find((l) => l.length > 0) ?? turn.content;
                const snippet =
                  firstLine.length > 260
                    ? `${firstLine.slice(0, 260)}…`
                    : firstLine;
                onSaveMemory(snippet);
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-slate-800/70 hover:text-amber-300"
              title="将要点加入当前项目持久记忆（后续新线程自动注入）"
            >
              <BookmarkPlus className="h-3 w-3" />
              <span>记住</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onInsertToNote(turn.content)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-slate-800/70 hover:text-sky-300"
            title="插入到 DocRun 当前打开的笔记光标处"
          >
            <FileText className="h-3 w-3" />
            <span>插入笔记</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onCreateNote(
                `AI - ${threadTitle}`,
                `# ${threadTitle}\n\n${turn.content}\n`
              )
            }
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition hover:bg-slate-800/70 hover:text-emerald-300"
            title="将此回复直接保存为一篇新的 DocRun Markdown 笔记"
          >
            <FilePlus2 className="h-3 w-3" />
            <span>存为新笔记</span>
          </button>
        </div>
      )}
    </article>
  );
});

export default function WorkbenchChatCanvas({
  project,
  thread,
  status,
  connecting,
  streaming,
  pendingPerms,
  errorMsg,
  loadingState = false,
  onRetryLoad,
  showInspector,
  hideHeader = false,
  isMultiPane = false,
  isFocused = true,
  scrollToTurn = null,
  onSplitRight,
  onSplitDown,
  onPopOutFloat,
  onClosePane,
  onContextMenu,
  onToggleInspector,
  onConnect,
  onDisconnect,
  onQuickPrompt,
  onRespondPermission,
  onEnableAutoApproveNow,
  onInsertToNote,
  onCreateNote,
  onSaveMemory,
  onCreateProject,
  onAddProject,
  onAddRemoteProject,
}: WorkbenchChatCanvasProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [thoughtOverrides, setThoughtOverrides] = useState<
    Record<string, boolean | undefined>
  >({});
  const [expandedToolGroups, setExpandedToolGroups] = useState<
    Record<string, boolean>
  >({});
  const [highlightedTurnId, setHighlightedTurnId] = useState<string | null>(
    null
  );
  const [lightboxImage, setLightboxImage] = useState<{
    src: string;
    alt: string;
  } | null>(null);
  const [filePreviewState, setFilePreviewState] = useState<{
    open: boolean;
    loading: boolean;
    rawHref: string;
    preview: LocalFilePreview | null;
    error: string | null;
  }>({
    open: false,
    loading: false,
    rawHref: "",
    preview: null,
    error: null,
  });
  const effectiveCwdRef = useRef<string | null>(null);
  const remoteRef = useRef(project?.remote ?? null);
  remoteRef.current = project?.remote ?? null;
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const onSaveMemoryRef = useRef(onSaveMemory);
  onSaveMemoryRef.current = onSaveMemory;
  const onInsertToNoteRef = useRef(onInsertToNote);
  onInsertToNoteRef.current = onInsertToNote;
  const onCreateNoteRef = useRef(onCreateNote);
  onCreateNoteRef.current = onCreateNote;

  const stableSaveMemory = useCallback((content: string) => {
    onSaveMemoryRef.current?.(content);
  }, []);
  const stableInsertToNote = useCallback((markdown: string) => {
    onInsertToNoteRef.current(markdown);
  }, []);
  const stableCreateNote = useCallback((title: string, content: string) => {
    onCreateNoteRef.current(title, content);
  }, []);

  const handleToggleThought = useCallback((turnId: string, nextOpen: boolean) => {
    setThoughtOverrides((prev) => ({ ...prev, [turnId]: nextOpen }));
  }, []);

  const handleToggleTools = useCallback((turnId: string) => {
    setExpandedToolGroups((prev) => ({ ...prev, [turnId]: !prev[turnId] }));
  }, []);

  const handleOpenLightbox = useCallback(
    (img: { src: string; alt: string }) => {
      setLightboxImage(img);
    },
    []
  );

  const handleOpenLocalLink = useCallback((rawHref: string) => {
    const clean = rawHref.trim();
    if (!clean) return;
    setFilePreviewState({
      open: true,
      loading: true,
      rawHref: clean,
      preview: null,
      error: null,
    });
    void aiWbReadLocalFilePreview(
      clean,
      effectiveCwdRef.current,
      remoteRef.current
    )
      .then((preview) => {
        setFilePreviewState({
          open: true,
          loading: false,
          rawHref: clean,
          preview,
          error: null,
        });
      })
      .catch((err) => {
        setFilePreviewState({
          open: true,
          loading: false,
          rawHref: clean,
          preview: null,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }, []);

  const turns: AcpChatTurn[] = thread?.turns ?? [];
  const effectiveCwd = thread?.worktree?.path ?? project?.path ?? null;
  effectiveCwdRef.current = effectiveCwd;
  const activeModelLabel = useMemo(() => {
    const opt = status?.config_options?.find(
      (o) => o.category === "model" || o.id.toLowerCase().includes("model")
    );
    const chosen = opt?.options.find((x) => x.value === opt.current_value);
    return chosen?.name ?? null;
  }, [status?.config_options]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({
      behavior: isEinkMotionDisabled() ? "auto" : "smooth",
    });
  }, [turns.length, streaming, pendingPerms.length]);

  useEffect(() => {
    if (!scrollToTurn || !thread || scrollToTurn.threadId !== thread.id) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(
      `[data-turn-id="${CSS.escape(scrollToTurn.turnId)}"]`
    );
    if (!el) return;
    el.scrollIntoView({
      behavior: isEinkMotionDisabled() ? "auto" : "smooth",
      block: "center",
    });
    setHighlightedTurnId(scrollToTurn.turnId);
    const timer = window.setTimeout(() => {
      setHighlightedTurnId((cur) => (cur === scrollToTurn.turnId ? null : cur));
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [scrollToTurn, thread?.id]);

  const handleCopy = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  }, []);

  if (!project || !thread) {
    return (
      <div
        onContextMenu={onContextMenu}
        className="flex h-full flex-1 flex-col items-center justify-center px-6 text-center"
      >
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-sky-500/35 bg-sky-500/15 text-sky-300 shadow-lg">
          {loadingState ? (
            <Loader2 className="h-7 w-7 animate-spin" />
          ) : (
            <Sparkles className="h-7 w-7" />
          )}
        </div>
        <h2 className="text-lg font-semibold text-slate-100">
          {loadingState ? "正在同步项目与对话…" : "DocRun AI 工作台"}
        </h2>
        <p className="mt-2 max-w-md text-xs leading-relaxed text-slate-400">
          {loadingState
            ? "正在从电脑端拉取项目列表与线程状态，请稍候…"
            : "独立于笔记库的 Codex 风格本地/远程 Agent 窗口。添加本地目录或通过 SSH 连接另一台 Linux 项目，开启多条并行线程、Git Worktree 隔离与实时 Diff 审阅。"}
        </p>
        {errorMsg && (
          <div className="mt-4 w-full max-w-md rounded-xl border border-rose-500/40 bg-rose-500/12 px-3.5 py-2.5 text-left text-xs text-rose-200">
            <div className="break-words">{errorMsg}</div>
            {onRetryLoad && (
              <button
                type="button"
                onClick={onRetryLoad}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-rose-500/25 px-3 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-500/35"
              >
                <RefreshCw className="h-3 w-3" />
                <span>重新同步</span>
              </button>
            )}
          </div>
        )}
        {!loadingState && (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {onCreateProject && (
              <button
                type="button"
                onClick={onCreateProject}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-md transition hover:bg-sky-400"
              >
                <Sparkles className="h-4 w-4" />
                <span>新建项目</span>
              </button>
            )}
            <button
              type="button"
              onClick={onAddProject}
              className={
                onCreateProject
                  ? "inline-flex items-center gap-2 rounded-xl border border-sky-500/45 bg-sky-500/15 px-4 py-2 text-xs font-semibold text-sky-200 shadow-md transition hover:bg-sky-500/25"
                  : "inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-md transition hover:bg-sky-400"
              }
            >
              <FolderGit2 className="h-4 w-4" />
              <span>{onCreateProject ? "打开已有项目" : "添加本地项目"}</span>
            </button>
            {onAddRemoteProject && (
              <button
                type="button"
                onClick={onAddRemoteProject}
                className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/45 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-200 shadow-md transition hover:bg-emerald-500/25"
              >
                <Server className="h-4 w-4" />
                <span>连接 SSH 远程 Linux</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      onContextMenu={onContextMenu}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Thread Top Sub-header */}
      {!hideHeader && (
      <div
        className={`flex shrink-0 items-center justify-between gap-2 border-b px-3.5 py-2 transition ${
          isMultiPane && isFocused
            ? "border-sky-500/45 bg-sky-500/8"
            : "border-slate-800/80 bg-slate-950/45"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isMultiPane && (
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                isFocused ? "bg-sky-400" : "bg-slate-600"
              }`}
              title={isFocused ? "当前聚焦分屏" : "点击聚焦此分屏"}
            />
          )}
          {isMultiPane && (
            <span className="hidden shrink-0 rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400 sm:inline">
              {project.name}
            </span>
          )}
          <h2 className="truncate text-xs font-semibold text-slate-100">
            {thread.title}
          </h2>
          {project.remote && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
              title={`SSH 远程项目：${formatProjectLocation(project)}`}
            >
              <Server className="h-2.5 w-2.5 shrink-0" />
              <span className="max-w-[120px] truncate">
                {formatRemoteSshLabel(project.remote)}
              </span>
            </span>
          )}
          {thread.forkedFromThreadId && (
            <span
              className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium text-sky-300"
              title="基于上下文分叉出的独立对话路线，拥有独立 CLI 进程与历史"
            >
              <GitBranch className="h-2.5 w-2.5" />
              <span>分支</span>
            </span>
          )}
          {thread.worktree ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
              title={`隔离 Worktree 目录：${thread.worktree.path}`}
            >
              <GitBranch className="h-3 w-3" />
              <span>{thread.worktree.branch}</span>
            </span>
          ) : (
            <span
              className="hidden truncate rounded-md border border-slate-800 bg-slate-900/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 md:inline-block md:max-w-[260px]"
              title={effectiveCwd ?? undefined}
            >
              {effectiveCwd}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {status?.connected ? (
            <button
              type="button"
              onClick={onDisconnect}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/12 px-2 text-[11px] text-emerald-300 transition hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-200"
              title={`${status.agent_name ?? "Antigravity"} ${status.agent_version ?? ""} 已连接 · 点击断开此线程进程`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              <span className="hidden sm:inline">
                {status.agent_name || "Antigravity"}
              </span>
              <Unplug className="h-3 w-3 opacity-75" />
            </button>
          ) : (
            <button
              type="button"
              disabled={connecting}
              onClick={onConnect}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
              title="连接该线程的 CLI 进程（发送消息时也会自动连接）"
            >
              {connecting ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Plug className="h-3 w-3" />
              )}
              <span>{connecting ? "连接中…" : "连接 CLI"}</span>
            </button>
          )}

          {onSplitRight && (
            <button
              type="button"
              onClick={onSplitRight}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-800 bg-slate-900/70 text-slate-400 transition hover:border-slate-700 hover:text-slate-100"
              title="向右拆分独立分支（继承当前上下文）"
            >
              <Columns2 className="h-3.5 w-3.5" />
            </button>
          )}
          {onSplitDown && (
            <button
              type="button"
              onClick={onSplitDown}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-800 bg-slate-900/70 text-slate-400 transition hover:border-slate-700 hover:text-slate-100"
              title="向下拆分独立分支（继承当前上下文）"
            >
              <Rows2 className="h-3.5 w-3.5" />
            </button>
          )}
          {onPopOutFloat && (
            <button
              type="button"
              onClick={onPopOutFloat}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-800 bg-slate-900/70 text-slate-400 transition hover:border-sky-500/45 hover:text-sky-300"
              title="弹出为可拖拽悬浮聊天窗"
            >
              <PictureInPicture2 className="h-3.5 w-3.5" />
            </button>
          )}

          {onToggleInspector && (
            <button
              type="button"
              onClick={onToggleInspector}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-800 bg-slate-900/70 px-2 text-[11px] text-slate-400 transition hover:border-slate-700 hover:text-slate-100"
              title={showInspector ? "收起右侧 Diff 审阅栏" : "展开右侧 Diff 审阅栏"}
            >
              {showInspector ? (
                <PanelRightClose className="h-3.5 w-3.5" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" />
              )}
              <span className="hidden xl:inline">Diff</span>
            </button>
          )}

          {isMultiPane && onClosePane && (
            <button
              type="button"
              onClick={onClosePane}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-800 bg-slate-900/70 text-slate-400 transition hover:border-rose-500/45 hover:bg-rose-500/15 hover:text-rose-300"
              title="关闭此分屏"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
      )}

      {/* Error Banner */}
      {errorMsg && (
        <div className="mx-auto mt-2 w-full max-w-4xl px-4">
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/12 px-3 py-2 text-xs text-rose-200">
            {errorMsg}
          </div>
        </div>
      )}

      {/* Messages Stream (Design A: Editorial Minimal Flow) */}
      <div
        ref={scrollContainerRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y px-3.5 py-4 sm:px-6 sm:py-6"
      >
        <div className="mx-auto w-full max-w-[760px] space-y-7">
          {turns.length === 0 ? (
            <div className="py-8">
              <div className="text-center">
                <div className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1 text-[11px] text-slate-400">
                  <FolderGit2 className="h-3.5 w-3.5 text-sky-400" />
                  <span>{project.name}</span>
                  {thread.worktree && (
                    <>
                      <span>·</span>
                      <span className="font-mono text-emerald-300">
                        Worktree 隔离
                      </span>
                    </>
                  )}
                </div>
                <h3 className="mt-3 text-base font-semibold text-slate-100">
                  接下来想让 Agent 处理什么？
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  直接输入指令，发送时会自动启动并连接 Antigravity CLI 会话；右侧栏可随时审阅每一行文件改动。
                </p>
              </div>

              <div className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {STARTER_CARDS.map((card) => (
                  <button
                    key={card.title}
                    type="button"
                    onClick={() => onQuickPrompt(card.prompt)}
                    className="group rounded-xl border border-slate-800/90 bg-slate-900/55 p-3.5 text-left transition hover:border-sky-500/45 hover:bg-slate-900"
                  >
                    <div className="text-xs font-semibold text-slate-200 group-hover:text-sky-200">
                      {card.title}
                    </div>
                    <div className="mt-1 text-[11px] leading-relaxed text-slate-500">
                      {card.desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            turns.map((turn, idx) => (
              <ChatTurnItem
                key={turn.id}
                turn={turn}
                isStreamingTurn={idx === turns.length - 1 && streaming}
                isHighlighted={highlightedTurnId === turn.id}
                isCopied={copiedId === turn.id}
                thoughtOverride={thoughtOverrides[turn.id]}
                toolsOpen={Boolean(expandedToolGroups[turn.id])}
                agentName={status?.agent_name || "Antigravity"}
                activeModelLabel={activeModelLabel}
                threadTitle={thread.title}
                hasSaveMemory={Boolean(onSaveMemory)}
                onToggleThought={handleToggleThought}
                onToggleTools={handleToggleTools}
                onCopy={handleCopy}
                onOpenLightbox={handleOpenLightbox}
                onOpenLocalLink={handleOpenLocalLink}
                onSaveMemory={onSaveMemory ? stableSaveMemory : undefined}
                onInsertToNote={stableInsertToNote}
                onCreateNote={stableCreateNote}
              />
            ))
          )}

          {/* Inline Interactive Permission Approval Cards */}
          {pendingPerms.length > 0 && (
            <div className="space-y-2.5">
              {pendingPerms.map((perm) => (
                <div
                  key={perm.requestId}
                  className="rounded-xl border border-amber-500/45 bg-amber-500/10 p-3.5 shadow-lg"
                >
                  <div className="flex items-start gap-2">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-amber-200">
                        需要权限审批：{perm.title || perm.toolName}
                      </div>
                      {perm.rawInput && (
                        <pre className="mt-1.5 max-h-36 overflow-auto rounded-lg bg-slate-950/80 p-2 font-mono text-[10.5px] whitespace-pre-wrap break-all text-slate-300">
                          {perm.rawInput}
                        </pre>
                      )}
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        {perm.options.map((opt) => {
                          const isReject = opt.kind?.includes("reject");
                          return (
                            <button
                              key={opt.option_id}
                              type="button"
                              onClick={() =>
                                onRespondPermission(perm.requestId, opt.option_id)
                              }
                              className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                                isReject
                                  ? "border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                                  : "bg-amber-400 text-slate-950 hover:bg-amber-300"
                              }`}
                            >
                              {opt.name}
                            </button>
                          );
                        })}
                        {onEnableAutoApproveNow && (
                          <button
                            type="button"
                            onClick={onEnableAutoApproveNow}
                            className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
                            title="开启当前线程全自动模式，并自动批准全部待审批项"
                          >
                            开启全自动并放行
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onRespondPermission(perm.requestId, null)}
                          className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* Click-to-zoom Interactive Image Lightbox */}
      <ImageLightbox
        src={lightboxImage?.src ?? null}
        alt={lightboxImage?.alt}
        onClose={() => setLightboxImage(null)}
      />

      {/* Ctrl+Click / Click Local Markdown & Code File Preview Dialog */}
      <LocalFilePreviewModal
        open={filePreviewState.open}
        loading={filePreviewState.loading}
        error={filePreviewState.error}
        preview={filePreviewState.preview}
        rawHref={filePreviewState.rawHref}
        onClose={() =>
          setFilePreviewState((prev) => ({ ...prev, open: false }))
        }
        onOpenHref={handleOpenLocalLink}
        onInsertToNote={stableInsertToNote}
        onCreateNote={stableCreateNote}
      />
    </div>
  );
}

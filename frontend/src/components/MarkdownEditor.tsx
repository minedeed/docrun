import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import Blockquote from "@tiptap/extension-blockquote";
import Link from "@tiptap/extension-link";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, Extension, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  ArrowDownAZ,
  Bold,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Code,
  Code2,
  Copy,
  Eraser,
  FileSpreadsheet,
  FileText,
  GitCompare,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Layers,
  Link2,
  List,
  ListOrdered,
  Minus,
  Paperclip,
  PlayCircle,
  Quote,
  Redo2,
  Replace,
  Scissors,
  Search,
  Sigma,
  Sparkles,
  Strikethrough,
  Table as TableIcon,
  Undo2,
  Wand2,
  Workflow,
  X,
} from "lucide-react";
import {
  androidCapturePhoto,
  androidPickAttachments,
  androidPickPhotos,
  hasAndroidNativeCamera,
  isMobilePlatform,
  isTauriRuntime,
  largeFileInspect,
  onAndroidHardwarePageTurn,
  openExternalUrl,
  pickDesktopAttachments,
  saveVaultAttachment,
  saveVaultAttachmentBase64,
  saveVaultAttachmentFromPath,
  type AndroidPickedMediaItem,
  type BacklinkItem,
  type SavedAttachmentInfo,
  type VaultAttachmentMeta,
} from "../lib/ipc";
import { getAndroidNativeBridge } from "../lib/ipc/transport";
import {
  LARGE_ATTACHMENT_WARN_BYTES,
  buildAttachmentMarkdown,
  isImageFileName,
  prepareBrowserImageForConfirm,
  type PhotoConfirmCandidate,
} from "../lib/attachments";
import { useIsCompactLayout } from "../lib/useCompactLayout";
import {
  clearDoubleTapArtifacts,
  createDoubleTapTracker,
  isDoubleTapExcludedTarget,
  isDoubleTapFullscreenContext,
} from "../lib/doubleTap";
import { isEinkEdition } from "../lib/themes";
import {
  convertCase,
  decodeBase64Utf8,
  decodeHtmlEntities,
  deduplicateLines,
  encodeBase64Utf8,
  encodeHtmlEntities,
  escapeUnicode,
  removeEmptyLines,
  sortLines,
  trimLines,
  unescapeUnicode,
} from "../lib/textTools";
import {
  dumpBase64TextToBinaryFile,
  pickBinaryFileAsBase64,
} from "../lib/encodeDecodeActions";
import ContextMenu, {
  type ContextMenuItem,
  type ContextMenuState,
} from "./ContextMenu";
import EinkSidePageButtons, { EinkNavModeToggle } from "./EinkSidePageButtons";
import {
  createLongPressHandlers,
  type ContextPointEvent,
} from "../lib/touch";
import {
  buildWikilinkHref,
  markdownToHtml,
  parseWikilinkHref,
} from "../lib/markdown";
import {
  parseMarkdownInWorker,
  prewarmMarkdownWorker,
  serializeDocInWorker,
} from "../lib/markdownWorkerClient";
import { tiptapJsonToMarkdown } from "../lib/tiptapJsonToMarkdown";
import { parseReaderBacklink } from "../lib/reader";
import { useDocRunStore } from "../store/docrunStore";
import CodeMirrorBox, { type CodeMirrorBoxHandle } from "./CodeMirrorBox";
import {
  DetailsBlockNode,
  FootnoteRefNode,
  HighlightMark,
  TocBlockNode,
} from "./ExtendedMarkdownNodes";
import { FrontmatterNode } from "./FrontmatterNode";
import AttachmentPickerModal, {
  type LargeFileWarningItem,
} from "./AttachmentPickerModal";
import {
  VaultAttachment,
  setVaultAttachmentActionHandlers,
} from "./VaultAttachmentNode";
import { MathBlock, MathInline } from "./MathNodes";
import { RunnableCodeBlock } from "./RunnableCodeBlock";
import { notifyEditorTyping, VaultImage } from "./VaultImageNode";

/**
 * O(1) empty-document placeholder extension.
 * Replaces `@tiptap/extension-placeholder` which walks `doc.descendants()` over all
 * hundreds of nodes on every single keystroke and selection change.
 */
const FastEmptyPlaceholder = Extension.create({
  name: "fastEmptyPlaceholder",
  addProseMirrorPlugins() {
    const placeholderText =
      "开始写标准 Markdown，输入 / 唤起块菜单，输入 [[ 插入双向链接...";
    return [
      new Plugin({
        key: new PluginKey("fastEmptyPlaceholder"),
        props: {
          decorations: ({ doc }) => {
            if (
              doc.childCount !== 1 ||
              !doc.firstChild ||
              doc.firstChild.type.name !== "paragraph" ||
              doc.firstChild.content.size > 0
            ) {
              return null;
            }
            return DecorationSet.create(doc, [
              Decoration.node(0, doc.firstChild.nodeSize, {
                class: "is-empty is-editor-empty",
                "data-placeholder": placeholderText,
              }),
            ]);
          },
        },
      }),
    ];
  },
});

const CalloutBlockquote = Blockquote.extend({
  addAttributes() {
    return {
      callout: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-callout"),
        renderHTML: (attrs) =>
          attrs.callout ? { "data-callout": attrs.callout } : {},
      },
    };
  },
});

export type EditorMode = "wysiwyg" | "source";

export interface VaultNoteOption {
  relPath: string;
  title: string;
}

interface SlashCommandItem {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  run: (editor: Editor) => void;
}

const SLASH_ITEMS: SlashCommandItem[] = [
  {
    id: "h1",
    label: "一级标题",
    hint: "# Heading 1",
    keywords: "h1 heading 标题",
    run: (ed) => ed.chain().focus().toggleHeading({ level: 1 }).run(),
  },
  {
    id: "h2",
    label: "二级标题",
    hint: "## Heading 2",
    keywords: "h2 heading 标题",
    run: (ed) => ed.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    id: "h3",
    label: "三级标题",
    hint: "### Heading 3",
    keywords: "h3 heading 标题",
    run: (ed) => ed.chain().focus().toggleHeading({ level: 3 }).run(),
  },
  {
    id: "code-python",
    label: "Python 代码块",
    hint: "可本地沙箱运行",
    keywords: "python py code 代码",
    run: (ed) => ed.chain().focus().setCodeBlock({ language: "python" }).run(),
  },
  {
    id: "code-js",
    label: "JavaScript 代码块",
    hint: "Node.js 本地沙箱",
    keywords: "javascript js node code 代码",
    run: (ed) =>
      ed.chain().focus().setCodeBlock({ language: "javascript" }).run(),
  },
  {
    id: "code-c",
    label: "C / C++ 代码块",
    hint: "GCC 本地编译运行",
    keywords: "c cpp c++ gcc code 代码",
    run: (ed) => ed.chain().focus().setCodeBlock({ language: "c" }).run(),
  },
  {
    id: "code-rust",
    label: "Rust 代码块",
    hint: "rustc 本地编译运行",
    keywords: "rust rs code 代码",
    run: (ed) => ed.chain().focus().setCodeBlock({ language: "rust" }).run(),
  },
  {
    id: "code-sql",
    label: "SQL 数据表查询",
    hint: "零依赖内置 SQLite",
    keywords: "sql sqlite database 数据库 查询 表格",
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({
          type: "codeBlock",
          attrs: { language: "sql" },
          content: [
            {
              type: "text",
              text: "CREATE TABLE items (id INT, name TEXT, score INT);\nINSERT INTO items VALUES (1, 'DocRun', 100), (2, 'SQLite', 95);\nSELECT * FROM items ORDER BY score DESC;",
            },
          ],
        })
        .run(),
  },
  {
    id: "callout-tip",
    label: "提示框 Callout",
    hint: "> [!TIP]",
    keywords: "callout tip note warning alert 提示 警告",
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({
          type: "blockquote",
          attrs: { callout: "tip" },
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "在这里输入重点提示内容..." }],
            },
          ],
        })
        .run(),
  },
  {
    id: "mermaid",
    label: "Mermaid 流程图",
    hint: "实时渲染图表",
    keywords: "mermaid flowchart sequence diagram 流程图 时序图 图表",
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({
          type: "codeBlock",
          attrs: { language: "mermaid" },
          content: [
            {
              type: "text",
              text: "flowchart LR\n  A[开始] --> B[处理] --> C[完成]",
            },
          ],
        })
        .run(),
  },
  {
    id: "math-block",
    label: "数学公式块 (KaTeX)",
    hint: "$$...$$",
    keywords: "math katex latex formula 数学 公式",
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({
          type: "mathBlock",
          attrs: { latex: "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}" },
        })
        .run(),
  },
  {
    id: "math-inline",
    label: "行内公式 (KaTeX)",
    hint: "$E = mc^2$",
    keywords: "math inline katex 行内公式",
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({
          type: "mathInline",
          attrs: { latex: "E = mc^2" },
        })
        .run(),
  },
  {
    id: "task",
    label: "任务清单",
    hint: "- [ ] Todo",
    keywords: "task todo checkbox 任务 待办",
    run: (ed) => ed.chain().focus().toggleTaskList().run(),
  },
  {
    id: "table",
    label: "GFM 表格",
    hint: "3 × 3 表格",
    keywords: "table grid 表格",
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run(),
  },
  {
    id: "quote",
    label: "引用块",
    hint: "> Blockquote",
    keywords: "quote blockquote 引用",
    run: (ed) => ed.chain().focus().toggleBlockquote().run(),
  },
  {
    id: "attachment",
    label: "插入图片 / 文件附件",
    hint: "拍照 / 相册 / PDF / ZIP",
    keywords: "attachment file image photo camera 附件 文件 图片 拍照 照片",
    run: () => {
      window.dispatchEvent(new CustomEvent("docrun://open-editor-attachment"));
    },
  },
  {
    id: "details",
    label: "折叠块 (Details)",
    hint: "<details>",
    keywords: "details collapse toggle summary 折叠 展开",
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({
          type: "detailsBlock",
          attrs: { summary: "点击展开详情", body: "在这里填写折叠正文..." },
        })
        .run(),
  },
  {
    id: "toc",
    label: "自动目录 ([TOC])",
    hint: "[TOC]",
    keywords: "toc outline contents 目录 大纲",
    run: (ed) => ed.chain().focus().insertContent({ type: "tocBlock" }).run(),
  },
  {
    id: "footnote",
    label: "脚注引用 ([^1])",
    hint: "[^1]",
    keywords: "footnote note 脚注 注释",
    run: (ed) =>
      ed
        .chain()
        .focus()
        .insertContent({ type: "footnoteRef", attrs: { id: "1" } })
        .run(),
  },
  {
    id: "hr",
    label: "分割线",
    hint: "---",
    keywords: "hr divider line 分割线",
    run: (ed) => ed.chain().focus().setHorizontalRule().run(),
  },
];

interface PopupState {
  open: boolean;
  query: string;
  rangeFrom: number;
  rangeTo: number;
  x: number;
  y: number;
}

export interface EditorSelectionActions {
  getSelectedText: () => string;
  insertAtCursor: (text: string) => void;
  replaceSelection: (text: string) => boolean;
}

interface MarkdownEditorProps {
  noteKey: string;
  markdown: string;
  mode: EditorMode;
  onChange: (nextMarkdown: string) => void;
  onMarkDirty?: () => void;
  registerFlush?: (fn: (() => string | null) | null) => void;
  registerSelectionActions?: (actions: EditorSelectionActions | null) => void;
  scrollToHeadingIndex?: number | null;
  availableNotes?: VaultNoteOption[];
  backlinks?: BacklinkItem[];
  onOpenReaderBacklink?: (target: {
    articleId?: string;
    highlightId?: string;
    url?: string;
  }) => void;
  onOpenWikilink?: (target: string) => void;
  onOpenNotePath?: (relPath: string) => void;
  onToggleEditorMode?: () => void;
  onOpenTextWorkbench?: () => void;
  onOpenBinaryBase64?: () => void;
  onOpenCsvEditor?: () => void;
  onOpenDiffCompare?: () => void;
  onOpenMacros?: () => void;
  onAskAi?: (prompt: string) => void;
  onLookupText?: (text: string) => void;
  onShowToast?: (msg: string) => void;
  onOpenPdfAttachment?: (meta: VaultAttachmentMeta) => void;
  fullscreenReading?: boolean;
  onToggleFullscreenReading?: () => void;
}

const MarkdownEditor = memo(function MarkdownEditor({
  noteKey,
  markdown,
  mode,
  onChange,
  onMarkDirty,
  registerFlush,
  registerSelectionActions,
  scrollToHeadingIndex,
  availableNotes = [],
  backlinks = [],
  onOpenReaderBacklink,
  onOpenWikilink,
  onOpenNotePath,
  onToggleEditorMode,
  onOpenTextWorkbench,
  onOpenBinaryBase64,
  onOpenCsvEditor,
  onOpenDiffCompare,
  onOpenMacros,
  onAskAi,
  onLookupText,
  onShowToast,
  onOpenPdfAttachment,
  fullscreenReading = false,
  onToggleFullscreenReading,
}: MarkdownEditorProps) {
  const isCompactLayout = useIsCompactLayout();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onMarkDirtyRef = useRef(onMarkDirty);
  onMarkDirtyRef.current = onMarkDirty;
  const onBacklinkRef = useRef(onOpenReaderBacklink);
  onBacklinkRef.current = onOpenReaderBacklink;
  const onWikilinkRef = useRef(onOpenWikilink);
  onWikilinkRef.current = onOpenWikilink;
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;
  const onOpenPdfAttachmentRef = useRef(onOpenPdfAttachment);
  onOpenPdfAttachmentRef.current = onOpenPdfAttachment;

  // Attachment & camera picker state (shared across WYSIWYG & Source modes)
  type PendingAttachmentJob =
    | { kind: "browser-files"; files: File[] }
    | { kind: "android-items"; items: AndroidPickedMediaItem[] }
    | { kind: "desktop-paths"; paths: Array<{ path: string; name: string; sizeBytes: number }> };

  const [attachModalMode, setAttachModalMode] = useState<
    "closed" | "picker" | "photo-confirm" | "large-warning"
  >("closed");
  const [attachBusy, setAttachBusy] = useState(false);
  const [photoCandidate, setPhotoCandidate] =
    useState<PhotoConfirmCandidate | null>(null);
  const [largeWarningItems, setLargeWarningItems] = useState<
    LargeFileWarningItem[]
  >([]);
  const pendingLargeJobRef = useRef<PendingAttachmentJob | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const openAttachmentPickerRef = useRef<() => void>(() => {});
  const processDroppedOrPastedFilesRef = useRef<(files: File[]) => void>(
    () => {}
  );

  const canTakePhoto = useMemo(() => {
    const androidBridge = getAndroidNativeBridge();
    if (androidBridge) {
      return hasAndroidNativeCamera();
    }
    return isMobilePlatform() || isCompactLayout;
  }, [isCompactLayout]);

  useEffect(() => {
    setVaultAttachmentActionHandlers({
      onToast: (msg) => onShowToastRef.current?.(msg),
      onOpenPdfInReader: (meta) => onOpenPdfAttachmentRef.current?.(meta),
    });
  }, []);

  const lastEmittedMdRef = useRef(markdown);
  const loadedNoteKeyRef = useRef(noteKey);
  const needsInitialAsyncLoadRef = useRef(markdown.length > 15000);
  const mdSyncTimerRef = useRef<number | null>(null);
  const hasPendingEditsRef = useRef(false);
  const syncSeqRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sourceCmRef = useRef<CodeMirrorBoxHandle | null>(null);

  const [slash, setSlash] = useState<PopupState | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [wikilinkPopup, setWikilinkPopup] = useState<PopupState | null>(null);
  const [wikilinkIndex, setWikilinkIndex] = useState(0);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  // In-document Find & Replace (`Ctrl+F`)
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findRegex, setFindRegex] = useState(false);
  const [findActiveIdx, setFindActiveIdx] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  const notebookContextMode = useDocRunStore((s) => s.notebookContextMode);
  const setNotebookContextMode = useDocRunStore((s) => s.setNotebookContextMode);
  const triggerRunAll = useDocRunStore((s) => s.triggerRunAll);

  // Pre-warm the Markdown Web Worker thread once during idle after mount so first edit has zero cold-start latency
  useEffect(() => {
    const timer = window.setTimeout(() => prewarmMarkdownWorker(), 1200);
    return () => window.clearTimeout(timer);
  }, []);

  const handleToggleFind = useCallback(() => {
    setFindOpen((v) => !v);
    window.setTimeout(() => findInputRef.current?.focus(), 20);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen(true);
        window.setTimeout(() => findInputRef.current?.focus(), 20);
      } else if (e.key === "Escape" && findOpen) {
        setFindOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [findOpen]);

  const filteredSlashItems = useMemo(() => {
    if (!slash) return [];
    const q = slash.query.trim().toLowerCase();
    if (!q) return SLASH_ITEMS;
    return SLASH_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q)
    );
  }, [slash]);

  const filteredWikilinkNotes = useMemo(() => {
    if (!wikilinkPopup) return [];
    const q = wikilinkPopup.query.trim().toLowerCase();
    const list = q
      ? availableNotes.filter(
          (n) =>
            n.title.toLowerCase().includes(q) ||
            n.relPath.toLowerCase().includes(q)
        )
      : availableNotes;
    return list.slice(0, 12);
  }, [availableNotes, wikilinkPopup]);

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        blockquote: false,
      }),
      CalloutBlockquote,
      FrontmatterNode,
      HighlightMark,
      FootnoteRefNode,
      DetailsBlockNode,
      TocBlockNode,
      RunnableCodeBlock,
      MathBlock,
      MathInline,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        protocols: ["http", "https", "mailto", "wikilink"],
      }),
      VaultAttachment,
      VaultImage,
      FastEmptyPlaceholder,
    ],
    content: markdown.length > 15000 ? "" : markdownToHtml(markdown),
    editorProps: {
      attributes: {
        class: "docrun-prose min-h-[420px] pb-16",
        spellcheck: "false",
        autocorrect: "off",
        autocapitalize: "off",
      },
      handleClick: (_view, _pos, event) => {
        const link = (event.target as HTMLElement | null)?.closest("a");
        const href = link?.getAttribute("href");
        if (!href) return false;

        const wiki = parseWikilinkHref(href);
        if (wiki && onWikilinkRef.current) {
          event.preventDefault();
          onWikilinkRef.current(wiki.target);
          return true;
        }

        const backlink = parseReaderBacklink(href);
        if (backlink && onBacklinkRef.current) {
          event.preventDefault();
          onBacklinkRef.current(backlink);
          return true;
        }

        if (/^https?:\/\//i.test(href)) {
          event.preventDefault();
          if (event.ctrlKey || event.metaKey) {
            void openExternalUrl(href);
          } else if (onBacklinkRef.current) {
            onBacklinkRef.current({ url: href });
          }
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        const items = event.clipboardData?.items;
        if (!items) return false;
        const pastedFiles: File[] = [];
        for (const item of Array.from(items)) {
          if (item.kind === "file") {
            const f = item.getAsFile();
            if (f) pastedFiles.push(f);
          }
        }
        if (pastedFiles.length > 0) {
          event.preventDefault();
          processDroppedOrPastedFilesRef.current(pastedFiles);
          return true;
        }
        return false;
      },
      handleDrop: (_view, event, _slice, moved) => {
        if (moved) return false;
        const droppedFiles = Array.from(event.dataTransfer?.files ?? []);
        if (droppedFiles.length === 0) return false;
        event.preventDefault();
        processDroppedOrPastedFilesRef.current(droppedFiles);
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      notifyEditorTyping();
      hasPendingEditsRef.current = true;
      syncSeqRef.current += 1;
      onMarkDirtyRef.current?.();

      // Adaptive idle debounce + Web Worker sub-thread Markdown serialization:
      // Main thread only extracts lightweight ProseMirror JSON (`getJSON()`),
      // while full Markdown conversion runs off-thread in `markdownWorker.ts`.
      const delayMs = ed.state.doc.content.size > 20000 ? 1200 : 600;
      if (mdSyncTimerRef.current !== null) {
        window.clearTimeout(mdSyncTimerRef.current);
      }
      mdSyncTimerRef.current = window.setTimeout(() => {
        mdSyncTimerRef.current = null;
        if (!hasPendingEditsRef.current || ed.isDestroyed) return;
        hasPendingEditsRef.current = false;

        const seq = ++syncSeqRef.current;
        const targetNoteKey = loadedNoteKeyRef.current;
        const docJson = ed.getJSON();

        void serializeDocInWorker(docJson)
          .then((nextMd) => {
            if (
              ed.isDestroyed ||
              syncSeqRef.current !== seq ||
              loadedNoteKeyRef.current !== targetNoteKey
            ) {
              return;
            }
            if (nextMd !== lastEmittedMdRef.current) {
              lastEmittedMdRef.current = nextMd;
              onChangeRef.current(nextMd);
            }
          })
          .catch(() => {
            if (
              ed.isDestroyed ||
              syncSeqRef.current !== seq ||
              loadedNoteKeyRef.current !== targetNoteKey
            ) {
              return;
            }
            const nextMd = tiptapJsonToMarkdown(docJson);
            if (nextMd !== lastEmittedMdRef.current) {
              lastEmittedMdRef.current = nextMd;
              onChangeRef.current(nextMd);
            }
          });
      }, delayMs);

      const { from, empty } = ed.state.selection;
      if (!empty) {
        setSlash(null);
        setWikilinkPopup(null);
        return;
      }
      const $pos = ed.state.doc.resolve(from);
      if ($pos.parent.type.name !== "paragraph") {
        setSlash(null);
        setWikilinkPopup(null);
        return;
      }
      const textBefore = $pos.parent.textBetween(0, $pos.parentOffset, "\0", "\0");

      // 1. Detect `[[` WikiLink autocomplete trigger
      const wikiMatch = textBefore.match(/\[\[([^[\]\n]*)$/);
      if (wikiMatch) {
        const query = wikiMatch[1];
        const startPos = from - query.length - 2;
        const coords = ed.view.coordsAtPos(from);
        setWikilinkPopup({
          open: true,
          query,
          rangeFrom: startPos,
          rangeTo: from,
          x: coords.left,
          y: coords.bottom + 6,
        });
        setWikilinkIndex(0);
        setSlash(null);
        return;
      }
      setWikilinkPopup(null);

      // 2. Detect `/` Slash command trigger
      const slashMatch = textBefore.match(/(?:^|\s)\/([a-zA-Z0-9\u4e00-\u9fa5_-]*)$/);
      if (slashMatch) {
        const query = slashMatch[1];
        const slashStart = from - query.length - 1;
        const coords = ed.view.coordsAtPos(from);
        setSlash({
          open: true,
          query,
          rangeFrom: slashStart,
          rangeTo: from,
          x: coords.left,
          y: coords.bottom + 6,
        });
        setSlashIndex(0);
      } else {
        setSlash(null);
      }
    },
  });

  // Compute match ranges for enhanced Find & Replace (case-sensitive + regex + prev/next jump)
  const findResult = useMemo(() => {
    if (!findOpen) {
      return {
        matches: [] as Array<{ start: number; end: number }>,
        error: null as string | null,
      };
    }
    const q = findQuery;
    if (!q) {
      return { matches: [] as Array<{ start: number; end: number }>, error: null as string | null };
    }
    const source =
      mode === "wysiwyg" && editor && !editor.isDestroyed
        ? tiptapJsonToMarkdown(editor.getJSON())
        : markdown;
    try {
      const pattern = findRegex
        ? q
        : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(pattern, findCaseSensitive ? "g" : "gi");
      const matches: Array<{ start: number; end: number }> = [];
      let m: RegExpExecArray | null;
      while ((m = re.exec(source)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        matches.push({ start: m.index, end: m.index + m[0].length });
        if (matches.length >= 2000) break;
      }
      return { matches, error: null as string | null };
    } catch (err) {
      return {
        matches: [] as Array<{ start: number; end: number }>,
        error: err instanceof Error ? err.message : "无效正则表达式",
      };
    }
  }, [editor, findOpen, findQuery, findCaseSensitive, findRegex, markdown, mode]);

  const findMatchCount = findResult.matches.length;

  useEffect(() => {
    if (findMatchCount === 0) {
      setFindActiveIdx(0);
    } else if (findActiveIdx >= findMatchCount) {
      setFindActiveIdx(0);
    }
  }, [findMatchCount, findActiveIdx]);

  const jumpToFindMatch = useCallback(
    (targetIdx: number) => {
      if (findMatchCount === 0 || !findQuery) return;
      const wrapped =
        ((targetIdx % findMatchCount) + findMatchCount) % findMatchCount;
      setFindActiveIdx(wrapped);

      if (mode === "source") {
        const hit = findResult.matches[wrapped];
        if (hit && sourceCmRef.current) {
          sourceCmRef.current.selectRange(hit.start, hit.end);
        }
        return;
      }

      if (editor && !editor.isDestroyed) {
        try {
          const pattern = findRegex
            ? findQuery
            : findQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(pattern, findCaseSensitive ? "g" : "gi");
          const pmMatches: Array<{ from: number; to: number }> = [];
          editor.state.doc.descendants((node, pos) => {
            if (!node.isText || !node.text) return;
            re.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = re.exec(node.text)) !== null) {
              if (m[0].length === 0) {
                re.lastIndex += 1;
                continue;
              }
              pmMatches.push({
                from: pos + m.index,
                to: pos + m.index + m[0].length,
              });
              if (pmMatches.length >= 2000) return false;
            }
          });
          if (pmMatches.length > 0) {
            const target = pmMatches[wrapped % pmMatches.length];
            editor
              .chain()
              .setTextSelection({ from: target.from, to: target.to })
              .scrollIntoView()
              .run();
          }
        } catch {
          // ignore invalid regex
        }
      }
    },
    [editor, findCaseSensitive, findMatchCount, findQuery, findRegex, findResult.matches, mode]
  );

  const handleReplaceOne = () => {
    if (!findQuery || findMatchCount === 0) return;
    const currentMd =
      mode === "wysiwyg" && editor && !editor.isDestroyed
        ? tiptapJsonToMarkdown(editor.getJSON())
        : markdown;
    const target = findResult.matches[findActiveIdx % findMatchCount];
    if (!target) return;
    let rep = replaceText;
    if (findRegex) {
      try {
        const re = new RegExp(findQuery, findCaseSensitive ? "" : "i");
        rep = currentMd.slice(target.start, target.end).replace(re, replaceText);
      } catch {
        return;
      }
    }
    const next =
      currentMd.slice(0, target.start) + rep + currentMd.slice(target.end);
    if (mode === "wysiwyg" && editor && !editor.isDestroyed) {
      lastEmittedMdRef.current = next;
      editor.commands.setContent(markdownToHtml(next), false);
    }
    onChange(next);
  };

  const handleReplaceAll = () => {
    if (!findQuery || findMatchCount === 0) return;
    const currentMd =
      mode === "wysiwyg" && editor && !editor.isDestroyed
        ? tiptapJsonToMarkdown(editor.getJSON())
        : markdown;
    try {
      const pattern = findRegex
        ? findQuery
        : findQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(pattern, findCaseSensitive ? "g" : "gi");
      const next = findRegex
        ? currentMd.replace(re, replaceText)
        : currentMd.replace(re, () => replaceText);
      if (next !== currentMd) {
        if (mode === "wysiwyg" && editor && !editor.isDestroyed) {
          lastEmittedMdRef.current = next;
          editor.commands.setContent(markdownToHtml(next), false);
        }
        onChange(next);
      }
    } catch {
      // ignore invalid regex
    }
  };

  useEffect(() => {
    if (!registerFlush) return;
    registerFlush(() => {
      if (mdSyncTimerRef.current !== null) {
        window.clearTimeout(mdSyncTimerRef.current);
        mdSyncTimerRef.current = null;
      }
      if (
        hasPendingEditsRef.current &&
        editor &&
        !editor.isDestroyed &&
        mode === "wysiwyg"
      ) {
        hasPendingEditsRef.current = false;
        syncSeqRef.current += 1;
        const nextMd = tiptapJsonToMarkdown(editor.getJSON());
        lastEmittedMdRef.current = nextMd;
        return nextMd;
      }
      return null;
    });
    return () => registerFlush(null);
  }, [editor, mode, registerFlush]);

  // Flush any pending debounced Markdown sync before switching mode or unmounting
  useEffect(() => {
    return () => {
      if (mdSyncTimerRef.current !== null) {
        window.clearTimeout(mdSyncTimerRef.current);
        mdSyncTimerRef.current = null;
      }
      if (
        hasPendingEditsRef.current &&
        editor &&
        !editor.isDestroyed &&
        mode === "wysiwyg"
      ) {
        hasPendingEditsRef.current = false;
        syncSeqRef.current += 1;
        const nextMd = tiptapJsonToMarkdown(editor.getJSON());
        if (nextMd !== lastEmittedMdRef.current) {
          lastEmittedMdRef.current = nextMd;
          onChangeRef.current(nextMd);
        }
      }
    };
  }, [editor, noteKey, mode]);

  // Sync external note changes or Source -> WYSIWYG mode switches into TipTap.
  // Large docs (>15KB) parse Markdown -> HTML inside the Web Worker sub-thread so UI stays responsive.
  useEffect(() => {
    if (!editor) return;
    const noteChanged = loadedNoteKeyRef.current !== noteKey;
    const contentChangedExternally = markdown !== lastEmittedMdRef.current;
    const initialAsync = needsInitialAsyncLoadRef.current;

    if (
      mode === "wysiwyg" &&
      (initialAsync || noteChanged || contentChangedExternally)
    ) {
      needsInitialAsyncLoadRef.current = false;
      if (mdSyncTimerRef.current !== null) {
        window.clearTimeout(mdSyncTimerRef.current);
        mdSyncTimerRef.current = null;
      }
      hasPendingEditsRef.current = false;
      const loadSeq = ++syncSeqRef.current;
      loadedNoteKeyRef.current = noteKey;
      lastEmittedMdRef.current = markdown;

      if (markdown.length > 15000) {
        void parseMarkdownInWorker(markdown)
          .then((html) => {
            if (editor.isDestroyed || syncSeqRef.current !== loadSeq) return;
            editor.commands.setContent(html, false);
          })
          .catch(() => {
            if (editor.isDestroyed || syncSeqRef.current !== loadSeq) return;
            editor.commands.setContent(markdownToHtml(markdown), false);
          });
      } else {
        editor.commands.setContent(markdownToHtml(markdown), false);
      }
    }
  }, [editor, markdown, mode, noteKey]);

  const appTheme = useDocRunStore((s) => s.appTheme);
  const einkNavMode = useDocRunStore((s) => s.settings.einkNavMode);
  const isEinkTheme = appTheme === "eink" || isEinkEdition();
  const isEink = isEinkTheme && einkNavMode === "paginated";
  const mdScrollRef = useRef<HTMLDivElement | null>(null);
  const mdWheelCooldownRef = useRef<number>(0);
  const mdTouchRef = useRef<{ x: number; y: number } | null>(null);
  const [mdPageInfo, setMdPageInfo] = useState<{ page: number; total: number }>({
    page: 1,
    total: 1,
  });

  const syncMdPageInfo = useCallback(() => {
    const el = mdScrollRef.current;
    if (!el) return;
    const step = Math.max(160, Math.round(el.clientHeight * 0.9));
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    if (maxScroll <= 12) {
      setMdPageInfo((prev) =>
        prev.page === 1 && prev.total === 1 ? prev : { page: 1, total: 1 }
      );
      return;
    }
    const total = Math.max(1, Math.ceil(maxScroll / step) + 1);
    const page =
      el.scrollTop >= maxScroll - 8
        ? total
        : Math.min(total, Math.max(1, Math.round(el.scrollTop / step) + 1));
    setMdPageInfo((prev) =>
      prev.page === page && prev.total === total ? prev : { page, total }
    );
  }, []);

  const turnMdPage = useCallback(
    (delta: number) => {
      const el = mdScrollRef.current;
      if (!el) return;
      const step = Math.max(160, Math.round(el.clientHeight * 0.9));
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (maxScroll <= 0) return;
      const nextTop = Math.max(
        0,
        Math.min(maxScroll, Math.round(el.scrollTop + delta * step))
      );
      el.scrollTop = nextTop;
      syncMdPageInfo();
    },
    [syncMdPageInfo]
  );

  const doubleTapRef = useRef(createDoubleTapTracker());

  // Lock TipTap read-only and dismiss virtual keyboard while in Mobile/Ink fullscreen reading mode.
  useEffect(() => {
    if (editor && !editor.isDestroyed) {
      editor.setEditable(!fullscreenReading);
    }
    if (fullscreenReading) {
      setSlash(null);
      clearDoubleTapArtifacts();
    }
  }, [editor, fullscreenReading]);

  const handleCanvasClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (!onToggleFullscreenReading) return;
      if (!isDoubleTapFullscreenContext()) return;
      if (isDoubleTapExcludedTarget(e.target)) return;
      const pending = doubleTapRef.current.isPending();
      const sel = window.getSelection()?.toString().trim();
      if (!pending && sel) {
        doubleTapRef.current.reset();
        return;
      }
      // In E-Ink paginated fullscreen reading, single-tapping left/right edges turns pages
      // without triggering fullscreen toggle.
      if (isEink && fullscreenReading && mdPageInfo.total > 1) {
        const rect = e.currentTarget.getBoundingClientRect();
        const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
        if (relX < 0.25) {
          doubleTapRef.current.reset();
          turnMdPage(-1);
          return;
        }
        if (relX > 0.75) {
          doubleTapRef.current.reset();
          turnMdPage(1);
          return;
        }
      }
      if (doubleTapRef.current.recordTap(e.clientX, e.clientY)) {
        e.preventDefault();
        clearDoubleTapArtifacts();
        onToggleFullscreenReading();
      }
    },
    [
      fullscreenReading,
      isEink,
      mdPageInfo.total,
      onToggleFullscreenReading,
      turnMdPage,
    ]
  );

  // Track Markdown page count & position in E-Ink mode (instant zero-animation paging)
  useEffect(() => {
    if (!isEink) return;
    const el = mdScrollRef.current;
    if (!el) return;
    const raf = window.requestAnimationFrame(syncMdPageInfo);
    const ro = new ResizeObserver(syncMdPageInfo);
    ro.observe(el);
    if (el.firstElementChild) {
      ro.observe(el.firstElementChild);
    }
    const mo = new MutationObserver(syncMdPageInfo);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
    };
  }, [isEink, mode, noteKey, syncMdPageInfo]);

  // Reset to page 1 instantaneously when switching notes in E-Ink mode
  useEffect(() => {
    if (!isEink) return;
    if (mdScrollRef.current) {
      mdScrollRef.current.scrollTop = 0;
    }
    window.requestAnimationFrame(syncMdPageInfo);
  }, [isEink, noteKey, mode, syncMdPageInfo]);

  // Hardware volume keys turn Markdown pages instantaneously in E-Ink mode
  useEffect(() => {
    if (!isEink) return;
    return onAndroidHardwarePageTurn((delta) => {
      turnMdPage(delta);
    });
  }, [isEink, turnMdPage]);

  // Scroll to heading when clicked in Outline sidebar
  useEffect(() => {
    if (
      scrollToHeadingIndex === null ||
      scrollToHeadingIndex === undefined ||
      mode !== "wysiwyg" ||
      !containerRef.current
    ) {
      return;
    }
    const headings = containerRef.current.querySelectorAll(
      ".docrun-prose h1, .docrun-prose h2, .docrun-prose h3, .docrun-prose h4, .docrun-prose h5, .docrun-prose h6"
    );
    const target = headings[scrollToHeadingIndex];
    if (target) {
      target.scrollIntoView({
        behavior: isEinkTheme ? "auto" : "smooth",
        block: "start",
      });
      if (isEink) {
        window.requestAnimationFrame(syncMdPageInfo);
      }
    }
  }, [scrollToHeadingIndex, mode, isEink, isEinkTheme, syncMdPageInfo]);

  const applySlashItem = (item: SlashCommandItem) => {
    if (!editor || !slash) return;
    editor
      .chain()
      .focus()
      .deleteRange({ from: slash.rangeFrom, to: slash.rangeTo })
      .run();
    item.run(editor);
    setSlash(null);
  };

  const applyWikilinkTarget = (targetTitle: string) => {
    if (!editor || !wikilinkPopup) return;
    const cleanTarget = targetTitle.replace(/\.md$/i, "").trim();
    if (!cleanTarget) return;
    const href = buildWikilinkHref(cleanTarget);
    editor
      .chain()
      .focus()
      .deleteRange({
        from: wikilinkPopup.rangeFrom,
        to: wikilinkPopup.rangeTo,
      })
      .insertContent([
        {
          type: "text",
          text: cleanTarget,
          marks: [{ type: "link", attrs: { href } }],
        },
        { type: "text", text: " " },
      ])
      .run();
    setWikilinkPopup(null);
  };

  // Keyboard navigation while Slash menu is open (IME-safe for fcitx5/ibus)
  useEffect(() => {
    if (!slash?.open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setSlash(null);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) =>
          filteredSlashItems.length ? (i + 1) % filteredSlashItems.length : 0
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex((i) =>
          filteredSlashItems.length
            ? (i - 1 + filteredSlashItems.length) % filteredSlashItems.length
            : 0
        );
      } else if (e.key === "Enter" && filteredSlashItems.length > 0) {
        e.preventDefault();
        const chosen =
          filteredSlashItems[slashIndex % filteredSlashItems.length];
        if (chosen) applySlashItem(chosen);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slash, slashIndex, filteredSlashItems, editor]);

  // Keyboard navigation while `[[` WikiLink autocomplete is open (IME-safe)
  useEffect(() => {
    if (!wikilinkPopup?.open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setWikilinkPopup(null);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setWikilinkIndex((i) =>
          filteredWikilinkNotes.length
            ? (i + 1) % filteredWikilinkNotes.length
            : 0
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setWikilinkIndex((i) =>
          filteredWikilinkNotes.length
            ? (i - 1 + filteredWikilinkNotes.length) %
              filteredWikilinkNotes.length
            : 0
        );
      } else if (e.key === "Enter") {
        e.preventDefault();
        const chosen =
          filteredWikilinkNotes[
            wikilinkIndex % Math.max(1, filteredWikilinkNotes.length)
          ];
        if (chosen) {
          applyWikilinkTarget(chosen.title);
        } else if (wikilinkPopup.query.trim()) {
          applyWikilinkTarget(wikilinkPopup.query.trim());
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wikilinkPopup, wikilinkIndex, filteredWikilinkNotes, editor]);

  useEffect(() => {
    if (!registerSelectionActions) return;
    registerSelectionActions({
      getSelectedText: () => {
        if (mode === "source") {
          return (
            sourceCmRef.current?.getSelectedText() ||
            window.getSelection()?.toString() ||
            ""
          );
        }
        if (editor) {
          const { from, to } = editor.state.selection;
          if (to > from) {
            return editor.state.doc.textBetween(from, to, "\n");
          }
        }
        return window.getSelection()?.toString() || "";
      },
      insertAtCursor: (text: string) => {
        if (mode === "source" && sourceCmRef.current) {
          sourceCmRef.current.insertAtCursor(text);
          return;
        }
        if (editor) {
          const { from, to } = editor.state.selection;
          editor.chain().focus().insertContentAt({ from, to }, text).run();
        }
      },
      replaceSelection: (text: string) => {
        if (mode === "source" && sourceCmRef.current) {
          const sel = sourceCmRef.current.getSelectedText();
          if (sel) {
            sourceCmRef.current.replaceSelection(text);
            return true;
          }
          return false;
        }
        if (editor) {
          const { from, to } = editor.state.selection;
          if (to > from) {
            editor.chain().focus().insertContentAt({ from, to }, text).run();
            return true;
          }
        }
        return false;
      },
    });
    return () => registerSelectionActions(null);
  }, [editor, mode, registerSelectionActions]);

  const openSourceContextMenu = useCallback(
    (e: ContextPointEvent) => {
      e.preventDefault?.();
      const selected =
        sourceCmRef.current?.getSelectedText() ||
        window.getSelection()?.toString() ||
        "";
      const hasSel = selected.length > 0;

      const applySourceTextTransform = (
        fn: (src: string) => string,
        successMsg: string
      ) => {
        try {
          if (hasSel && sourceCmRef.current) {
            sourceCmRef.current.replaceSelection(fn(selected));
          } else {
            onChange(fn(markdown));
          }
          onShowToast?.(successMsg);
        } catch (err) {
          onShowToast?.(`转换失败：${String(err)}`);
        }
      };

      const runSourceBinaryToBase64 = async (includeDataUri: boolean) => {
        try {
          const res = await pickBinaryFileAsBase64({ includeDataUri });
          if (res.cancelled) return;
          if (res.base64 !== undefined) {
            if (sourceCmRef.current) {
              sourceCmRef.current.insertAtCursor(res.base64);
            } else {
              onChange(markdown + res.base64);
            }
          }
          onShowToast?.(res.summary);
        } catch (err) {
          onShowToast?.(`二进制转 Base64 失败：${String(err)}`);
        }
      };

      const runSourceBase64ToBinary = async () => {
        try {
          const target = hasSel ? selected : markdown;
          const res = await dumpBase64TextToBinaryFile(target);
          if (res.cancelled) return;
          onShowToast?.(res.summary);
        } catch (err) {
          onShowToast?.(`Base64 转二进制失败：${String(err)}`);
        }
      };

      const items: ContextMenuItem[] = [
        {
          id: "src-copy",
          label: "复制",
          shortcut: "Ctrl+C",
          icon: <Copy className="h-3.5 w-3.5" />,
          disabled: !hasSel,
          onClick: () => {
            if (hasSel) void navigator.clipboard.writeText(selected);
          },
        },
        {
          id: "src-copy-all",
          label: "复制全文",
          icon: <Copy className="h-3.5 w-3.5" />,
          onClick: () => void navigator.clipboard.writeText(markdown),
        },
        {
          id: "src-paste",
          label: "粘贴到光标处",
          shortcut: "Ctrl+V",
          icon: <Clipboard className="h-3.5 w-3.5" />,
          dividerAfter: true,
          onClick: () => {
            void navigator.clipboard
              .readText()
              .then((clip) => {
                if (!clip) return;
                if (sourceCmRef.current) {
                  sourceCmRef.current.insertAtCursor(clip);
                } else {
                  onChange(markdown + clip);
                }
              })
              .catch(() => {});
          },
        },
        {
          id: "src-encode-decode",
          label: "编码与解码",
          icon: <Code className="h-3.5 w-3.5" />,
          children: [
            {
              id: "src-enc-b64",
              label: hasSel ? "选中文本转 Base64" : "全文转 Base64",
              onClick: () =>
                applySourceTextTransform(encodeBase64Utf8, "已编码为 Base64"),
            },
            {
              id: "src-dec-b64",
              label: hasSel ? "选中 Base64 转纯文本" : "全文 Base64 转纯文本",
              dividerAfter: true,
              onClick: () =>
                applySourceTextTransform(decodeBase64Utf8, "已解码 Base64 为纯文本"),
            },
            {
              id: "src-bin-to-b64",
              label: "二进制文件转 Base64（插入光标）",
              onClick: () => void runSourceBinaryToBase64(false),
            },
            {
              id: "src-bin-to-datauri",
              label: "二进制文件转 Base64（含数据前缀）",
              onClick: () => void runSourceBinaryToBase64(true),
            },
            {
              id: "src-b64-to-bin",
              label: hasSel
                ? "选中 Base64 转二进制文件..."
                : "全文 Base64 转二进制文件...",
              dividerAfter: true,
              onClick: () => void runSourceBase64ToBinary(),
            },
            {
              id: "src-url-enc",
              label: "网址编码",
              onClick: () =>
                applySourceTextTransform(encodeURIComponent, "已完成网址编码"),
            },
            {
              id: "src-url-dec",
              label: "网址解码",
              onClick: () =>
                applySourceTextTransform(decodeURIComponent, "已完成网址解码"),
            },
            {
              id: "src-html-enc",
              label: "网页实体编码",
              onClick: () =>
                applySourceTextTransform(encodeHtmlEntities, "已完成网页实体编码"),
            },
            {
              id: "src-html-dec",
              label: "网页实体解码",
              onClick: () =>
                applySourceTextTransform(decodeHtmlEntities, "已完成网页实体解码"),
            },
            {
              id: "src-uni-enc",
              label: "统一码转义",
              onClick: () =>
                applySourceTextTransform(escapeUnicode, "已完成统一码转义"),
            },
            {
              id: "src-uni-dec",
              label: "统一码反转义",
              onClick: () =>
                applySourceTextTransform(unescapeUnicode, "已完成统一码反转义"),
            },
          ],
        },
        {
          id: "src-quick-clean",
          label: "快速全文整理",
          icon: <ArrowDownAZ className="h-3.5 w-3.5" />,
          children: [
            {
              id: "src-trim-end",
              label: "清除每行尾随空格",
              onClick: () => onChange(trimLines(markdown, "end")),
            },
            {
              id: "src-no-empty",
              label: "删除所有空行",
              onClick: () => onChange(removeEmptyLines(markdown, true)),
            },
            {
              id: "src-dedup",
              label: "删除重复行",
              onClick: () => onChange(deduplicateLines(markdown).output),
            },
            {
              id: "src-sort",
              label: "按行升序排列",
              onClick: () => onChange(sortLines(markdown, "alpha-asc")),
            },
          ],
        },
        {
          id: "src-tools",
          label: "打开高级文本工具",
          icon: <Wand2 className="h-3.5 w-3.5" />,
          dividerAfter: true,
          children: [
            ...(onOpenTextWorkbench
              ? [
                  {
                    id: "tool-wb",
                    label: "文本清洗与批量替换",
                    shortcut: "Ctrl+Shift+E",
                    icon: <Wand2 className="h-3.5 w-3.5" />,
                    onClick: onOpenTextWorkbench,
                  },
                ]
              : []),
            ...(onOpenBinaryBase64
              ? [
                  {
                    id: "tool-bin-b64",
                    label: "二进制与 Base64 互转",
                    icon: <Code className="h-3.5 w-3.5" />,
                    onClick: onOpenBinaryBase64,
                  },
                ]
              : []),
            ...(onOpenCsvEditor
              ? [
                  {
                    id: "tool-csv",
                    label: "表格数据编辑",
                    shortcut: "Ctrl+Shift+G",
                    icon: <FileSpreadsheet className="h-3.5 w-3.5" />,
                    onClick: onOpenCsvEditor,
                  },
                ]
              : []),
            ...(onOpenDiffCompare
              ? [
                  {
                    id: "tool-diff",
                    label: "文档对比与合并",
                    shortcut: "Ctrl+Shift+D",
                    icon: <GitCompare className="h-3.5 w-3.5" />,
                    onClick: onOpenDiffCompare,
                  },
                ]
              : []),
            ...(onOpenMacros
              ? [
                  {
                    id: "tool-macro",
                    label: "自动化宏脚本",
                    shortcut: "Ctrl+Shift+M",
                    icon: <Sparkles className="h-3.5 w-3.5" />,
                    onClick: onOpenMacros,
                  },
                ]
              : []),
          ],
        },
        ...(onAskAi
          ? [
              {
                id: "src-ask-ai",
                label: hasSel ? "AI 润色 / 解释选中内容" : "打开 AI 写作助手",
                icon: <Sparkles className="h-3.5 w-3.5 text-violet-400" />,
                onClick: () =>
                  onAskAi(
                    hasSel
                      ? `请帮我润色或清晰解释以下内容，必要时给出改进后的 Markdown：\n\n${selected}`
                      : ""
                  ),
              },
            ]
          : []),
        ...(onLookupText && hasSel
          ? [
              {
                id: "src-lookup",
                label: "划词查词 / 翻译",
                icon: <Search className="h-3.5 w-3.5 text-emerald-400" />,
                onClick: () => onLookupText(selected),
              },
            ]
          : []),
        ...(onToggleEditorMode
          ? [
              {
                id: "src-to-wysiwyg",
                label: "切换为渲染阅读模式",
                shortcut: "Ctrl+/",
                icon: <FileText className="h-3.5 w-3.5" />,
                onClick: onToggleEditorMode,
              },
            ]
          : []),
      ];
      setCtxMenu({ x: e.clientX, y: e.clientY, items });
    },
    [
      markdown,
      onAskAi,
      onChange,
      onLookupText,
      onOpenBinaryBase64,
      onOpenCsvEditor,
      onOpenDiffCompare,
      onOpenMacros,
      onOpenTextWorkbench,
      onShowToast,
      onToggleEditorMode,
    ]
  );

  const openWysiwygContextMenu = useCallback(
    (e: ContextPointEvent) => {
      if (!editor) return;
      e.preventDefault?.();
      const { from, to } = editor.state.selection;
      const hasSel = to > from;
      const selText = hasSel
        ? editor.state.doc.textBetween(from, to, "\n")
        : "";

      const replaceSelectionWith = (transformed: string) => {
        if (!hasSel) return;
        editor
          .chain()
          .focus()
          .insertContentAt({ from, to }, transformed)
          .run();
      };

      const applyWysiwygCodec = (
        fn: (src: string) => string,
        successMsg: string
      ) => {
        try {
          if (hasSel) {
            replaceSelectionWith(fn(selText));
          } else {
            const fullText = editor.getText();
            const converted = fn(fullText);
            editor.commands.setContent(
              `<p>${converted.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`
            );
          }
          onShowToast?.(successMsg);
        } catch (err) {
          onShowToast?.(`转换失败：${String(err)}`);
        }
      };

      const runWysiwygBinaryToBase64 = async (includeDataUri: boolean) => {
        try {
          const res = await pickBinaryFileAsBase64({ includeDataUri });
          if (res.cancelled) return;
          if (res.base64 !== undefined) {
            editor
              .chain()
              .focus()
              .insertContentAt({ from, to }, res.base64)
              .run();
          }
          onShowToast?.(res.summary);
        } catch (err) {
          onShowToast?.(`二进制转 Base64 失败：${String(err)}`);
        }
      };

      const runWysiwygBase64ToBinary = async () => {
        try {
          const target = hasSel ? selText : editor.getText();
          const res = await dumpBase64TextToBinaryFile(target);
          if (res.cancelled) return;
          onShowToast?.(res.summary);
        } catch (err) {
          onShowToast?.(`Base64 转二进制失败：${String(err)}`);
        }
      };

      const items: ContextMenuItem[] = [
        {
          id: "ed-cut",
          label: "剪切",
          shortcut: "Ctrl+X",
          icon: <Scissors className="h-3.5 w-3.5" />,
          disabled: !hasSel,
          onClick: () => {
            if (!hasSel) return;
            void navigator.clipboard.writeText(selText);
            editor.chain().focus().deleteRange({ from, to }).run();
          },
        },
        {
          id: "ed-copy",
          label: "复制",
          shortcut: "Ctrl+C",
          icon: <Copy className="h-3.5 w-3.5" />,
          disabled: !hasSel,
          onClick: () => {
            if (hasSel) void navigator.clipboard.writeText(selText);
          },
        },
        {
          id: "ed-copy-quote",
          label: "复制为引用格式",
          icon: <Quote className="h-3.5 w-3.5" />,
          disabled: !hasSel,
          onClick: () => {
            if (!hasSel) return;
            const quoted = selText
              .split("\n")
              .map((l) => `> ${l}`)
              .join("\n");
            void navigator.clipboard.writeText(quoted);
          },
        },
        {
          id: "ed-paste",
          label: "粘贴纯文本",
          shortcut: "Ctrl+V",
          icon: <Clipboard className="h-3.5 w-3.5" />,
          onClick: () => {
            void navigator.clipboard
              .readText()
              .then((clip) => {
                if (clip) editor.chain().focus().insertContent(clip).run();
              })
              .catch(() => {});
          },
        },
        {
          id: "ed-select-all",
          label: "全选正文",
          shortcut: "Ctrl+A",
          dividerAfter: true,
          onClick: () => editor.chain().focus().selectAll().run(),
        },
        {
          id: "ed-undo",
          label: "撤销",
          shortcut: "Ctrl+Z",
          icon: <Undo2 className="h-3.5 w-3.5" />,
          disabled: !editor.can().undo(),
          onClick: () => editor.chain().focus().undo().run(),
        },
        {
          id: "ed-redo",
          label: "重做",
          shortcut: "Ctrl+Y",
          icon: <Redo2 className="h-3.5 w-3.5" />,
          disabled: !editor.can().redo(),
          dividerAfter: true,
          onClick: () => editor.chain().focus().redo().run(),
        },
        {
          id: "ed-format",
          label: "文字格式",
          icon: <Bold className="h-3.5 w-3.5" />,
          children: [
            {
              id: "fmt-bold",
              label: "加粗",
              shortcut: "Ctrl+B",
              icon: <Bold className="h-3.5 w-3.5" />,
              onClick: () => editor.chain().focus().toggleBold().run(),
            },
            {
              id: "fmt-italic",
              label: "斜体",
              shortcut: "Ctrl+I",
              icon: <Italic className="h-3.5 w-3.5" />,
              onClick: () => editor.chain().focus().toggleItalic().run(),
            },
            {
              id: "fmt-strike",
              label: "删除线",
              icon: <Strikethrough className="h-3.5 w-3.5" />,
              onClick: () => editor.chain().focus().toggleStrike().run(),
            },
            {
              id: "fmt-hl",
              label: "荧光高亮",
              icon: <Highlighter className="h-3.5 w-3.5" />,
              onClick: () =>
                editor.chain().focus().toggleMark("highlight").run(),
            },
            {
              id: "fmt-code",
              label: "行内代码",
              icon: <Code className="h-3.5 w-3.5" />,
              dividerAfter: true,
              onClick: () => editor.chain().focus().toggleCode().run(),
            },
            {
              id: "fmt-link",
              label: "插入或修改链接",
              icon: <Link2 className="h-3.5 w-3.5" />,
              onClick: () => {
                const prev =
                  (editor.getAttributes("link").href as string | undefined) ??
                  "https://";
                const url = window.prompt("请输入链接地址：", prev);
                if (url === null) return;
                if (!url.trim()) {
                  editor.chain().focus().unsetLink().run();
                } else {
                  editor
                    .chain()
                    .focus()
                    .extendMarkRange("link")
                    .setLink({ href: url.trim() })
                    .run();
                }
              },
            },
            {
              id: "fmt-clear",
              label: "清除文字格式",
              icon: <Eraser className="h-3.5 w-3.5" />,
              onClick: () =>
                editor.chain().focus().unsetAllMarks().clearNodes().run(),
            },
          ],
        },
        {
          id: "ed-insert",
          label: "插入块元素",
          icon: <Code2 className="h-3.5 w-3.5" />,
          children: [
            {
              id: "ins-h1",
              label: "一级标题",
              icon: <Heading1 className="h-3.5 w-3.5" />,
              onClick: () =>
                editor.chain().focus().toggleHeading({ level: 1 }).run(),
            },
            {
              id: "ins-h2",
              label: "二级标题",
              icon: <Heading2 className="h-3.5 w-3.5" />,
              onClick: () =>
                editor.chain().focus().toggleHeading({ level: 2 }).run(),
            },
            {
              id: "ins-h3",
              label: "三级标题",
              icon: <Heading3 className="h-3.5 w-3.5" />,
              dividerAfter: true,
              onClick: () =>
                editor.chain().focus().toggleHeading({ level: 3 }).run(),
            },
            {
              id: "ins-ul",
              label: "无序列表",
              icon: <List className="h-3.5 w-3.5" />,
              onClick: () => editor.chain().focus().toggleBulletList().run(),
            },
            {
              id: "ins-ol",
              label: "有序列表",
              icon: <ListOrdered className="h-3.5 w-3.5" />,
              onClick: () => editor.chain().focus().toggleOrderedList().run(),
            },
            {
              id: "ins-todo",
              label: "待办任务清单",
              icon: <CheckSquare className="h-3.5 w-3.5" />,
              onClick: () => editor.chain().focus().toggleTaskList().run(),
            },
            {
              id: "ins-quote",
              label: "引用块",
              icon: <Quote className="h-3.5 w-3.5" />,
              dividerAfter: true,
              onClick: () => editor.chain().focus().toggleBlockquote().run(),
            },
            {
              id: "ins-code",
              label: "可运行代码块",
              icon: <Code2 className="h-3.5 w-3.5" />,
              onClick: () =>
                editor
                  .chain()
                  .focus()
                  .setCodeBlock({ language: "python" })
                  .run(),
            },
            {
              id: "ins-table",
              label: "三行三列表格",
              icon: <TableIcon className="h-3.5 w-3.5" />,
              onClick: () =>
                editor
                  .chain()
                  .focus()
                  .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                  .run(),
            },
            {
              id: "ins-math",
              label: "数学公式块",
              icon: <Sigma className="h-3.5 w-3.5" />,
              onClick: () =>
                editor
                  .chain()
                  .focus()
                  .insertContent({
                    type: "mathBlock",
                    attrs: { latex: "E = mc^2" },
                  })
                  .run(),
            },
            {
              id: "ins-mermaid",
              label: "流程图",
              icon: <Workflow className="h-3.5 w-3.5" />,
              onClick: () =>
                editor
                  .chain()
                  .focus()
                  .insertContent({
                    type: "codeBlock",
                    attrs: { language: "mermaid" },
                    content: [
                      { type: "text", text: "flowchart LR\n  A[开始] --> B[完成]" },
                    ],
                  })
                  .run(),
            },
            {
              id: "ins-details",
              label: "折叠展开块",
              onClick: () =>
                editor
                  .chain()
                  .focus()
                  .insertContent({
                    type: "detailsBlock",
                    attrs: {
                      summary: "点击展开详情",
                      body: "在这里填写折叠正文...",
                    },
                  })
                  .run(),
            },
            {
              id: "ins-toc",
              label: "自动生成目录",
              onClick: () =>
                editor.chain().focus().insertContent({ type: "tocBlock" }).run(),
            },
            {
              id: "ins-hr",
              label: "分割线",
              icon: <Minus className="h-3.5 w-3.5" />,
              onClick: () => editor.chain().focus().setHorizontalRule().run(),
            },
          ],
        },
        ...(hasSel
          ? [
              {
                id: "ed-sel-transform",
                label: "选中文本转换",
                icon: <ArrowDownAZ className="h-3.5 w-3.5" />,
                children: [
                  {
                    id: "sel-upper",
                    label: "转为全部大写",
                    onClick: () =>
                      replaceSelectionWith(convertCase(selText, "upper")),
                  },
                  {
                    id: "sel-lower",
                    label: "转为全部小写",
                    onClick: () =>
                      replaceSelectionWith(convertCase(selText, "lower")),
                  },
                  {
                    id: "sel-title",
                    label: "首字母大写",
                    onClick: () =>
                      replaceSelectionWith(convertCase(selText, "title")),
                  },
                  {
                    id: "sel-trim",
                    label: "清除首尾空白",
                    dividerAfter: true,
                    onClick: () =>
                      replaceSelectionWith(trimLines(selText, "both")),
                  },
                  {
                    id: "sel-dedup",
                    label: "选中行去重",
                    onClick: () =>
                      replaceSelectionWith(deduplicateLines(selText).output),
                  },
                  {
                    id: "sel-sort",
                    label: "选中行升序排列",
                    onClick: () =>
                      replaceSelectionWith(sortLines(selText, "alpha-asc")),
                  },
                ],
              },
            ]
          : []),
        {
          id: "ed-encode-decode",
          label: "编码与解码",
          icon: <Code className="h-3.5 w-3.5" />,
          children: [
            {
              id: "ed-enc-b64",
              label: hasSel ? "选中文本转 Base64" : "全文转 Base64",
              onClick: () =>
                applyWysiwygCodec(encodeBase64Utf8, "已编码为 Base64"),
            },
            {
              id: "ed-dec-b64",
              label: hasSel ? "选中 Base64 转纯文本" : "全文 Base64 转纯文本",
              dividerAfter: true,
              onClick: () =>
                applyWysiwygCodec(decodeBase64Utf8, "已解码 Base64 为纯文本"),
            },
            {
              id: "ed-bin-to-b64",
              label: "二进制文件转 Base64（插入光标）",
              onClick: () => void runWysiwygBinaryToBase64(false),
            },
            {
              id: "ed-bin-to-datauri",
              label: "二进制文件转 Base64（含数据前缀）",
              onClick: () => void runWysiwygBinaryToBase64(true),
            },
            {
              id: "ed-b64-to-bin",
              label: hasSel
                ? "选中 Base64 转二进制文件..."
                : "全文 Base64 转二进制文件...",
              dividerAfter: true,
              onClick: () => void runWysiwygBase64ToBinary(),
            },
            {
              id: "ed-url-enc",
              label: "网址编码",
              onClick: () =>
                applyWysiwygCodec(encodeURIComponent, "已完成网址编码"),
            },
            {
              id: "ed-url-dec",
              label: "网址解码",
              onClick: () =>
                applyWysiwygCodec(decodeURIComponent, "已完成网址解码"),
            },
            {
              id: "ed-html-enc",
              label: "网页实体编码",
              onClick: () =>
                applyWysiwygCodec(encodeHtmlEntities, "已完成网页实体编码"),
            },
            {
              id: "ed-html-dec",
              label: "网页实体解码",
              onClick: () =>
                applyWysiwygCodec(decodeHtmlEntities, "已完成网页实体解码"),
            },
            {
              id: "ed-uni-enc",
              label: "统一码转义",
              onClick: () =>
                applyWysiwygCodec(escapeUnicode, "已完成统一码转义"),
            },
            {
              id: "ed-uni-dec",
              label: "统一码反转义",
              onClick: () =>
                applyWysiwygCodec(unescapeUnicode, "已完成统一码反转义"),
            },
          ],
        },
        {
          id: "ed-tools",
          label: "文本与文档工具",
          icon: <Wand2 className="h-3.5 w-3.5" />,
          dividerAfter: true,
          children: [
            ...(onOpenTextWorkbench
              ? [
                  {
                    id: "ed-tool-wb",
                    label: "文本清洗与批量替换",
                    shortcut: "Ctrl+Shift+E",
                    icon: <Wand2 className="h-3.5 w-3.5" />,
                    onClick: onOpenTextWorkbench,
                  },
                ]
              : []),
            ...(onOpenBinaryBase64
              ? [
                  {
                    id: "ed-tool-bin-b64",
                    label: "二进制与 Base64 互转",
                    icon: <Code className="h-3.5 w-3.5" />,
                    onClick: onOpenBinaryBase64,
                  },
                ]
              : []),
            ...(onOpenCsvEditor
              ? [
                  {
                    id: "ed-tool-csv",
                    label: "表格数据编辑",
                    shortcut: "Ctrl+Shift+G",
                    icon: <FileSpreadsheet className="h-3.5 w-3.5" />,
                    onClick: onOpenCsvEditor,
                  },
                ]
              : []),
            ...(onOpenDiffCompare
              ? [
                  {
                    id: "ed-tool-diff",
                    label: "文档对比与合并",
                    shortcut: "Ctrl+Shift+D",
                    icon: <GitCompare className="h-3.5 w-3.5" />,
                    onClick: onOpenDiffCompare,
                  },
                ]
              : []),
            ...(onOpenMacros
              ? [
                  {
                    id: "ed-tool-macro",
                    label: "自动化宏脚本",
                    shortcut: "Ctrl+Shift+M",
                    icon: <Sparkles className="h-3.5 w-3.5" />,
                    dividerAfter: true,
                    onClick: onOpenMacros,
                  },
                ]
              : []),
            {
              id: "ed-run-all",
              label: "运行本文全部代码块",
              icon: <PlayCircle className="h-3.5 w-3.5" />,
              onClick: () => triggerRunAll(),
            },
          ],
        },
        {
          id: "ed-find",
          label: "文档内查找与替换",
          shortcut: "Ctrl+F",
          icon: <Search className="h-3.5 w-3.5" />,
          onClick: handleToggleFind,
        },
        ...(onAskAi
          ? [
              {
                id: "ed-ask-ai",
                label: hasSel ? "AI 润色 / 解释选中内容" : "打开 AI 写作助手",
                icon: <Sparkles className="h-3.5 w-3.5 text-violet-400" />,
                onClick: () =>
                  onAskAi(
                    hasSel
                      ? `请帮我润色或清晰解释以下内容，必要时给出改进后的 Markdown：\n\n${selText}`
                      : ""
                  ),
              },
            ]
          : []),
        ...(onLookupText && hasSel
          ? [
              {
                id: "ed-lookup",
                label: "划词查词 / 翻译",
                icon: <Search className="h-3.5 w-3.5 text-emerald-400" />,
                onClick: () => onLookupText(selText),
              },
            ]
          : []),
        ...(onToggleEditorMode
          ? [
              {
                id: "ed-to-source",
                label: "切换为纯源码模式",
                shortcut: "Ctrl+/",
                icon: <Code2 className="h-3.5 w-3.5" />,
                onClick: onToggleEditorMode,
              },
            ]
          : []),
      ];

      setCtxMenu({ x: e.clientX, y: e.clientY, items });
    },
    [
      editor,
      handleToggleFind,
      onAskAi,
      onLookupText,
      onOpenBinaryBase64,
      onOpenCsvEditor,
      onOpenDiffCompare,
      onOpenMacros,
      onOpenTextWorkbench,
      onShowToast,
      onToggleEditorMode,
      triggerRunAll,
    ]
  );

  const insertSavedAttachments = useCallback(
    (items: Array<{ saved: SavedAttachmentInfo; caption?: string }>) => {
      if (items.length === 0) return;
      if (mode === "source") {
        const lines = items.map(({ saved, caption }) =>
          saved.is_image
            ? `![${caption || saved.file_name}](${saved.rel_path})`
            : buildAttachmentMarkdown(saved.file_name, saved.rel_path)
        );
        const block = `${lines.join("\n")}\n`;
        if (sourceCmRef.current) {
          sourceCmRef.current.insertAtCursor(block);
        } else {
          onChangeRef.current(`${markdown}\n${block}`);
        }
        return;
      }

      if (!editor || editor.isDestroyed) return;
      const nodes: Array<Record<string, unknown>> = [];
      items.forEach(({ saved, caption }, idx) => {
        if (saved.is_image) {
          nodes.push({
            type: "image",
            attrs: {
              src: saved.rel_path,
              alt: caption || saved.file_name,
            },
          });
        } else {
          nodes.push({
            type: "vaultAttachment",
            attrs: {
              href: saved.rel_path,
              name: saved.file_name,
            },
          });
        }
        if (idx < items.length - 1) {
          nodes.push({ type: "text", text: " " });
        }
      });
      editor.chain().focus().insertContent(nodes).run();
    },
    [editor, markdown, mode]
  );

  const commitBrowserFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setAttachBusy(true);
      try {
        const savedList: Array<{ saved: SavedAttachmentInfo }> = [];
        for (const f of files) {
          const buf = await f.arrayBuffer();
          const saved = await saveVaultAttachment(
            f.name || `attachment-${Date.now()}`,
            new Uint8Array(buf)
          );
          savedList.push({ saved });
        }
        insertSavedAttachments(savedList);
        onShowToastRef.current?.(
          savedList.length === 1
            ? `已插入：${savedList[0].saved.file_name}`
            : `已插入 ${savedList.length} 个附件`
        );
      } catch (err) {
        onShowToastRef.current?.(`保存附件失败：${String(err)}`);
      } finally {
        setAttachBusy(false);
        setAttachModalMode("closed");
        pendingLargeJobRef.current = null;
      }
    },
    [insertSavedAttachments]
  );

  const commitAndroidMediaItems = useCallback(
    async (items: AndroidPickedMediaItem[]) => {
      if (items.length === 0) return;
      setAttachBusy(true);
      try {
        const savedList: Array<{ saved: SavedAttachmentInfo }> = [];
        for (const it of items) {
          const srcPath = it.isImage
            ? it.stdCachePath || it.cachePath
            : it.cachePath;
          const saved = await saveVaultAttachmentFromPath(srcPath, it.fileName);
          savedList.push({ saved });
        }
        insertSavedAttachments(savedList);
        onShowToastRef.current?.(
          savedList.length === 1
            ? `已插入：${savedList[0].saved.file_name}`
            : `已插入 ${savedList.length} 个附件`
        );
      } catch (err) {
        onShowToastRef.current?.(`保存附件失败：${String(err)}`);
      } finally {
        setAttachBusy(false);
        setAttachModalMode("closed");
        pendingLargeJobRef.current = null;
      }
    },
    [insertSavedAttachments]
  );

  const commitDesktopPathItems = useCallback(
    async (
      paths: Array<{ path: string; name: string; sizeBytes: number }>
    ) => {
      if (paths.length === 0) return;
      setAttachBusy(true);
      try {
        const savedList: Array<{ saved: SavedAttachmentInfo }> = [];
        for (const p of paths) {
          const saved = await saveVaultAttachmentFromPath(p.path, p.name);
          savedList.push({ saved });
        }
        insertSavedAttachments(savedList);
        onShowToastRef.current?.(
          savedList.length === 1
            ? `已插入：${savedList[0].saved.file_name}`
            : `已插入 ${savedList.length} 个附件`
        );
      } catch (err) {
        onShowToastRef.current?.(`保存附件失败：${String(err)}`);
      } finally {
        setAttachBusy(false);
        setAttachModalMode("closed");
        pendingLargeJobRef.current = null;
      }
    },
    [insertSavedAttachments]
  );

  const handleBrowserFilesWithWarning = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const oversized = files
        .filter((f) => !isImageFileName(f.name) && f.size > LARGE_ATTACHMENT_WARN_BYTES)
        .map((f) => ({ fileName: f.name, sizeBytes: f.size }));
      if (oversized.length > 0) {
        pendingLargeJobRef.current = { kind: "browser-files", files };
        setLargeWarningItems(oversized);
        setAttachModalMode("large-warning");
        return;
      }
      void commitBrowserFiles(files);
    },
    [commitBrowserFiles]
  );

  processDroppedOrPastedFilesRef.current = handleBrowserFilesWithWarning;

  const openAttachmentPicker = useCallback(() => {
    setAttachModalMode("picker");
  }, []);
  openAttachmentPickerRef.current = openAttachmentPicker;

  useEffect(() => {
    const onOpenEvt = () => openAttachmentPickerRef.current();
    window.addEventListener("docrun://open-editor-attachment", onOpenEvt);
    return () =>
      window.removeEventListener("docrun://open-editor-attachment", onOpenEvt);
  }, []);

  const toPhotoCandidateFromAndroid = (
    item: AndroidPickedMediaItem,
    source: "camera" | "gallery"
  ): PhotoConfirmCandidate => ({
    fileName: item.fileName,
    mimeType: item.mimeType || "image/jpeg",
    previewDataUrl: item.previewDataUrl || "",
    stdCachePath: item.stdCachePath || item.cachePath,
    origCachePath: item.origCachePath || item.cachePath,
    stdSizeBytes: item.stdSizeBytes ?? item.sizeBytes,
    origSizeBytes: item.origSizeBytes ?? item.sizeBytes,
    stdWidth: item.stdWidth,
    stdHeight: item.stdHeight,
    origWidth: item.origWidth,
    origHeight: item.origHeight,
    source,
  });

  const handleChooseCamera = useCallback(async () => {
    const androidBridge = getAndroidNativeBridge();
    if (androidBridge?.capturePhoto) {
      setAttachBusy(true);
      try {
        const res = await androidCapturePhoto();
        if (res.cancelled) {
          setAttachModalMode("closed");
          return;
        }
        if (!res.ok || !res.item) {
          onShowToastRef.current?.(res.error || "拍照失败");
          setAttachModalMode("closed");
          return;
        }
        setPhotoCandidate(toPhotoCandidateFromAndroid(res.item, "camera"));
        setAttachModalMode("photo-confirm");
      } finally {
        setAttachBusy(false);
      }
      return;
    }
    setAttachModalMode("closed");
    cameraInputRef.current?.click();
  }, []);

  const handleChooseGallery = useCallback(async () => {
    const androidBridge = getAndroidNativeBridge();
    if (androidBridge?.pickPhotos) {
      setAttachBusy(true);
      try {
        const res = await androidPickPhotos();
        if (res.cancelled) {
          setAttachModalMode("closed");
          return;
        }
        const items = res.items ?? (res.item ? [res.item] : []);
        if (!res.ok || items.length === 0) {
          onShowToastRef.current?.(res.error || "未选择图片");
          setAttachModalMode("closed");
          return;
        }
        if (items.length === 1 && items[0].previewDataUrl) {
          setPhotoCandidate(toPhotoCandidateFromAndroid(items[0], "gallery"));
          setAttachModalMode("photo-confirm");
          return;
        }
        await commitAndroidMediaItems(items);
      } finally {
        setAttachBusy(false);
      }
      return;
    }
    setAttachModalMode("closed");
    galleryInputRef.current?.click();
  }, [commitAndroidMediaItems]);

  const handleChooseFiles = useCallback(async () => {
    const androidBridge = getAndroidNativeBridge();
    if (androidBridge?.pickAttachments) {
      setAttachBusy(true);
      try {
        const res = await androidPickAttachments();
        if (res.cancelled) {
          setAttachModalMode("closed");
          return;
        }
        const items = res.items ?? (res.item ? [res.item] : []);
        if (!res.ok || items.length === 0) {
          onShowToastRef.current?.(res.error || "未选择附件");
          setAttachModalMode("closed");
          return;
        }
        const oversized = items
          .filter(
            (it) => !it.isImage && it.sizeBytes > LARGE_ATTACHMENT_WARN_BYTES
          )
          .map((it) => ({ fileName: it.fileName, sizeBytes: it.sizeBytes }));
        if (oversized.length > 0) {
          pendingLargeJobRef.current = { kind: "android-items", items };
          setLargeWarningItems(oversized);
          setAttachModalMode("large-warning");
          return;
        }
        await commitAndroidMediaItems(items);
      } finally {
        setAttachBusy(false);
      }
      return;
    }

    if (isTauriRuntime() && !isMobilePlatform()) {
      setAttachBusy(true);
      try {
        const picked = await pickDesktopAttachments();
        if (picked.length === 0) {
          setAttachModalMode("closed");
          return;
        }
        const entries: Array<{ path: string; name: string; sizeBytes: number }> = [];
        for (const p of picked) {
          const name = p.split(/[\\/]/).pop() || "attachment";
          let sizeBytes = 0;
          try {
            const info = await largeFileInspect(p);
            sizeBytes = info.byte_size;
          } catch {
            // Keep 0 if inspect fails
          }
          entries.push({ path: p, name, sizeBytes });
        }
        const oversized = entries
          .filter(
            (e) =>
              !isImageFileName(e.name) && e.sizeBytes > LARGE_ATTACHMENT_WARN_BYTES
          )
          .map((e) => ({ fileName: e.name, sizeBytes: e.sizeBytes }));
        if (oversized.length > 0) {
          pendingLargeJobRef.current = { kind: "desktop-paths", paths: entries };
          setLargeWarningItems(oversized);
          setAttachModalMode("large-warning");
          return;
        }
        await commitDesktopPathItems(entries);
      } finally {
        setAttachBusy(false);
      }
      return;
    }

    setAttachModalMode("closed");
    fileInputRef.current?.click();
  }, [commitAndroidMediaItems, commitDesktopPathItems]);

  const handleConfirmPhoto = useCallback(
    async (opts: {
      mode: "standard" | "original" | "document";
      caption: string;
      enhancedBase64?: string;
    }) => {
      if (!photoCandidate) return;
      setAttachBusy(true);
      try {
        let saved: SavedAttachmentInfo;
        if (opts.mode === "document" && opts.enhancedBase64) {
          saved = await saveVaultAttachmentBase64(
            photoCandidate.fileName,
            opts.enhancedBase64
          );
        } else if (opts.mode === "original") {
          if (photoCandidate.origCachePath) {
            saved = await saveVaultAttachmentFromPath(
              photoCandidate.origCachePath,
              photoCandidate.fileName
            );
          } else if (photoCandidate.origBase64) {
            saved = await saveVaultAttachmentBase64(
              photoCandidate.fileName,
              photoCandidate.origBase64
            );
          } else {
            throw new Error("未找到原图数据");
          }
        } else {
          if (photoCandidate.stdCachePath) {
            saved = await saveVaultAttachmentFromPath(
              photoCandidate.stdCachePath,
              photoCandidate.fileName
            );
          } else if (photoCandidate.stdBase64) {
            saved = await saveVaultAttachmentBase64(
              photoCandidate.fileName,
              photoCandidate.stdBase64
            );
          } else {
            throw new Error("未找到压缩图片数据");
          }
        }
        insertSavedAttachments([{ saved, caption: opts.caption }]);
        onShowToastRef.current?.(`已插入图片：${opts.caption || saved.file_name}`);
        setPhotoCandidate(null);
        setAttachModalMode("closed");
      } catch (err) {
        onShowToastRef.current?.(`插入图片失败：${String(err)}`);
      } finally {
        setAttachBusy(false);
      }
    },
    [photoCandidate, insertSavedAttachments]
  );

  const handleConfirmLargeFiles = useCallback(async () => {
    const job = pendingLargeJobRef.current;
    if (!job) {
      setAttachModalMode("closed");
      return;
    }
    if (job.kind === "browser-files") {
      await commitBrowserFiles(job.files);
    } else if (job.kind === "android-items") {
      await commitAndroidMediaItems(job.items);
    } else if (job.kind === "desktop-paths") {
      await commitDesktopPathItems(job.paths);
    }
  }, [commitAndroidMediaItems, commitBrowserFiles, commitDesktopPathItems]);

  const dismissSoftKeyboard = useCallback(() => {
    editor?.commands.blur();
    const active = document.activeElement as HTMLElement | null;
    if (active && typeof active.blur === "function") {
      active.blur();
    }
  }, [editor]);

  const attachmentOverlayNodes = (
    <>
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          void prepareBrowserImageForConfirm(file, "camera").then((cand) => {
            setPhotoCandidate(cand);
            setAttachModalMode("photo-confirm");
          });
        }}
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length === 0) return;
          if (files.length === 1 && !/\.gif$/i.test(files[0].name)) {
            void prepareBrowserImageForConfirm(files[0], "gallery").then(
              (cand) => {
                setPhotoCandidate(cand);
                setAttachModalMode("photo-confirm");
              }
            );
            return;
          }
          void commitBrowserFiles(files);
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          handleBrowserFilesWithWarning(files);
        }}
      />
      <AttachmentPickerModal
        mode={attachModalMode}
        canTakePhoto={canTakePhoto}
        isCompact={isCompactLayout}
        busy={attachBusy}
        photoCandidate={photoCandidate}
        largeWarningItems={largeWarningItems}
        onClose={() => {
          setAttachModalMode("closed");
          setPhotoCandidate(null);
          pendingLargeJobRef.current = null;
        }}
        onChooseCamera={() => void handleChooseCamera()}
        onChooseGallery={() => void handleChooseGallery()}
        onChooseFiles={() => void handleChooseFiles()}
        onRetakePhoto={() => void handleChooseCamera()}
        onConfirmPhoto={(opts) => void handleConfirmPhoto(opts)}
        onConfirmLargeFiles={() => void handleConfirmLargeFiles()}
      />
    </>
  );

  const findBarNode = findOpen ? (
    <div className="docrun-no-print space-y-1.5 border-b border-slate-800/80 bg-slate-900/95 px-2.5 py-2 text-xs sm:px-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex min-w-[160px] flex-1 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 sm:max-w-xs">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <input
            ref={findInputRef}
            type="text"
            value={findQuery}
            onChange={(e) => {
              setFindQuery(e.target.value);
              setFindActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                jumpToFindMatch(findActiveIdx + (e.shiftKey ? -1 : 1));
              }
            }}
            placeholder="查找内容..."
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 focus:outline-none"
          />
          <span className="shrink-0 font-mono text-[10px] text-slate-400">
            {findQuery
              ? findMatchCount > 0
                ? `${findActiveIdx + 1}/${findMatchCount}`
                : "0"
              : ""}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setFindCaseSensitive((v) => !v)}
            className={`rounded border px-1.5 py-1 font-mono text-[11px] transition ${
              findCaseSensitive
                ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                : "border-slate-700 text-slate-400 hover:bg-slate-800"
            }`}
            title="区分大小写"
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setFindRegex((v) => !v)}
            className={`rounded border px-1.5 py-1 font-mono text-[11px] transition ${
              findRegex
                ? "border-sky-500/50 bg-sky-500/20 text-sky-300"
                : "border-slate-700 text-slate-400 hover:bg-slate-800"
            }`}
            title="正则表达式"
          >
            .*
          </button>
          <button
            type="button"
            disabled={findMatchCount === 0}
            onClick={() => jumpToFindMatch(findActiveIdx - 1)}
            className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
            title="上一处 (Shift+Enter)"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={findMatchCount === 0}
            onClick={() => jumpToFindMatch(findActiveIdx + 1)}
            className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
            title="下一处 (Enter)"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setFindOpen(false)}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            title="关闭查找 (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex min-w-[160px] flex-1 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 sm:max-w-xs">
          <Replace className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <input
            type="text"
            value={replaceText}
            onChange={(e) => setReplaceText(e.target.value)}
            placeholder="替换为..."
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 focus:outline-none"
          />
        </div>
        <button
          type="button"
          disabled={!findQuery || findMatchCount === 0}
          onClick={handleReplaceOne}
          className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-40"
        >
          替换当前
        </button>
        <button
          type="button"
          disabled={!findQuery || findMatchCount === 0}
          onClick={handleReplaceAll}
          className="rounded bg-sky-500/20 px-2.5 py-1 text-[11px] text-sky-300 hover:bg-sky-500/30 disabled:opacity-40"
        >
          全部替换
        </button>
        {findResult.error && (
          <span className="text-[11px] text-rose-300">
            正则错误：{findResult.error}
          </span>
        )}
      </div>
    </div>
  ) : null;

  if (mode === "source") {
    return (
      <div
        className="flex h-full flex-col bg-slate-950"
        onContextMenu={openSourceContextMenu}
        {...createLongPressHandlers((x, y) =>
          openSourceContextMenu({ clientX: x, clientY: y })
        )}
      >
        {!fullscreenReading && !isCompactLayout && (
          <div className="flex items-center justify-between border-b border-slate-800/70 bg-slate-950 px-3 py-1.5 text-xs text-slate-400 sm:px-4">
            <span>纯源码编辑模式</span>
            <div className="flex items-center gap-2">
              {isEinkTheme && <EinkNavModeToggle compact />}
              <button
                type="button"
                onClick={openAttachmentPicker}
                className="inline-flex items-center gap-1 rounded border border-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300 transition hover:border-sky-500/50 hover:text-sky-300"
                title="插入图片或文件附件"
              >
                <Paperclip className="h-3 w-3" />
                <span>附件</span>
              </button>
              <button
                type="button"
                onClick={handleToggleFind}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] transition ${
                  findOpen
                    ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                    : "border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
                title="查找与替换 (Ctrl+F)"
              >
                <Search className="h-3 w-3" />
                <span>查找</span>
              </button>
              <span>{markdown.length} 字符</span>
            </div>
          </div>
        )}
        {!fullscreenReading && findBarNode}
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          ref={mdScrollRef}
          onScroll={() => {
            doubleTapRef.current.reset();
            if (isEink) syncMdPageInfo();
          }}
          onClick={handleCanvasClick}
          onWheel={(e) => {
            if (!isEink) return;
            if (Math.abs(e.deltaY) < 10) return;
            const now = Date.now();
            if (now - mdWheelCooldownRef.current < 150) return;
            mdWheelCooldownRef.current = now;
            turnMdPage(e.deltaY > 0 ? 1 : -1);
          }}
          onTouchStart={(e) => {
            if (!isEink || e.touches.length !== 1) return;
            mdTouchRef.current = {
              x: e.touches[0].clientX,
              y: e.touches[0].clientY,
            };
          }}
          onTouchEnd={(e) => {
            if (!isEink || !mdTouchRef.current || e.changedTouches.length !== 1) {
              mdTouchRef.current = null;
              return;
            }
            const dx = e.changedTouches[0].clientX - mdTouchRef.current.x;
            const dy = e.changedTouches[0].clientY - mdTouchRef.current.y;
            mdTouchRef.current = null;
            if (Math.abs(dx) > 48 && Math.abs(dy) < 55) {
              doubleTapRef.current.reset();
              turnMdPage(dx < 0 ? 1 : -1);
            }
          }}
          style={isEink ? { touchAction: "manipulation" } : undefined}
          className={`flex-1 ${
            isEink
              ? `overflow-hidden py-3 ${!fullscreenReading && mdPageInfo.total > 1 ? "px-3 sm:px-11" : "px-3"}`
              : "overflow-y-auto p-2.5 sm:p-3"
          }`}
        >
          <div className="docrun-code-surface mx-auto max-w-4xl overflow-hidden rounded-xl border border-slate-800/80 py-2">
            <CodeMirrorBox
              ref={sourceCmRef}
              value={markdown}
              language="markdown"
              onChange={(next) => {
                onChange(next);
              }}
              minHeight="520px"
              lineWrapping
              readOnly={fullscreenReading}
            />
          </div>
        </div>
        {!fullscreenReading && isEink && mdPageInfo.total > 1 && (
          <EinkSidePageButtons
            canPrev={mdPageInfo.page > 1}
            canNext={mdPageInfo.page < mdPageInfo.total}
            onPrev={() => turnMdPage(-1)}
            onNext={() => turnMdPage(1)}
          />
        )}
        </div>
        {!fullscreenReading && isEink && mdPageInfo.total > 1 && (
          <div className="flex shrink-0 items-center justify-between border-t border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-200">
            <button
              type="button"
              disabled={mdPageInfo.page <= 1}
              onClick={() => turnMdPage(-1)}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1 font-medium disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>上一页</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (mdScrollRef.current) mdScrollRef.current.scrollTop = 0;
                syncMdPageInfo();
              }}
              className="font-mono text-[11px]"
              title="点击回到第 1 页"
            >
              第 {mdPageInfo.page} / {mdPageInfo.total} 页
            </button>
            <button
              type="button"
              disabled={mdPageInfo.page >= mdPageInfo.total}
              onClick={() => turnMdPage(1)}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1 font-medium disabled:opacity-35"
            >
              <span>下一页</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {!fullscreenReading && isCompactLayout && (
          <div className="docrun-no-print flex shrink-0 items-center gap-1 border-t border-slate-800/80 bg-slate-950 px-2 py-1.5 text-slate-300">
            <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto">
              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onClick={openAttachmentPicker}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 text-xs font-medium text-sky-300"
                title="插入图片、拍照或文件附件"
              >
                <Paperclip className="h-3.5 w-3.5" />
                <span>附件</span>
              </button>
              {[
                { label: "#", snippet: "# " },
                { label: "B", snippet: "**文本**" },
                { label: "待办", snippet: "- [ ] " },
                { label: "代码", snippet: "`代码`" },
                { label: ">", snippet: "> " },
              ].map((btn) => (
                <button
                  key={btn.label}
                  type="button"
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => sourceCmRef.current?.insertAtCursor(btn.snippet)}
                  className="inline-flex h-8 shrink-0 items-center rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 font-mono text-xs text-slate-300 active:bg-slate-800"
                >
                  {btn.label}
                </button>
              ))}
              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onClick={handleToggleFind}
                className={`inline-flex h-8 shrink-0 items-center justify-center rounded-lg px-2.5 ${
                  findOpen ? "bg-sky-500/20 text-sky-300" : "text-slate-400"
                }`}
                title="查找与替换"
              >
                <Search className="h-4 w-4" />
              </button>
              {isEinkTheme && (
                <span className="inline-flex shrink-0">
                  <EinkNavModeToggle compact />
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={dismissSoftKeyboard}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-900/70 text-slate-400 active:bg-slate-800"
              title="收起键盘"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>
        )}
        <ContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
        {attachmentOverlayNodes}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative flex h-full flex-col">
      {/* Desktop WYSIWYG Formatting Bar at TOP (mobile moves it to the BOTTOM near thumbs & keyboard) */}
      {!fullscreenReading && !isCompactLayout && editor && (
        <EditorToolbar
          editor={editor}
          placement="top"
          notebookContextMode={notebookContextMode}
          setNotebookContextMode={setNotebookContextMode}
          triggerRunAll={triggerRunAll}
          findOpen={findOpen}
          onToggleFind={handleToggleFind}
          onOpenAttachmentPicker={openAttachmentPicker}
          onDismissKeyboard={dismissSoftKeyboard}
        />
      )}

      {!fullscreenReading && findBarNode}

      {/* TipTap WYSIWYG Canvas + Backlinks Footer */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {(() => {
        const wysiwygLongPress = createLongPressHandlers((x, y) =>
          openWysiwygContextMenu({ clientX: x, clientY: y })
        );
        return (
      <div
        ref={mdScrollRef}
        onScroll={() => {
          doubleTapRef.current.reset();
          if (isEink) syncMdPageInfo();
        }}
        onClick={handleCanvasClick}
        onWheel={(e) => {
          if (!isEink) return;
          if (Math.abs(e.deltaY) < 10) return;
          const now = Date.now();
          if (now - mdWheelCooldownRef.current < 150) return;
          mdWheelCooldownRef.current = now;
          turnMdPage(e.deltaY > 0 ? 1 : -1);
        }}
        onTouchMove={wysiwygLongPress.onTouchMove}
        onTouchCancel={wysiwygLongPress.onTouchCancel}
        onTouchStart={(e) => {
          wysiwygLongPress.onTouchStart?.(e);
          if (!isEink || e.touches.length !== 1) return;
          mdTouchRef.current = {
            x: e.touches[0].clientX,
            y: e.touches[0].clientY,
          };
        }}
        onTouchEnd={(e) => {
          wysiwygLongPress.onTouchEnd?.(e);
          if (!isEink || !mdTouchRef.current || e.changedTouches.length !== 1) {
            mdTouchRef.current = null;
            return;
          }
          const dx = e.changedTouches[0].clientX - mdTouchRef.current.x;
          const dy = e.changedTouches[0].clientY - mdTouchRef.current.y;
          mdTouchRef.current = null;
          const sel = window.getSelection()?.toString().trim();
          if (!sel && Math.abs(dx) > 48 && Math.abs(dy) < 55) {
            doubleTapRef.current.reset();
            turnMdPage(dx < 0 ? 1 : -1);
          }
        }}
        style={isEink ? { touchAction: "manipulation" } : undefined}
        className={`docrun-scroll-canvas flex-1 py-4 sm:py-6 ${
          isEink
            ? `overflow-hidden ${!fullscreenReading && mdPageInfo.total > 1 ? "px-3.5 sm:px-11 lg:px-14" : "px-4 sm:px-5 lg:px-10"}`
            : "overflow-y-auto px-4 sm:px-5 lg:px-10"
        }`}
        onContextMenu={openWysiwygContextMenu}
      >
        <div className="docrun-prose-wrap mx-auto">
          <EditorContent editor={editor} />

          {/* Backlinks Section */}
          <div className="docrun-no-print mt-10 border-t border-slate-800/80 pt-5">
            <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-slate-400">
              <Link2 className="h-3.5 w-3.5 text-sky-400" />
              <span>反向链接（{backlinks.length}）</span>
            </div>
            {backlinks.length === 0 ? (
              <p className="text-xs text-slate-600">
                暂无其他笔记链接到本文。可在任意笔记中输入{" "}
                <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-slate-400">
                  [[{noteKey.replace(/\.md$/i, "").split("/").pop()}]]
                </code>{" "}
                建立双链。
              </p>
            ) : (
              <ul className="space-y-2">
                {backlinks.map((bl, idx) => (
                  <li key={`${bl.source_rel_path}-${idx}`}>
                    <button
                      type="button"
                      onClick={() => onOpenNotePath?.(bl.source_rel_path)}
                      className="block w-full rounded-lg border border-slate-800/80 bg-slate-900/50 px-3 py-2 text-left transition hover:border-sky-500/40 hover:bg-slate-900"
                    >
                      <div className="flex items-center gap-1.5 text-xs font-medium text-sky-300">
                        <FileText className="h-3.5 w-3.5 shrink-0" />
                        <span>{bl.source_title}</span>
                        <span className="ml-auto font-mono text-[10px] text-slate-500">
                          {bl.source_rel_path}
                        </span>
                      </div>
                      {bl.snippet && (
                        <p className="mt-1 truncate text-[11px] text-slate-400">
                          {bl.snippet}
                        </p>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
        );
      })()}
      {!fullscreenReading && isEink && mdPageInfo.total > 1 && (
        <EinkSidePageButtons
          canPrev={mdPageInfo.page > 1}
          canNext={mdPageInfo.page < mdPageInfo.total}
          onPrev={() => turnMdPage(-1)}
          onNext={() => turnMdPage(1)}
        />
      )}
      </div>
      {!fullscreenReading && isEink && mdPageInfo.total > 1 && (
        <div className="docrun-no-print flex shrink-0 items-center justify-between border-t border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-200">
          <button
            type="button"
            disabled={mdPageInfo.page <= 1}
            onClick={() => turnMdPage(-1)}
            className="inline-flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1 font-medium disabled:opacity-35"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>上一页</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (mdScrollRef.current) mdScrollRef.current.scrollTop = 0;
              syncMdPageInfo();
            }}
            className="font-mono text-[11px]"
            title="点击回到第 1 页"
          >
            第 {mdPageInfo.page} / {mdPageInfo.total} 页
          </button>
          <button
            type="button"
            disabled={mdPageInfo.page >= mdPageInfo.total}
            onClick={() => turnMdPage(1)}
            className="inline-flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1 font-medium disabled:opacity-35"
          >
            <span>下一页</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Mobile WYSIWYG Formatting Bar anchored at BOTTOM right above the soft keyboard */}
      {!fullscreenReading && isCompactLayout && editor && (
        <EditorToolbar
          editor={editor}
          placement="bottom"
          notebookContextMode={notebookContextMode}
          setNotebookContextMode={setNotebookContextMode}
          triggerRunAll={triggerRunAll}
          findOpen={findOpen}
          onToggleFind={handleToggleFind}
          onOpenAttachmentPicker={openAttachmentPicker}
          onDismissKeyboard={dismissSoftKeyboard}
        />
      )}

      {/* Floating Slash `/` Command Menu (Viewport-clamped for mobile) */}
      {slash?.open && filteredSlashItems.length > 0 && (
        <div
          className="docrun-popover fixed z-50 w-64 max-w-[calc(100vw-16px)] overflow-hidden rounded-xl border border-slate-700/80 p-1.5 backdrop-blur"
          style={{
            left: Math.max(8, Math.min(slash.x, window.innerWidth - 264)),
            top: Math.max(8, Math.min(slash.y, window.innerHeight - 280)),
          }}
        >
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            快捷插入块
          </div>
          <div className="max-h-60 overflow-y-auto">
            {filteredSlashItems.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applySlashItem(item);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                  idx === slashIndex % filteredSlashItems.length
                    ? "bg-sky-500/20 text-sky-200"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                <span className="font-medium">{item.label}</span>
                <span className="font-mono text-[11px] text-slate-500">
                  {item.hint}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Floating `[[` WikiLink Autocomplete Menu (Viewport-clamped for mobile) */}
      {wikilinkPopup?.open && (
        <div
          className="docrun-popover fixed z-50 w-72 max-w-[calc(100vw-16px)] overflow-hidden rounded-xl border border-sky-500/40 p-1.5 backdrop-blur"
          style={{
            left: Math.max(8, Math.min(wikilinkPopup.x, window.innerWidth - 296)),
            top: Math.max(8, Math.min(wikilinkPopup.y, window.innerHeight - 260)),
          }}
        >
          <div className="flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-sky-400">
            <span>插入双向链接 [[...]]</span>
            <span className="font-mono text-slate-500">Enter 确认</span>
          </div>
          <div className="max-h-56 overflow-y-auto">
            {filteredWikilinkNotes.length > 0 ? (
              filteredWikilinkNotes.map((note, idx) => (
                <button
                  key={note.relPath}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyWikilinkTarget(note.title);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                    idx === wikilinkIndex % filteredWikilinkNotes.length
                      ? "bg-sky-500/20 text-sky-200"
                      : "text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <span className="truncate font-medium">{note.title}</span>
                  <span className="truncate font-mono text-[10px] text-slate-500">
                    {note.relPath}
                  </span>
                </button>
              ))
            ) : wikilinkPopup.query.trim() ? (
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyWikilinkTarget(wikilinkPopup.query.trim());
                }}
                className="flex w-full items-center justify-between rounded-lg bg-sky-500/15 px-2.5 py-2 text-left text-xs text-sky-200"
              >
                <span>链接到新笔记 “{wikilinkPopup.query.trim()}”</span>
                <span className="font-mono text-[10px]">Enter</span>
              </button>
            ) : (
              <div className="px-2.5 py-2 text-xs text-slate-500">
                继续输入笔记名...
              </div>
            )}
          </div>
        </div>
      )}
      <ContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
      {attachmentOverlayNodes}
    </div>
  );
});

function ToolbarBtn({
  active,
  disabled = false,
  compact = false,
  onClick,
  title,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  compact?: boolean;
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      title={title}
      className={`inline-flex shrink-0 items-center justify-center rounded-lg transition disabled:opacity-35 ${
        compact ? "h-9 min-w-[36px] px-2" : "p-1.5"
      } ${
        active
          ? "bg-sky-500/20 text-sky-300"
          : "text-slate-400 hover:bg-slate-800 hover:text-slate-100 active:bg-slate-800"
      }`}
    >
      {children}
    </button>
  );
}

const EditorToolbar = memo(function EditorToolbar({
  editor,
  placement,
  notebookContextMode,
  setNotebookContextMode,
  triggerRunAll,
  findOpen,
  onToggleFind,
  onOpenAttachmentPicker,
  onDismissKeyboard,
}: {
  editor: Editor;
  placement: "top" | "bottom";
  notebookContextMode: boolean;
  setNotebookContextMode: (v: boolean) => void;
  triggerRunAll: () => void;
  findOpen: boolean;
  onToggleFind: () => void;
  onOpenAttachmentPicker: () => void;
  onDismissKeyboard: () => void;
}) {
  const [, setTick] = useState(0);
  const appTheme = useDocRunStore((s) => s.appTheme);
  const isEinkTheme = appTheme === "eink" || isEinkEdition();
  const isBottom = placement === "bottom";

  // Update toolbar active indicators lazily (debounced 140ms, never during pointer drag-selection)
  useEffect(() => {
    let timer: number | null = null;
    let pointerDown = false;
    const onDown = () => {
      pointerDown = true;
    };
    const schedule = () => {
      if (pointerDown) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        setTick((t) => t + 1);
      }, 140);
    };
    const onUp = () => {
      if (!pointerDown) return;
      pointerDown = false;
      schedule();
    };

    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    editor.on("selectionUpdate", schedule);
    editor.on("transaction", schedule);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      editor.off("selectionUpdate", schedule);
      editor.off("transaction", schedule);
    };
  }, [editor]);

  if (isBottom) {
    const iconCls = "h-4 w-4";
    return (
      <div className="docrun-no-print flex shrink-0 items-center gap-1 border-t border-slate-800/80 bg-slate-950 px-2 py-1.5 text-slate-300">
        <button
          type="button"
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onOpenAttachmentPicker}
          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 text-xs font-medium text-sky-300 active:bg-sky-500/25"
          title="插入拍照、图片或文件附件"
        >
          <Paperclip className="h-4 w-4" />
          <span>附件</span>
        </button>

        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto">
          <ToolbarBtn
            compact
            active={false}
            disabled={!editor.can().undo()}
            onClick={() => editor.chain().focus().undo().run()}
            title="撤销"
          >
            <Undo2 className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={false}
            disabled={!editor.can().redo()}
            onClick={() => editor.chain().focus().redo().run()}
            title="重做"
          >
            <Redo2 className={iconCls} />
          </ToolbarBtn>

          <span className="mx-0.5 h-4 w-px shrink-0 bg-slate-800" />

          <ToolbarBtn
            compact
            active={editor.isActive("heading", { level: 1 })}
            onClick={() =>
              editor.chain().focus().toggleHeading({ level: 1 }).run()
            }
            title="一级标题"
          >
            <Heading1 className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={editor.isActive("heading", { level: 2 })}
            onClick={() =>
              editor.chain().focus().toggleHeading({ level: 2 }).run()
            }
            title="二级标题"
          >
            <Heading2 className={iconCls} />
          </ToolbarBtn>

          <ToolbarBtn
            compact
            active={editor.isActive("bold")}
            onClick={() => editor.chain().focus().toggleBold().run()}
            title="加粗"
          >
            <Bold className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={editor.isActive("italic")}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            title="斜体"
          >
            <Italic className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={editor.isActive("highlight")}
            onClick={() => editor.chain().focus().toggleMark("highlight").run()}
            title="高亮文本"
          >
            <Highlighter className={iconCls} />
          </ToolbarBtn>

          <span className="mx-0.5 h-4 w-px shrink-0 bg-slate-800" />

          <ToolbarBtn
            compact
            active={editor.isActive("taskList")}
            onClick={() => editor.chain().focus().toggleTaskList().run()}
            title="任务列表"
          >
            <CheckSquare className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={editor.isActive("bulletList")}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            title="无序列表"
          >
            <List className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={editor.isActive("orderedList")}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            title="有序列表"
          >
            <ListOrdered className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={editor.isActive("blockquote")}
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
            title="引用块"
          >
            <Quote className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={editor.isActive("code")}
            onClick={() => editor.chain().focus().toggleCode().run()}
            title="行内代码"
          >
            <Code className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={editor.isActive("codeBlock")}
            onClick={() =>
              editor.chain().focus().setCodeBlock({ language: "python" }).run()
            }
            title="代码块"
          >
            <Code2 className={iconCls} />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={false}
            onClick={() => editor.chain().focus().setHorizontalRule().run()}
            title="分割线"
          >
            <Minus className={iconCls} />
          </ToolbarBtn>

          <span className="mx-0.5 h-4 w-px shrink-0 bg-slate-800" />

          <ToolbarBtn
            compact
            active={findOpen}
            onClick={onToggleFind}
            title="文档内查找与替换"
          >
            <Search className={iconCls} />
          </ToolbarBtn>

          {isEinkTheme && (
            <span className="ml-1 inline-flex shrink-0">
              <EinkNavModeToggle compact />
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onDismissKeyboard}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-900/70 text-slate-400 active:bg-slate-800"
          title="收起键盘"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="docrun-no-print flex flex-nowrap items-center gap-0.5 overflow-x-auto border-b border-slate-800/70 bg-slate-950 px-2.5 py-1 text-slate-400 lg:flex-wrap lg:px-3 lg:py-1.5">
      <ToolbarBtn
        active={false}
        onClick={onOpenAttachmentPicker}
        title="插入图片或文件附件（支持拖拽文件到正文）"
      >
        <Paperclip className="h-3.5 w-3.5" />
      </ToolbarBtn>

      <span className="mx-1 h-4 w-px bg-slate-800" />

      <ToolbarBtn
        active={editor.isActive("heading", { level: 1 })}
        onClick={() =>
          editor.chain().focus().toggleHeading({ level: 1 }).run()
        }
        title="一级标题"
      >
        <Heading1 className="h-3.5 w-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        active={editor.isActive("heading", { level: 2 })}
        onClick={() =>
          editor.chain().focus().toggleHeading({ level: 2 }).run()
        }
        title="二级标题"
      >
        <Heading2 className="h-3.5 w-3.5" />
      </ToolbarBtn>
      <span className="hidden lg:inline-flex">
        <ToolbarBtn
          active={editor.isActive("heading", { level: 3 })}
          onClick={() =>
            editor.chain().focus().toggleHeading({ level: 3 }).run()
          }
          title="三级标题"
        >
          <Heading3 className="h-3.5 w-3.5" />
        </ToolbarBtn>
      </span>

      <span className="mx-1 h-4 w-px bg-slate-800" />

      <ToolbarBtn
        active={editor.isActive("bold")}
        onClick={() => editor.chain().focus().toggleBold().run()}
        title="加粗"
      >
        <Bold className="h-3.5 w-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        active={editor.isActive("italic")}
        onClick={() => editor.chain().focus().toggleItalic().run()}
        title="斜体"
      >
        <Italic className="h-3.5 w-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        active={editor.isActive("highlight")}
        onClick={() => editor.chain().focus().toggleMark("highlight").run()}
        title="高亮文本 (==高亮==)"
      >
        <Highlighter className="h-3.5 w-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        active={editor.isActive("code")}
        onClick={() => editor.chain().focus().toggleCode().run()}
        title="行内代码"
      >
        <Code className="h-3.5 w-3.5" />
      </ToolbarBtn>

      <span className="mx-1 h-4 w-px bg-slate-800" />

      <ToolbarBtn
        active={editor.isActive("bulletList")}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
        title="无序列表"
      >
        <List className="h-3.5 w-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        active={editor.isActive("orderedList")}
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
        title="有序列表"
      >
        <ListOrdered className="h-3.5 w-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        active={editor.isActive("taskList")}
        onClick={() => editor.chain().focus().toggleTaskList().run()}
        title="任务列表"
      >
        <CheckSquare className="h-3.5 w-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        active={editor.isActive("blockquote")}
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
        title="引用块"
      >
        <Quote className="h-3.5 w-3.5" />
      </ToolbarBtn>

      <span className="mx-1 h-4 w-px bg-slate-800" />

      <ToolbarBtn
        active={editor.isActive("codeBlock")}
        onClick={() =>
          editor.chain().focus().setCodeBlock({ language: "python" }).run()
        }
        title="插入可运行代码块"
      >
        <Code2 className="h-3.5 w-3.5" />
      </ToolbarBtn>
      <span className="hidden items-center gap-0.5 lg:inline-flex">
        <ToolbarBtn
          active={false}
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertContent({
                type: "mathBlock",
                attrs: { latex: "E = mc^2" },
              })
              .run()
          }
          title="插入 KaTeX 数学公式"
        >
          <Sigma className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          active={false}
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertContent({
                type: "codeBlock",
                attrs: { language: "mermaid" },
                content: [
                  {
                    type: "text",
                    text: "flowchart LR\n  A[开始] --> B[完成]",
                  },
                ],
              })
              .run()
          }
          title="插入 Mermaid 流程图"
        >
          <Workflow className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          active={editor.isActive("table")}
          onClick={() =>
            editor
              .chain()
              .focus()
              .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
              .run()
          }
          title="插入表格"
        >
          <TableIcon className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          active={false}
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
          title="分割线"
        >
          <Minus className="h-3.5 w-3.5" />
        </ToolbarBtn>

        <span className="mx-1 h-4 w-px bg-slate-800" />

        <button
          type="button"
          onClick={() => setNotebookContextMode(!notebookContextMode)}
          className={`flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition ${
            notebookContextMode
              ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
              : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200"
          }`}
          title="开启后，Python/JS/SQL/Bash 代码块自动继承前面同语言代码块的变量与建表定义"
        >
          <Layers className="h-3 w-3" />
          <span className="hidden sm:inline">串联上下文</span>
        </button>

        <button
          type="button"
          onClick={() => triggerRunAll()}
          className="flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300 transition hover:bg-emerald-500/20"
          title="一键运行本文全部可执行代码块"
        >
          <PlayCircle className="h-3 w-3" />
          <span className="hidden sm:inline">运行全部</span>
        </button>
      </span>

      <ToolbarBtn
        active={findOpen}
        onClick={onToggleFind}
        title="文档内查找与替换 (Ctrl+F)"
      >
        <Search className="h-3.5 w-3.5" />
      </ToolbarBtn>

      {isEinkTheme && (
        <span className="ml-1 inline-flex shrink-0">
          <EinkNavModeToggle compact />
        </span>
      )}

      <span className="ml-auto hidden text-[11px] text-slate-500 2xl:inline">
        <kbd className="rounded bg-slate-800 px-1 font-mono">/</kbd> 块菜单 ·{" "}
        <kbd className="rounded bg-slate-800 px-1 font-mono">[[</kbd> 双链 ·{" "}
        <kbd className="rounded bg-slate-800 px-1 font-mono">Ctrl+F</kbd> 查找
      </span>
    </div>
  );
});

export default MarkdownEditor;

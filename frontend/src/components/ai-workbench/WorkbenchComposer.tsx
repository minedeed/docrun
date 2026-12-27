import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  FileCode2,
  FileText,
  ImagePlus,
  ListOrdered,
  ListPlus,
  Loader2,
  Pencil,
  Play,
  Send,
  Shield,
  Slash,
  Square,
  X,
} from "lucide-react";
import {
  aiWbListProjectFiles,
  aiWbReadClipboardImages,
  type AcpConfigOption,
  type AcpUsage,
  type CliQuotaSnapshot,
  type ProjectFileEntry,
  type RemoteSshConfig,
  type WorkbenchThreadStatus,
} from "../../lib/ipc";
import { ComposerCliQuotaPill } from "./CliQuotaBadge";
import { formatUsageSummary } from "../../lib/acpHelpers";
import {
  base64ClipboardImageToFile,
  buildUnifiedPermissionOptions,
  detectComposerTrigger,
  FULL_AUTO_MODE_VALUE,
  isImageFileUriText,
  isLikelyImageFile,
  processImageFileForWorkbench,
  WORKBENCH_SLASH_COMMANDS,
  type AiContextAttachment,
  type QueuedWorkbenchTask,
  type WorkbenchSlashCommand,
} from "../../lib/aiWorkbenchHelpers";

export interface VaultNoteRef {
  relPath: string;
  title?: string;
  name?: string;
}

interface WorkbenchComposerProps {
  cwd: string | null;
  remote?: RemoteSshConfig | null;
  status: WorkbenchThreadStatus | null;
  usage: AcpUsage | null;
  cliQuota?: CliQuotaSnapshot | null;
  cliQuotaLoading?: boolean;
  onRefreshCliQuota?: () => void;
  streaming: boolean;
  connecting: boolean;
  sandbox: boolean;
  autoApprove: boolean;
  preferredModeId?: string;
  vaultNotes: VaultNoteRef[];
  attachments: AiContextAttachment[];
  queuedTasks?: QueuedWorkbenchTask[];
  onAddAttachment: (att: AiContextAttachment) => void;
  onRemoveAttachment: (id: string) => void;
  onSend: (prompt: string) => void;
  onQueueTask?: (prompt: string) => void;
  onRemoveQueuedTask?: (taskId: string) => void;
  onMoveQueuedTaskUp?: (taskId: string) => void;
  onClearQueuedTasks?: () => void;
  onRunQueuedTaskNow?: (taskId?: string) => void;
  onRestoreQueuedAttachments?: (attachments: AiContextAttachment[]) => void;
  onStop: () => void;
  onSlashCommand: (cmd: WorkbenchSlashCommand) => void;
  onToggleSandbox: () => void;
  onSelectPermissionMode: (modeValue: string) => void;
  onChangeConfigOption: (configId: string, value: string) => void;
  mobileMode?: boolean;
}

const MAX_IMAGE_ATTACHMENTS = 8;

function formatImageBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

type MentionItem =
  | { kind: "vault_note"; label: string; relPath: string }
  | { kind: "file"; label: string; relPath: string; ext: string };

interface CompactSelectOption {
  value: string;
  label: string;
}

interface CompactToolbarSelectProps {
  value: string;
  options: CompactSelectOption[];
  onChange: (value: string) => void;
  title: string;
  buttonClassName: string;
  maxLabelWidthClass?: string;
  menuAlign?: "left" | "right";
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
}

function CompactToolbarSelect({
  value,
  options,
  onChange,
  title,
  buttonClassName,
  maxLabelWidthClass = "max-w-[128px]",
  menuAlign = "left",
  isOpen,
  onToggle,
  onClose,
}: CompactToolbarSelectProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  const selected = options.find((o) => o.value === value) ?? options[0];

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={onToggle}
        title={title}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] transition focus:outline-none ${buttonClassName}`}
      >
        <span className={`truncate whitespace-nowrap ${maxLabelWidthClass}`}>
          {selected?.label ?? value}
        </span>
        <ChevronDown
          className={`h-3 w-3 shrink-0 opacity-70 transition-transform ${
            isOpen ? "rotate-180" : ""
          }`}
        />
      </button>

      {isOpen && (
        <div
          role="listbox"
          className={`docrun-popover absolute bottom-full z-40 mb-1.5 max-h-60 min-w-[144px] max-w-[260px] overflow-y-auto rounded-xl border border-slate-700/90 bg-slate-900/95 p-1 shadow-2xl backdrop-blur ${
            menuAlign === "right" ? "right-0" : "left-0"
          }`}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onClose();
                  if (opt.value !== value) {
                    onChange(opt.value);
                  }
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] transition ${
                  active
                    ? "bg-sky-500/20 font-medium text-sky-200"
                    : "text-slate-300 hover:bg-slate-800/80 hover:text-slate-100"
                }`}
              >
                <span className="truncate">{opt.label}</span>
                {active && <Check className="h-3 w-3 shrink-0 text-sky-400" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function WorkbenchComposer({
  cwd,
  remote,
  status,
  usage,
  cliQuota,
  cliQuotaLoading,
  onRefreshCliQuota,
  streaming,
  connecting,
  sandbox,
  autoApprove,
  preferredModeId,
  vaultNotes,
  attachments,
  queuedTasks = [],
  onAddAttachment,
  onRemoveAttachment,
  onSend,
  onQueueTask,
  onRemoveQueuedTask,
  onMoveQueuedTaskUp,
  onClearQueuedTasks,
  onRunQueuedTaskNow,
  onRestoreQueuedAttachments,
  onStop,
  onSlashCommand,
  onToggleSandbox,
  onSelectPermissionMode,
  onChangeConfigOption,
  mobileMode = false,
}: WorkbenchComposerProps) {
  const [input, setInput] = useState("");
  const [caretPos, setCaretPos] = useState(0);
  const [mentionFiles, setMentionFiles] = useState<ProjectFileEntry[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageDragOver, setImageDragOver] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
  const [openToolbarMenu, setOpenToolbarMenu] = useState<
    "model" | "effort" | "mode" | "quota" | null
  >(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastDomPasteTsRef = useRef<number>(0);
  const nativePasteInFlightRef = useRef<boolean>(false);
  const nativePasteFallbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (nativePasteFallbackTimerRef.current !== null) {
        window.clearTimeout(nativePasteFallbackTimerRef.current);
        nativePasteFallbackTimerRef.current = null;
      }
    };
  }, []);

  const imageAttachments = useMemo(
    () => attachments.filter((a) => a.kind === "image"),
    [attachments]
  );
  const textAttachments = useMemo(
    () => attachments.filter((a) => a.kind !== "image"),
    [attachments]
  );

  const ingestImageFiles = useCallback(
    async (files: File[]) => {
      if (!cwd || files.length === 0) return;
      const imageFiles = files.filter((f) => isLikelyImageFile(f));
      if (imageFiles.length === 0) return;

      const remaining = MAX_IMAGE_ATTACHMENTS - imageAttachments.length;
      if (remaining <= 0) {
        setImageError(`单条消息最多附带 ${MAX_IMAGE_ATTACHMENTS} 张图片`);
        window.setTimeout(() => setImageError(null), 2600);
        return;
      }

      setImageBusy(true);
      setImageError(null);
      try {
        for (const file of imageFiles.slice(0, remaining)) {
          const att = await processImageFileForWorkbench(file);
          onAddAttachment(att);
        }
        if (imageFiles.length > remaining) {
          setImageError(`已添加前 ${remaining} 张图片（单条上限 ${MAX_IMAGE_ATTACHMENTS} 张）`);
          window.setTimeout(() => setImageError(null), 2600);
        }
      } catch (err) {
        setImageError(err instanceof Error ? err.message : String(err));
        window.setTimeout(() => setImageError(null), 3200);
      } finally {
        setImageBusy(false);
      }
    },
    [cwd, imageAttachments.length, onAddAttachment]
  );

  const tryPasteNativeClipboardImages = useCallback(async () => {
    if (!cwd || nativePasteInFlightRef.current) return;
    nativePasteInFlightRef.current = true;
    try {
      const nativeImages = await aiWbReadClipboardImages();
      if (nativeImages.length === 0) return;
      const files = nativeImages
        .map((img) => base64ClipboardImageToFile(img))
        .filter((f): f is File => f !== null);
      if (files.length > 0) {
        await ingestImageFiles(files);
      }
    } catch {
      // Ignore native clipboard read failures silently so text editing is never disrupted
    } finally {
      nativePasteInFlightRef.current = false;
    }
  }, [cwd, ingestImageFiles]);

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLElement>) => {
      lastDomPasteTsRef.current = Date.now();
      if (nativePasteFallbackTimerRef.current !== null) {
        window.clearTimeout(nativePasteFallbackTimerRef.current);
        nativePasteFallbackTimerRef.current = null;
      }
      if (!cwd) return;
      const dt = e.clipboardData;
      if (!dt) {
        void tryPasteNativeClipboardImages();
        return;
      }
      const picked: File[] = [];
      if (dt.items && dt.items.length > 0) {
        for (const item of Array.from(dt.items)) {
          if (item.kind === "file") {
            const f = item.getAsFile();
            if (f && (item.type.startsWith("image/") || isLikelyImageFile(f))) {
              picked.push(f);
            }
          }
        }
      }
      if (picked.length === 0 && dt.files && dt.files.length > 0) {
        for (const f of Array.from(dt.files)) {
          if (isLikelyImageFile(f)) picked.push(f);
        }
      }
      const plainText = dt.getData("text/plain");
      if (picked.length > 0) {
        if (!plainText) {
          e.preventDefault();
        }
        void ingestImageFiles(picked);
        return;
      }

      // WebKitGTK on Linux (especially Wayland + Qt screenshot tools) often fires `paste`
      // with empty `clipboardData` for image-only clipboards or only exposes `text/uri-list`
      // for copied image files. Fall back to the native OS clipboard reader cleanly.
      const types = Array.from(dt.types ?? []);
      const hasFileUriType =
        types.includes("text/uri-list") || types.includes("Files");
      if (!plainText.trim()) {
        void tryPasteNativeClipboardImages();
      } else if (hasFileUriType && isImageFileUriText(plainText)) {
        e.preventDefault();
        void tryPasteNativeClipboardImages();
      }
    },
    [cwd, ingestImageFiles, tryPasteNativeClipboardImages]
  );

  const trigger = useMemo(
    () => detectComposerTrigger(input, caretPos),
    [input, caretPos]
  );

  const isVaultOnlyQuery = useMemo(() => {
    if (!trigger || trigger.type !== "mention") return false;
    return /^(?:笔记|note)(?:[:/].*)?$/i.test(trigger.query);
  }, [trigger]);

  // Fetch matching project files whenever `@query` is active (skip when explicitly filtering `@笔记`)
  useEffect(() => {
    if (!trigger || trigger.type !== "mention" || !cwd || isVaultOnlyQuery) {
      setMentionFiles([]);
      setMentionLoading(false);
      return;
    }
    let cancelled = false;
    setMentionLoading(true);
    const timer = window.setTimeout(() => {
      void aiWbListProjectFiles(cwd, trigger.query, 24, remote)
        .then((files) => {
          if (!cancelled) setMentionFiles(files);
        })
        .catch(() => {
          if (!cancelled) setMentionFiles([]);
        })
        .finally(() => {
          if (!cancelled) setMentionLoading(false);
        });
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trigger, cwd, remote, isVaultOnlyQuery]);

  const mentionItems = useMemo<MentionItem[]>(() => {
    if (!trigger || trigger.type !== "mention") return [];
    const items: MentionItem[] = [];
    const rawQ = trigger.query.trim();
    const noteOnlyMatch = rawQ.match(/^(?:笔记|note)(?:[:/](.*))?$/i);
    const noteQuery = (noteOnlyMatch ? noteOnlyMatch[1] ?? "" : rawQ).toLowerCase();

    const matchedNotes = vaultNotes
      .filter((n) => {
        if (!noteQuery) return true;
        const displayName = (n.title ?? n.name ?? "").toLowerCase();
        return (
          displayName.includes(noteQuery) ||
          n.relPath.toLowerCase().includes(noteQuery)
        );
      })
      .slice(0, noteOnlyMatch ? 24 : 8);

    for (const n of matchedNotes) {
      items.push({
        kind: "vault_note",
        label: n.relPath,
        relPath: n.relPath,
      });
    }

    if (!noteOnlyMatch) {
      for (const f of mentionFiles) {
        items.push({
          kind: "file",
          label: f.rel_path,
          relPath: f.rel_path,
          ext: f.ext,
        });
      }
    }
    return items;
  }, [trigger, vaultNotes, mentionFiles]);

  const slashItems = useMemo(() => {
    if (!trigger || trigger.type !== "slash") return [];
    const q = trigger.query;
    return WORKBENCH_SLASH_COMMANDS.filter(
      (c) =>
        !q ||
        c.command.slice(1).toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q)
    );
  }, [trigger]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [trigger?.type, trigger?.query]);

  // Auto-resize textarea cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const minH = mobileMode ? 36 : 44;
    const maxH = mobileMode ? 128 : 180;
    el.style.height = `${Math.min(maxH, Math.max(minH, el.scrollHeight))}px`;
  }, [input, mobileMode]);

  const applyMentionItem = useCallback(
    (item: MentionItem) => {
      if (!trigger || trigger.type !== "mention") return;
      const before = input.slice(0, trigger.start);
      const after = input.slice(trigger.end);
      const nextText = `${before}${after}`.replace(/\s{2,}/g, " ");
      setInput(nextText);
      setCaretPos(before.length);
      onAddAttachment({
        id: `${item.kind}:${item.relPath}`,
        kind: item.kind,
        label: item.kind === "vault_note" ? `笔记: ${item.relPath}` : item.relPath,
        relPath: item.relPath,
      });
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    },
    [trigger, input, onAddAttachment]
  );

  const applySlashCommand = useCallback(
    (cmd: WorkbenchSlashCommand) => {
      setInput("");
      setCaretPos(0);
      onSlashCommand(cmd);
    },
    [onSlashCommand]
  );

  const hasSubmittableContent = Boolean(
    input.trim().length > 0 || imageAttachments.length > 0
  );
  const canSubmit = Boolean(
    cwd && hasSubmittableContent && (!streaming || onQueueTask)
  );

  const handleSubmit = () => {
    if (!cwd) return;
    const trimmed = input.trim();
    if (!trimmed && imageAttachments.length === 0) return;
    // Direct slash command execution when user hits Enter on an exact match
    if (trimmed.startsWith("/")) {
      const exact = WORKBENCH_SLASH_COMMANDS.find((c) => c.command === trimmed);
      if (exact) {
        applySlashCommand(exact);
        return;
      }
    }
    if (streaming) {
      if (!onQueueTask) return;
      setInput("");
      setCaretPos(0);
      onQueueTask(trimmed);
      return;
    }
    setInput("");
    setCaretPos(0);
    onSend(trimmed);
  };

  const handleEditQueuedTask = useCallback(
    (task: QueuedWorkbenchTask) => {
      setInput((prev) => {
        const cur = prev.trim();
        const nextPrompt = task.prompt.trim();
        if (!cur) return task.prompt;
        if (!nextPrompt) return prev;
        return `${task.prompt}\n${prev}`;
      });
      setCaretPos(task.prompt.length);
      if (task.attachments.length > 0) {
        onRestoreQueuedAttachments?.(task.attachments);
      }
      onRemoveQueuedTask?.(task.id);
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    },
    [onRemoveQueuedTask, onRestoreQueuedAttachments]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    // On Linux WebKitGTK, pressing Ctrl+V in a plain-text <textarea> when the clipboard only
    // contains an image (e.g. Wayland screenshot) may suppress the DOM `paste` event completely.
    // Never preventDefault (so normal text paste stays instant); if no DOM `paste` fires within
    // 50ms, fall back to reading the image directly from the native OS clipboard.
    if (
      (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key.toLowerCase() === "v" || e.code === "KeyV")
    ) {
      if (cwd && !e.repeat) {
        const keydownTs = Date.now();
        if (nativePasteFallbackTimerRef.current !== null) {
          window.clearTimeout(nativePasteFallbackTimerRef.current);
        }
        nativePasteFallbackTimerRef.current = window.setTimeout(() => {
          nativePasteFallbackTimerRef.current = null;
          if (lastDomPasteTsRef.current < keydownTs) {
            void tryPasteNativeClipboardImages();
          }
        }, 50);
      }
      return;
    }

    if (trigger?.type === "mention" && mentionItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => (i + 1) % mentionItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => (i - 1 + mentionItems.length) % mentionItems.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const picked = mentionItems[selectedIndex] ?? mentionItems[0];
        if (picked) applyMentionItem(picked);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setCaretPos(0);
        return;
      }
    }

    if (trigger?.type === "slash" && slashItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => (i + 1) % slashItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => (i - 1 + slashItems.length) % slashItems.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const picked = slashItems[selectedIndex] ?? slashItems[0];
        if (picked) applySlashCommand(picked);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const modelOption: AcpConfigOption | undefined = status?.config_options.find(
    (c) => c.category === "model" || c.id === "model"
  );
  const effortOption: AcpConfigOption | undefined = status?.config_options.find(
    (c) =>
      c.category === "thought_level" ||
      c.id === "thought_level" ||
      c.id === "reasoning_effort" ||
      c.id === "effort"
  );
  const modeOption: AcpConfigOption | undefined = status?.config_options.find(
    (c) => c.category === "mode" || c.id === "mode"
  );
  const unifiedPermissionOptions = useMemo(() => {
    const acpList = modeOption?.options.length
      ? modeOption.options.map((o) => ({ id: o.value, name: o.name }))
      : status?.modes.length
        ? status.modes.map((m) => ({ id: m.id, name: m.name }))
        : null;
    return buildUnifiedPermissionOptions(acpList);
  }, [modeOption, status?.modes]);

  const currentPermissionValue = useMemo(() => {
    if (autoApprove) return FULL_AUTO_MODE_VALUE;
    const candidate =
      preferredModeId ||
      modeOption?.current_value ||
      status?.current_mode_id ||
      "default";
    return unifiedPermissionOptions.some((o) => o.value === candidate)
      ? candidate
      : "default";
  }, [
    autoApprove,
    preferredModeId,
    modeOption?.current_value,
    status?.current_mode_id,
    unifiedPermissionOptions,
  ]);

  const activeModelName = useMemo(() => {
    if (!modelOption) return null;
    const found = modelOption.options.find(
      (o) => o.value === modelOption.current_value
    );
    return found?.name ?? modelOption.current_value ?? null;
  }, [modelOption]);

  const usageText = formatUsageSummary(usage);

  return (
    <div
      className={`relative mx-auto w-full max-w-4xl ${
        mobileMode
          ? "px-2.5 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
          : "px-4 pb-4 pt-2"
      }`}
    >
      {/* @Mention Popover */}
      {trigger?.type === "mention" && (
        <div
          className={`docrun-popover absolute bottom-full z-30 mb-1.5 max-h-64 overflow-y-auto overscroll-contain rounded-xl border border-slate-700/90 bg-slate-900/95 p-1.5 shadow-2xl backdrop-blur ${
            mobileMode ? "left-2.5 right-2.5" : "left-4 right-4"
          }`}
        >
          <div className="flex items-center justify-between px-2 py-1 text-[10px] font-medium text-slate-400">
            <span>
              {isVaultOnlyQuery
                ? "引用 DocRun 笔记库文档（可继续输入标题筛选）"
                : "引用上下文（DocRun 笔记 / 项目文件）"}
            </span>
            {mentionLoading && <Loader2 className="h-3 w-3 animate-spin text-sky-400" />}
          </div>
          {mentionItems.length === 0 ? (
            <div className="px-2.5 py-3 text-center text-xs text-slate-500">
              {isVaultOnlyQuery
                ? "未匹配到笔记，试试输入其他关键词…"
                : "未匹配到笔记或文件，继续输入关键词…"}
            </div>
          ) : (
            mentionItems.map((item, idx) => (
              <button
                key={`${item.kind}:${item.relPath}`}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyMentionItem(item);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                  idx === selectedIndex
                    ? "bg-sky-500/20 text-sky-100"
                    : "text-slate-300 hover:bg-slate-800/80"
                }`}
              >
                {item.kind === "vault_note" ? (
                  <FileText className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                ) : (
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                )}
                <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                  {item.label}
                </span>
                <span className="shrink-0 rounded bg-slate-800/80 px-1.5 py-0.5 text-[9.5px] text-slate-400">
                  {item.kind === "vault_note" ? "笔记" : "文件"}
                </span>
              </button>
            ))
          )}
        </div>
      )}

      {/* /Slash Command Popover */}
      {trigger?.type === "slash" && slashItems.length > 0 && (
        <div
          className={`docrun-popover absolute bottom-full z-30 mb-1.5 max-h-64 overflow-y-auto overscroll-contain rounded-xl border border-slate-700/90 bg-slate-900/95 p-1.5 shadow-2xl backdrop-blur ${
            mobileMode ? "left-2.5 right-2.5" : "left-4 right-4"
          }`}
        >
          <div className="px-2 py-1 text-[10px] font-medium text-slate-400">
            快捷指令
          </div>
          {slashItems.map((cmd, idx) => (
            <button
              key={cmd.command}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applySlashCommand(cmd);
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition ${
                idx === selectedIndex
                  ? "bg-sky-500/20 text-sky-100"
                  : "text-slate-300 hover:bg-slate-800/80"
              }`}
            >
              <div className="min-w-0">
                <span className="font-mono text-xs font-semibold text-sky-300">
                  {cmd.command}
                </span>
                <span className="ml-2 text-xs text-slate-200">{cmd.title}</span>
              </div>
              <span className="hidden truncate text-[10.5px] text-slate-500 sm:inline">
                {cmd.description}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Main Composer Card */}
      <div
        onPaste={handlePaste}
        onDragOver={(e) => {
          if (
            !cwd ||
            e.dataTransfer.types.includes("application/x-docrun-ai-float") ||
            !e.dataTransfer.types.includes("Files")
          ) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          if (!imageDragOver) setImageDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!imageDragOver) return;
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setImageDragOver(false);
          }
        }}
        onDrop={(e) => {
          if (
            !cwd ||
            e.dataTransfer.types.includes("application/x-docrun-ai-float") ||
            !e.dataTransfer.files?.length
          ) {
            return;
          }
          const files = Array.from(e.dataTransfer.files).filter((f) =>
            isLikelyImageFile(f)
          );
          if (files.length === 0) return;
          e.preventDefault();
          e.stopPropagation();
          setImageDragOver(false);
          void ingestImageFiles(files);
        }}
        className={`@container rounded-2xl border bg-slate-900/90 shadow-xl transition focus-within:border-sky-500/60 focus-within:ring-1 focus-within:ring-sky-500/25 ${
          imageDragOver
            ? "border-sky-400 ring-2 ring-sky-400/35"
            : "border-slate-700/80"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = "";
            if (list.length > 0) {
              void ingestImageFiles(list);
              textareaRef.current?.focus();
            }
          }}
        />

        {/* Queued Follow-Up Tasks Panel */}
        {queuedTasks.length > 0 && (
          <div className="border-b border-slate-800/80 bg-slate-950/45 px-3 py-2">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
              <div className="flex min-w-0 items-center gap-1.5 text-sky-300">
                <ListOrdered className="h-3.5 w-3.5 shrink-0" />
                <span className="font-medium">
                  连续任务队列 ({queuedTasks.length})
                </span>
                <span className="truncate text-[10.5px] text-slate-500">
                  {streaming
                    ? "当前任务完成后自动执行"
                    : "已暂停，可点击继续执行"}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!streaming && onRunQueuedTaskNow && (
                  <button
                    type="button"
                    onClick={() => onRunQueuedTaskNow()}
                    className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-200 transition hover:bg-sky-500/25"
                    title="立即继续执行队列中的下一条任务"
                  >
                    <Play className="h-2.5 w-2.5 fill-current" />
                    <span>继续</span>
                  </button>
                )}
                {onClearQueuedTasks && (
                  <button
                    type="button"
                    onClick={onClearQueuedTasks}
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-slate-400 transition hover:bg-slate-800 hover:text-rose-300"
                    title="清空全部待执行任务"
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-32 space-y-1 overflow-y-auto pr-0.5">
              {queuedTasks.map((task, idx) => {
                const imgCount = task.attachments.filter(
                  (a) => a.kind === "image"
                ).length;
                const refCount = task.attachments.length - imgCount;
                const summary =
                  task.prompt.trim() ||
                  (imgCount > 0 ? `图片任务 (${imgCount} 张)` : "待执行任务");
                return (
                  <div
                    key={task.id}
                    className="group flex items-center gap-2 rounded-lg border border-slate-800/80 bg-slate-900/80 px-2 py-1 text-[11.5px] text-slate-200 transition hover:border-slate-700"
                  >
                    <span className="shrink-0 font-mono text-[10px] text-sky-400/90">
                      #{idx + 1}
                    </span>
                    <span
                      className="min-w-0 flex-1 truncate"
                      title={task.prompt || summary}
                    >
                      {summary}
                    </span>
                    {imgCount > 0 && (
                      <span className="shrink-0 rounded bg-sky-500/15 px-1 py-0.2 text-[9.5px] text-sky-300">
                        图×{imgCount}
                      </span>
                    )}
                    {refCount > 0 && (
                      <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.2 text-[9.5px] text-amber-300">
                        引×{refCount}
                      </span>
                    )}
                    <div className="flex shrink-0 items-center gap-0.5">
                      {!streaming && onRunQueuedTaskNow && (
                        <button
                          type="button"
                          onClick={() => onRunQueuedTaskNow(task.id)}
                          className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300"
                          title="立即执行此任务"
                        >
                          <Play className="h-3 w-3" />
                        </button>
                      )}
                      {idx > 0 && onMoveQueuedTaskUp && (
                        <button
                          type="button"
                          onClick={() => onMoveQueuedTaskUp(task.id)}
                          className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                          title="上移优先执行"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                      )}
                      {onRemoveQueuedTask && (
                        <button
                          type="button"
                          onClick={() => handleEditQueuedTask(task)}
                          className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                          title="撤回输入框修改"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                      {onRemoveQueuedTask && (
                        <button
                          type="button"
                          onClick={() => onRemoveQueuedTask(task.id)}
                          className="rounded p-0.5 text-slate-400 transition hover:bg-rose-500/20 hover:text-rose-300"
                          title="移除此待执行任务"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Attached Context Pills & Pasted Image Thumbnails */}
        {(textAttachments.length > 0 || imageAttachments.length > 0 || imageBusy || imageError) && (
          <div className="space-y-2 border-b border-slate-800/80 px-3 pt-2.5 pb-2">
            {imageAttachments.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {imageAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="group relative h-14 w-14 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950/80 shadow-sm"
                    title={`${att.label}${att.sizeBytes ? ` (${formatImageBytes(att.sizeBytes)})` : ""} · 点击查看大图`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        att.dataUrl && setPreviewImageUrl(att.dataUrl)
                      }
                      className="block h-full w-full cursor-zoom-in"
                    >
                      <img
                        src={att.previewDataUrl || att.dataUrl}
                        alt={att.label}
                        className="h-full w-full object-cover"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment(att.id)}
                      className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-slate-950/85 text-slate-200 opacity-85 shadow transition hover:bg-rose-500 hover:text-white group-hover:opacity-100"
                      title="移除图片"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                ))}
                {imageBusy && (
                  <div className="flex h-14 w-14 items-center justify-center rounded-xl border border-dashed border-sky-500/40 bg-sky-500/5 text-sky-300">
                    <Loader2 className="h-4 w-4 animate-spin" />
                  </div>
                )}
              </div>
            )}

            {textAttachments.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {textAttachments.map((att) => (
                  <span
                    key={att.id}
                    className={`inline-flex max-w-[260px] items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${
                      att.kind === "vault_note"
                        ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                        : "border-sky-500/35 bg-sky-500/10 text-sky-200"
                    }`}
                  >
                    {att.kind === "vault_note" ? (
                      <FileText className="h-3 w-3 shrink-0" />
                    ) : (
                      <FileCode2 className="h-3 w-3 shrink-0" />
                    )}
                    <span className="truncate font-mono">{att.label}</span>
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment(att.id)}
                      className="ml-0.5 rounded p-0.5 hover:bg-slate-800"
                      title="移除引用"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {imageBusy && imageAttachments.length === 0 && (
              <div className="flex items-center gap-1.5 text-[11px] text-sky-300">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>正在处理粘贴的图片…</span>
              </div>
            )}

            {imageError && (
              <div className="text-[11px] text-rose-300">{imageError}</div>
            )}
          </div>
        )}

        {/* Textarea */}
        <div className={mobileMode ? "px-3 pt-2 pb-1" : "px-3.5 pt-2.5 pb-1.5"}>
          <textarea
            ref={textareaRef}
            rows={mobileMode ? 1 : 2}
            value={input}
            disabled={!cwd}
            onChange={(e) => {
              setInput(e.target.value);
              setCaretPos(e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={(e) => {
              setCaretPos(e.currentTarget.selectionStart ?? input.length);
            }}
            onKeyUp={(e) => {
              setCaretPos(e.currentTarget.selectionStart ?? input.length);
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              !cwd
                ? mobileMode
                  ? "请先选择电脑端项目…"
                  : "请先在左侧添加一个本地项目目录…"
                : streaming && onQueueTask
                  ? mobileMode
                    ? "正在执行… 继续输入加入任务队列"
                    : "Agent 正在执行… 继续输入下一条任务将自动加入连续队列（Enter 排队，Shift+Enter 换行）"
                  : mobileMode
                    ? "给 Agent 下达任务… @ 引用，/ 指令"
                    : "给 Agent 下达任务… 输入 @ 引用文件、@笔记 引用笔记、Ctrl+V 粘贴图片，/ 查看指令（Enter 发送，Shift+Enter 换行）"
            }
            className={`w-full resize-none bg-transparent leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-50 ${
              mobileMode ? "text-[13px]" : "text-sm"
            }`}
          />
        </div>

        {/* Bottom Controls Toolbar */}
        {mobileMode ? (
          <div className="space-y-1.5 px-2.5 pb-2 pt-0.5 text-[11px]">
            {/* Row 1: Model + Reasoning Effort + Approval Mode + Quota (single balanced line) */}
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex min-w-0 flex-1 items-center gap-1">
                {modelOption && modelOption.options.length > 0 && (
                  <CompactToolbarSelect
                    value={modelOption.current_value}
                    options={modelOption.options.map((opt) => ({
                      value: opt.value,
                      label: opt.name,
                    }))}
                    onChange={(val) => onChangeConfigOption(modelOption.id, val)}
                    title="切换模型"
                    maxLabelWidthClass="max-w-[98px]"
                    menuAlign="left"
                    buttonClassName="border-slate-800 bg-slate-950/80 text-slate-200 hover:border-slate-700"
                    isOpen={openToolbarMenu === "model"}
                    onToggle={() =>
                      setOpenToolbarMenu((cur) => (cur === "model" ? null : "model"))
                    }
                    onClose={() =>
                      setOpenToolbarMenu((cur) => (cur === "model" ? null : cur))
                    }
                  />
                )}

                {effortOption && effortOption.options.length > 0 && (
                  <CompactToolbarSelect
                    value={effortOption.current_value}
                    options={effortOption.options.map((opt) => ({
                      value: opt.value,
                      label: opt.name,
                    }))}
                    onChange={(val) => onChangeConfigOption(effortOption.id, val)}
                    title="推理深度"
                    maxLabelWidthClass="max-w-[54px]"
                    menuAlign="left"
                    buttonClassName="border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700"
                    isOpen={openToolbarMenu === "effort"}
                    onToggle={() =>
                      setOpenToolbarMenu((cur) => (cur === "effort" ? null : "effort"))
                    }
                    onClose={() =>
                      setOpenToolbarMenu((cur) => (cur === "effort" ? null : cur))
                    }
                  />
                )}

                <CompactToolbarSelect
                  value={currentPermissionValue}
                  options={unifiedPermissionOptions.map((opt) => ({
                    value: opt.value,
                    label: opt.label,
                  }))}
                  onChange={(val) => onSelectPermissionMode(val)}
                  title={
                    currentPermissionValue === FULL_AUTO_MODE_VALUE
                      ? "全自动模式：自动批准所有工具与命令权限"
                      : "切换审批与执行权限模式"
                  }
                  maxLabelWidthClass="max-w-[80px]"
                  menuAlign="right"
                  buttonClassName={
                    currentPermissionValue === FULL_AUTO_MODE_VALUE
                      ? "border-amber-400/50 bg-amber-500/15 font-medium text-amber-200 hover:border-amber-400"
                      : currentPermissionValue === "plan"
                        ? "border-sky-500/40 bg-sky-500/12 font-medium text-sky-200 hover:border-sky-400"
                        : "border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700"
                  }
                  isOpen={openToolbarMenu === "mode"}
                  onToggle={() =>
                    setOpenToolbarMenu((cur) => (cur === "mode" ? null : "mode"))
                  }
                  onClose={() =>
                    setOpenToolbarMenu((cur) => (cur === "mode" ? null : cur))
                  }
                />
              </div>

              <div className="flex shrink-0 items-center">
                <ComposerCliQuotaPill
                  quota={cliQuota ?? null}
                  loading={cliQuotaLoading}
                  activeModelName={activeModelName}
                  isOpen={openToolbarMenu === "quota"}
                  onToggle={() =>
                    setOpenToolbarMenu((cur) => (cur === "quota" ? null : "quota"))
                  }
                  onClose={() =>
                    setOpenToolbarMenu((cur) => (cur === "quota" ? null : cur))
                  }
                  onRefresh={onRefreshCliQuota}
                />
              </div>
            </div>

            {/* Row 2: Attachment/Context Tools (left) + Primary Send/Stop Action (right) */}
            <div className="flex items-center justify-between gap-2 border-t border-slate-800/70 pt-1.5">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!cwd}
                  onClick={() => {
                    const next = input ? `${input} @` : "@";
                    setInput(next);
                    setCaretPos(next.length);
                    textareaRef.current?.focus();
                  }}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-950/60 text-slate-400 transition hover:border-slate-700 hover:text-slate-200 disabled:opacity-40"
                  title="引用项目文件"
                >
                  <AtSign className="h-3.5 w-3.5" />
                </button>

                {vaultNotes.length > 0 && (
                  <button
                    type="button"
                    disabled={!cwd}
                    onClick={() => {
                      const prefix =
                        input && !/\s$/.test(input) ? `${input} ` : input;
                      const next = `${prefix}@笔记:`;
                      setInput(next);
                      setCaretPos(next.length);
                      textareaRef.current?.focus();
                    }}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
                    title="引用 DocRun 笔记库文档"
                  >
                    <FileText className="h-3.5 w-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  disabled={!cwd || imageBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className={`inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-lg border px-1.5 transition disabled:opacity-40 ${
                    imageAttachments.length > 0
                      ? "border-sky-500/40 bg-sky-500/15 text-sky-200"
                      : "w-7 border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  }`}
                  title="选择图片"
                >
                  <ImagePlus className="h-3.5 w-3.5 shrink-0" />
                  {imageAttachments.length > 0 && (
                    <span className="text-[10px] font-medium">
                      {imageAttachments.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  disabled={!cwd}
                  onClick={() => {
                    setInput("/");
                    setCaretPos(1);
                    textareaRef.current?.focus();
                  }}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-950/60 text-slate-400 transition hover:border-slate-700 hover:text-slate-200 disabled:opacity-40"
                  title="快捷指令"
                >
                  <Slash className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  onClick={onToggleSandbox}
                  className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition ${
                    sandbox
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                  }`}
                  title="开启/关闭 CLI 终端沙箱"
                >
                  <Shield className="h-3.5 w-3.5" />
                </button>

                {usageText && (
                  <span
                    className="ml-1 truncate font-mono text-[10px] text-slate-500"
                    title="上下文 Token 占用"
                  >
                    {usageText}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {streaming ? (
                  <>
                    {onQueueTask && hasSubmittableContent && (
                      <button
                        type="button"
                        onClick={handleSubmit}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-xl bg-sky-500 px-2.5 text-xs font-semibold text-slate-950 shadow-sm transition hover:bg-sky-400"
                        title="加入连续任务队列"
                      >
                        <ListPlus className="h-3.5 w-3.5" />
                        <span>排队</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onStop}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-xl bg-rose-500/20 px-2.5 text-xs font-medium text-rose-200 ring-1 ring-rose-500/40 transition hover:bg-rose-500/30"
                      title="停止当前生成"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      <span>停止</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={handleSubmit}
                    className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-xl bg-sky-500 px-3 text-xs font-semibold text-slate-950 shadow-sm transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {connecting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    <span>发送</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1.5 border-t border-slate-800/70 px-2.5 py-1.5 text-[11px] @[440px]:flex-nowrap">
          <div className="flex min-w-0 flex-wrap items-center gap-1 @[440px]:flex-nowrap">
            {/* Quick @File, @VaultNote & Image triggers */}
            <button
              type="button"
              disabled={!cwd}
              onClick={() => {
                const next = input ? `${input} @` : "@";
                setInput(next);
                setCaretPos(next.length);
                textareaRef.current?.focus();
              }}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-slate-800 bg-slate-950/60 px-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-200 disabled:opacity-40"
              title="引用项目文件或笔记"
            >
              <AtSign className="h-3 w-3 shrink-0" />
              <span className="hidden whitespace-nowrap @[680px]:inline">文件</span>
            </button>

            {vaultNotes.length > 0 && (
              <button
                type="button"
                disabled={!cwd}
                onClick={() => {
                  const prefix = input && !/\s$/.test(input) ? `${input} ` : input;
                  const next = `${prefix}@笔记:`;
                  setInput(next);
                  setCaretPos(next.length);
                  textareaRef.current?.focus();
                }}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
                title="从 DocRun 笔记库中选择任意笔记加入上下文（也可以直接输入 @笔记:关键词）"
              >
                <FileText className="h-3 w-3 shrink-0" />
                <span className="hidden whitespace-nowrap @[680px]:inline">@笔记</span>
              </button>
            )}

            <button
              type="button"
              disabled={!cwd || imageBusy}
              onClick={() => fileInputRef.current?.click()}
              className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 transition disabled:opacity-40 ${
                imageAttachments.length > 0
                  ? "border-sky-500/40 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
                  : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
              }`}
              title="选择图片（也支持在输入框直接 Ctrl+V 粘贴截图或拖拽图片）"
            >
              <ImagePlus className="h-3 w-3 shrink-0" />
              <span className="hidden whitespace-nowrap @[680px]:inline">
                {imageAttachments.length > 0
                  ? `图片(${imageAttachments.length})`
                  : "图片"}
              </span>
              {imageAttachments.length > 0 && (
                <span className="text-[10px] font-medium @[680px]:hidden">
                  {imageAttachments.length}
                </span>
              )}
            </button>

            <button
              type="button"
              disabled={!cwd}
              onClick={() => {
                setInput("/");
                setCaretPos(1);
                textareaRef.current?.focus();
              }}
              className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950/60 px-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-200 disabled:opacity-40"
              title="快捷指令"
            >
              <Slash className="h-3 w-3 shrink-0" />
            </button>

            <span className="mx-0.5 hidden h-3.5 w-px shrink-0 bg-slate-800/80 @[440px]:inline-block" />

            {/* Dynamic ACP Model Picker */}
            {modelOption && modelOption.options.length > 0 && (
              <CompactToolbarSelect
                value={modelOption.current_value}
                options={modelOption.options.map((opt) => ({
                  value: opt.value,
                  label: opt.name,
                }))}
                onChange={(val) => onChangeConfigOption(modelOption.id, val)}
                title="切换模型"
                maxLabelWidthClass="max-w-[120px] @[760px]:max-w-[148px]"
                buttonClassName="border-slate-800 bg-slate-950/80 text-slate-200 hover:border-slate-700"
                isOpen={openToolbarMenu === "model"}
                onToggle={() =>
                  setOpenToolbarMenu((cur) => (cur === "model" ? null : "model"))
                }
                onClose={() =>
                  setOpenToolbarMenu((cur) => (cur === "model" ? null : cur))
                }
              />
            )}

            {/* Dynamic Reasoning Effort Picker */}
            {effortOption && effortOption.options.length > 0 && (
              <CompactToolbarSelect
                value={effortOption.current_value}
                options={effortOption.options.map((opt) => ({
                  value: opt.value,
                  label: opt.name,
                }))}
                onChange={(val) => onChangeConfigOption(effortOption.id, val)}
                title="推理深度"
                maxLabelWidthClass="max-w-[74px]"
                buttonClassName="border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700"
                isOpen={openToolbarMenu === "effort"}
                onToggle={() =>
                  setOpenToolbarMenu((cur) => (cur === "effort" ? null : "effort"))
                }
                onClose={() =>
                  setOpenToolbarMenu((cur) => (cur === "effort" ? null : cur))
                }
              />
            )}

            {/* Unified Execution & Approval Mode Selector (merges ⚡全自动 + ACP modes) */}
            <CompactToolbarSelect
              value={currentPermissionValue}
              options={unifiedPermissionOptions.map((opt) => ({
                value: opt.value,
                label: opt.label,
              }))}
              onChange={(val) => onSelectPermissionMode(val)}
              title={
                currentPermissionValue === FULL_AUTO_MODE_VALUE
                  ? "全自动模式：自动批准所有工具、改文件与命令执行权限，无需弹窗打断；下拉可切换为默认审批 / 自动改文件 / 智能自动 / 仅规划"
                  : "切换 Agent 审批与执行权限模式（下拉顶部可一键切回 ⚡ 全自动）"
              }
              maxLabelWidthClass="max-w-[96px]"
              menuAlign="right"
              buttonClassName={
                currentPermissionValue === FULL_AUTO_MODE_VALUE
                  ? "border-amber-400/50 bg-amber-500/15 font-medium text-amber-200 hover:border-amber-400"
                  : currentPermissionValue === "plan"
                    ? "border-sky-500/40 bg-sky-500/12 font-medium text-sky-200 hover:border-sky-400"
                    : "border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700"
              }
              isOpen={openToolbarMenu === "mode"}
              onToggle={() =>
                setOpenToolbarMenu((cur) => (cur === "mode" ? null : "mode"))
              }
              onClose={() =>
                setOpenToolbarMenu((cur) => (cur === "mode" ? null : cur))
              }
            />

            {/* Sandbox Toggle */}
            <button
              type="button"
              onClick={onToggleSandbox}
              className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 transition ${
                sandbox
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
              }`}
              title="开启 CLI 终端沙箱限制（重连后生效）"
            >
              <Shield className="h-3 w-3 shrink-0" />
              <span className="hidden whitespace-nowrap @[680px]:inline">沙箱</span>
            </button>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {usageText && (
              <span
                className="hidden whitespace-nowrap font-mono text-[10px] text-slate-500 @[740px]:inline"
                title="上下文 Token 占用"
              >
                {usageText}
              </span>
            )}

            <ComposerCliQuotaPill
              quota={cliQuota ?? null}
              loading={cliQuotaLoading}
              activeModelName={activeModelName}
              isOpen={openToolbarMenu === "quota"}
              onToggle={() =>
                setOpenToolbarMenu((cur) => (cur === "quota" ? null : "quota"))
              }
              onClose={() =>
                setOpenToolbarMenu((cur) => (cur === "quota" ? null : cur))
              }
              onRefresh={onRefreshCliQuota}
            />

            {streaming ? (
              <div className="flex shrink-0 items-center gap-1">
                {onQueueTask && hasSubmittableContent && (
                  <button
                    type="button"
                    onClick={handleSubmit}
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-sky-500 px-2.5 text-xs font-semibold text-slate-950 shadow-sm transition hover:bg-sky-400"
                    title="加入连续任务队列，当前任务完成后自动执行（Enter）"
                  >
                    <ListPlus className="h-3.5 w-3.5" />
                    <span>排队</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onStop}
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-rose-500/20 px-2.5 text-xs font-medium text-rose-200 ring-1 ring-rose-500/40 transition hover:bg-rose-500/30"
                  title="停止当前生成"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>停止</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={!canSubmit}
                onClick={handleSubmit}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-sky-500 px-2.5 text-xs font-semibold text-slate-950 shadow-sm transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {connecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>发送</span>
              </button>
            )}
          </div>
        </div>
        )}
      </div>

      {/* Composer Image Lightbox Preview */}
      {previewImageUrl && (
        <div
          onClick={() => setPreviewImageUrl(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-6 backdrop-blur-sm"
        >
          <button
            type="button"
            onClick={() => setPreviewImageUrl(null)}
            className="absolute right-5 top-5 rounded-full border border-slate-700 bg-slate-900/90 p-2 text-slate-200 transition hover:bg-slate-800"
            title="关闭预览"
          >
            <X className="h-4 w-4" />
          </button>
          <img
            src={previewImageUrl}
            alt="附件预览"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] max-w-[90vw] rounded-2xl border border-slate-700/80 object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}

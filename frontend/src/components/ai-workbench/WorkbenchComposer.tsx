import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AtSign,
  FileCode2,
  FileText,
  Loader2,
  Send,
  Shield,
  ShieldCheck,
  Slash,
  Square,
  X,
  Zap,
} from "lucide-react";
import {
  aiWbListProjectFiles,
  type AcpConfigOption,
  type AcpUsage,
  type ProjectFileEntry,
  type WorkbenchThreadStatus,
} from "../../lib/ipc";
import { formatUsageSummary } from "../../lib/acpHelpers";
import {
  detectComposerTrigger,
  WORKBENCH_SLASH_COMMANDS,
  type AiContextAttachment,
  type WorkbenchSlashCommand,
} from "../../lib/aiWorkbenchHelpers";

export interface VaultNoteRef {
  relPath: string;
  title?: string;
  name?: string;
}

interface WorkbenchComposerProps {
  cwd: string | null;
  status: WorkbenchThreadStatus | null;
  usage: AcpUsage | null;
  streaming: boolean;
  connecting: boolean;
  sandbox: boolean;
  autoApprove: boolean;
  vaultNotes: VaultNoteRef[];
  attachments: AiContextAttachment[];
  onAddAttachment: (att: AiContextAttachment) => void;
  onRemoveAttachment: (id: string) => void;
  onSend: (prompt: string) => void;
  onStop: () => void;
  onSlashCommand: (cmd: WorkbenchSlashCommand) => void;
  onToggleSandbox: () => void;
  onToggleAutoApprove: () => void;
  onChangeConfigOption: (configId: string, value: string) => void;
  onChangeMode: (modeId: string) => void;
}

const MODE_LABELS: Record<string, string> = {
  default: "默认审批",
  "accept-edits": "自动改文件",
  auto: "智能自动",
  plan: "仅规划 (Plan)",
};

type MentionItem =
  | { kind: "vault_note"; label: string; relPath: string }
  | { kind: "file"; label: string; relPath: string; ext: string };

export default function WorkbenchComposer({
  cwd,
  status,
  usage,
  streaming,
  connecting,
  sandbox,
  autoApprove,
  vaultNotes,
  attachments,
  onAddAttachment,
  onRemoveAttachment,
  onSend,
  onStop,
  onSlashCommand,
  onToggleSandbox,
  onToggleAutoApprove,
  onChangeConfigOption,
  onChangeMode,
}: WorkbenchComposerProps) {
  const [input, setInput] = useState("");
  const [caretPos, setCaretPos] = useState(0);
  const [mentionFiles, setMentionFiles] = useState<ProjectFileEntry[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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
      void aiWbListProjectFiles(cwd, trigger.query, 24)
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
  }, [trigger, cwd, isVaultOnlyQuery]);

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
    el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`;
  }, [input]);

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

  const handleSubmit = () => {
    if (streaming || connecting) return;
    const trimmed = input.trim();
    if (!trimmed) return;
    // Direct slash command execution when user hits Enter on an exact match
    if (trimmed.startsWith("/")) {
      const exact = WORKBENCH_SLASH_COMMANDS.find((c) => c.command === trimmed);
      if (exact) {
        applySlashCommand(exact);
        return;
      }
    }
    setInput("");
    setCaretPos(0);
    onSend(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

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
  const usageText = formatUsageSummary(usage);

  return (
    <div className="relative mx-auto w-full max-w-4xl px-4 pb-4 pt-2">
      {/* @Mention Popover */}
      {trigger?.type === "mention" && (
        <div className="docrun-popover absolute bottom-full left-4 right-4 z-30 mb-1.5 max-h-64 overflow-y-auto rounded-xl border border-slate-700/90 bg-slate-900/95 p-1.5 shadow-2xl backdrop-blur">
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
        <div className="docrun-popover absolute bottom-full left-4 right-4 z-30 mb-1.5 max-h-64 overflow-y-auto rounded-xl border border-slate-700/90 bg-slate-900/95 p-1.5 shadow-2xl backdrop-blur">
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
      <div className="rounded-2xl border border-slate-700/80 bg-slate-900/90 shadow-xl transition focus-within:border-sky-500/60 focus-within:ring-1 focus-within:ring-sky-500/25">
        {/* Attached Context Pills */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/80 px-3 pt-2.5 pb-2">
            {attachments.map((att) => (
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

        {/* Textarea */}
        <div className="px-3.5 pt-2.5 pb-1.5">
          <textarea
            ref={textareaRef}
            rows={2}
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
              cwd
                ? "给 Agent 下达任务… 输入 @ 引用项目文件或 @笔记 引用笔记库文档，输入 / 查看快捷指令（Enter 发送，Shift+Enter 换行）"
                : "请先在左侧添加一个本地项目目录…"
            }
            className="w-full resize-none bg-transparent text-sm leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
          />
        </div>

        {/* Bottom Controls Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 px-3 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Quick @File & @VaultNote triggers */}
            <button
              type="button"
              disabled={!cwd}
              onClick={() => {
                const next = input ? `${input} @` : "@";
                setInput(next);
                setCaretPos(next.length);
                textareaRef.current?.focus();
              }}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-slate-800 bg-slate-950/60 px-2 text-slate-400 transition hover:border-slate-700 hover:text-slate-200 disabled:opacity-40"
              title="引用项目文件或笔记"
            >
              <AtSign className="h-3 w-3" />
              <span>文件</span>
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
                className="inline-flex h-6 items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
                title="从 DocRun 笔记库中选择任意笔记加入上下文（也可以直接输入 @笔记:关键词）"
              >
                <FileText className="h-3 w-3" />
                <span>@笔记</span>
              </button>
            )}

            <button
              type="button"
              disabled={!cwd}
              onClick={() => {
                setInput("/");
                setCaretPos(1);
                textareaRef.current?.focus();
              }}
              className="inline-flex h-6 items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950/60 px-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-200 disabled:opacity-40"
              title="快捷指令"
            >
              <Slash className="h-3 w-3" />
            </button>

            {/* Dynamic ACP Model Picker */}
            {modelOption && modelOption.options.length > 0 && (
              <select
                value={modelOption.current_value}
                onChange={(e) =>
                  onChangeConfigOption(modelOption.id, e.target.value)
                }
                className="h-6 max-w-[160px] rounded-md border border-slate-800 bg-slate-950/80 px-2 text-[11px] text-slate-200 focus:border-sky-500/60 focus:outline-none"
                title="切换模型"
              >
                {modelOption.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.name}
                  </option>
                ))}
              </select>
            )}

            {/* Dynamic Reasoning Effort Picker */}
            {effortOption && effortOption.options.length > 0 && (
              <select
                value={effortOption.current_value}
                onChange={(e) =>
                  onChangeConfigOption(effortOption.id, e.target.value)
                }
                className="h-6 max-w-[110px] rounded-md border border-slate-800 bg-slate-950/80 px-1.5 text-[11px] text-slate-300 focus:border-sky-500/60 focus:outline-none"
                title="推理深度"
              >
                {effortOption.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.name}
                  </option>
                ))}
              </select>
            )}

            {/* Execution / Permission Mode Picker */}
            {(modeOption?.options.length || status?.modes.length) ? (
              <select
                value={
                  modeOption?.current_value ??
                  status?.current_mode_id ??
                  "default"
                }
                onChange={(e) => {
                  if (modeOption) {
                    onChangeConfigOption(modeOption.id, e.target.value);
                  } else {
                    onChangeMode(e.target.value);
                  }
                }}
                className="h-6 max-w-[130px] rounded-md border border-slate-800 bg-slate-950/80 px-2 text-[11px] text-slate-300 focus:border-sky-500/60 focus:outline-none"
                title="Agent 执行权限模式"
              >
                {(modeOption
                  ? modeOption.options.map((o) => ({
                      id: o.value,
                      name: MODE_LABELS[o.value] ?? o.name,
                    }))
                  : (status?.modes ?? []).map((m) => ({
                      id: m.id,
                      name: MODE_LABELS[m.id] ?? m.name,
                    }))
                ).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            ) : null}

            {/* Full-Auto Permission Toggle */}
            <button
              type="button"
              onClick={onToggleAutoApprove}
              className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 font-medium transition ${
                autoApprove
                  ? "border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                  : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
              }`}
              title={
                autoApprove
                  ? "全自动模式（已开启）：自动批准所有工具、改文件与命令执行权限，无需弹窗打断；点击切回手动审批"
                  : "手动审批模式：执行敏感工具或命令前会弹窗请求确认；点击一键开启全自动免审批"
              }
            >
              {autoApprove ? (
                <Zap className="h-3 w-3 text-amber-300" />
              ) : (
                <ShieldCheck className="h-3 w-3" />
              )}
              <span>{autoApprove ? "全自动" : "需审批"}</span>
            </button>

            {/* Sandbox Toggle */}
            <button
              type="button"
              onClick={onToggleSandbox}
              className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 transition ${
                sandbox
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
              }`}
              title="开启 CLI 终端沙箱限制（重连后生效）"
            >
              <Shield className="h-3 w-3" />
              <span>沙箱</span>
            </button>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            {usageText && (
              <span
                className="hidden font-mono text-[10px] text-slate-500 sm:inline"
                title="上下文 Token 占用"
              >
                {usageText}
              </span>
            )}

            {streaming ? (
              <button
                type="button"
                onClick={onStop}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-rose-500/20 px-3 text-xs font-medium text-rose-200 ring-1 ring-rose-500/40 transition hover:bg-rose-500/30"
                title="停止当前生成"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!cwd || !input.trim() || connecting}
                onClick={handleSubmit}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-sky-500 px-3 text-xs font-semibold text-slate-950 shadow-sm transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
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
    </div>
  );
}

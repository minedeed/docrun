import { useEffect, useMemo, useState } from "react";
import { FilePlus2, FileText, LayoutTemplate, PlusCircle, Sparkles, X } from "lucide-react";
import { readVaultNote, type NoteEntry } from "../lib/ipc";
import {
  BUILTIN_TEMPLATES,
  renderTemplateVariables,
  type NoteTemplate,
} from "../lib/templates";

interface TemplatesModalProps {
  open: boolean;
  vaultEntries: NoteEntry[];
  activeNoteTitle: string | null;
  activeMarkdown: string;
  onClose: () => void;
  onCreateFromTemplate: (relPath: string, content: string) => Promise<void>;
  onInsertIntoActive: (content: string) => void;
  onSaveAsTemplate: (templateName: string, content: string) => Promise<void>;
}

function collectTemplateFiles(entries: NoteEntry[]): NoteEntry[] {
  const out: NoteEntry[] = [];
  for (const e of entries) {
    if (e.is_dir) {
      out.push(...collectTemplateFiles(e.children));
    } else if (e.rel_path.toLowerCase().startsWith("templates/")) {
      out.push(e);
    }
  }
  return out;
}

export default function TemplatesModal({
  open,
  vaultEntries,
  activeNoteTitle,
  activeMarkdown,
  onClose,
  onCreateFromTemplate,
  onInsertIntoActive,
  onSaveAsTemplate,
}: TemplatesModalProps) {
  const [customTemplates, setCustomTemplates] = useState<NoteTemplate[]>([]);
  const [selectedId, setSelectedId] = useState<string>(BUILTIN_TEMPLATES[0].id);
  const [noteTitle, setNoteTitle] = useState("");
  const [savingTemplate, setSavingTemplate] = useState(false);

  const allTemplates = useMemo(
    () => [...customTemplates, ...BUILTIN_TEMPLATES],
    [customTemplates]
  );

  useEffect(() => {
    if (!open) return;
    const files = collectTemplateFiles(vaultEntries);
    void Promise.all(
      files.map(async (f): Promise<NoteTemplate | null> => {
        try {
          const content = await readVaultNote(f.rel_path);
          return {
            id: `custom:${f.rel_path}`,
            name: f.title,
            category: "自定义模板 (templates/)",
            description: f.rel_path,
            suggestedPath: `notes/{{date}}-{{title}}.md`,
            content,
            isCustom: true,
          };
        } catch {
          return null;
        }
      })
    ).then((loaded) => {
      const valid = loaded.filter((x): x is NoteTemplate => x !== null);
      setCustomTemplates(valid);
    });
  }, [open, vaultEntries]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const activeTemplate =
    allTemplates.find((t) => t.id === selectedId) ?? allTemplates[0];
  const effectiveTitle = noteTitle.trim() || activeTemplate.name;
  const renderedContent = renderTemplateVariables(
    activeTemplate.content,
    effectiveTitle
  );
  const renderedPath = renderTemplateVariables(
    activeTemplate.suggestedPath,
    effectiveTitle.replace(/[\\/:*?"<>|]+/g, "-")
  );

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[78vh] max-h-[620px] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <div className="flex items-center gap-2">
            <LayoutTemplate className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              笔记模板库（支持 {"{{date}}"} / {"{{datetime}}"} / {"{{title}}"}）
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {activeNoteTitle && activeMarkdown.trim() && (
              <button
                type="button"
                disabled={savingTemplate}
                onClick={async () => {
                  setSavingTemplate(true);
                  try {
                    await onSaveAsTemplate(activeNoteTitle, activeMarkdown);
                  } finally {
                    setSavingTemplate(false);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
                title="把当前正在编辑的笔记保存到 templates/ 目录作为复用模板"
              >
                <PlusCircle className="h-3.5 w-3.5 text-sky-400" />
                <span>当前笔记存为模板</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1">
          {/* Left Template List */}
          <div className="w-60 shrink-0 space-y-1.5 overflow-y-auto border-r border-slate-800 bg-slate-900/40 p-2.5">
            {allTemplates.map((tpl) => {
              const active = tpl.id === activeTemplate.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setSelectedId(tpl.id)}
                  className={`block w-full rounded-lg border p-2.5 text-left transition ${
                    active
                      ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                      : "border-transparent bg-transparent text-slate-300 hover:bg-slate-800/70"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-xs font-medium">
                    <span className="truncate">{tpl.name}</span>
                    {tpl.isCustom && (
                      <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[9px] text-amber-300">
                        自定义
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-slate-500">
                    {tpl.description}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Preview & Actions */}
          <div className="flex min-w-0 flex-1 flex-col p-4">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder={`输入标题（默认：${activeTemplate.name}）...`}
                className="min-w-[180px] flex-1 rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              />
              <span className="truncate font-mono text-[11px] text-slate-500">
                → {renderedPath}
              </span>
            </div>

            <pre className="docrun-code-surface min-h-0 flex-1 overflow-auto rounded-xl border border-slate-800 p-3.5 font-mono text-xs leading-relaxed text-slate-200">
              {renderedContent}
            </pre>

            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  onInsertIntoActive(renderedContent);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
              >
                <FileText className="h-3.5 w-3.5" />
                <span>插入到当前笔记末尾</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await onCreateFromTemplate(renderedPath, renderedContent);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 px-3.5 py-1.5 text-xs font-medium text-sky-300 ring-1 ring-sky-500/35 hover:bg-sky-500/30"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                <span>从模板新建笔记</span>
                <Sparkles className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

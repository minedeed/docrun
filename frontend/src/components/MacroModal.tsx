import { useEffect, useState } from "react";
import {
  Check,
  Code2,
  Play,
  Plus,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  deleteUserMacro,
  loadSavedMacros,
  runJsMacro,
  saveUserMacro,
  type MacroRunResult,
  type SavedMacro,
} from "../lib/macros";
import CodeMirrorBox from "./CodeMirrorBox";

interface MacroModalProps {
  open: boolean;
  initialText: string;
  draftMacroCode?: string | null;
  onClose: () => void;
  onApplyToNote: (nextText: string) => void;
  onMacrosChanged?: () => void;
}

export default function MacroModal({
  open,
  initialText,
  draftMacroCode,
  onClose,
  onApplyToNote,
  onMacrosChanged,
}: MacroModalProps) {
  const [macros, setMacros] = useState<SavedMacro[]>(() => loadSavedMacros());
  const [selectedId, setSelectedId] = useState<string>(macros[0]?.id ?? "");
  const [name, setName] = useState(macros[0]?.name ?? "新建宏");
  const [description, setDescription] = useState(macros[0]?.description ?? "");
  const [code, setCode] = useState(macros[0]?.code ?? "");
  const [result, setResult] = useState<MacroRunResult | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const loaded = loadSavedMacros();
    setMacros(loaded);
    setResult(null);
    setStatusMsg(null);
    if (draftMacroCode) {
      setSelectedId("");
      setName("录制的自动化宏");
      setDescription("由文本工作台自动录制");
      setCode(draftMacroCode);
    } else if (loaded.length > 0 && !selectedId) {
      const first = loaded[0];
      setSelectedId(first.id);
      setName(first.name);
      setDescription(first.description);
      setCode(first.code);
    }
  }, [open, draftMacroCode, selectedId]);

  if (!open) return null;

  const selectedMacro = macros.find((m) => m.id === selectedId);

  const handleSelectMacro = (m: SavedMacro) => {
    setSelectedId(m.id);
    setName(m.name);
    setDescription(m.description);
    setCode(m.code);
    setResult(null);
    setStatusMsg(null);
  };

  const handleNewMacro = () => {
    setSelectedId("");
    setName("自定义宏脚本");
    setDescription("使用 doc API 自动化处理当前文档");
    setCode(
      `// 可用 API: doc.text, doc.lines, doc.replace(), doc.replaceAll(),\n// doc.mapLines(fn), doc.filterLines(fn), doc.sortLines(), doc.dedup(), doc.trimLines(), doc.log()\ndoc.trimLines();\ndoc.log("当前共 " + doc.lines.length + " 行");\n`
    );
    setResult(null);
  };

  const handleDryRun = () => {
    const res = runJsMacro(code, initialText);
    setResult(res);
    setStatusMsg(
      res.ok
        ? `试运行成功 (${res.elapsedMs} ms)${res.changed ? " · 文档有变更" : " · 文档无变更"}`
        : `宏执行报错：${res.error}`
    );
  };

  const handleSave = () => {
    const trimmedName = name.trim() || "未命名宏";
    const next = saveUserMacro({
      id: selectedMacro && !selectedMacro.builtin ? selectedMacro.id : undefined,
      name: trimmedName,
      description: description.trim() || "自定义 JavaScript 宏",
      code,
    });
    setMacros(next);
    const saved = next[next.length - 1];
    if (saved) setSelectedId(saved.id);
    setStatusMsg(`已保存宏「${trimmedName}」，现在也可在命令面板 (Ctrl+K) 中一键调用`);
    onMacrosChanged?.();
  };

  const handleDelete = (id: string) => {
    const next = deleteUserMacro(id);
    setMacros(next);
    if (selectedId === id && next[0]) {
      handleSelectMacro(next[0]);
    }
    onMacrosChanged?.();
  };

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-3"
      onClick={onClose}
    >
      <div
        className="flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 bg-slate-900 shadow-2xl sm:h-[86vh] sm:max-w-6xl sm:rounded-xl sm:border sm:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              自动化宏脚本工作室
            </h2>
            <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400">
              保存后自动注册到全局命令面板
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
          {/* Left Macro Library */}
          <div className="flex min-h-0 flex-col border-b border-slate-800 bg-slate-950/40 lg:col-span-4 lg:border-b-0 lg:border-r">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2 text-xs">
              <span className="font-semibold text-slate-300">
                宏脚本库 ({macros.length})
              </span>
              <button
                type="button"
                onClick={handleNewMacro}
                className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
              >
                <Plus className="h-3 w-3" />
                <span>新建宏</span>
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-1">
              {macros.map((m) => (
                <div
                  key={m.id}
                  onClick={() => handleSelectMacro(m)}
                  className={`group flex cursor-pointer items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition ${
                    selectedId === m.id
                      ? "border-sky-500/40 bg-sky-500/15 text-slate-100"
                      : "border-transparent hover:bg-slate-800/60 text-slate-300"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium">
                      <Code2 className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                      <span className="truncate">{m.name}</span>
                      {m.builtin && (
                        <span className="rounded bg-slate-800 px-1 py-0.2 text-[9px] text-slate-400">
                          内置
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">
                      {m.description}
                    </p>
                  </div>
                  {!m.builtin && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(m.id);
                      }}
                      className="shrink-0 p-1 text-slate-500 opacity-0 transition hover:text-rose-400 group-hover:opacity-100"
                      title="删除自定义宏"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="border-t border-slate-800 p-3 font-mono text-[10px] leading-relaxed text-slate-400">
              <div className="mb-1 font-sans text-[11px] font-semibold text-slate-300">
                文档对象接口速查
              </div>
              <div>doc.text / doc.lines (读写全文与行数组)</div>
              <div>doc.replace(re, str) / doc.replaceAll(a, b)</div>
              <div>doc.mapLines(fn) / doc.filterLines(fn)</div>
              <div>doc.sortLines(cmp?) / doc.dedup() / doc.trimLines()</div>
              <div>doc.append(s) / doc.prepend(s) / doc.log(...)</div>
            </div>
          </div>

          {/* Right Editor & Live Output */}
          <div className="flex min-h-0 flex-col p-4 lg:col-span-8 space-y-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="宏名称"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
              />
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="简短描述（可选）"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-200"
              />
            </div>

            <div className="docrun-code-surface min-h-[210px] flex-1 overflow-auto rounded-lg border border-slate-800 py-1">
              <CodeMirrorBox
                value={code}
                language="javascript"
                onChange={setCode}
                onRunShortcut={handleDryRun}
                minHeight="190px"
                lineWrapping
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDryRun}
                  className="flex items-center gap-1 rounded-md bg-emerald-500/20 px-3 py-1.5 font-medium text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>试运行预览 (Ctrl+Enter)</span>
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>
                    {selectedMacro && !selectedMacro.builtin ? "更新保存" : "另存为自定义宏"}
                  </span>
                </button>
              </div>
              {statusMsg && (
                <span className={result && !result.ok ? "text-rose-400" : "text-sky-300"}>
                  {statusMsg}
                </span>
              )}
            </div>

            {result && (
              <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs">
                {result.logs.length > 0 && (
                  <div className="rounded bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300">
                    {result.logs.map((l, i) => (
                      <div key={i}>&gt; {l}</div>
                    ))}
                  </div>
                )}
                {result.error ? (
                  <pre className="m-0 whitespace-pre-wrap font-mono text-xs text-rose-300">
                    {result.error}
                  </pre>
                ) : (
                  <textarea
                    readOnly
                    value={result.outputText}
                    rows={6}
                    className="w-full rounded border border-slate-800 bg-slate-900 p-2 font-mono text-xs text-slate-200"
                  />
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 px-4 py-2.5 text-xs">
          <span className="text-slate-400">
            宏在受限函数作用域运行，点击「运行并应用到当前笔记」立即生效。
          </span>
          <button
            type="button"
            onClick={() => {
              const res = runJsMacro(code, initialText);
              setResult(res);
              if (res.ok) {
                onApplyToNote(res.outputText);
                onClose();
              } else {
                setStatusMsg(`宏执行报错：${res.error}`);
              }
            }}
            className="flex items-center gap-1.5 rounded-md bg-sky-500 px-4 py-1.5 font-medium text-white hover:bg-sky-400"
          >
            <Check className="h-3.5 w-3.5" />
            <span>运行并应用到当前笔记</span>
          </button>
        </div>
      </div>
    </div>
  );
}

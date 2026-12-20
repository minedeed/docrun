import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownAZ,
  Binary,
  Check,
  Code2,
  Copy,
  Download,
  FilePlus2,
  Filter,
  FolderOpen,
  ListOrdered,
  Play,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import {
  base64ToBinaryFile,
  binaryFileToBase64,
  inspectBase64Payload,
  isTauriRuntime,
  pickLocalFile,
  pickSavePath,
} from "../lib/ipc";
import {
  addLineNumbers,
  addPrefixSuffix,
  convertCase,
  convertLineEndings,
  decodeBase64Utf8,
  decodeHtmlEntities,
  deduplicateLines,
  deleteCustomBatchPreset,
  encodeBase64Utf8,
  encodeHtmlEntities,
  escapeUnicode,
  extractMatches,
  filterLines,
  formatJsonText,
  loadBatchPresets,
  removeEmptyLines,
  runBatchReplace,
  saveCustomBatchPreset,
  sortLines,
  toFullWidth,
  toHalfWidth,
  trimLines,
  unescapeUnicode,
  type BatchReplacePreset,
  type BatchReplaceRule,
  type CaseMode,
  type SortMode,
} from "../lib/textTools";
import { generateMacroFromSteps, type RecordedStep } from "../lib/macros";

export type WorkbenchTab = "lines" | "batch" | "encode" | "extract" | "binary";

interface TextWorkbenchModalProps {
  open: boolean;
  initialTab?: WorkbenchTab;
  initialText: string;
  onClose: () => void;
  onApplyToNote: (nextText: string) => void;
  onCreateNoteFromText: (title: string, content: string) => void;
  onSendRecordedMacro: (code: string) => void;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function TextWorkbenchModal({
  open,
  initialTab = "lines",
  initialText,
  onClose,
  onApplyToNote,
  onCreateNoteFromText,
  onSendRecordedMacro,
}: TextWorkbenchModalProps) {
  const [tab, setTab] = useState<WorkbenchTab>(initialTab);
  const [text, setText] = useState(initialText);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Binary <-> Base64 state
  const [binLineWrap, setBinLineWrap] = useState(false);
  const [binIncludeDataUri, setBinIncludeDataUri] = useState(false);
  const [binBusy, setBinBusy] = useState(false);
  const [binHexPreview, setBinHexPreview] = useState<string | null>(null);
  const [binMetaSummary, setBinMetaSummary] = useState<string | null>(null);
  const [binSuggestedExt, setBinSuggestedExt] = useState<string>("bin");
  const browserFileInputRef = useRef<HTMLInputElement | null>(null);

  // Macro recording inside Workbench
  const [recording, setRecording] = useState(false);
  const [recordedSteps, setRecordedSteps] = useState<RecordedStep[]>([]);

  // Line tools state
  const [sortMode, setSortMode] = useState<SortMode>("alpha-asc");
  const [sortCaseSensitive, setSortCaseSensitive] = useState(false);
  const [dedupCaseSensitive, setDedupCaseSensitive] = useState(true);
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const [numStart, setNumStart] = useState(1);
  const [numStep, setNumStep] = useState(1);
  const [numPad, setNumPad] = useState(0);
  const [numSep, setNumSep] = useState(". ");

  // Filter & Extract state
  const [extractQuery, setExtractQuery] = useState("");
  const [extractRegex, setExtractRegex] = useState(true);
  const [extractCase, setExtractCase] = useState(false);
  const [extractInvert, setExtractInvert] = useState(false);
  const [extractUnique, setExtractUnique] = useState(true);
  const [extractedPreview, setExtractedPreview] = useState("");

  // Batch Replace state
  const [presets, setPresets] = useState<BatchReplacePreset[]>(() => loadBatchPresets());
  const [rules, setRules] = useState<BatchReplaceRule[]>(() => [
    {
      id: "rule-1",
      find: "",
      replace: "",
      isRegex: true,
      caseSensitive: false,
      enabled: true,
    },
  ]);
  const [newPresetName, setNewPresetName] = useState("");

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setText(initialText);
      setUndoStack([]);
      setStatusMsg(null);
      setExtractedPreview("");
      setBinHexPreview(null);
      setBinMetaSummary(null);
      setPresets(loadBatchPresets());
    }
  }, [open, initialText, initialTab]);

  const commitTransform = (next: string, msg: string, macroStep?: RecordedStep) => {
    if (next === text) {
      setStatusMsg(`${msg}（内容无变化）`);
      return;
    }
    setUndoStack((prev) => [...prev.slice(-24), text]);
    setText(next);
    setStatusMsg(msg);
    if (recording && macroStep) {
      setRecordedSteps((prev) => [...prev, macroStep]);
    }
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setText(prev);
    setStatusMsg("已撤销上一步文本处理");
  };

  const batchPreview = useMemo(() => runBatchReplace(text, rules), [text, rules]);

  if (!open) return null;

  const lineCount = text ? text.split("\n").length : 0;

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
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Wand2 className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              文本清洗与批量替换工作台
            </h2>
            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-400">
              {lineCount} 行 · {text.length} 字符
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (recording) {
                  setRecording(false);
                  if (recordedSteps.length > 0) {
                    onSendRecordedMacro(generateMacroFromSteps(recordedSteps));
                    setRecordedSteps([]);
                  }
                } else {
                  setRecordedSteps([]);
                  setRecording(true);
                  setStatusMsg("宏录制已开始：执行任意清洗/替换操作后点击「生成宏脚本」");
                }
              }}
              className={`flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition ${
                recording
                  ? "border-rose-500/50 bg-rose-500/15 text-rose-300"
                  : "border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-800"
              }`}
              title="将接下来的文本操作自动录制为可复用的 JS 宏"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>
                {recording
                  ? `生成宏脚本 (${recordedSteps.length} 步)`
                  : "录制为宏"}
              </span>
            </button>
            <button
              type="button"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              className="flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-40"
              title="撤销上一步"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span>撤销 ({undoStack.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setText(initialText);
                setUndoStack([]);
                setStatusMsg("已恢复为打开时的原始文档");
              }}
              className="flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
              title="重置为初始文本"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>重置</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-slate-800 bg-slate-950/40 px-4 py-1.5 text-xs">
          {(
            [
              { id: "lines", label: "行排序 / 去重 / 编号", icon: ArrowDownAZ },
              { id: "batch", label: "批量正则替换方案", icon: Play },
              { id: "encode", label: "编码 / 大小写 / 全半角", icon: Code2 },
              { id: "extract", label: "行筛选与正则提取", icon: Filter },
              { id: "binary", label: "二进制与 Base64 互转", icon: Binary },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition ${
                  tab === item.id
                    ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
          {/* Left Tool Controls */}
          <div className="overflow-y-auto border-b border-slate-800 p-4 lg:col-span-5 lg:border-b-0 lg:border-r">
            {tab === "lines" && (
              <div className="space-y-4 text-xs">
                <section className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="mb-2 font-semibold text-slate-200">排序行</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={sortMode}
                      onChange={(e) => setSortMode(e.target.value as SortMode)}
                      className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200"
                    >
                      <option value="alpha-asc">字母升序 (A → Z)</option>
                      <option value="alpha-desc">字母降序 (Z → A)</option>
                      <option value="numeric-asc">数值升序 (1 → 10)</option>
                      <option value="numeric-desc">数值降序 (10 → 1)</option>
                      <option value="ip-asc">IPv4 地址升序</option>
                      <option value="ip-desc">IPv4 地址降序</option>
                      <option value="length-asc">按行长度升序</option>
                      <option value="length-desc">按行长度降序</option>
                      <option value="reverse">反转行序</option>
                      <option value="shuffle">随机打乱行序</option>
                    </select>
                    <label className="flex items-center gap-1 text-slate-400">
                      <input
                        type="checkbox"
                        checked={sortCaseSensitive}
                        onChange={(e) => setSortCaseSensitive(e.target.checked)}
                      />
                      区分大小写
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(
                          sortLines(text, sortMode, sortCaseSensitive),
                          `已执行排序 (${sortMode})`,
                          {
                            label: `排序行 (${sortMode})`,
                            jsLine:
                              sortMode === "reverse"
                                ? "doc.lines = doc.lines.reverse();"
                                : "doc.sortLines();",
                          }
                        )
                      }
                      className="rounded-md bg-sky-500/20 px-3 py-1.5 font-medium text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/30"
                    >
                      执行排序
                    </button>
                  </div>
                </section>

                <section className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-200">去重与清理</span>
                    <label className="flex items-center gap-1 text-slate-400">
                      <input
                        type="checkbox"
                        checked={dedupCaseSensitive}
                        onChange={(e) => setDedupCaseSensitive(e.target.checked)}
                      />
                      去重区分大小写
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const r = deduplicateLines(text, {
                          caseSensitive: dedupCaseSensitive,
                        });
                        commitTransform(r.output, `已删除 ${r.removedCount} 行重复内容`, {
                          label: "删除重复行",
                          jsLine: "doc.dedup();",
                        });
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:border-sky-500/50 hover:bg-slate-800"
                    >
                      删除重复行
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const r = deduplicateLines(text, {
                          caseSensitive: dedupCaseSensitive,
                          keepOnlyDuplicates: true,
                        });
                        commitTransform(r.output, `已提取重复出现的行`);
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:border-sky-500/50 hover:bg-slate-800"
                    >
                      仅保留重复行
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(removeEmptyLines(text, true), "已删除所有空行", {
                          label: "删除空行",
                          jsLine: "doc.filterLines(l => l.trim().length > 0);",
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:border-sky-500/50 hover:bg-slate-800"
                    >
                      删除空行 / 纯空白行
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(trimLines(text, "both"), "已清除每行首尾空白", {
                          label: "清除首尾空白",
                          jsLine: "doc.trimLines();",
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:border-sky-500/50 hover:bg-slate-800"
                    >
                      清除首尾空白
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(trimLines(text, "end"), "已清除每行尾随空格", {
                          label: "清除行尾空格",
                          jsLine: "doc.mapLines(l => l.trimEnd());",
                        })
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:border-sky-500/50 hover:bg-slate-800"
                    >
                      仅清除行尾空格
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(
                          text.split("\n").join(", "),
                          "已合并所有行为逗号分隔单行"
                        )
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:border-sky-500/50 hover:bg-slate-800"
                    >
                      合并为单行 (逗号分隔)
                    </button>
                  </div>
                </section>

                <section className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="mb-2 font-semibold text-slate-200">批量添加前后缀</div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={prefix}
                      onChange={(e) => setPrefix(e.target.value)}
                      placeholder="行前缀，如 - 或 '"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-200"
                    />
                    <input
                      value={suffix}
                      onChange={(e) => setSuffix(e.target.value)}
                      placeholder="行后缀，如 ,"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-200"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      commitTransform(
                        addPrefixSuffix(text, prefix, suffix, true),
                        "已为非空行添加前后缀",
                        {
                          label: "批量添加前后缀",
                          jsLine: `doc.mapLines(l => l.trim() ? ${JSON.stringify(prefix)} + l + ${JSON.stringify(suffix)} : l);`,
                        }
                      )
                    }
                    className="mt-2 rounded bg-slate-800 px-3 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    应用前后缀
                  </button>
                </section>

                <section className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="mb-2 flex items-center gap-1.5 font-semibold text-slate-200">
                    <ListOrdered className="h-3.5 w-3.5 text-sky-400" />
                    <span>批量插入行号</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <label className="text-[11px] text-slate-400">
                      起始
                      <input
                        type="number"
                        value={numStart}
                        onChange={(e) => setNumStart(Number(e.target.value))}
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-200"
                      />
                    </label>
                    <label className="text-[11px] text-slate-400">
                      步长
                      <input
                        type="number"
                        value={numStep}
                        onChange={(e) => setNumStep(Number(e.target.value) || 1)}
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-200"
                      />
                    </label>
                    <label className="text-[11px] text-slate-400">
                      补零位数
                      <input
                        type="number"
                        min={0}
                        max={8}
                        value={numPad}
                        onChange={(e) => setNumPad(Math.max(0, Number(e.target.value)))}
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-200"
                      />
                    </label>
                    <label className="text-[11px] text-slate-400">
                      分隔符
                      <input
                        value={numSep}
                        onChange={(e) => setNumSep(e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-200"
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      commitTransform(
                        addLineNumbers(text, {
                          start: numStart,
                          step: numStep,
                          padWidth: numPad,
                          separator: numSep,
                        }),
                        "已插入顺序行号"
                      )
                    }
                    className="mt-2 rounded bg-slate-800 px-3 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    插入编号
                  </button>
                </section>
              </div>
            )}

            {tab === "batch" && (
              <div className="space-y-3 text-xs">
                {/* Saved Presets */}
                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="mb-2 font-semibold text-slate-200">
                    批量替换方案库（一键载入）
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {presets.map((p) => (
                      <div
                        key={p.id}
                        className="inline-flex items-center overflow-hidden rounded border border-slate-700 bg-slate-900"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setRules(p.rules.map((r, i) => ({ ...r, id: `r-${Date.now()}-${i}` })));
                            setStatusMsg(`已加载替换方案「${p.name}」`);
                          }}
                          className="px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                          title={p.description}
                        >
                          {p.name} ({p.rules.length})
                        </button>
                        {!p.builtin && (
                          <button
                            type="button"
                            onClick={() => setPresets(deleteCustomBatchPreset(p.id))}
                            className="border-l border-slate-700 px-1.5 py-1 text-slate-500 hover:text-rose-400"
                            title="删除自定义方案"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Rules List */}
                <div className="space-y-2">
                  {rules.map((rule, idx) => {
                    const stats = batchPreview.ruleCounts.find((c) => c.ruleId === rule.id);
                    return (
                      <div
                        key={rule.id}
                        className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5"
                      >
                        <div className="mb-1.5 flex items-center justify-between text-[11px]">
                          <label className="flex items-center gap-1.5 text-slate-300">
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              onChange={(e) =>
                                setRules((prev) =>
                                  prev.map((r) =>
                                    r.id === rule.id ? { ...r, enabled: e.target.checked } : r
                                  )
                                )
                              }
                            />
                            <span>规则 #{idx + 1}</span>
                            {stats && stats.count > 0 && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                命中 {stats.count} 处
                              </span>
                            )}
                            {stats?.error && (
                              <span className="text-rose-400">正则错误</span>
                            )}
                          </label>
                          <div className="flex items-center gap-2">
                            <label className="flex items-center gap-1 text-slate-400">
                              <input
                                type="checkbox"
                                checked={rule.isRegex}
                                onChange={(e) =>
                                  setRules((prev) =>
                                    prev.map((r) =>
                                      r.id === rule.id ? { ...r, isRegex: e.target.checked } : r
                                    )
                                  )
                                }
                              />
                              正则
                            </label>
                            <label className="flex items-center gap-1 text-slate-400">
                              <input
                                type="checkbox"
                                checked={rule.caseSensitive}
                                onChange={(e) =>
                                  setRules((prev) =>
                                    prev.map((r) =>
                                      r.id === rule.id
                                        ? { ...r, caseSensitive: e.target.checked }
                                        : r
                                    )
                                  )
                                }
                              />
                              大小写
                            </label>
                            {rules.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRules((prev) => prev.filter((r) => r.id !== rule.id))
                                }
                                className="text-slate-500 hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            value={rule.find}
                            onChange={(e) =>
                              setRules((prev) =>
                                prev.map((r) =>
                                  r.id === rule.id ? { ...r, find: e.target.value } : r
                                )
                              )
                            }
                            placeholder="查找内容 / 正则 (支持 $1)"
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-200"
                          />
                          <input
                            value={rule.replace}
                            onChange={(e) =>
                              setRules((prev) =>
                                prev.map((r) =>
                                  r.id === rule.id ? { ...r, replace: e.target.value } : r
                                )
                              )
                            }
                            placeholder="替换为 (支持 \\n \\t $1)"
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-200"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setRules((prev) => [
                        ...prev,
                        {
                          id: `rule-${Date.now()}`,
                          find: "",
                          replace: "",
                          isRegex: true,
                          caseSensitive: false,
                          enabled: true,
                        },
                      ])
                    }
                    className="flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1.5 text-slate-300 hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>添加规则</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const rep = runBatchReplace(text, rules);
                      commitTransform(
                        rep.output,
                        `批量替换完成：共替换 ${rep.totalReplacements} 处`
                      );
                    }}
                    className="flex items-center gap-1 rounded-md bg-sky-500/20 px-3 py-1.5 font-medium text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/30"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>全部执行 ({batchPreview.totalReplacements} 处命中)</span>
                  </button>
                </div>

                {/* Save current rules as preset */}
                <div className="flex items-center gap-2 border-t border-slate-800 pt-2">
                  <input
                    value={newPresetName}
                    onChange={(e) => setNewPresetName(e.target.value)}
                    placeholder="保存当前规则为自定义方案名..."
                    className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200"
                  />
                  <button
                    type="button"
                    disabled={!newPresetName.trim()}
                    onClick={() => {
                      setPresets(
                        saveCustomBatchPreset({
                          name: newPresetName.trim(),
                          description: `${rules.length} 条规则`,
                          rules,
                        })
                      );
                      setStatusMsg(`已保存替换方案「${newPresetName.trim()}」`);
                      setNewPresetName("");
                    }}
                    className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>保存方案</span>
                  </button>
                </div>
              </div>
            )}

            {tab === "encode" && (
              <div className="space-y-4 text-xs">
                <section className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="mb-2 font-semibold text-slate-200">大小写与命名风格</div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {(
                      [
                        ["upper", "全部大写"],
                        ["lower", "全部小写"],
                        ["title", "首字母大写"],
                        ["camel", "小驼峰命名"],
                        ["snake", "下划线命名"],
                        ["kebab", "短横线命名"],
                      ] as [CaseMode, string][]
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() =>
                          commitTransform(convertCase(text, mode), `已转换为 ${label}`)
                        }
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:border-sky-500/50 hover:bg-slate-800"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="mb-2 font-semibold text-slate-200">全半角与换行符</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => commitTransform(toHalfWidth(text), "已转为半角字符")}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      全角 → 半角
                    </button>
                    <button
                      type="button"
                      onClick={() => commitTransform(toFullWidth(text), "已转为全角字符")}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      半角 → 全角
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(convertLineEndings(text, "LF"), "换行符已统一为 LF (\\n)")
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      换行符统一为标准换行
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(
                          convertLineEndings(text, "CRLF"),
                          "换行符已统一为回车换行"
                        )
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      换行符统一为回车换行
                    </button>
                  </div>
                </section>

                <section className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <div className="mb-2 font-semibold text-slate-200">编码 / 解码 / JSON</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => commitTransform(encodeBase64Utf8(text), "已 Base64 编码")}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      Base64 编码
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          commitTransform(decodeBase64Utf8(text), "已 Base64 解码");
                        } catch {
                          setStatusMsg("Base64 解码失败：内容不是合法 Base64");
                        }
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      Base64 解码
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(encodeURIComponent(text), "已 URL 编码")
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      URL 编码
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          commitTransform(decodeURIComponent(text), "已 URL 解码");
                        } catch {
                          setStatusMsg("URL 解码失败：包含无效的百分号序列");
                        }
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      URL 解码
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(encodeHtmlEntities(text), "已 HTML 实体转义")
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      网页实体转义
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(decodeHtmlEntities(text), "已反转义网页实体")
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      网页实体反转义
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(escapeUnicode(text), "已转为统一码转义序列")
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      统一码转义
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitTransform(unescapeUnicode(text), "已还原统一码转义")
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      统一码反转义
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          commitTransform(formatJsonText(text, false), "数据已格式化美化");
                        } catch (e) {
                          setStatusMsg(`格式化失败：${String(e)}`);
                        }
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      结构化数据美化
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          commitTransform(formatJsonText(text, true), "数据已压缩为单行");
                        } catch (e) {
                          setStatusMsg(`压缩失败：${String(e)}`);
                        }
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      结构化数据压缩
                    </button>
                  </div>
                </section>
              </div>
            )}

            {tab === "extract" && (
              <div className="space-y-3 text-xs">
                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-2.5">
                  <div className="font-semibold text-slate-200">
                    行筛选与正则子串提取
                  </div>
                  <input
                    value={extractQuery}
                    onChange={(e) => setExtractQuery(e.target.value)}
                    placeholder="输入关键词或正则表达式，如 https?://[^\s]+ 或 ERROR"
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-200"
                  />
                  <div className="flex flex-wrap items-center gap-3 text-slate-400">
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={extractRegex}
                        onChange={(e) => setExtractRegex(e.target.checked)}
                      />
                      正则表达式
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={extractCase}
                        onChange={(e) => setExtractCase(e.target.checked)}
                      />
                      区分大小写
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={extractInvert}
                        onChange={(e) => setExtractInvert(e.target.checked)}
                      />
                      反选不匹配行
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={extractUnique}
                        onChange={(e) => setExtractUnique(e.target.checked)}
                      />
                      提取结果去重
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          const r = filterLines(text, extractQuery, {
                            isRegex: extractRegex,
                            caseSensitive: extractCase,
                            invert: extractInvert,
                          });
                          commitTransform(
                            r.output,
                            `行筛选完成：保留 ${r.matchedCount} / ${r.totalLines} 行`
                          );
                        } catch (e) {
                          setStatusMsg(`正则语法错误：${String(e)}`);
                        }
                      }}
                      className="rounded-md bg-sky-500/20 px-3 py-1.5 font-medium text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/30"
                    >
                      直接筛选当前文本
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          const list = extractMatches(text, extractQuery, {
                            isRegex: extractRegex,
                            caseSensitive: extractCase,
                            uniqueOnly: extractUnique,
                          });
                          setExtractedPreview(list.join("\n"));
                          setStatusMsg(`共提取到 ${list.length} 条匹配子串`);
                        } catch (e) {
                          setStatusMsg(`正则语法错误：${String(e)}`);
                        }
                      }}
                      className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
                    >
                      提取匹配子串预览
                    </button>
                  </div>
                </div>

                {extractedPreview && (
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="font-medium text-slate-300">
                        提取结果 ({extractedPreview.split("\n").length} 条)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            commitTransform(extractedPreview, "已用提取结果替换工作区文本")
                          }
                          className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
                        >
                          载入工作区
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onCreateNoteFromText(
                              `提取结果-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`,
                              extractedPreview
                            )
                          }
                          className="flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/30"
                        >
                          <FilePlus2 className="h-3 w-3" />
                          <span>保存为新笔记</span>
                        </button>
                      </div>
                    </div>
                    <textarea
                      readOnly
                      value={extractedPreview}
                      rows={9}
                      className="w-full rounded border border-slate-800 bg-slate-900 p-2 font-mono text-xs text-slate-200"
                    />
                  </div>
                )}
              </div>
            )}

            {tab === "binary" && (
              <div className="space-y-4 text-xs">
                {/* 1. Binary File -> Base64 */}
                <section className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-2.5">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                    <Upload className="h-3.5 w-3.5 text-sky-400" />
                    <span>二进制文件转 Base64</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    支持图片、压缩包、可执行程序、证书等任意二进制文件，无损编码为标准 Base64 文本。
                  </p>
                  <div className="flex flex-wrap items-center gap-3 text-slate-300">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={binLineWrap}
                        onChange={(e) => setBinLineWrap(e.target.checked)}
                      />
                      每 76 字符自动换行
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={binIncludeDataUri}
                        onChange={(e) => setBinIncludeDataUri(e.target.checked)}
                      />
                      附带数据链接前缀
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={binBusy}
                      onClick={async () => {
                        if (!isTauriRuntime()) {
                          browserFileInputRef.current?.click();
                          return;
                        }
                        const picked = await pickLocalFile({
                          title: "选择任意二进制文件转为 Base64",
                        });
                        if (!picked || picked.length === 0) return;
                        setBinBusy(true);
                        try {
                          const res = await binaryFileToBase64({
                            inputPath: picked[0],
                            lineWrap: binLineWrap ? 76 : 0,
                            includeDataUri: binIncludeDataUri,
                          });
                          setBinHexPreview(res.hex_preview);
                          setBinSuggestedExt(res.suggested_ext);
                          setBinMetaSummary(
                            `原始体积：${formatByteSize(res.byte_size)} · 识别类型：${res.detected_mime} (.${res.suggested_ext}) · 编码长度：${res.base64_len.toLocaleString()} 字符`
                          );
                          if (res.base64_text !== null) {
                            commitTransform(
                              res.base64_text,
                              `已将二进制文件编码为 Base64（${formatByteSize(res.byte_size)}）`
                            );
                          }
                        } catch (err) {
                          setStatusMsg(`编码失败：${String(err)}`);
                        } finally {
                          setBinBusy(false);
                        }
                      }}
                      className="flex items-center gap-1.5 rounded-md bg-sky-500/20 px-3 py-1.5 font-medium text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/30 disabled:opacity-40"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      <span>选择文件并载入工作区</span>
                    </button>

                    {isTauriRuntime() && (
                      <button
                        type="button"
                        disabled={binBusy}
                        onClick={async () => {
                          const picked = await pickLocalFile({
                            title: "选择待编码的二进制文件（支持大文件直接导出）",
                          });
                          if (!picked || picked.length === 0) return;
                          const outPath = await pickSavePath({
                            title: "选择 Base64 文本保存位置",
                            defaultPath: `${picked[0]}.b64.txt`,
                          });
                          if (!outPath) return;
                          setBinBusy(true);
                          try {
                            const res = await binaryFileToBase64({
                              inputPath: picked[0],
                              outputPath: outPath,
                              lineWrap: binLineWrap ? 76 : 0,
                              includeDataUri: binIncludeDataUri,
                            });
                            setBinHexPreview(res.hex_preview);
                            setBinSuggestedExt(res.suggested_ext);
                            setBinMetaSummary(
                              `已导出至：${res.output_path} · 原始体积：${formatByteSize(res.byte_size)} · 编码长度：${res.base64_len.toLocaleString()} 字符`
                            );
                            if (res.base64_text !== null) {
                              commitTransform(
                                res.base64_text,
                                `已导出 Base64 到文件并载入预览`
                              );
                            } else {
                              setStatusMsg(
                                `大文件已直接导出 Base64 到 ${res.output_path}`
                              );
                            }
                          } catch (err) {
                            setStatusMsg(`导出失败：${String(err)}`);
                          } finally {
                            setBinBusy(false);
                          }
                        }}
                        className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>大文件直接导出为 Base64 文件</span>
                      </button>
                    )}

                    {/* Browser preview fallback file input */}
                    <input
                      ref={browserFileInputRef}
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = () => {
                          const buf = reader.result as ArrayBuffer;
                          const bytes = new Uint8Array(buf);
                          let bin = "";
                          for (let i = 0; i < bytes.length; i++) {
                            bin += String.fromCharCode(bytes[i]);
                          }
                          let b64 = btoa(bin);
                          if (binLineWrap) {
                            b64 = b64.replace(/.{1,76}/g, "$&\n").trimEnd();
                          }
                          if (binIncludeDataUri) {
                            const mime = file.type || "application/octet-stream";
                            b64 = `data:${mime};base64,${b64}`;
                          }
                          commitTransform(
                            b64,
                            `已将 ${file.name} 编码为 Base64（${formatByteSize(bytes.length)}）`
                          );
                        };
                        reader.readAsArrayBuffer(file);
                        e.target.value = "";
                      }}
                    />
                  </div>
                </section>

                {/* 2. Base64 -> Dump to Binary File */}
                <section className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-2.5">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                    <Download className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Base64 转储为二进制文件</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    自动忽略空格、换行、数据链接前缀，并兼容安全字符集与缺失补位；通过文件头魔数自动识别图片、文档、压缩包等真实后缀。
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={binBusy || !text.trim()}
                      onClick={async () => {
                        setBinBusy(true);
                        try {
                          const info = await inspectBase64Payload(text);
                          setBinHexPreview(info.hex_preview);
                          setBinSuggestedExt(info.suggested_ext);
                          setBinMetaSummary(
                            `校验通过：解码后 ${formatByteSize(info.byte_size)} · 识别格式：${info.detected_mime} (.${info.suggested_ext})${info.had_data_uri ? " · 已自动剥离数据前缀" : ""}`
                          );
                          setStatusMsg(`Base64 校验通过，建议保存为 .${info.suggested_ext}`);
                        } catch (err) {
                          setStatusMsg(String(err));
                        } finally {
                          setBinBusy(false);
                        }
                      }}
                      className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                    >
                      校验并识别文件类型
                    </button>

                    <button
                      type="button"
                      disabled={binBusy || !text.trim()}
                      onClick={async () => {
                        setBinBusy(true);
                        try {
                          let ext = binSuggestedExt || "bin";
                          try {
                            const info = await inspectBase64Payload(text);
                            ext = info.suggested_ext;
                            setBinSuggestedExt(ext);
                            setBinHexPreview(info.hex_preview);
                          } catch (err) {
                            setStatusMsg(String(err));
                            setBinBusy(false);
                            return;
                          }

                          if (isTauriRuntime()) {
                            const outPath = await pickSavePath({
                              title: "转储二进制文件到磁盘",
                              defaultPath: `decoded.${ext}`,
                            });
                            if (!outPath) {
                              setBinBusy(false);
                              return;
                            }
                            const res = await base64ToBinaryFile({
                              base64Text: text,
                              outputPath: outPath,
                            });
                            setBinHexPreview(res.hex_preview);
                            setBinMetaSummary(
                              `已转储二进制文件：${res.output_path}（${formatByteSize(res.byte_size)} · ${res.detected_mime}）`
                            );
                            setStatusMsg(`成功转储二进制文件：${res.output_path}`);
                          } else {
                            // Browser Blob download fallback
                            const trimmed = text.trim();
                            const body = /^data:[^;]+;base64,/i.test(trimmed)
                              ? trimmed.slice(trimmed.indexOf(";base64,") + 8)
                              : trimmed;
                            let clean = body
                              .replace(/\s+/g, "")
                              .replace(/-/g, "+")
                              .replace(/_/g, "/");
                            if (clean.length % 4 === 2) clean += "==";
                            else if (clean.length % 4 === 3) clean += "=";
                            const rawBin = atob(clean);
                            const bytes = new Uint8Array(rawBin.length);
                            for (let i = 0; i < rawBin.length; i++) {
                              bytes[i] = rawBin.charCodeAt(i);
                            }
                            const blob = new Blob([bytes], {
                              type: "application/octet-stream",
                            });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = `decoded.${ext}`;
                            a.click();
                            URL.revokeObjectURL(url);
                            setStatusMsg(
                              `已下载二进制文件 decoded.${ext}（${formatByteSize(bytes.length)}）`
                            );
                          }
                        } catch (err) {
                          setStatusMsg(`转储失败：${String(err)}`);
                        } finally {
                          setBinBusy(false);
                        }
                      }}
                      className="flex items-center gap-1.5 rounded-md bg-emerald-500/20 px-3 py-1.5 font-medium text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-40"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>将工作区 Base64 转储为二进制</span>
                    </button>

                    {isTauriRuntime() && (
                      <button
                        type="button"
                        disabled={binBusy}
                        onClick={async () => {
                          const picked = await pickLocalFile({
                            title: "选择本地 Base64 文本文件",
                          });
                          if (!picked || picked.length === 0) return;
                          const outPath = await pickSavePath({
                            title: "选择还原后的二进制保存路径",
                            defaultPath: "restored.bin",
                          });
                          if (!outPath) return;
                          setBinBusy(true);
                          try {
                            const res = await base64ToBinaryFile({
                              inputFile: picked[0],
                              outputPath: outPath,
                            });
                            setBinHexPreview(res.hex_preview);
                            setBinSuggestedExt(res.suggested_ext);
                            setBinMetaSummary(
                              `大文件转储完成：${res.output_path}（${formatByteSize(res.byte_size)} · ${res.detected_mime}）`
                            );
                            setStatusMsg(`已从本地 Base64 文件还原至 ${res.output_path}`);
                          } catch (err) {
                            setStatusMsg(`还原失败：${String(err)}`);
                          } finally {
                            setBinBusy(false);
                          }
                        }}
                        className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                      >
                        从本地 Base64 文件直接转储
                      </button>
                    )}
                  </div>
                </section>

                {/* Hex Header Preview & Detected Metadata */}
                {(binMetaSummary || binHexPreview) && (
                  <section className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2">
                    {binMetaSummary && (
                      <div className="text-[11px] text-sky-300">{binMetaSummary}</div>
                    )}
                    {binHexPreview && (
                      <div>
                        <div className="mb-1 text-[10px] text-slate-500">
                          文件头十六进制预览（前 64 字节）
                        </div>
                        <pre className="m-0 overflow-x-auto rounded border border-slate-800 bg-slate-900 p-2 font-mono text-[11px] leading-relaxed text-emerald-200">
                          {binHexPreview}
                        </pre>
                      </div>
                    )}
                  </section>
                )}
              </div>
            )}
          </div>

          {/* Right Live Workspace Buffer */}
          <div className="flex min-h-0 flex-col p-4 lg:col-span-7">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium text-slate-300">
                实时文本工作区（可直接编辑或粘贴任意文本）
              </span>
              <div className="flex items-center gap-2">
                {statusMsg && (
                  <span className="rounded bg-sky-500/15 px-2 py-0.5 text-[11px] text-sky-300">
                    {statusMsg}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(text);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1400);
                  }}
                  className="flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                >
                  {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                  <span>{copied ? "已复制" : "复制"}</span>
                </button>
              </div>
            </div>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              className="min-h-0 flex-1 resize-none rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-200 focus:border-sky-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-4 py-2.5 text-xs">
          <span className="text-slate-400">
            提示：所有操作都在独立工作区即时预览，点击右侧按钮才会写回当前笔记。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onCreateNoteFromText(
                  `清洗结果-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`,
                  text
                )
              }
              className="flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              <span>另存为新笔记</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onApplyToNote(text);
                onClose();
              }}
              className="flex items-center gap-1.5 rounded-md bg-sky-500 px-4 py-1.5 font-medium text-white hover:bg-sky-400"
            >
              <Check className="h-3.5 w-3.5" />
              <span>应用到当前笔记</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

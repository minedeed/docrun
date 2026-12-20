import { useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  FileStack,
  FolderOpen,
  HardDrive,
  Merge,
  Search,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import {
  isTauriRuntime,
  largeFileInspect,
  largeFileMerge,
  largeFileReadChunk,
  largeFileSearch,
  largeFileSplit,
  largeFileTransform,
  pickLocalFile,
  pickSavePath,
  type LargeFileChunk,
  type LargeFileInfo,
  type LargeFileSearchResult,
} from "../lib/ipc";

interface LargeFileModalProps {
  open: boolean;
  onClose: () => void;
  onCreateNoteFromText: (title: string, content: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function LargeFileModal({
  open,
  onClose,
  onCreateNoteFromText,
}: LargeFileModalProps) {
  const [info, setInfo] = useState<LargeFileInfo | null>(null);
  const [chunk, setChunk] = useState<LargeFileChunk | null>(null);
  const [encoding, setEncoding] = useState<string>("");
  const [pageSize, setPageSize] = useState<number>(200);
  const [jumpLine, setJumpLine] = useState<string>("1");
  const [bytePercent, setBytePercent] = useState<number>(0);

  // Streaming Search & Filter
  const [searchQuery, setSearchQuery] = useState("");
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchCase, setSearchCase] = useState(false);
  const [searchInvert, setSearchInvert] = useState(false);
  const [searchResult, setSearchResult] = useState<LargeFileSearchResult | null>(null);

  // Batch Transform / Split / Convert controls
  const [targetEncoding, setTargetEncoding] = useState("UTF-8");
  const [targetEol, setTargetEol] = useState("LF");
  const [targetBom, setTargetBom] = useState(false);
  const [splitMode, setSplitMode] = useState<"lines" | "mb">("lines");
  const [splitValue, setSplitValue] = useState(100000);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const desktop = isTauriRuntime();

  const loadChunkAtLine = async (
    filePath: string,
    startLine: number,
    encOverride?: string
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await largeFileReadChunk({
        path: filePath,
        startLine: Math.max(1, startLine),
        maxLines: pageSize,
        encoding: encOverride ?? (encoding || null),
      });
      setChunk(res);
      setJumpLine(String(res.start_line));
      if (res.total_bytes > 0) {
        setBytePercent(Math.round((res.start_byte / res.total_bytes) * 100));
      }
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const loadChunkAtByteOffset = async (filePath: string, byteOffset: number) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await largeFileReadChunk({
        path: filePath,
        startLine: 1,
        maxLines: pageSize,
        byteOffset,
        encoding: encoding || null,
      });
      setChunk(res);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenFile = async () => {
    setErrorMsg(null);
    const picked = await pickLocalFile({
      title: "选择任意超大文本/日志/CSV 文件（流式打开，不占满内存）",
    });
    if (!picked || picked.length === 0) return;
    setBusy(true);
    setSearchResult(null);
    try {
      const meta = await largeFileInspect(picked[0]);
      setInfo(meta);
      setEncoding(meta.detected_encoding);
      setStatusMsg(
        `已流式索引：${formatBytes(meta.byte_size)} · ${meta.total_lines.toLocaleString()} 行 · ${meta.detected_encoding}${meta.has_bom ? " (BOM)" : ""} · ${meta.detected_eol}`
      );
      await loadChunkAtLine(meta.path, 1, meta.detected_encoding);
    } catch (err) {
      setErrorMsg(String(err));
      setBusy(false);
    }
  };

  const handleSearch = async () => {
    if (!info || !searchQuery.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await largeFileSearch({
        path: info.path,
        query: searchQuery,
        isRegex: searchRegex,
        caseSensitive: searchCase,
        invertMatch: searchInvert,
        maxHits: 500,
        encoding: encoding || null,
      });
      setSearchResult(res);
      setStatusMsg(
        `流式扫描 ${res.scanned_lines.toLocaleString()} 行，命中 ${res.total_matched_lines.toLocaleString()} 行`
      );
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStreamTransform = async (
    label: string,
    op: Parameters<typeof largeFileTransform>[0]["op"]
  ) => {
    if (!info) return;
    const outPath = await pickSavePath({
      title: `选择输出文件（${label}）`,
      defaultPath: `${info.path}.out`,
    });
    if (!outPath) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await largeFileTransform({
        inputPath: info.path,
        outputPath: outPath,
        op,
        encoding: encoding || null,
      });
      setStatusMsg(
        `${label}完成：${res.input_lines.toLocaleString()} 行 → ${res.output_lines.toLocaleString()} 行 (${formatBytes(res.output_bytes)}) → ${res.output_path}`
      );
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSplitFile = async () => {
    if (!info) return;
    const dirs = await pickLocalFile({
      title: "选择拆分分片输出目录",
      directory: true,
    });
    if (!dirs || dirs.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await largeFileSplit({
        inputPath: info.path,
        outputDir: dirs[0],
        linesPerFile: splitMode === "lines" ? Math.max(1, splitValue) : null,
        bytesPerFile:
          splitMode === "mb" ? Math.max(1, splitValue) * 1024 * 1024 : null,
      });
      setStatusMsg(
        `拆分完成：共生成 ${res.total_parts} 个分片（总计 ${res.total_lines.toLocaleString()} 行）`
      );
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleMergeFiles = async () => {
    const picked = await pickLocalFile({
      title: "多选要按顺序合并的文件",
      multiple: true,
    });
    if (!picked || picked.length < 2) {
      setErrorMsg("请至少选择 2 个文件进行合并");
      return;
    }
    const outPath = await pickSavePath({
      title: "选择合并后的输出文件",
      defaultPath: "merged.txt",
    });
    if (!outPath) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await largeFileMerge({
        inputPaths: picked,
        outputPath: outPath,
        insertNewlineBetween: true,
      });
      setStatusMsg(
        `合并完成：${picked.length} 个文件 → ${res.output_lines.toLocaleString()} 行 (${formatBytes(res.output_bytes)})`
      );
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-3"
      onClick={onClose}
    >
      <div
        className="flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 bg-slate-900 shadow-2xl sm:h-[88vh] sm:max-w-6xl sm:rounded-xl sm:border sm:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              超大文件流式查看与处理
            </h2>
            {info && (
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                {info.file_name} · {formatBytes(info.byte_size)} ·{" "}
                {info.total_lines.toLocaleString()} 行
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              disabled={!desktop || busy}
              onClick={() => void handleOpenFile()}
              className="flex items-center gap-1 rounded-md bg-sky-500 px-3 py-1 font-medium text-white hover:bg-sky-400 disabled:opacity-40"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>流式打开超大文件</span>
            </button>
            <button
              type="button"
              disabled={!desktop || busy}
              onClick={() => void handleMergeFiles()}
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <Merge className="h-3.5 w-3.5" />
              <span>合并多文件</span>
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

        {!desktop && (
          <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
            原生 GB 级流式分块读写依赖桌面端 Rust 引擎，请在 Tauri 桌面应用中运行（`pnpm tauri:dev`）。
          </div>
        )}

        {/* Large File Controller Navigation Bar */}
        {info && (
          <div className="space-y-2 border-b border-slate-800 bg-slate-950/50 px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <SlidersHorizontal className="h-3.5 w-3.5 text-sky-400" />
              <span className="text-slate-400">字节窗口定位:</span>
              <input
                type="range"
                min={0}
                max={100}
                value={bytePercent}
                onChange={(e) => setBytePercent(Number(e.target.value))}
                onMouseUp={() => {
                  const off = Math.floor((info.byte_size * bytePercent) / 100);
                  void loadChunkAtByteOffset(info.path, off);
                }}
                onTouchEnd={() => {
                  const off = Math.floor((info.byte_size * bytePercent) / 100);
                  void loadChunkAtByteOffset(info.path, off);
                }}
                className="w-44 accent-sky-500"
              />
              <span className="font-mono text-[11px] text-slate-300">
                {bytePercent}% ({formatBytes(Math.floor((info.byte_size * bytePercent) / 100))})
              </span>

              <span className="h-4 w-px bg-slate-800" />

              <span className="text-slate-400">跳转行:</span>
              <input
                value={jumpLine}
                onChange={(e) => setJumpLine(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void loadChunkAtLine(info.path, Number(jumpLine) || 1);
                  }
                }}
                className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-slate-200"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void loadChunkAtLine(info.path, Number(jumpLine) || 1)}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-slate-200 hover:bg-slate-700"
              >
                跳转
              </button>

              <select
                value={encoding}
                onChange={(e) => {
                  setEncoding(e.target.value);
                  void loadChunkAtLine(info.path, chunk?.start_line ?? 1, e.target.value);
                }}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-200"
                title="读取解码编码"
              >
                <option value="UTF-8">UTF-8</option>
                <option value="GB18030">GB18030 / GBK</option>
                <option value="UTF-16LE">UTF-16 LE</option>
                <option value="UTF-16BE">UTF-16 BE</option>
                <option value="SHIFT_JIS">Shift-JIS</option>
                <option value="BIG5">Big5</option>
                <option value="WINDOWS-1252">Windows-1252</option>
              </select>

              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-200"
              >
                <option value={100}>100 行/页</option>
                <option value={200}>200 行/页</option>
                <option value={500}>500 行/页</option>
                <option value={1000}>1000 行/页</option>
              </select>

              <div className="ml-auto flex items-center gap-1">
                <button
                  type="button"
                  disabled={busy || !chunk || chunk.start_line <= 1}
                  onClick={() =>
                    chunk &&
                    void loadChunkAtLine(info.path, Math.max(1, chunk.start_line - pageSize))
                  }
                  className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                  title="上一页"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={busy || !chunk || chunk.eof}
                  onClick={() =>
                    chunk && void loadChunkAtLine(info.path, chunk.end_line + 1)
                  }
                  className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                  title="下一页"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Streaming Search Bar */}
            <div className="flex flex-wrap items-center gap-2">
              <Search className="h-3.5 w-3.5 text-emerald-400" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void handleSearch()}
                placeholder="全文件流式搜索 / 筛选（支持正则，不占内存）..."
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-xs text-slate-200 sm:min-w-[240px]"
              />
              <label className="flex items-center gap-1 text-slate-400">
                <input
                  type="checkbox"
                  checked={searchRegex}
                  onChange={(e) => setSearchRegex(e.target.checked)}
                />
                正则
              </label>
              <label className="flex items-center gap-1 text-slate-400">
                <input
                  type="checkbox"
                  checked={searchCase}
                  onChange={(e) => setSearchCase(e.target.checked)}
                />
                大小写
              </label>
              <label className="flex items-center gap-1 text-slate-400">
                <input
                  type="checkbox"
                  checked={searchInvert}
                  onChange={(e) => setSearchInvert(e.target.checked)}
                />
                反选
              </label>
              <button
                type="button"
                disabled={busy || !searchQuery.trim()}
                onClick={() => void handleSearch()}
                className="rounded bg-emerald-500/20 px-3 py-1 font-medium text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30 disabled:opacity-40"
              >
                全文件扫描
              </button>
              <button
                type="button"
                disabled={busy || !searchQuery.trim()}
                onClick={() =>
                  void handleStreamTransform("流式导出筛选行", {
                    kind: "filter_lines",
                    query: searchQuery,
                    is_regex: searchRegex,
                    case_sensitive: searchCase,
                    invert: searchInvert,
                  })
                }
                className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                流式导出匹配行到文件
              </button>
            </div>
          </div>
        )}

        {/* Main Content */}
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
          {/* Viewer Area */}
          <div className="flex min-h-0 flex-col overflow-hidden lg:col-span-8 lg:border-r lg:border-slate-800">
            {!info ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-slate-400">
                <FileStack className="h-10 w-10 text-slate-600" />
                <p className="text-sm font-medium text-slate-200">
                  秒开超大日志、数据转储与表格文件，不占满内存
                </p>
                <p className="max-w-md text-xs leading-relaxed text-slate-400">
                  支持字节滑块瞬时定位、自动识别常见字符编码与换行符、全文件流式正则检索、流式去重排序、批量转码、按行数或体积拆分以及多文件合并。
                </p>
                <button
                  type="button"
                  disabled={!desktop}
                  onClick={() => void handleOpenFile()}
                  className="mt-1 rounded-md bg-sky-500 px-4 py-2 text-xs font-medium text-white hover:bg-sky-400 disabled:opacity-40"
                >
                  选择本地文件开始流式浏览
                </button>
              </div>
            ) : searchResult ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-3 py-1.5 text-xs">
                  <span className="text-emerald-300">
                    搜索命中：{searchResult.total_matched_lines.toLocaleString()} 行
                    {searchResult.truncated ? "（列表仅预览前 500 条）" : ""}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onCreateNoteFromText(
                          `大文件提取-${info.file_name}`,
                          searchResult.hits.map((h) => h.text).join("\n")
                        )
                      }
                      className="flex items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/30"
                    >
                      <FilePlus2 className="h-3 w-3" />
                      <span>提取到新笔记</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSearchResult(null)}
                      className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
                    >
                      返回分块视图
                    </button>
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-auto font-mono text-xs">
                  {searchResult.hits.map((hit) => (
                    <div
                      key={`${hit.line_number}-${hit.byte_offset}`}
                      onClick={() => {
                        setSearchResult(null);
                        void loadChunkAtLine(info.path, hit.line_number);
                      }}
                      className="flex cursor-pointer border-b border-slate-800/60 hover:bg-sky-500/10"
                    >
                      <span className="w-20 shrink-0 select-none border-r border-slate-800 bg-slate-950/50 px-2 py-1 text-right text-[11px] text-slate-500">
                        {hit.line_number}
                      </span>
                      <pre className="m-0 flex-1 overflow-x-auto whitespace-pre px-2.5 py-1 text-slate-200">
                        {hit.text}
                      </pre>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto font-mono text-xs">
                {chunk?.lines.map((line) => (
                  <div
                    key={`${line.line_number}-${line.byte_offset}`}
                    className="flex border-b border-slate-800/40 hover:bg-slate-800/30"
                  >
                    <span className="w-20 shrink-0 select-none border-r border-slate-800 bg-slate-950/40 px-2 py-0.5 text-right text-[11px] text-slate-500">
                      {line.line_number}
                    </span>
                    <pre className="m-0 flex-1 whitespace-pre px-2.5 py-0.5 text-slate-200">
                      {line.text}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right Batch File Processing Panel */}
          <div className="overflow-y-auto p-4 text-xs lg:col-span-4 space-y-3">
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                <span>流式批处理（输出到新文件，不破坏原文件）</span>
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                <button
                  type="button"
                  disabled={!info || busy}
                  onClick={() =>
                    void handleStreamTransform("流式去重", {
                      kind: "dedup_lines",
                      case_sensitive: true,
                    })
                  }
                  className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                >
                  流式删除重复行
                </button>
                <button
                  type="button"
                  disabled={!info || busy}
                  onClick={() =>
                    void handleStreamTransform("移除空行", {
                      kind: "remove_empty_lines",
                      trim_whitespace: true,
                    })
                  }
                  className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                >
                  流式删除空行
                </button>
                <button
                  type="button"
                  disabled={!info || busy}
                  onClick={() =>
                    void handleStreamTransform("升序排序", {
                      kind: "sort_lines",
                      descending: false,
                      numeric: false,
                      by_length: false,
                      case_sensitive: false,
                    })
                  }
                  className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                >
                  按行字母升序排序
                </button>
                <button
                  type="button"
                  disabled={!info || busy}
                  onClick={() =>
                    void handleStreamTransform("数值降序排序", {
                      kind: "sort_lines",
                      descending: true,
                      numeric: true,
                      by_length: false,
                      case_sensitive: false,
                    })
                  }
                  className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-left text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                >
                  按行首数值降序排序
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-2">
              <div className="font-semibold text-slate-200">批量转码与换行符转换</div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={targetEncoding}
                  onChange={(e) => setTargetEncoding(e.target.value)}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"
                >
                  <option value="UTF-8">目标: UTF-8</option>
                  <option value="GB18030">目标: GB18030/GBK</option>
                  <option value="UTF-16LE">目标: UTF-16 LE</option>
                  <option value="UTF-16BE">目标: UTF-16 BE</option>
                  <option value="SHIFT_JIS">目标: Shift-JIS</option>
                </select>
                <select
                  value={targetEol}
                  onChange={(e) => setTargetEol(e.target.value)}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"
                >
                  <option value="LF">换行: LF (Unix)</option>
                  <option value="CRLF">换行: CRLF (Win)</option>
                  <option value="CR">换行: CR</option>
                </select>
              </div>
              <label className="flex items-center gap-1.5 text-slate-400">
                <input
                  type="checkbox"
                  checked={targetBom}
                  onChange={(e) => setTargetBom(e.target.checked)}
                />
                写入 BOM 头 (如 UTF-8 BOM 方便 Excel 识别中文)
              </label>
              <button
                type="button"
                disabled={!info || busy}
                onClick={() =>
                  void handleStreamTransform("流式转码", {
                    kind: "convert_encoding_eol",
                    target_encoding: targetEncoding,
                    target_eol: targetEol,
                    add_bom: targetBom,
                  })
                }
                className="w-full rounded bg-slate-800 py-1.5 font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                开始转码并另存为
              </button>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 space-y-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                <Scissors className="h-3.5 w-3.5 text-sky-400" />
                <span>超大文件拆分</span>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={splitMode}
                  onChange={(e) => setSplitMode(e.target.value as "lines" | "mb")}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"
                >
                  <option value="lines">按行数拆分</option>
                  <option value="mb">按体积 (MB) 拆分</option>
                </select>
                <input
                  type="number"
                  min={1}
                  value={splitValue}
                  onChange={(e) => setSplitValue(Math.max(1, Number(e.target.value)))}
                  className="w-24 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-200"
                />
              </div>
              <button
                type="button"
                disabled={!info || busy}
                onClick={() => void handleSplitFile()}
                className="w-full rounded bg-slate-800 py-1.5 font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                选择输出目录并拆分
              </button>
            </div>

            {chunk && chunk.lines.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onCreateNoteFromText(
                    `切片-${info?.file_name ?? "file"}-L${chunk.start_line}`,
                    chunk.lines.map((l) => l.text).join("\n")
                  )
                }
                className="flex w-full items-center justify-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 py-2 text-emerald-300 hover:bg-emerald-500/25"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                <span>将当前页切片导入为新笔记</span>
              </button>
            )}
          </div>
        </div>

        {/* Status Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 px-4 py-2 text-xs">
          <span className={errorMsg ? "text-rose-400" : "text-slate-400"}>
            {busy ? "流式处理中..." : errorMsg ?? statusMsg ?? "就绪"}
          </span>
          {chunk && (
            <span className="font-mono text-[11px] text-slate-500">
              当前显示：字节 {formatBytes(chunk.start_byte)} – {formatBytes(chunk.end_byte)} /{" "}
              {formatBytes(chunk.total_bytes)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

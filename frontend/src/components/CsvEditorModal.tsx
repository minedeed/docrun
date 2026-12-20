import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownUp,
  Check,
  Columns3,
  Copy,
  FilePlus2,
  FileSpreadsheet,
  Filter,
  FolderOpen,
  Lock,
  Merge,
  Plus,
  Split,
  Trash2,
  X,
} from "lucide-react";
import {
  computeColumnStats,
  csvToMarkdownTable,
  dedupCsvRows,
  extractTableFromMarkdown,
  filterCsvRows,
  mergeCsvColumns,
  parseCsv,
  serializeCsv,
  sortCsvByColumn,
  splitCsvColumn,
  type CsvDelimiter,
  type CsvTable,
} from "../lib/csvEngine";
import { isTauriRuntime, pickLocalFile, readLocalTextFile } from "../lib/ipc";

interface CsvEditorModalProps {
  open: boolean;
  initialMarkdown: string;
  onClose: () => void;
  onInsertIntoNote: (snippet: string, replaceAll?: boolean) => void;
  onCreateNoteFromText: (title: string, content: string) => void;
}

export default function CsvEditorModal({
  open,
  initialMarkdown,
  onClose,
  onInsertIntoNote,
  onCreateNoteFromText,
}: CsvEditorModalProps) {
  const [table, setTable] = useState<CsvTable>(() =>
    parseCsv("id,name,score\n001,Alice,95\n002,Bob,88\n003,Charlie,92", ",")
  );
  const [selectedCol, setSelectedCol] = useState<number>(0);
  const [freezeHeader, setFreezeHeader] = useState(true);
  const [filterQuery, setFilterQuery] = useState("");
  const [filterCol, setFilterCol] = useState<number | "all">("all");
  const [filterRegex, setFilterRegex] = useState(false);
  const [filterInvert, setFilterInvert] = useState(false);
  const [sortDesc, setSortDesc] = useState(false);
  const [sortNumeric, setSortNumeric] = useState(false);
  const [splitSep, setSplitSep] = useState("-");
  const [mergeTargetCol, setMergeTargetCol] = useState<number>(1);
  const [mergeGlue, setMergeGlue] = useState(" ");
  const [showRawPaste, setShowRawPaste] = useState(false);
  const [rawDraft, setRawDraft] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const extracted = extractTableFromMarkdown(initialMarkdown);
    if (extracted.trim()) {
      const parsed = parseCsv(extracted);
      if (parsed.headers.length >= 2 || parsed.rows.length >= 1) {
        setTable(parsed);
        setSelectedCol(0);
        setMergeTargetCol(Math.min(1, Math.max(0, parsed.headers.length - 1)));
      }
    }
    setFilterQuery("");
    setStatusMsg(null);
  }, [open, initialMarkdown]);

  const filteredRows = useMemo(
    () =>
      filterCsvRows(table.rows, {
        query: filterQuery,
        columnIndex: filterCol === "all" ? null : filterCol,
        isRegex: filterRegex,
        invert: filterInvert,
      }),
    [table.rows, filterQuery, filterCol, filterRegex, filterInvert]
  );

  const visibleRowsForStats = useMemo(
    () => filteredRows.map((r) => r.row),
    [filteredRows]
  );

  const activeColStats = useMemo(
    () => computeColumnStats(visibleRowsForStats, selectedCol),
    [visibleRowsForStats, selectedCol]
  );

  const handleOpenDiskCsv = async () => {
    try {
      const picked = await pickLocalFile({
        title: "打开本地表格文本文件",
        filters: [
          { name: "表格文本", extensions: ["csv", "tsv", "txt", "log", "md"] },
        ],
      });
      if (!picked || picked.length === 0) return;
      const content = await readLocalTextFile(picked[0], 12 * 1024 * 1024);
      const parsed = parseCsv(content);
      setTable(parsed);
      setSelectedCol(0);
      setStatusMsg(`已加载本地文件：${picked[0]}（${parsed.rows.length} 行 × ${parsed.headers.length} 列）`);
    } catch (err) {
      setStatusMsg(`加载失败：${String(err)}`);
    }
  };

  if (!open) return null;

  const updateCell = (origRowIdx: number, colIdx: number, val: string) => {
    setTable((prev) => {
      const nextRows = prev.rows.map((r, i) =>
        i === origRowIdx ? r.map((c, j) => (j === colIdx ? val : c)) : r
      );
      return { ...prev, rows: nextRows };
    });
  };

  const updateHeader = (colIdx: number, val: string) => {
    setTable((prev) => ({
      ...prev,
      headers: prev.headers.map((h, i) => (i === colIdx ? val : h)),
    }));
  };

  const currentFilteredTable: CsvTable = {
    delimiter: table.delimiter,
    headers: table.headers,
    rows: filteredRows.map((r) => r.row),
  };

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-3"
      onClick={onClose}
    >
      <div
        className="flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 bg-slate-900 shadow-2xl sm:h-[88vh] sm:max-w-[92vw] sm:rounded-xl sm:border sm:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              表格数据单元格编辑器
            </h2>
            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-400">
              {filteredRows.length}/{table.rows.length} 行 × {table.headers.length} 列 · 保留前导零与长整数
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <select
              value={table.delimiter}
              onChange={(e) =>
                setTable((prev) => ({
                  ...prev,
                  delimiter: e.target.value as CsvDelimiter,
                }))
              }
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200"
              title="输出分隔符"
            >
              <option value=",">分隔符：逗号</option>
              <option value={"\t"}>分隔符：制表符</option>
              <option value=";">分隔符：分号</option>
              <option value="|">分隔符：竖线</option>
            </select>
            {isTauriRuntime() && (
              <button
                type="button"
                onClick={() => void handleOpenDiskCsv()}
                className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>打开本地表格</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setRawDraft(serializeCsv(table));
                setShowRawPaste((v) => !v);
              }}
              className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
            >
              {showRawPaste ? "返回网格" : "粘贴 / 编辑源码"}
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

        {/* Toolbar: Filter + Column Operations */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-950/50 px-4 py-2 text-xs">
          {/* Filter */}
          <div className="flex items-center gap-1.5">
            <Filter className="h-3.5 w-3.5 text-sky-400" />
            <select
              value={filterCol === "all" ? "all" : String(filterCol)}
              onChange={(e) =>
                setFilterCol(e.target.value === "all" ? "all" : Number(e.target.value))
              }
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-slate-200"
            >
              <option value="all">全部列</option>
              {table.headers.map((h, i) => (
                <option key={i} value={i}>
                  列 {i + 1}: {h || "(空)"}
                </option>
              ))}
            </select>
            <input
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder="筛选关键词 / 正则 / 数值如 >90"
              className="w-52 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-200"
            />
            <label className="flex items-center gap-1 text-slate-400">
              <input
                type="checkbox"
                checked={filterRegex}
                onChange={(e) => setFilterRegex(e.target.checked)}
              />
              正则
            </label>
            <label className="flex items-center gap-1 text-slate-400">
              <input
                type="checkbox"
                checked={filterInvert}
                onChange={(e) => setFilterInvert(e.target.checked)}
              />
              反选
            </label>
          </div>

          <span className="h-4 w-px bg-slate-800" />

          {/* Active Column Tools */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-400">
              当前列：<strong className="text-sky-300">{table.headers[selectedCol] || `Col ${selectedCol + 1}`}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                setTable((prev) =>
                  sortCsvByColumn(prev, selectedCol, {
                    descending: sortDesc,
                    numeric: sortNumeric,
                  })
                );
                setSortDesc((d) => !d);
                setStatusMsg(`已按「${table.headers[selectedCol]}」${sortDesc ? "降序" : "升序"}排序`);
              }}
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:bg-slate-800"
            >
              <ArrowDownUp className="h-3 w-3" />
              <span>排序</span>
            </button>
            <label className="flex items-center gap-1 text-slate-400">
              <input
                type="checkbox"
                checked={sortNumeric}
                onChange={(e) => setSortNumeric(e.target.checked)}
              />
              按数值
            </label>
            <button
              type="button"
              onClick={() => {
                const r = dedupCsvRows(table, selectedCol);
                setTable(r.table);
                setStatusMsg(`按当前列去重完成：移除 ${r.removed} 行`);
              }}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:bg-slate-800"
            >
              按列去重
            </button>
            <button
              type="button"
              onClick={() => {
                const r = dedupCsvRows(table, null);
                setTable(r.table);
                setStatusMsg(`整行去重完成：移除 ${r.removed} 行`);
              }}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:bg-slate-800"
            >
              整行去重
            </button>
            <div className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5">
              <input
                value={splitSep}
                onChange={(e) => setSplitSep(e.target.value)}
                className="w-8 bg-transparent text-center font-mono text-slate-200 focus:outline-none"
                title="拆列分隔符"
              />
              <button
                type="button"
                onClick={() => {
                  setTable((prev) => splitCsvColumn(prev, selectedCol, splitSep));
                  setStatusMsg(`已按「${splitSep}」拆分当前列`);
                }}
                className="flex items-center gap-0.5 text-slate-300 hover:text-sky-300"
              >
                <Split className="h-3 w-3" />
                <span>拆列</span>
              </button>
            </div>
            {table.headers.length >= 2 && (
              <div className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5">
                <select
                  value={mergeTargetCol}
                  onChange={(e) => setMergeTargetCol(Number(e.target.value))}
                  className="bg-transparent text-slate-200 focus:outline-none"
                >
                  {table.headers.map((h, idx) => (
                    <option key={idx} value={idx}>
                      {h || `Col ${idx + 1}`}
                    </option>
                  ))}
                </select>
                <input
                  value={mergeGlue}
                  onChange={(e) => setMergeGlue(e.target.value)}
                  className="w-6 bg-transparent text-center font-mono text-slate-200 focus:outline-none"
                  title="连接符"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (mergeTargetCol === selectedCol) {
                      setStatusMsg("请选择另一列进行合并");
                      return;
                    }
                    setTable((prev) =>
                      mergeCsvColumns(prev, selectedCol, mergeTargetCol, mergeGlue)
                    );
                    setStatusMsg("已合并选定列");
                  }}
                  className="flex items-center gap-0.5 text-slate-300 hover:text-sky-300"
                >
                  <Merge className="h-3 w-3" />
                  <span>合列</span>
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => setFreezeHeader((v) => !v)}
              className={`flex items-center gap-1 rounded border px-2 py-1 ${
                freezeHeader
                  ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                  : "border-slate-700 bg-slate-900 text-slate-400"
              }`}
            >
              <Lock className="h-3 w-3" />
              <span>冻结标题行</span>
            </button>
          </div>
        </div>

        {/* Body: Raw Paste OR Cell Grid */}
        {showRawPaste ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
            <textarea
              value={rawDraft}
              onChange={(e) => setRawDraft(e.target.value)}
              spellCheck={false}
              placeholder="粘贴逗号分隔、制表符分隔或笔记表格内容..."
              className="min-h-0 flex-1 resize-none rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const parsed = parseCsv(rawDraft);
                  setTable(parsed);
                  setSelectedCol(0);
                  setShowRawPaste(false);
                  setStatusMsg(`已解析 ${parsed.rows.length} 行 × ${parsed.headers.length} 列`);
                }}
                className="rounded-md bg-sky-500 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-400"
              >
                解析进入单元格模式
              </button>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto bg-slate-950/30">
            <table className="w-full border-collapse font-mono text-xs">
              <thead className={freezeHeader ? "sticky top-0 z-10 bg-slate-900 shadow-sm" : "bg-slate-900"}>
                <tr>
                  <th className="w-12 border border-slate-800 px-2 py-1.5 text-center text-[10px] text-slate-500">
                    #
                  </th>
                  {table.headers.map((header, colIdx) => (
                    <th
                      key={colIdx}
                      onClick={() => setSelectedCol(colIdx)}
                      className={`min-w-[130px] border border-slate-800 p-0 text-left ${
                        selectedCol === colIdx ? "bg-sky-500/15" : ""
                      }`}
                    >
                      <div className="flex items-center">
                        <input
                          value={header}
                          onChange={(e) => updateHeader(colIdx, e.target.value)}
                          className="w-full bg-transparent px-2 py-1.5 font-semibold text-slate-100 focus:bg-slate-800 focus:outline-none"
                        />
                        {table.headers.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setTable((prev) => ({
                                ...prev,
                                headers: prev.headers.filter((_, i) => i !== colIdx),
                                rows: prev.rows.map((r) => r.filter((_, i) => i !== colIdx)),
                              }));
                              setSelectedCol(0);
                            }}
                            className="px-1 text-slate-500 hover:text-rose-400"
                            title="删除该列"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="w-10 border border-slate-800 p-1 text-center">
                    <button
                      type="button"
                      onClick={() =>
                        setTable((prev) => ({
                          ...prev,
                          headers: [...prev.headers, `Col ${prev.headers.length + 1}`],
                          rows: prev.rows.map((r) => [...r, ""]),
                        }))
                      }
                      className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                      title="新增一列"
                    >
                      <Columns3 className="h-3.5 w-3.5" />
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.slice(0, 1000).map(({ row, originalIndex }, viewIdx) => (
                  <tr
                    key={originalIndex}
                    className="hover:bg-slate-800/35"
                  >
                    <td className="border border-slate-800/80 px-2 py-1 text-center text-[10px] text-slate-500">
                      {viewIdx + 1}
                    </td>
                    {row.map((cell, colIdx) => (
                      <td
                        key={colIdx}
                        onClick={() => setSelectedCol(colIdx)}
                        className={`border border-slate-800/80 p-0 ${
                          selectedCol === colIdx ? "bg-sky-500/5" : ""
                        }`}
                      >
                        <input
                          value={cell}
                          onChange={(e) => updateCell(originalIndex, colIdx, e.target.value)}
                          className="w-full bg-transparent px-2 py-1 text-slate-200 focus:bg-slate-800 focus:outline-none"
                        />
                      </td>
                    ))}
                    <td className="border border-slate-800/80 p-1 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          setTable((prev) => ({
                            ...prev,
                            rows: prev.rows.filter((_, i) => i !== originalIndex),
                          }))
                        }
                        className="text-slate-500 hover:text-rose-400"
                        title="删除行"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredRows.length > 1000 && (
              <div className="p-2 text-center text-xs text-amber-300">
                为保证流畅渲染，网格仅预览前 1000 行；排序、去重、统计与导出均作用于全部 {filteredRows.length} 行。
              </div>
            )}
            <div className="p-2">
              <button
                type="button"
                onClick={() =>
                  setTable((prev) => ({
                    ...prev,
                    rows: [...prev.rows, prev.headers.map(() => "")],
                  }))
                }
                className="flex items-center gap-1 rounded border border-dashed border-slate-700 px-3 py-1 text-xs text-slate-400 hover:border-sky-500/50 hover:text-sky-300"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新增一行</span>
              </button>
            </div>
          </div>
        )}

        {/* Column Statistics Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-950/60 px-4 py-1.5 font-mono text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              列统计 [<strong className="text-sky-300">{table.headers[selectedCol] || `Col ${selectedCol + 1}`}</strong>]
            </span>
            <span>计数: {activeColStats.total}</span>
            <span>非空: {activeColStats.nonEmpty}</span>
            <span>唯一值: {activeColStats.unique}</span>
            {activeColStats.sum !== null && (
              <>
                <span>求和: {Number(activeColStats.sum.toFixed(4))}</span>
                <span>均值: {Number((activeColStats.avg ?? 0).toFixed(4))}</span>
                <span>最小: {activeColStats.min}</span>
                <span>最大: {activeColStats.max}</span>
              </>
            )}
          </div>
          {statusMsg && <span className="font-sans text-emerald-300">{statusMsg}</span>}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(serializeCsv(currentFilteredTable));
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1400);
              }}
              className="flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1.5 text-slate-300 hover:bg-slate-800"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? "已复制表格文本" : "复制表格文本"}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onCreateNoteFromText(
                  `表格导出-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}`,
                  csvToMarkdownTable(currentFilteredTable)
                )
              }
              className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-slate-200 hover:bg-slate-700"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              <span>导出筛选结果到新笔记</span>
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onInsertIntoNote(`\n\n\`\`\`csv\n${serializeCsv(currentFilteredTable)}\n\`\`\`\n`, false);
                onClose();
              }}
              className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
            >
              作为数据代码块插入
            </button>
            <button
              type="button"
              onClick={() => {
                onInsertIntoNote(`\n\n${csvToMarkdownTable(currentFilteredTable)}\n`, false);
                onClose();
              }}
              className="rounded-md bg-sky-500 px-3.5 py-1.5 font-medium text-white hover:bg-sky-400"
            >
              转为文档表格插入笔记
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

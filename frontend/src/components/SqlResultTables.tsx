import type { SqlTablePayload } from "../lib/notebook";

export default function SqlResultTables({
  tables,
}: {
  tables: SqlTablePayload[];
}) {
  if (tables.length === 0) return null;

  return (
    <div className="my-1.5 space-y-2.5">
      {tables.map((t, idx) => (
        <div
          key={idx}
          className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-900/70"
        >
          <table className="w-full border-collapse text-left font-mono text-[11.5px]">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-900 text-sky-300">
                {t.columns.map((col, cIdx) => (
                  <th
                    key={`${col}-${cIdx}`}
                    className="whitespace-nowrap px-2.5 py-1.5 font-semibold"
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-200">
              {t.rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={Math.max(1, t.columns.length)}
                    className="px-2.5 py-2 text-center text-slate-500"
                  >
                    (空结果集 · 0 行)
                  </td>
                </tr>
              ) : (
                t.rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-800/40">
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className={`whitespace-nowrap px-2.5 py-1 ${
                          cell === "NULL" ? "italic text-slate-500" : ""
                        }`}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
          <div className="border-t border-slate-800/80 bg-slate-950/60 px-2.5 py-1 text-[10px] text-slate-500">
            共 {t.total_rows} 行
            {t.truncated ? `（仅展示前 ${t.rows.length} 行）` : ""}
          </div>
        </div>
      ))}
    </div>
  );
}

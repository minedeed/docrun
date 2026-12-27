import { useState } from "react";
import DOMPurify from "dompurify";
import { openGlobalImageLightbox } from "./ImageLightbox";
import { Check, ChevronDown, ChevronRight, Copy, Download, Image as ImageIcon } from "lucide-react";
import type { RichOutputItem } from "../lib/notebook";

function JsonTreeNode({
  name,
  value,
  depth = 0,
}: {
  name?: string;
  value: unknown;
  depth?: number;
}) {
  const [expanded, setExpanded] = useState(depth < 2);

  if (value === null) {
    return (
      <div className="leading-5">
        {name !== undefined && <span className="text-sky-300">"{name}"</span>}
        {name !== undefined && <span className="text-slate-500">: </span>}
        <span className="italic text-slate-500">null</span>
      </div>
    );
  }

  if (typeof value === "string") {
    return (
      <div className="leading-5">
        {name !== undefined && <span className="text-sky-300">"{name}"</span>}
        {name !== undefined && <span className="text-slate-500">: </span>}
        <span className="text-emerald-300">"{value}"</span>
      </div>
    );
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return (
      <div className="leading-5">
        {name !== undefined && <span className="text-sky-300">"{name}"</span>}
        {name !== undefined && <span className="text-slate-500">: </span>}
        <span className="text-amber-300">{String(value)}</span>
      </div>
    );
  }

  const isArr = Array.isArray(value);
  const entries: [string, unknown][] = isArr
    ? value.map((v, i) => [String(i), v])
    : Object.entries(value as Record<string, unknown>);

  return (
    <div>
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="inline-flex items-center gap-0.5 text-left leading-5 hover:text-sky-200"
      >
        {expanded ? (
          <ChevronDown className="h-3 w-3 text-slate-500" />
        ) : (
          <ChevronRight className="h-3 w-3 text-slate-500" />
        )}
        {name !== undefined && <span className="text-sky-300">"{name}"</span>}
        {name !== undefined && <span className="text-slate-500">: </span>}
        <span className="text-slate-400">
          {isArr ? `Array(${entries.length})` : `{${entries.length}}`}
        </span>
      </button>
      {expanded && (
        <div className="ml-3.5 border-l border-slate-800 pl-2">
          {entries.length === 0 ? (
            <span className="text-slate-500">{isArr ? "[]" : "{}"}</span>
          ) : (
            entries.map(([k, v]) => (
              <JsonTreeNode
                key={k}
                name={isArr ? undefined : k}
                value={v}
                depth={depth + 1}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}

export default function RichOutputPanel({ items }: { items: RichOutputItem[] }) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  if (items.length === 0) return null;

  const copyJson = async (idx: number, data: unknown) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
      setCopiedIdx(idx);
      window.setTimeout(() => setCopiedIdx(null), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="my-2 space-y-2.5">
      {items.map((item, idx) => {
        if (item.kind === "image") {
          const src = item.data.startsWith("data:")
            ? item.data
            : `data:${item.mime};base64,${item.data}`;
          const ext = item.mime.split("/")[1]?.replace("+xml", "") || "png";
          return (
            <div
              key={idx}
              className="overflow-hidden rounded-lg border border-slate-800 bg-slate-900/70"
            >
              <div className="flex items-center justify-between border-b border-slate-800/80 px-2.5 py-1.5 font-sans text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <ImageIcon className="h-3.5 w-3.5 text-sky-400" />
                  <span>{item.caption || `图表输出 (${item.mime})`}</span>
                </span>
                <a
                  href={src}
                  download={`docrun-output-${idx + 1}.${ext}`}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  <Download className="h-3 w-3" />
                  <span>下载</span>
                </a>
              </div>
              <div className="flex justify-center bg-white/95 p-3">
                <img
                  src={src}
                  alt={item.caption || "Sandbox output"}
                  title="点击放大查看图片"
                  onClick={() =>
                    openGlobalImageLightbox({
                      src,
                      alt: item.caption || "图表输出",
                    })
                  }
                  className="max-h-[420px] max-w-full cursor-zoom-in rounded object-contain"
                />
              </div>
            </div>
          );
        }

        if (item.kind === "svg") {
          const safeSvg = DOMPurify.sanitize(item.svg, {
            USE_PROFILES: { svg: true, svgFilters: true },
          });
          return (
            <div
              key={idx}
              className="overflow-hidden rounded-lg border border-slate-800 bg-slate-900/70"
            >
              {item.caption && (
                <div className="border-b border-slate-800/80 px-2.5 py-1 font-sans text-[11px] text-slate-400">
                  {item.caption}
                </div>
              )}
              <div
                className="flex justify-center overflow-x-auto bg-white/95 p-3 [&_svg]:max-h-[420px] [&_svg]:max-w-full"
                dangerouslySetInnerHTML={{ __html: safeSvg }}
              />
            </div>
          );
        }

        if (item.kind === "json") {
          return (
            <div
              key={idx}
              className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950/80"
            >
              <div className="flex items-center justify-between border-b border-slate-800/80 bg-slate-900/70 px-2.5 py-1 font-sans text-[11px] text-slate-400">
                <span>{item.title || "JSON 结构视图"}</span>
                <button
                  type="button"
                  onClick={() => void copyJson(idx, item.data)}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                >
                  {copiedIdx === idx ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>复制 JSON</span>
                    </>
                  )}
                </button>
              </div>
              <div className="max-h-72 overflow-auto p-2.5 font-mono text-[11.5px] text-slate-200">
                <JsonTreeNode value={item.data} />
              </div>
            </div>
          );
        }

        // Rich table
        return (
          <div
            key={idx}
            className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-900/70"
          >
            {item.title && (
              <div className="border-b border-slate-800/80 px-2.5 py-1 font-sans text-[11px] font-medium text-slate-300">
                {item.title}
              </div>
            )}
            <table className="w-full border-collapse text-left font-mono text-[11.5px]">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-900 text-sky-300">
                  {item.columns.map((col, cIdx) => (
                    <th key={cIdx} className="whitespace-nowrap px-2.5 py-1.5 font-semibold">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-slate-200">
                {item.rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-800/40">
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} className="whitespace-nowrap px-2.5 py-1">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Node,
  mergeAttributes,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { Check, Sigma } from "lucide-react";

function renderKatexSafe(latex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(latex || "\\text{输入 LaTeX 公式}", {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch (err) {
    return `<span class="text-rose-400 font-mono text-xs">${String(err)}</span>`;
  }
}

function MathBlockView({ node, updateAttributes, selected }: NodeViewProps) {
  const latex = (node.attrs.latex as string) ?? "";
  const [editing, setEditing] = useState(!latex.trim());
  const [draft, setDraft] = useState(latex);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
    }
  }, [editing]);

  const rendered = useMemo(() => renderKatexSafe(draft, true), [draft]);

  const commit = () => {
    updateAttributes({ latex: draft.trim() || "E = mc^2" });
    setEditing(false);
  };

  return (
    <NodeViewWrapper
      className={`my-4 rounded-xl border transition ${
        selected || editing
          ? "border-sky-500/60 bg-slate-900/90"
          : "border-slate-800/80 bg-slate-900/45 hover:border-slate-700"
      }`}
      contentEditable={false}
    >
      <div
        onClick={() => !editing && setEditing(true)}
        className="cursor-pointer overflow-x-auto px-4 py-3 text-center text-slate-100"
        title="点击编辑 LaTeX 数学公式"
        dangerouslySetInnerHTML={{ __html: rendered }}
      />
      {editing && (
        <div className="border-t border-slate-800 bg-slate-950/80 p-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-400">
            <span className="flex items-center gap-1">
              <Sigma className="h-3.5 w-3.5 text-sky-400" />
              <span>块级 KaTeX 公式（Ctrl+Enter 或点完成保存）</span>
            </span>
            <button
              type="button"
              onClick={commit}
              className="flex items-center gap-1 rounded bg-sky-500/20 px-2 py-0.5 text-sky-300 hover:bg-sky-500/30"
            >
              <Check className="h-3 w-3" />
              <span>完成</span>
            </button>
          </div>
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              updateAttributes({ latex: e.target.value });
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                commit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                commit();
              }
            }}
            rows={2}
            placeholder="例如：\sum_{i=1}^{n} i = \frac{n(n+1)}{2}"
            className="w-full rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500/60 focus:outline-none"
          />
        </div>
      )}
    </NodeViewWrapper>
  );
}

function MathInlineView({ node, updateAttributes, selected }: NodeViewProps) {
  const latex = (node.attrs.latex as string) ?? "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(latex);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
    }
  }, [editing]);

  const rendered = useMemo(() => renderKatexSafe(draft, false), [draft]);

  const commit = () => {
    updateAttributes({ latex: draft.trim() || "x^2" });
    setEditing(false);
  };

  return (
    <NodeViewWrapper as="span" className="inline-block align-baseline" contentEditable={false}>
      {editing ? (
        <span className="inline-flex items-center gap-1 rounded border border-sky-500/60 bg-slate-900 px-1.5 py-0.5">
          <span className="font-mono text-[11px] text-slate-500">$</span>
          <input
            ref={inputRef}
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Escape") {
                e.preventDefault();
                commit();
              }
            }}
            className="w-36 bg-transparent font-mono text-xs text-sky-200 focus:outline-none"
          />
          <span className="font-mono text-[11px] text-slate-500">$</span>
        </span>
      ) : (
        <span
          onClick={() => setEditing(true)}
          title="点击编辑行内公式"
          className={`cursor-pointer rounded px-1 py-0.5 transition ${
            selected
              ? "bg-sky-500/20 ring-1 ring-sky-400/60"
              : "hover:bg-slate-800/70"
          }`}
          dangerouslySetInnerHTML={{ __html: rendered }}
        />
      )}
    </NodeViewWrapper>
  );
}

export const MathBlock = Node.create({
  name: "mathBlock",
  group: "block",
  atom: true,

  addAttributes() {
    return {
      latex: {
        default: "",
        parseHTML: (el) =>
          el.getAttribute("data-latex") || el.textContent?.trim() || "",
        renderHTML: (attrs) => ({
          "data-latex": attrs.latex,
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="math-block"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "math-block",
        "data-latex": node.attrs.latex,
      }),
      node.attrs.latex || "",
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathBlockView, {
      stopEvent: () => true,
      ignoreMutation: () => true,
    });
  },
});

export const MathInline = Node.create({
  name: "mathInline",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      latex: {
        default: "",
        parseHTML: (el) =>
          el.getAttribute("data-latex") || el.textContent?.trim() || "",
        renderHTML: (attrs) => ({
          "data-latex": attrs.latex,
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="math-inline"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-type": "math-inline",
        "data-latex": node.attrs.latex,
      }),
      node.attrs.latex || "",
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MathInlineView, {
      stopEvent: () => true,
      ignoreMutation: () => true,
    });
  },
});

import { useEffect, useState } from "react";
import {
  Mark,
  Node,
  mergeAttributes,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { ChevronDown, ChevronRight, ListTree, Pencil, Check } from "lucide-react";

/**
 * Extended Markdown `==highlight==` mark.
 */
export const HighlightMark = Mark.create({
  name: "highlight",
  parseHTML() {
    return [{ tag: "mark" }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "mark",
      mergeAttributes(HTMLAttributes, { class: "docrun-md-highlight" }),
      0,
    ];
  },
});

/**
 * Extended Markdown `[^id]` inline footnote reference badge.
 */
function FootnoteRefView({ node, updateAttributes }: NodeViewProps) {
  const id = String(node.attrs.id ?? "1");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(id);

  const commit = () => {
    const clean = draft.replace(/[^a-zA-Z0-9_-]/g, "").trim() || "1";
    updateAttributes({ id: clean });
    setDraft(clean);
    setEditing(false);
  };

  return (
    <NodeViewWrapper as="span" className="inline">
      {editing ? (
        <span className="inline-flex items-center gap-0.5 rounded border border-sky-500/60 bg-slate-900 px-1 py-0.5 text-[11px]">
          <span className="text-slate-500">[^</span>
          <input
            type="text"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "Escape") {
                e.preventDefault();
                commit();
              }
            }}
            className="w-10 bg-transparent font-mono text-[11px] text-sky-300 focus:outline-none"
          />
          <span className="text-slate-500">]</span>
        </span>
      ) : (
        <sup
          onClick={() => setEditing(true)}
          className="docrun-footnote-ref"
          title={`脚注引用 [^${id}]（点击修改编号）`}
        >
          [{id}]
        </sup>
      )}
    </NodeViewWrapper>
  );
}

export const FootnoteRefNode = Node.create({
  name: "footnoteRef",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      id: {
        default: "1",
        parseHTML: (el) => el.getAttribute("data-id") || "1",
        renderHTML: (attrs) => ({ "data-id": attrs.id }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'sup[data-type="footnote-ref"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "sup",
      mergeAttributes(HTMLAttributes, {
        "data-type": "footnote-ref",
        class: "docrun-footnote-ref",
      }),
      `[${HTMLAttributes["data-id"] ?? "1"}]`,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FootnoteRefView);
  },
});

/**
 * Collapsible `<details><summary>...</summary>...</details>` block node.
 */
function DetailsBlockView({ node, updateAttributes }: NodeViewProps) {
  const summary = String(node.attrs.summary ?? "展开详情");
  const body = String(node.attrs.body ?? "");
  const [open, setOpen] = useState(true);
  const [editing, setEditing] = useState(false);

  return (
    <NodeViewWrapper
      className="my-3 overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40"
      contentEditable={false}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-slate-200"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          )}
          <span className="truncate">{summary}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            setEditing((v) => !v);
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          title={editing ? "完成编辑" : "编辑折叠块标题与内容"}
        >
          {editing ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span>完成</span>
            </>
          ) : (
            <>
              <Pencil className="h-3 w-3" />
              <span>编辑</span>
            </>
          )}
        </button>
      </div>

      {open && (
        <div className="border-t border-slate-800/80 bg-slate-950/60 px-3.5 py-2.5 text-xs">
          {editing ? (
            <div className="space-y-2">
              <input
                type="text"
                value={summary}
                onChange={(e) => updateAttributes({ summary: e.target.value })}
                placeholder="折叠块标题..."
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-medium text-slate-100 focus:border-sky-500 focus:outline-none"
              />
              <textarea
                value={body}
                onChange={(e) => updateAttributes({ body: e.target.value })}
                rows={Math.max(3, body.split("\n").length + 1)}
                placeholder="输入折叠块正文内容（支持 Markdown）..."
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
              />
            </div>
          ) : (
            <div className="whitespace-pre-wrap leading-relaxed text-slate-300">
              {body || <span className="text-slate-500">（空折叠块，点击右上角「编辑」填写内容）</span>}
            </div>
          )}
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const DetailsBlockNode = Node.create({
  name: "detailsBlock",
  group: "block",
  atom: true,

  addAttributes() {
    return {
      summary: {
        default: "展开详情",
        parseHTML: (el) => el.getAttribute("data-summary") || "展开详情",
        renderHTML: (attrs) => ({ "data-summary": attrs.summary }),
      },
      body: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-body") || "",
        renderHTML: (attrs) => ({ "data-body": attrs.body }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="details-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "details-block" }),
      HTMLAttributes["data-summary"] ?? "展开详情",
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(DetailsBlockView);
  },
});

/**
 * Live auto-generated `[TOC]` block node synced with the current editor's headings.
 */
function TocBlockView({ editor }: NodeViewProps) {
  const [headings, setHeadings] = useState<
    { level: number; text: string; pos: number }[]
  >([]);

  useEffect(() => {
    const collect = () => {
      const items: { level: number; text: string; pos: number }[] = [];
      editor.state.doc.descendants((n, pos) => {
        if (n.type.name === "heading") {
          const text = n.textContent.trim();
          if (text) {
            items.push({
              level: Number(n.attrs.level ?? 1),
              text,
              pos,
            });
          }
        }
      });
      setHeadings(items);
    };
    collect();
    editor.on("update", collect);
    return () => {
      editor.off("update", collect);
    };
  }, [editor]);

  return (
    <NodeViewWrapper
      className="my-4 rounded-xl border border-slate-800 bg-slate-900/45 px-4 py-3 text-xs"
      contentEditable={false}
    >
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        <ListTree className="h-3.5 w-3.5 text-sky-400" />
        <span>自动目录（[TOC]）</span>
      </div>
      {headings.length === 0 ? (
        <p className="text-[11px] text-slate-500">
          在文档中添加标题（# / ## / ###）后将自动生成可跳转目录
        </p>
      ) : (
        <ul className="space-y-1">
          {headings.map((h, idx) => (
            <li
              key={`${h.pos}-${idx}`}
              style={{ paddingLeft: `${Math.max(0, h.level - 1) * 14}px` }}
            >
              <button
                type="button"
                onClick={() => {
                  const dom = editor.view.nodeDOM(h.pos);
                  if (dom instanceof HTMLElement) {
                    dom.scrollIntoView({ behavior: "smooth", block: "start" });
                  }
                }}
                className="text-left text-sky-300 transition hover:underline"
              >
                {h.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </NodeViewWrapper>
  );
}

export const TocBlockNode = Node.create({
  name: "tocBlock",
  group: "block",
  atom: true,

  parseHTML() {
    return [{ tag: 'div[data-type="toc-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "toc-block" }),
      "[TOC]",
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(TocBlockView);
  },
});

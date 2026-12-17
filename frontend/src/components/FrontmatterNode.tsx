import { useMemo, useState } from "react";
import {
  Node,
  mergeAttributes,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { ChevronDown, ChevronRight, FileCode2, Tag } from "lucide-react";

function parseSimpleYamlProps(yaml: string): { key: string; value: string }[] {
  const props: { key: string; value: string }[] = [];
  for (const line of yaml.split(/\r?\n/)) {
    const m = line.match(/^([a-zA-Z0-9_-]+):\s*(.+)$/);
    if (m) {
      props.push({
        key: m[1].trim(),
        value: m[2].trim().replace(/^["']|["']$/g, ""),
      });
    }
  }
  return props;
}

function FrontmatterView({ node, updateAttributes }: NodeViewProps) {
  const yaml = (node.attrs.yaml as string) ?? "";
  const [expanded, setExpanded] = useState(false);

  const props = useMemo(() => parseSimpleYamlProps(yaml), [yaml]);

  return (
    <NodeViewWrapper
      className="mb-5 overflow-hidden rounded-xl border border-slate-800/80 bg-slate-900/50 text-xs"
      contentEditable={false}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-slate-400 transition hover:bg-slate-800/40"
      >
        <span className="inline-flex items-center gap-1 font-semibold text-slate-300">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-sky-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-sky-400" />
          )}
          <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
          <span>文档属性</span>
        </span>

        {!expanded && (
          <div className="flex flex-wrap items-center gap-1.5">
            {props.map((p) => (
              <span
                key={p.key}
                className="inline-flex max-w-[260px] items-center gap-1 truncate rounded-md border border-slate-800 bg-slate-950/70 px-1.5 py-0.5 text-[11px] text-slate-300"
                title={`${p.key}: ${p.value}`}
              >
                {p.key === "tags" && <Tag className="h-2.5 w-2.5 text-amber-400" />}
                <span className="text-slate-500">{p.key}:</span>
                <span className="truncate">{p.value}</span>
              </span>
            ))}
          </div>
        )}
      </button>

      {expanded && (
        <div className="border-t border-slate-800/80 bg-slate-950/70 p-2.5">
          <textarea
            value={yaml}
            onChange={(e) => updateAttributes({ yaml: e.target.value })}
            rows={Math.max(3, yaml.split(/\r?\n/).length)}
            spellCheck={false}
            className="w-full rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-200 focus:border-sky-500/60 focus:outline-none"
          />
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const FrontmatterNode = Node.create({
  name: "frontmatter",
  group: "block",
  atom: true,

  addAttributes() {
    return {
      yaml: {
        default: "",
        parseHTML: (el) =>
          el.getAttribute("data-yaml") || el.textContent?.trim() || "",
        renderHTML: (attrs) => ({
          "data-yaml": attrs.yaml,
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="frontmatter"]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": "frontmatter",
        "data-yaml": node.attrs.yaml,
      }),
      node.attrs.yaml || "",
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FrontmatterView, {
      stopEvent: () => true,
      ignoreMutation: () => true,
    });
  },
});

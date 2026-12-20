import { useEffect, useMemo, useRef, useState } from "react";
import { Hash, Network, Search, X } from "lucide-react";
import { vaultGetGraph, type GraphNode, type VaultGraph } from "../lib/ipc";

interface KnowledgeGraphModalProps {
  open: boolean;
  activeNotePath: string | null;
  onClose: () => void;
  onSelectNote: (relPath: string) => void;
  onSelectTag: (tag: string) => void;
}

interface PositionedNode extends GraphNode {
  x: number;
  y: number;
  degree: number;
}

const WIDTH = 780;
const HEIGHT = 480;

function computeForceLayout(graph: VaultGraph, showTags: boolean): {
  nodes: PositionedNode[];
  edges: VaultGraph["edges"];
} {
  const filteredNodes = showTags
    ? graph.nodes
    : graph.nodes.filter((n) => n.kind === "note");
  const nodeIdSet = new Set(filteredNodes.map((n) => n.id));
  const filteredEdges = graph.edges.filter(
    (e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target)
  );

  const degMap = new Map<string, number>();
  for (const e of filteredEdges) {
    degMap.set(e.source, (degMap.get(e.source) ?? 0) + 1);
    degMap.set(e.target, (degMap.get(e.target) ?? 0) + 1);
  }

  const n = filteredNodes.length;
  if (n === 0) return { nodes: [], edges: [] };

  // Deterministic circular initial placement
  const pos: PositionedNode[] = filteredNodes.map((node, i) => {
    const angle = (2 * Math.PI * i) / Math.max(1, n);
    const radius = Math.min(WIDTH, HEIGHT) * 0.34;
    return {
      ...node,
      x: WIDTH / 2 + radius * Math.cos(angle),
      y: HEIGHT / 2 + radius * Math.sin(angle),
      degree: degMap.get(node.id) ?? 0,
    };
  });

  const idxById = new Map<string, number>();
  pos.forEach((p, idx) => idxById.set(p.id, idx));

  const vx = new Float64Array(n);
  const vy = new Float64Array(n);

  // 120 lightweight force-directed relaxation iterations
  for (let iter = 0; iter < 120; iter++) {
    const damping = 0.82;
    // Repulsion between all node pairs
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = pos[j].x - pos[i].x;
        const dy = pos[j].y - pos[i].y;
        const distSq = Math.max(dx * dx + dy * dy, 25);
        const dist = Math.sqrt(distSq);
        const rep = 4200 / distSq;
        const fx = (rep * dx) / dist;
        const fy = (rep * dy) / dist;
        vx[i] -= fx;
        vy[i] -= fy;
        vx[j] += fx;
        vy[j] += fy;
      }
    }

    // Spring attraction along edges
    for (const e of filteredEdges) {
      const a = idxById.get(e.source);
      const b = idxById.get(e.target);
      if (a === undefined || b === undefined) continue;
      const dx = pos[b].x - pos[a].x;
      const dy = pos[b].y - pos[a].y;
      const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
      const targetLen = e.kind === "wikilink" ? 120 : 95;
      const force = (dist - targetLen) * 0.045;
      const fx = (force * dx) / dist;
      const fy = (force * dy) / dist;
      vx[a] += fx;
      vy[a] += fy;
      vx[b] -= fx;
      vy[b] -= fy;
    }

    // Gentle gravity toward center + clamp within viewport padding
    for (let i = 0; i < n; i++) {
      vx[i] += (WIDTH / 2 - pos[i].x) * 0.008;
      vy[i] += (HEIGHT / 2 - pos[i].y) * 0.008;
      vx[i] *= damping;
      vy[i] *= damping;
      pos[i].x = Math.max(48, Math.min(WIDTH - 48, pos[i].x + vx[i]));
      pos[i].y = Math.max(40, Math.min(HEIGHT - 40, pos[i].y + vy[i]));
    }
  }

  return { nodes: pos, edges: filteredEdges };
}

export default function KnowledgeGraphModal({
  open,
  activeNotePath,
  onClose,
  onSelectNote,
  onSelectTag,
}: KnowledgeGraphModalProps) {
  const [graph, setGraph] = useState<VaultGraph>({ nodes: [], edges: [] });
  const [showTags, setShowTags] = useState(true);
  const [filter, setFilter] = useState("");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [dragOverrides, setDragOverrides] = useState<
    Record<string, { x: number; y: number }>
  >({});
  const draggingIdRef = useRef<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setDragOverrides({});
    setHoveredId(null);
    void vaultGetGraph()
      .then(setGraph)
      .catch(() => setGraph({ nodes: [], edges: [] }));
  }, [open]);

  const layout = useMemo(
    () => computeForceLayout(graph, showTags),
    [graph, showTags]
  );

  const nodesWithDrag = useMemo(
    () =>
      layout.nodes.map((n) => {
        const ov = dragOverrides[n.id];
        return ov ? { ...n, x: ov.x, y: ov.y } : n;
      }),
    [dragOverrides, layout.nodes]
  );

  const nodeMap = useMemo(() => {
    const m = new Map<string, PositionedNode>();
    nodesWithDrag.forEach((n) => m.set(n.id, n));
    return m;
  }, [nodesWithDrag]);

  const neighborIds = useMemo(() => {
    if (!hoveredId) return null;
    const set = new Set<string>([hoveredId]);
    for (const e of layout.edges) {
      if (e.source === hoveredId) set.add(e.target);
      if (e.target === hoveredId) set.add(e.source);
    }
    return set;
  }, [hoveredId, layout.edges]);

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const id = draggingIdRef.current;
    if (!id || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * WIDTH;
    const y = ((e.clientY - rect.top) / rect.height) * HEIGHT;
    setDragOverrides((prev) => ({
      ...prev,
      [id]: {
        x: Math.max(24, Math.min(WIDTH - 24, x)),
        y: Math.max(24, Math.min(HEIGHT - 24, y)),
      },
    }));
  };

  if (!open) return null;

  const filterLower = filter.trim().toLowerCase();

  return (
    <div
      className="docrun-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-0 backdrop-blur-sm sm:p-4"
      onClick={onClose}
    >
      <div
        className="docrun-popover flex h-[100dvh] w-full flex-col overflow-hidden rounded-none border-0 sm:h-auto sm:max-h-[88vh] sm:max-w-4xl sm:rounded-2xl sm:border sm:border-slate-700/80"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-3 sm:px-4">
          <div className="flex items-center gap-2">
            <Network className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              Vault 双链知识图谱
            </h3>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
              {nodesWithDrag.length} 节点 · {layout.edges.length} 关系
            </span>
          </div>

          <div className="flex w-full items-center gap-2 sm:w-auto">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 sm:flex-none">
              <Search className="h-3 w-3 shrink-0 text-slate-500" />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="高亮节点..."
                className="min-w-0 flex-1 bg-transparent text-xs text-slate-200 focus:outline-none sm:w-32 sm:flex-none"
              />
            </div>

            <button
              type="button"
              onClick={() => setShowTags((v) => !v)}
              className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
                showTags
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  : "border-slate-700 bg-slate-950 text-slate-400"
              }`}
            >
              <Hash className="h-3 w-3" />
              <span>标签</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Interactive SVG Force Graph */}
        <div className="relative flex min-h-0 flex-1 flex-col bg-slate-950/90 p-2">
          {nodesWithDrag.length === 0 ? (
            <div className="flex flex-1 items-center justify-center px-4 text-center text-xs text-slate-500 sm:h-[460px] sm:flex-none">
              当前 Vault 暂无可展示的笔记节点。使用 `[[笔记名]]` 和 `#标签` 连接你的知识网络吧！
            </div>
          ) : (
            <svg
              ref={svgRef}
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              className="h-full min-h-[320px] w-full flex-1 select-none sm:h-[460px] sm:flex-none"
              onPointerMove={handleSvgPointerMove}
              onPointerUp={() => {
                draggingIdRef.current = null;
              }}
              onPointerLeave={() => {
                draggingIdRef.current = null;
              }}
            >
              {/* Edges */}
              {layout.edges.map((e, idx) => {
                const a = nodeMap.get(e.source);
                const b = nodeMap.get(e.target);
                if (!a || !b) return null;
                const dimmed =
                  neighborIds &&
                  (!neighborIds.has(e.source) || !neighborIds.has(e.target));
                return (
                  <line
                    key={`${e.source}-${e.target}-${idx}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={
                      e.kind === "wikilink"
                        ? "var(--color-sky-400)"
                        : "var(--color-amber-400)"
                    }
                    strokeWidth={e.kind === "wikilink" ? 1.6 : 1.1}
                    strokeDasharray={e.kind === "tag" ? "4 3" : undefined}
                    opacity={dimmed ? 0.12 : 0.55}
                  />
                );
              })}

              {/* Nodes */}
              {nodesWithDrag.map((node) => {
                const isActive =
                  node.kind === "note" && node.rel_path === activeNotePath;
                const isMatch =
                  filterLower.length > 0 &&
                  node.label.toLowerCase().includes(filterLower);
                const dimmed =
                  (neighborIds && !neighborIds.has(node.id)) ||
                  (filterLower.length > 0 && !isMatch);
                const radius =
                  node.kind === "tag"
                    ? 7
                    : Math.min(15, 8 + node.degree * 1.4);

                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    className="cursor-pointer"
                    opacity={dimmed ? 0.2 : 1}
                    onPointerEnter={() => setHoveredId(node.id)}
                    onPointerLeave={() => setHoveredId(null)}
                    onPointerDown={(ev) => {
                      ev.stopPropagation();
                      draggingIdRef.current = node.id;
                    }}
                    onClick={() => {
                      if (node.kind === "note" && node.rel_path) {
                        onSelectNote(node.rel_path);
                        onClose();
                      } else if (node.kind === "tag") {
                        onSelectTag(node.label.replace(/^#/, ""));
                        onClose();
                      }
                    }}
                  >
                    <circle
                      r={radius}
                      fill={
                        isActive
                          ? "var(--color-emerald-400)"
                          : node.kind === "tag"
                            ? "var(--color-amber-400)"
                            : "var(--color-sky-400)"
                      }
                      stroke={
                        isMatch || isActive
                          ? "var(--color-slate-50)"
                          : "var(--color-slate-900)"
                      }
                      strokeWidth={isMatch || isActive ? 2.5 : 1.5}
                    />
                    <text
                      y={radius + 13}
                      textAnchor="middle"
                      fill="var(--color-slate-200)"
                      fontSize="11"
                      fontWeight={isActive || isMatch ? "600" : "400"}
                    >
                      {node.label.length > 18
                        ? `${node.label.slice(0, 17)}…`
                        : node.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        {/* Footer Legend */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-4 py-2 text-[11px] text-slate-400">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
              当前笔记
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-sky-400" />
              笔记节点（实线 = 双链）
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
              标签节点（虚线 = 标签）
            </span>
          </div>
          <span>拖拽节点调整位置 · 点击节点立即跳转</span>
        </div>
      </div>
    </div>
  );
}

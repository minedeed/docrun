import { useEffect, useRef } from "react";
import {
  GripHorizontal,
  Loader2,
  Maximize2,
  Minimize2,
  PanelRight,
  X,
} from "lucide-react";

export interface FloatingWindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  minimized?: boolean;
}

interface FloatingWorkbenchWindowProps {
  title: string;
  subtitle?: string | null;
  badgeText?: string | null;
  streaming?: boolean;
  rect: FloatingWindowRect;
  isMergeTarget?: boolean;
  isDraggingOverTarget?: boolean;
  mergeHintText?: string;
  onBringToFront: () => void;
  onChangeRect: (patch: Partial<FloatingWindowRect>) => void;
  onMoveDrag?: (clientX: number, clientY: number) => void;
  onMoveEnd?: (clientX: number, clientY: number) => void;
  onDockBack?: () => void;
  dockLabel?: string;
  onClose: () => void;
  children: React.ReactNode;
}

export default function FloatingWorkbenchWindow({
  title,
  subtitle,
  badgeText,
  streaming = false,
  rect,
  isMergeTarget = false,
  isDraggingOverTarget = false,
  mergeHintText = "松开合并为多标签会话",
  onBringToFront,
  onChangeRect,
  onMoveDrag,
  onMoveEnd,
  onDockBack,
  dockLabel = "停靠回主界面",
  onClose,
  children,
}: FloatingWorkbenchWindowProps) {
  const dragRef = useRef<{
    mode: "move" | "resize";
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  const callbacksRef = useRef({ onChangeRect, onMoveDrag, onMoveEnd });
  callbacksRef.current = { onChangeRect, onMoveDrag, onMoveEnd };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (d.mode === "move") {
        const maxX = Math.max(24, window.innerWidth - 160);
        const maxY = Math.max(48, window.innerHeight - 80);
        const nextX = Math.max(8, Math.min(maxX, Math.round(d.origX + dx)));
        const nextY = Math.max(48, Math.min(maxY, Math.round(d.origY + dy)));
        callbacksRef.current.onChangeRect({ x: nextX, y: nextY });
        callbacksRef.current.onMoveDrag?.(e.clientX, e.clientY);
      } else {
        const maxW = Math.max(380, window.innerWidth - 32);
        const maxH = Math.max(320, window.innerHeight - 64);
        const nextW = Math.max(360, Math.min(maxW, Math.round(d.origW + dx)));
        const nextH = Math.max(300, Math.min(maxH, Math.round(d.origH + dy)));
        callbacksRef.current.onChangeRect({ width: nextW, height: nextH });
      }
    };
    const onUp = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      if (d.mode === "move") {
        callbacksRef.current.onMoveEnd?.(e.clientX, e.clientY);
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const startDrag = (mode: "move" | "resize", e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onBringToFront();
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.x,
      origY: rect.y,
      origW: rect.width,
      origH: rect.height,
    };
  };

  return (
    <div
      style={{
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: rect.minimized ? "280px" : `${rect.width}px`,
        height: rect.minimized ? "auto" : `${rect.height}px`,
        zIndex: rect.zIndex,
      }}
      onMouseDown={onBringToFront}
      className={`docrun-popover fixed flex flex-col overflow-hidden rounded-2xl border bg-slate-950/95 shadow-2xl backdrop-blur ${
        isMergeTarget
          ? "border-sky-400 ring-2 ring-sky-400/70"
          : "border-slate-700/90"
      } ${isDraggingOverTarget ? "opacity-80" : ""}`}
    >
      {/* Draggable Floating Window Titlebar */}
      <div
        onMouseDown={(e) => startDrag("move", e)}
        onDoubleClick={() => onChangeRect({ minimized: !rect.minimized })}
        className="flex shrink-0 cursor-move select-none items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-900/95 px-3 py-2"
        title="按住拖动悬浮窗口位置，拖到另一个悬浮窗上松手可合并为多标签（双击折叠/展开）"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          {streaming ? (
            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-400" />
          ) : (
            <span className="h-2 w-2 shrink-0 rounded-full bg-sky-400" />
          )}
          <span className="truncate text-xs font-semibold text-slate-100">
            {title}
          </span>
          {subtitle && (
            <span className="hidden shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400 sm:inline">
              {subtitle}
            </span>
          )}
          {badgeText && (
            <span className="shrink-0 rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-sky-500/30">
              {badgeText}
            </span>
          )}
        </div>

        <div
          onMouseDown={(e) => e.stopPropagation()}
          className="flex shrink-0 items-center gap-0.5"
        >
          {onDockBack && (
            <button
              type="button"
              onClick={onDockBack}
              className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-sky-300"
              title={dockLabel}
            >
              <PanelRight className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onChangeRect({ minimized: !rect.minimized })}
            className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            title={rect.minimized ? "展开悬浮窗" : "收起为迷你条"}
          >
            {rect.minimized ? (
              <Maximize2 className="h-3 w-3" />
            ) : (
              <Minimize2 className="h-3 w-3" />
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 transition hover:bg-rose-500/20 hover:text-rose-300"
            title="关闭悬浮窗"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      {!rect.minimized && (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {children}

          {/* Classic QQ Merge Drop Highlight Overlay */}
          {isMergeTarget && (
            <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-sky-500/12 backdrop-blur-[1px]">
              <div className="rounded-xl border border-sky-400/70 bg-slate-950/90 px-4 py-2 text-xs font-medium text-sky-200 shadow-lg">
                {mergeHintText}
              </div>
            </div>
          )}

          {/* Bottom-Right Resize Grip */}
          <div
            onMouseDown={(e) => startDrag("resize", e)}
            className="absolute bottom-0 right-0 z-20 h-4 w-4 cursor-nwse-resize"
            title="拖动右下角缩放悬浮窗大小"
          >
            <svg
              viewBox="0 0 12 12"
              className="h-3 w-3 translate-x-0.5 translate-y-0.5 text-slate-500/70"
            >
              <path
                d="M11 1L1 11M11 5L5 11M11 9L9 11"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
          </div>
        </div>
      )}
    </div>
  );
}
